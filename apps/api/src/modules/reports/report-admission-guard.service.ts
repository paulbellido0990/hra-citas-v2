import { randomInt, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { HttpError } from '../../shared/http/errors.js';
import type { ResourceAdmission } from '../../shared/db/resource-admission.js';
import type { IndependentChannel } from '../../shared/db/independent-channel.js';
import type { SqlQueryObserver } from '../../shared/db/query-observer.js';
import {
  assertReportGuardBootstrap,
  claimReportGuard,
  releaseReportGuard,
  reportSessionDigest,
  type HeldReportGuard,
} from './report-admission-guard.repository.js';
import type { ReportSql } from './report-transaction.js';

type State =
  'ACQUIRE_PENDING' | 'HELD' | 'WORK' | 'CLEANUP_PENDING' | 'RELEASE_PENDING' | 'RECONCILED';
export interface GuardEntry {
  readonly token: string;
  readonly ownerRunId: string;
  readonly ownerInstanceId: string;
  establishmentId?: string;
  sessionDigest?: string;
  slot?: number;
  state: State;
  initiatorClean: boolean;
  workClean: boolean;
  releaseHttp: () => void;
}
const unavailable = () =>
  new HttpError(503, 'REPORT_UNAVAILABLE', 'No fue posible consultar el reporte.', 1);
const busy = () =>
  new HttpError(429, 'REPORT_BUSY', 'Hay demasiadas consultas de reportes en curso.', 1);

/** Durable ownership is never expired. A bounded tracker retains every original
 * token until initiating SQL, report work and its compare-and-swap reconcile. */
export class ReportAdmissionGuardService {
  private readonly entries = new Map<string, GuardEntry>();
  private repairing?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;
  private closing = false;
  private shutdown?: Promise<void>;
  constructor(
    private readonly pool: Pool,
    private readonly resources: ResourceAdmission,
    private readonly channel: IndependentChannel,
    private readonly observer?: SqlQueryObserver,
  ) {}
  snapshot() {
    return [...this.entries.values()].map((entry) => ({
      token: entry.token,
      ownerRunId: entry.ownerRunId,
      ownerInstanceId: entry.ownerInstanceId,
      establishmentId: entry.establishmentId,
      sessionDigest: entry.sessionDigest,
      slot: entry.slot,
      state: entry.state,
      initiatorClean: entry.initiatorClean,
      workClean: entry.workClean,
    }));
  }
  private forget(entry: GuardEntry) {
    entry.state = 'RECONCILED';
    this.entries.delete(entry.token);
    entry.releaseHttp();
  }
  private schedule() {
    if (this.closed || this.timer || this.entries.size === 0) return;
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        void this.repairNow().finally(() => this.schedule());
      },
      randomInt(250, 1001),
    );
    this.timer.unref();
  }
  private control<T>(
    kind: 'C' | 'R',
    entry: GuardEntry,
    deadline: number,
    operation: (sql: ReportSql) => Promise<T>,
  ) {
    const end = Math.min(deadline, performance.now() + 1000);
    return this.channel.run(
      kind,
      entry.token,
      async () => {
        let client: PoolClient | undefined;
        let discard = false;
        let phase: 'work' | 'commit' = 'work';
        try {
          client = await this.pool.connect();
          await client.query('BEGIN');
          const remaining = Math.floor(end - performance.now());
          if (remaining <= 0) throw unavailable();
          await client.query(
            `SELECT set_config('statement_timeout',$1,true),set_config('lock_timeout',$1,true)`,
            [`${remaining}ms`],
          );
          const value = await operation(client);
          phase = 'commit';
          const result = await client.query('COMMIT');
          if (result.command !== 'COMMIT') throw unavailable();
          return value;
        } catch (error) {
          if (client) {
            if (phase === 'commit') discard = true;
            else {
              try {
                const result = await client.query('ROLLBACK');
                discard = result.command !== 'ROLLBACK';
              } catch {
                discard = true;
              }
            }
          }
          throw error;
        } finally {
          if (client) {
            try {
              client.release(discard || undefined);
            } catch {
              /* Dispatcher retains actual cleanup after abort. */
            }
          }
        }
      },
      end,
    );
  }
  async acquire(
    sessionId: string,
    deadline: number,
    signal: AbortSignal,
  ): Promise<GuardEntry & HeldReportGuard> {
    if (this.closed || this.closing || signal.aborted || performance.now() >= deadline)
      throw unavailable();
    if (this.entries.size >= 4) throw busy();
    const entry: GuardEntry = {
      token: randomUUID(),
      ownerRunId: this.resources.options.runId,
      ownerInstanceId: this.resources.options.instanceId,
      state: 'ACQUIRE_PENDING',
      initiatorClean: false,
      workClean: true,
      releaseHttp: this.resources.retainHttpWork(),
    };
    this.entries.set(entry.token, entry);
    const acquisition = this.control('C', entry, deadline, async (sql) => {
      const hra = await sql.query<{ id: string }>(
        'SELECT id FROM hra_establishment WHERE singleton_key=1 AND is_synthetic',
      );
      const establishmentId = hra.rows[0]?.id;
      if (!establishmentId || hra.rows.length !== 1) throw unavailable();
      entry.establishmentId = establishmentId;
      entry.sessionDigest = reportSessionDigest(establishmentId, sessionId);
      await assertReportGuardBootstrap(sql, establishmentId);
      const held = await claimReportGuard(sql, {
        ...entry,
        establishmentId,
        sessionDigest: entry.sessionDigest,
      });
      if (!held) throw busy();
      entry.slot = held.slot;
    });
    const clean = this.channel.whenClean('C', entry.token);
    void clean.then(() => {
      entry.initiatorClean = true;
      this.schedule();
    });
    try {
      await acquisition;
      await clean;
      entry.initiatorClean = true;
      entry.state = 'HELD';
      if (this.closed || this.closing || signal.aborted || performance.now() >= deadline) {
        await this.finish(entry, Promise.resolve(), deadline);
        throw unavailable();
      }
      return entry as GuardEntry & HeldReportGuard;
    } catch (error) {
      this.schedule();
      if (error instanceof HttpError && error.code === 'REPORT_BUSY') throw error;
      throw unavailable();
    }
  }
  startWork(entry: GuardEntry) {
    if (this.closed || this.closing || entry.state !== 'HELD' || !this.entries.has(entry.token))
      throw unavailable();
    entry.state = 'WORK';
    entry.workClean = false;
  }
  async finish(entry: GuardEntry, cleanup: Promise<void>, deadline: number) {
    if (!this.entries.has(entry.token)) return;
    entry.state = 'CLEANUP_PENDING';
    const cleaned = cleanup.then(() => {
      entry.workClean = true;
      entry.state = 'RELEASE_PENDING';
      this.schedule();
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const end = Math.min(deadline, performance.now() + 1000);
    await Promise.race([
      cleaned.then(() => this.repairNow(end)),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, Math.max(0, end - performance.now()));
      }),
    ]).finally(() => clearTimeout(timer));
  }
  private async waitForControlClean(
    kind: 'C' | 'R',
    token: string,
    deadline: number,
  ): Promise<boolean> {
    if (this.closed || performance.now() >= deadline) return false;
    const clean = this.channel.whenClean(kind, token);
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      clean.then(() => {
        settled = true;
      }),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, Math.max(0, deadline - performance.now()));
      }),
    ]).finally(() => clearTimeout(timer));
    return settled && !this.closed && performance.now() < deadline;
  }
  repairNow(deadline = performance.now() + 1000): Promise<void> {
    if (this.closed || performance.now() >= deadline) return Promise.resolve();
    // Joining an older pass alone can miss an entry that became eligible
    // after that pass visited it. Cover it using only this caller's original
    // remaining budget; no deadline renewal or release of uncertain work.
    if (this.repairing) return this.repairing.then(() => this.repairNow(deadline));
    this.observer?.recordGuardRepair();
    void this.resources.reconcilePending().catch(() => {});
    this.repairing = (async () => {
      for (const entry of [...this.entries.values()]) {
        if (
          !entry.initiatorClean ||
          !entry.workClean ||
          (entry.state !== 'ACQUIRE_PENDING' && entry.state !== 'RELEASE_PENDING') ||
          performance.now() >= deadline
        )
          continue;
        // Wait within the original remaining budget for any prior timed-out or
        // failed release control operation on this token to finish cleanup so
        // channel.run starts a fresh CAS attempt instead of returning its stale
        // rejection. Unproved cleanup past deadline retains durable ownership.
        if (!(await this.waitForControlClean('R', entry.token, deadline))) {
          this.schedule();
          continue;
        }
        if (
          !this.entries.has(entry.token) ||
          !entry.initiatorClean ||
          !entry.workClean ||
          (entry.state !== 'ACQUIRE_PENDING' && entry.state !== 'RELEASE_PENDING')
        )
          continue;
        try {
          await this.control('R', entry, deadline, async (sql) => {
            const found = await sql.query<{
              establishmentId: string;
              slot: number;
              sessionDigest: string;
            }>(
              `SELECT establishment_id AS "establishmentId",slot,session_digest AS "sessionDigest" FROM report_admission_guard
               WHERE token=$1::uuid AND owner_run_id=$2::uuid AND owner_instance_id=$3::uuid`,
              [entry.token, entry.ownerRunId, entry.ownerInstanceId],
            );
            if (found.rows.length > 1) throw unavailable();
            const held = found.rows[0];
            if (held && !(await releaseReportGuard(sql, { ...entry, ...held }))) {
              const remaining = await sql.query(
                'SELECT 1 FROM report_admission_guard WHERE token=$1::uuid',
                [entry.token],
              );
              if (remaining.rows.length) throw unavailable();
            }
          });
          // Acknowledged control COMMIT and complete protocol cleanup establish
          // stable absence; an ACK loss never reaches this path.
          this.forget(entry);
        } catch {
          this.schedule();
        }
      }
    })().finally(() => {
      this.repairing = undefined;
    });
    return this.repairing;
  }
  close(): Promise<void> {
    return (this.shutdown ??= this.closeOwned());
  }
  private async closeOwned() {
    const deadline = performance.now() + 1000;
    this.closing = true;
    for (const entry of this.entries.values()) {
      if (entry.state === 'HELD') {
        entry.state = 'RELEASE_PENDING';
        entry.workClean = true;
      }
    }
    // An existing sweep can have skipped an earlier entry whose cleanup just
    // became confirmed. Join it, then cover eligible entries with only the
    // remainder of the original 1s shutdown budget, never a renewed deadline.
    const prior = this.repairing;
    if (prior) await prior;
    await this.repairNow(deadline);
    this.closed = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    await this.repairing;
  }
}
