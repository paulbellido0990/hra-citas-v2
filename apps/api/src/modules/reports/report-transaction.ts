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
const unavailable = () =>
  new HttpError(503, 'REPORT_UNAVAILABLE', 'No fue posible consultar el reporte.');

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
) {
  let lease: PoolClient | undefined;
  let cleanup = Promise.resolve();
  let checkout: Promise<PoolClient> | undefined;
  let terminal = false;
  let retry = false;
  const result = new Promise<T>((resolve, reject) => {
    function destroy(client: PoolClient) {
      return new Promise<void>((done) => {
        client.on('error', abort);
        client.once('end', () => {
          client.removeListener('error', abort);
          done();
        });
        client.release(true);
      });
    }
    function settle(error: unknown, discard: boolean, value?: T) {
      if (terminal) return;
      terminal = true;
      clearTimeout(deadlineTimer);
      clearTimeout(checkoutTimer);
      signal.removeEventListener('abort', abort);
      if (lease) {
        const client = lease;
        client.removeListener('error', abort);
        if (discard) {
          cleanup = destroy(client);
        } else {
          client.release();
        }
      } else if (checkout) {
        cleanup = checkout.then(destroy, () => undefined);
      }
      if (error === undefined) resolve(value!);
      else reject(error);
    }
    function abort() {
      settle(unavailable(), true);
    }
    const deadlineTimer = setTimeout(abort, Math.max(0, deadline - performance.now()));
    const checkoutTimer = setTimeout(
      abort,
      Math.min(acquisitionMs, Math.max(0, deadline - performance.now())),
    );
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) {
      abort();
      return;
    }

    void (async () => {
      let client: PoolClient;
      try {
        checkout = pool.connect();
        client = await checkout;
      } catch {
        abort();
        return;
      }
      if (terminal) return;
      clearTimeout(checkoutTimer);
      lease = client;
      client.on('error', abort);
      let opened = false;
      let committing = false;
      const timeoutParams = () => {
        const remaining = Math.floor(deadline - cleanupMs - performance.now());
        if (terminal || remaining <= 0) throw unavailable();
        return [Math.min(2_000, remaining).toString(), Math.min(500, remaining).toString()];
      };
      const query: ReportSql['query'] = async (text, params) => {
        await client.query('SELECT ' + configureTimeouts, timeoutParams());
        if (terminal || performance.now() >= deadline - cleanupMs) throw unavailable();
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
        const value = await operation({ cut: initial.rows[0]!.cut, query });
        if (terminal || performance.now() >= deadline - cleanupMs) throw unavailable();
        committing = true;
        const committed = await client.query('COMMIT');
        if (committed.command !== 'COMMIT') throw unavailable();
        settle(undefined, false, value);
      } catch (error) {
        if (terminal) return;
        const state = error instanceof HttpError ? undefined : code(error);
        if (!opened || committing || (state && !/^[0-9A-Z]{5}$/.test(state))) {
          settle(unavailable(), true);
          return;
        }
        try {
          const rolledBack = await client.query('ROLLBACK');
          if (rolledBack.command !== 'ROLLBACK') throw unavailable();
          if (terminal) return;
          retry = Boolean(state && retryable.has(state));
          settle(
            retry || (state && sqlTimeout.has(state)) ? unavailable() : (error ?? unavailable()),
            false,
          );
        } catch {
          settle(unavailable(), true);
        }
      }
    })().catch(abort);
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
  return {
    async run<T>(
      sessionId: string,
      signal: AbortSignal,
      operation: (sql: ReportContext) => Promise<T>,
    ) {
      if (active.has(sessionId) || active.size >= 4)
        throw new HttpError(
          429,
          'REPORT_BUSY',
          'Hay demasiadas consultas de reportes en curso.',
          1,
        );
      active.add(sessionId);
      const deadline = performance.now() + requestMs;
      let attempt = runAttempt(pool, signal, deadline, operation);
      try {
        try {
          return await attempt.result;
        } catch (error) {
          if (!attempt.retry || signal.aborted || performance.now() + cleanupMs >= deadline)
            throw error;
          attempt = runAttempt(pool, signal, deadline, operation);
          return await attempt.result;
        }
      } finally {
        void attempt.cleanup.then(() => {
          active.delete(sessionId);
        });
      }
    },
  };
}
