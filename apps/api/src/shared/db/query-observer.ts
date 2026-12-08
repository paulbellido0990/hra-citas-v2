import { AsyncLocalStorage } from 'node:async_hooks';

export const SQL_OPERATION_CATEGORIES = Object.freeze([
  'AUTH_INITIAL',
  'AUTH_FINAL',
  'CACHE_GATE',
  'CACHE_VECTOR',
  'CACHE_PAYLOAD',
  'CACHE_RECHECK',
  'TRIGGER_INVALIDATION',
  'GUARD_CONTROL_C',
  'GUARD_CONTROL_R',
  'GUARD_CONTROL_A',
  'GUARD_REPAIR',
  'HRA_LOCK',
  'RATE_LIMITER',
  'DOMAIN_READ',
  'DOMAIN_WRITE',
  'TX_CONTROL',
  'OTHER',
] as const);

export type SqlOperationCategory = (typeof SQL_OPERATION_CATEGORIES)[number];

const stageStorage = new AsyncLocalStorage<SqlOperationCategory>();

export function withSqlAccountingStage<T>(stage: SqlOperationCategory, fn: () => T): T {
  return stageStorage.run(stage, fn);
}

export function currentSqlAccountingStage(): SqlOperationCategory | undefined {
  return stageStorage.getStore();
}

const TRIGGER_COVERED_TABLES = [
  'specialties',
  'consultation_rooms',
  'hra_establishment',
  'physicians',
  'physician_specialties',
  'physician_availability',
  'scheduling_policy_revisions',
  'scheduling_shift_windows',
  'scheduling_calendar_overrides',
  'schedules',
  'schedule_revisions',
  'schedule_revision_slots',
  'availability_slots',
  'schedule_occupancies',
  'schedule_exceptions',
  'slot_suppressions',
  'appointment_occupancies',
];

const triggerTableRegex = new RegExp(
  `\\b(?:insert\\s+into|update|delete\\s+from)\\s+(?:"?public"?\\.)?"?(?:${TRIGGER_COVERED_TABLES.join('|')})"?\\b`,
  'i',
);

export interface ClassifiedSql {
  txBoundary?: 'begin' | 'commit' | 'rollback';
  category: SqlOperationCategory;
  isHraLock: boolean;
  isTriggerDml: boolean;
}

export function extractSqlText(queryArg: unknown): string {
  if (typeof queryArg === 'string') return queryArg;
  if (queryArg && typeof queryArg === 'object' && 'text' in queryArg) {
    const text = (queryArg as { text?: unknown }).text;
    if (typeof text === 'string') return text;
  }
  return '';
}

export function classifySqlStatement(rawSql: string, stage?: SqlOperationCategory): ClassifiedSql {
  const trimmed = rawSql.trim();
  const upper = trimmed.slice(0, 64).toUpperCase();
  if (/^BEGIN\b/.test(upper) || /^START\s+TRANSACTION\b/.test(upper)) {
    return { txBoundary: 'begin', category: 'TX_CONTROL', isHraLock: false, isTriggerDml: false };
  }
  if (/^COMMIT\b/.test(upper)) {
    return { txBoundary: 'commit', category: 'TX_CONTROL', isHraLock: false, isTriggerDml: false };
  }
  if (/^ROLLBACK\b/.test(upper) && !/^ROLLBACK\s+TO\b/.test(upper)) {
    return {
      txBoundary: 'rollback',
      category: 'TX_CONTROL',
      isHraLock: false,
      isTriggerDml: false,
    };
  }

  const isHraLock = /\bhra_establishment\b/i.test(trimmed) && /\bFOR\s+UPDATE\b/i.test(trimmed);
  const isTriggerDml = triggerTableRegex.test(trimmed);

  if (isHraLock) {
    return { category: 'HRA_LOCK', isHraLock: true, isTriggerDml };
  }
  if (stage) {
    return { category: stage, isHraLock: false, isTriggerDml };
  }
  if (isTriggerDml) {
    return { category: 'TRIGGER_INVALIDATION', isHraLock: false, isTriggerDml: true };
  }
  if (/\bcache_generations\b/i.test(trimmed)) {
    return { category: 'CACHE_VECTOR', isHraLock: false, isTriggerDml: false };
  }
  if (/\bclock_timestamp\s*\(/i.test(trimmed)) {
    return { category: 'CACHE_GATE', isHraLock: false, isTriggerDml: false };
  }
  if (/\breport_admission_guard(?:s)?\b/i.test(trimmed)) {
    return { category: 'GUARD_CONTROL_C', isHraLock: false, isTriggerDml: false };
  }
  if (/\brate_limits\b/i.test(trimmed)) {
    return { category: 'RATE_LIMITER', isHraLock: false, isTriggerDml: false };
  }
  if (/\b(sessions|accounts|account_roles|mfa_factors)\b/i.test(trimmed)) {
    return { category: 'AUTH_INITIAL', isHraLock: false, isTriggerDml: false };
  }
  if (/^(INSERT|UPDATE|DELETE)\b/i.test(upper)) {
    return { category: 'DOMAIN_WRITE', isHraLock: false, isTriggerDml: false };
  }
  if (/^(SELECT|WITH)\b/i.test(upper)) {
    return { category: 'DOMAIN_READ', isHraLock: false, isTriggerDml: false };
  }
  return { category: 'OTHER', isHraLock: false, isTriggerDml: false };
}

export interface SqlAccountingSnapshot {
  transactions: {
    begin: number;
    commit: number;
    rollback: number;
    total: number;
  };
  statements: {
    total: number;
    byCategory: Record<SqlOperationCategory, number>;
  };
  timings: {
    checkoutCount: number;
    checkoutTotalMs: number;
    checkoutMaxMs: number;
    sqlTotalMs: number;
    sqlMaxMs: number;
    hraLockCount: number;
    hraWaitTotalMs: number;
    hraWaitMaxMs: number;
    hraHoldTotalMs: number;
    hraHoldMaxMs: number;
  };
  events: {
    triggerInvalidations: number;
    guardRepairs: number;
    publishDiscarded: number;
    deadlocks: number;
    retries: number;
  };
}

function emptyCategoryCounts(): Record<SqlOperationCategory, number> {
  const counts = {} as Record<SqlOperationCategory, number>;
  for (const category of SQL_OPERATION_CATEGORIES) counts[category] = 0;
  return counts;
}

function pgErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const obj = error as Record<string, unknown>;
  if (typeof obj.code === 'string') return obj.code;
  const meta = obj.meta as Record<string, unknown> | undefined;
  if (typeof meta?.code === 'string') return meta.code;
  return undefined;
}

/** Bounded static-label SQL accounting observer (I3). Never retains raw SQL,
 * query literals, parameters, actor identifiers, or secrets. */
export class SqlQueryObserver {
  private txBegin = 0;
  private txCommit = 0;
  private txRollback = 0;
  private statementTotal = 0;
  private byCategory = emptyCategoryCounts();
  private checkoutCount = 0;
  private checkoutTotalMs = 0;
  private checkoutMaxMs = 0;
  private sqlTotalMs = 0;
  private sqlMaxMs = 0;
  private hraLockCount = 0;
  private hraWaitTotalMs = 0;
  private hraWaitMaxMs = 0;
  private hraHoldTotalMs = 0;
  private hraHoldMaxMs = 0;
  private triggerInvalidations = 0;
  private guardRepairs = 0;
  private publishDiscarded = 0;
  private deadlocks = 0;
  private retries = 0;
  private readonly hraAcquiredAt = new WeakMap<object, number>();

  observeCheckout(durationMs: number) {
    const safe = Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 0;
    this.checkoutCount++;
    this.checkoutTotalMs += safe;
    if (safe > this.checkoutMaxMs) this.checkoutMaxMs = safe;
  }

  observeQuery(
    client: object,
    queryArg: unknown,
    durationMs: number,
    error?: unknown,
    stageOverride?: SqlOperationCategory,
  ) {
    const safe = Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 0;
    const sql = extractSqlText(queryArg);
    const classified = classifySqlStatement(sql, stageOverride ?? currentSqlAccountingStage());

    this.sqlTotalMs += safe;
    if (safe > this.sqlMaxMs) this.sqlMaxMs = safe;

    if (classified.txBoundary === 'begin') {
      this.txBegin++;
    } else if (classified.txBoundary === 'commit') {
      this.txCommit++;
      this.closeHraHold(client);
    } else if (classified.txBoundary === 'rollback') {
      this.txRollback++;
      this.closeHraHold(client);
    } else {
      this.statementTotal++;
      this.byCategory[classified.category]++;
    }

    if (classified.isHraLock) {
      this.hraLockCount++;
      this.hraWaitTotalMs += safe;
      if (safe > this.hraWaitMaxMs) this.hraWaitMaxMs = safe;
      if (!error) this.hraAcquiredAt.set(client, performance.now());
    }

    if (classified.isTriggerDml && !error) {
      this.triggerInvalidations++;
    }

    const code = pgErrorCode(error);
    if (code === '40P01') this.deadlocks++;
    else if (code === '40001' || code === 'P2034') this.retries++;
  }

  private closeHraHold(client: object) {
    const acquired = this.hraAcquiredAt.get(client);
    if (acquired === undefined) return;
    this.hraAcquiredAt.delete(client);
    const held = Math.max(0, performance.now() - acquired);
    this.hraHoldTotalMs += held;
    if (held > this.hraHoldMaxMs) this.hraHoldMaxMs = held;
  }

  recordPublishDiscarded() {
    this.publishDiscarded++;
  }

  recordGuardRepair() {
    this.guardRepairs++;
  }

  recordRetry() {
    this.retries++;
  }

  recordDeadlock() {
    this.deadlocks++;
  }

  reset() {
    this.txBegin = 0;
    this.txCommit = 0;
    this.txRollback = 0;
    this.statementTotal = 0;
    this.byCategory = emptyCategoryCounts();
    this.checkoutCount = 0;
    this.checkoutTotalMs = 0;
    this.checkoutMaxMs = 0;
    this.sqlTotalMs = 0;
    this.sqlMaxMs = 0;
    this.hraLockCount = 0;
    this.hraWaitTotalMs = 0;
    this.hraWaitMaxMs = 0;
    this.hraHoldTotalMs = 0;
    this.hraHoldMaxMs = 0;
    this.triggerInvalidations = 0;
    this.guardRepairs = 0;
    this.publishDiscarded = 0;
    this.deadlocks = 0;
    this.retries = 0;
  }

  snapshot(): SqlAccountingSnapshot {
    return {
      transactions: {
        begin: this.txBegin,
        commit: this.txCommit,
        rollback: this.txRollback,
        total: this.txCommit + this.txRollback,
      },
      statements: {
        total: this.statementTotal,
        byCategory: { ...this.byCategory },
      },
      timings: {
        checkoutCount: this.checkoutCount,
        checkoutTotalMs: Number(this.checkoutTotalMs.toFixed(3)),
        checkoutMaxMs: Number(this.checkoutMaxMs.toFixed(3)),
        sqlTotalMs: Number(this.sqlTotalMs.toFixed(3)),
        sqlMaxMs: Number(this.sqlMaxMs.toFixed(3)),
        hraLockCount: this.hraLockCount,
        hraWaitTotalMs: Number(this.hraWaitTotalMs.toFixed(3)),
        hraWaitMaxMs: Number(this.hraWaitMaxMs.toFixed(3)),
        hraHoldTotalMs: Number(this.hraHoldTotalMs.toFixed(3)),
        hraHoldMaxMs: Number(this.hraHoldMaxMs.toFixed(3)),
      },
      events: {
        triggerInvalidations: this.triggerInvalidations,
        guardRepairs: this.guardRepairs,
        publishDiscarded: this.publishDiscarded,
        deadlocks: this.deadlocks,
        retries: this.retries,
      },
    };
  }
}
