import { randomUUID } from 'node:crypto';
import { admissionForPool } from '../../shared/db/prisma.js';
import { ReportAdmissionGuardService } from './report-admission-guard.service.js';
import type { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import { HttpError } from '../../shared/http/errors.js';

export interface ReportSql {
  query<Row extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[],
  ): Promise<QueryResult<Row>>;
}

export interface ReportContext extends ReportSql {
  readonly cut: string;
}

const configureTimeouts =
  "set_config('statement_timeout', $1, true), set_config('lock_timeout', $2, true)";
const requestMs = 8_000;
const cleanupMs = 1_000;
const acquisitionMs = 1_000;
const retryable = new Set(['40001', '40P01']);
const sqlTimeout = new Set(['55P03', '57014']);
export const reportUnavailable = () =>
  new HttpError(503, 'REPORT_UNAVAILABLE', 'No fue posible consultar el reporte.');
const reportBusy = () =>
  new HttpError(429, 'REPORT_BUSY', 'Hay demasiadas consultas de reportes en curso.', 1);

type TerminalState =
  | 'admission'
  | 'authorization'
  | 'rolled_back'
  | 'transport'
  | 'disconnected'
  | 'acquisition'
  | 'persistence_unavailable'
  | 'deadline'
  | 'rollback_unconfirmed'
  | 'commit_uncertain';

export class ReportFailure extends HttpError {
  constructor(
    error: HttpError,
    readonly state: TerminalState,
    readonly disposition: 'no_lease' | 'released' | 'discarding',
    readonly cleanup: Promise<void> = Promise.resolve(),
  ) {
    super(error.statusCode, error.code, error.message, error.retryAfterSeconds);
  }
}

export function reportDeadline() {
  return performance.now() + requestMs;
}

const internalError = () =>
  new HttpError(500, 'INTERNAL_SERVER_ERROR', 'No fue posible completar la operación.');

function code(error: unknown) {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : undefined;
}

function runAttempt<T>(
  pool: Pool,
  signal: AbortSignal,
  deadline: number,
  operation: (sql: ReportContext) => Promise<T>,
  reserve = cleanupMs,
) {
  let lease: PoolClient | undefined;
  let cleanup = Promise.resolve();
  let checkout: Promise<PoolClient> | undefined;
  let terminal = false;
  let retry = false;
  const execution: { phase: 'checkout' | 'work' | 'rollback' | 'commit' } = { phase: 'checkout' };
  const workDeadline = deadline - reserve;
  const result = new Promise<T>((resolve, reject) => {
    function destroy(client: PoolClient) {
      return new Promise<void>((done) => {
        client.on('error', transport);
        client.once('end', () => {
          client.removeListener('error', transport);
          done();
        });
        client.release(true);
      });
    }
    function settle(
      state: TerminalState | undefined,
      discard: boolean,
      error?: HttpError,
      value?: T,
    ) {
      if (terminal) return;
      terminal = true;
      clearTimeout(deadlineTimer);
      clearTimeout(workTimer);
      clearTimeout(checkoutTimer);
      signal.removeEventListener('abort', disconnect);
      if (lease) {
        const client = lease;
        client.removeListener('error', transport);
        if (discard) {
          cleanup = destroy(client);
        } else {
          client.release();
        }
      } else if (checkout) {
        cleanup = checkout.then(destroy, () => undefined);
      }
      if (state === undefined) resolve(value!);
      else {
        const disposition = discard && checkout ? 'discarding' : lease ? 'released' : 'no_lease';
        reject(new ReportFailure(error ?? reportUnavailable(), state, disposition, cleanup));
      }
    }
    function fail(state: TerminalState) {
      settle(
        execution.phase === 'commit'
          ? 'commit_uncertain'
          : execution.phase === 'rollback'
            ? 'rollback_unconfirmed'
            : state,
        true,
      );
    }
    const disconnect = () => fail('disconnected');
    const transport = () => fail('transport');
    const deadlineTimer = setTimeout(
      () => fail('deadline'),
      Math.max(0, deadline - performance.now()),
    );
    const workTimer = reserve
      ? setTimeout(
          () => {
            if (execution.phase === 'work') fail('deadline');
          },
          Math.max(0, workDeadline - performance.now()),
        )
      : undefined;
    const checkoutTimer = setTimeout(
      () => fail('acquisition'),
      Math.min(acquisitionMs, Math.max(0, deadline - performance.now())),
    );
    signal.addEventListener('abort', disconnect, { once: true });
    if (signal.aborted) {
      disconnect();
      return;
    }
    if (performance.now() >= workDeadline) {
      fail('deadline');
      return;
    }

    void (async () => {
      let client: PoolClient;
      try {
        checkout = pool.connect();
        client = await checkout;
      } catch (error) {
        settle(code(error) ? 'persistence_unavailable' : 'acquisition', false);
        return;
      }
      if (terminal) return;
      clearTimeout(checkoutTimer);
      lease = client;
      client.on('error', transport);
      let opened = false;
      execution.phase = 'work';
      const timeoutParams = () => {
        const remaining = Math.floor(workDeadline - performance.now());
        if (terminal || remaining <= 0) throw reportUnavailable();
        return [Math.min(2_000, remaining).toString(), Math.min(500, remaining).toString()];
      };
      const query: ReportSql['query'] = async (text, params) => {
        await client.query('SELECT ' + configureTimeouts, timeoutParams());
        if (terminal || performance.now() >= workDeadline) throw reportUnavailable();
        return client.query(text, params);
      };
      try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
        opened = true;
        const initial = await client.query<{ cut: string }>(
          `SELECT pg_current_snapshot(),
            to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cut,
            ${configureTimeouts}`,
          timeoutParams(),
        );
        if (terminal) return;
        const value = await operation({ cut: initial.rows[0]!.cut, query });
        if (terminal || performance.now() >= workDeadline) throw reportUnavailable();
        execution.phase = 'commit';
        const committed = await client.query('COMMIT');
        if (committed.command === 'ROLLBACK') {
          settle('rolled_back', false, reportUnavailable());
          return;
        }
        if (committed.command !== 'COMMIT' || performance.now() >= deadline)
          throw reportUnavailable();
        settle(undefined, false, undefined, value);
      } catch (error) {
        if (terminal) return;
        const state = error instanceof HttpError ? undefined : code(error);
        if (
          !opened ||
          execution.phase === 'commit' ||
          (state && (!/^[0-9A-Z]{5}$/.test(state) || state.startsWith('08') || state === '57P01'))
        ) {
          fail('transport');
          return;
        }
        try {
          execution.phase = 'rollback';
          const rolledBack = await client.query('ROLLBACK');
          if (rolledBack.command !== 'ROLLBACK') throw reportUnavailable();
          if (terminal) return;
          retry = Boolean(state && retryable.has(state));
          const response =
            retry || (state && sqlTimeout.has(state))
              ? reportUnavailable()
              : error instanceof HttpError
                ? error
                : internalError();
          settle(
            response.statusCode === 401 || response.statusCode === 403
              ? 'authorization'
              : 'rolled_back',
            false,
            response,
          );
        } catch {
          fail('rollback_unconfirmed');
        }
      }
    })().catch(transport);
  });
  return {
    result,
    get cleanup() {
      return cleanup;
    },
    get retry() {
      return retry;
    },
  };
}

export function createReportTransaction(pool: Pool) {
  const active = new Set<string>();
  const managed = admissionForPool(pool);
  const guard = managed
    ? new ReportAdmissionGuardService(pool, managed.resources, managed.independent)
    : undefined;
  return {
    guard,
    async run<T>(
      sessionId: string,
      signal: AbortSignal,
      operation: (sql: ReportContext) => Promise<T>,
      deadline = reportDeadline(),
      admissionError = reportBusy,
    ) {
      let entry;
      if (guard) {
        try {
          entry = await guard.acquire(sessionId, deadline, signal);
        } catch (error) {
          const response =
            error instanceof HttpError
              ? error.code === 'REPORT_BUSY'
                ? admissionError()
                : error
              : reportUnavailable();
          throw new ReportFailure(
            response,
            response.statusCode === 429 ? 'admission' : 'persistence_unavailable',
            'no_lease',
          );
        }
      } else {
        if (active.has(sessionId) || active.size >= 4)
          throw new ReportFailure(admissionError(), 'admission', 'no_lease');
        active.add(sessionId);
      }
      let attempt: ReturnType<typeof runAttempt<T>> | undefined;
      const execute = async () => {
        attempt = runAttempt(pool, signal, deadline, operation);
        try {
          return await attempt.result;
        } catch (error) {
          if (!attempt.retry || signal.aborted || performance.now() + cleanupMs >= deadline)
            throw error;
          attempt = runAttempt(pool, signal, deadline, operation);
          return await attempt.result;
        }
      };
      let cleanup = Promise.resolve();
      try {
        if (guard && entry && managed) {
          guard.startWork(entry);
          const tracked = managed.resources.track('report', execute, { deadline, signal });
          cleanup = tracked.cleanup;
          try {
            return await tracked.result;
          } catch (error) {
            if (error instanceof ReportFailure)
              throw new ReportFailure(error, error.state, error.disposition, tracked.cleanup);
            throw error;
          }
        }
        return await execute();
      } finally {
        if (guard && entry) await guard.finish(entry, cleanup, deadline);
        else
          void (attempt?.cleanup ?? Promise.resolve()).then(() => {
            active.delete(sessionId);
          });
      }
    },
    close: async () => {
      await guard?.close();
    },
    prefilter<T>(signal: AbortSignal, deadline: number, operation: (sql: ReportSql) => Promise<T>) {
      const run = () => runAttempt(pool, signal, deadline - cleanupMs, operation, 0).result;
      if (!managed) return run();
      const tracked = managed.resources.track('foreground', run, {
        deadline,
        signal,
        detached: false,
      });
      return tracked.result.catch((error) => {
        if (error instanceof ReportFailure)
          throw new ReportFailure(error, error.state, error.disposition, tracked.cleanup);
        throw error;
      });
    },
    async recordFailure(
      error: unknown,
      deadline: number,
      record: (
        sql: ReportSql,
        outcome: 'BLOCKED' | 'DENIED' | 'FAILED',
        reason: string,
      ) => Promise<void>,
    ) {
      const failure = error instanceof ReportFailure ? error : undefined;
      if (failure?.state === 'commit_uncertain') return;
      // Waiting is bounded; the preceding attempt still owns its cleanup after a timeout.
      if (failure) {
        const remaining = deadline - performance.now();
        if (remaining <= 0) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const cleaned = await Promise.race([
          failure.cleanup.then(() => true),
          new Promise<false>((resolve) => {
            timer = setTimeout(() => resolve(false), remaining);
          }),
        ]).finally(() => clearTimeout(timer));
        if (!cleaned) return;
      }
      const end = Math.min(deadline, performance.now() + cleanupMs);
      if (end - performance.now() < 1) return;
      const response = error instanceof HttpError ? error : internalError();
      const outcome =
        failure?.state === 'admission'
          ? 'BLOCKED'
          : response.statusCode < 500
            ? 'DENIED'
            : 'FAILED';
      // The request can be disconnected. The independent lease still has the original deadline.
      const audit = () =>
        runAttempt(
          pool,
          new AbortController().signal,
          end,
          (sql) => record(sql, outcome, response.code),
          0,
        ).result;
      if (managed)
        await managed.independent.run('A', randomUUID(), audit, end).catch(() => undefined);
      else await audit().catch(() => undefined);
    },
  };
}
