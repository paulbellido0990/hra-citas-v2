import { randomUUID } from 'node:crypto';
import type { RequestHandler, Response } from 'express';
import type { CacheFamily } from '../cache/cache-generations.js';
import { httpErrorCodeForResponse } from '../http/errors.js';
import type { Operation, createOperationRegistry } from './operation-registry.js';

export interface CachePerformanceRecorder {
  recordCache(family: CacheFamily, field: CacheMetricField): void;
  recordRedisLatency(family: CacheFamily, durationMs: number): void;
}

export type CacheServiceState = 'NORMAL' | 'DEGRADED' | 'RECOVERING' | 'CLOSED';
export type CacheMetricField =
  | 'eligible'
  | 'validHit'
  | 'miss'
  | 'expired'
  | 'invalidation'
  | 'fallback'
  | 'redisError'
  | 'corrupt'
  | 'publishDropped';
export type PerformanceOutcomeField =
  | 'success'
  | 'conflict'
  | 'securityDenied'
  | 'abuse'
  | 'overloadRejected'
  | 'technicalFailure'
  | 'uncertain'
  | 'interrupted';

export interface CacheFamilyCounters {
  family: CacheFamily;
  eligible: number;
  validHit: number;
  miss: number;
  expired: number;
  invalidation: number;
  fallback: number;
  redisError: number;
  corrupt: number;
  publishDropped: number;
  redisLatency: {
    count: number;
    totalMs: number;
    maxMs: number;
  };
}

export interface PerformanceOperationCounters {
  operation: string;
  completed: number;
  success: number;
  conflict: number;
  securityDenied: number;
  abuse: number;
  overloadRejected: number;
  technicalFailure: number;
  uncertain: number;
  interrupted: number;
}

export interface PerformanceResourceSnapshot {
  poolTotal: number;
  poolIdle: number;
  poolWaiting: number;
  dedicated: number;
  redisClients: number;
  inFlight: number;
  admissionWaiting: number;
  refreshInFlight: number;
  refreshQueued: number;
}

export interface CachePerformanceSnapshot {
  schemaVersion: 1;
  instance: string;
  windowStart: string;
  windowEnd: string;
  cut: string;
  state: CacheServiceState;
  counterSaturated: boolean;
  cache: [CacheFamilyCounters, CacheFamilyCounters, CacheFamilyCounters];
  operations: PerformanceOperationCounters[];
  resources: PerformanceResourceSnapshot;
}

const WINDOW_MS = 5 * 60_000;
const MAX_OPERATIONS = 32;
const MAX_SAFE = Number.MAX_SAFE_INTEGER;
const STATIC_OP_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const FAMILIES: readonly [CacheFamily, CacheFamily, CacheFamily] = [
  'specialties',
  'rooms',
  'offer',
];

function emptyFamily(family: CacheFamily): CacheFamilyCounters {
  return {
    family,
    eligible: 0,
    validHit: 0,
    miss: 0,
    expired: 0,
    invalidation: 0,
    fallback: 0,
    redisError: 0,
    corrupt: 0,
    publishDropped: 0,
    redisLatency: { count: 0, totalMs: 0, maxMs: 0 },
  };
}

function emptyOperation(operation: string): PerformanceOperationCounters {
  return {
    operation,
    completed: 0,
    success: 0,
    conflict: 0,
    securityDenied: 0,
    abuse: 0,
    overloadRejected: 0,
    technicalFailure: 0,
    uncertain: 0,
    interrupted: 0,
  };
}

function clampNonNegInt(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(MAX_SAFE, Math.floor(value));
}

export function mapRegistryOperationToPerformanceId(op: Operation): string {
  const name = op.operation;
  if (name === 'HEALTH') return 'HEALTH';
  if (name === 'READY') return 'READY';
  if (name === 'UNMATCHED' || name === 'PRE_ROUTING') return 'UNMATCHED_OR_PRE_ROUTING';
  if (name === 'API.V1.AUTH.CSRF-TOKEN') return 'AUTH_CSRF';
  if (name === 'API.V1.AUTH.LOGIN') return 'AUTH_LOGIN';
  if (name === 'API.V1.AUTH.LOGOUT') return 'AUTH_LOGOUT';
  if (name === 'API.V1.AUTH.ME') return 'AUTH_ME';
  if (name.startsWith('API.V1.AUTH.MFA')) return 'AUTH_MFA';
  if (name === 'API.V1.CATALOGS.SPECIALTIES') return 'CATALOG_SPECIALTIES';
  if (name === 'API.V1.CATALOGS.CONSULTATION-ROOMS') return 'CATALOG_ROOMS';
  if (name === 'API.V1.ESTABLISHMENT') return 'CATALOG_ESTABLISHMENT';
  if (name === 'API.V1.SCHEDULING.AVAILABILITY') return 'SCHEDULING_AVAILABILITY';
  if (name.startsWith('API.V1.ADMIN.SCHEDULING')) return 'ADMIN_SCHEDULING';
  if (name === 'API.V1.PATIENT-PORTAL.SUMMARY') return 'PATIENT_PORTAL_SUMMARY';
  if (name.startsWith('API.V1.PATIENT-PORTAL')) return 'PATIENT_PORTAL_OTHER';
  if (name === 'API.V1.APPOINTMENTS') {
    return op.method === 'POST' ? 'APPOINTMENTS_CONFIRM' : 'APPOINTMENTS_LIST';
  }
  if (name.endsWith('.CANCEL') && name.startsWith('API.V1.APPOINTMENTS.')) {
    return 'APPOINTMENTS_CANCEL';
  }
  if (name.endsWith('.RESCHEDULE') && name.startsWith('API.V1.APPOINTMENTS.')) {
    return 'APPOINTMENTS_RESCHEDULE';
  }
  if (name.startsWith('API.V1.APPOINTMENTS')) return 'APPOINTMENTS_OTHER';
  if (name.startsWith('API.V1.ADMIN.APPOINTMENTS')) return 'ADMIN_APPOINTMENTS';
  if (name.startsWith('API.V1.REFERRALS')) return 'REFERRALS_PATIENT';
  if (name.startsWith('API.V1.ADMIN.REFERRALS')) return 'REFERRALS_ADMIN';
  if (name === 'API.V1.ADMIN.REPORTS.APPOINTMENTS') return 'REPORTS_APPOINTMENTS';
  if (name === 'API.V1.ADMIN.REPORTS.REFERRALS') return 'REPORTS_REFERRALS';
  if (name.startsWith('API.V1.ADMIN.REPORTS.') && name.endsWith('.EXPORT')) {
    return 'REPORTS_EXPORT';
  }
  if (name.startsWith('API.V1.ADMIN.REPORTS')) return 'REPORTS_ADMIN';
  if (name === 'API.V1.ADMIN.OBSERVABILITY.METRICS') return 'OBSERVABILITY_METRICS';
  if (name.startsWith('API.V1.ADMIN.AUDIT-LOGS')) return 'ADMIN_AUDIT';
  if (name.startsWith('API.V1.ADMIN.NOTIFICATIONS')) return 'ADMIN_NOTIFICATIONS';
  if (name.startsWith('API.V1.ADMIN.')) return 'ADMIN_OTHER';
  return 'OTHER_OPERATION';
}

export function classifyHttpPerformanceOutcome(
  res: Response,
  finished: boolean,
  overloadMarked: boolean,
): PerformanceOutcomeField {
  if (!finished) return 'interrupted';
  const status = res.statusCode;
  const code = httpErrorCodeForResponse(res);
  if (
    overloadMarked ||
    code === 'REPORT_BUSY' ||
    (status === 503 && (code === 'SERVICE_UNAVAILABLE' || code === 'REPORT_UNAVAILABLE'))
  ) {
    return 'overloadRejected';
  }
  if (status === 429) return 'abuse';
  if (status === 401 || status === 403) return 'securityDenied';
  if (status >= 500) return 'technicalFailure';
  if (status >= 400) return 'conflict';
  return 'success';
}

export interface CachePerformanceOptions {
  instance?: string;
  clock?: () => number;
  counterMax?: number;
  registry?: ReturnType<typeof createOperationRegistry>;
  readState?: () => CacheServiceState;
  readResources?: () => Partial<PerformanceResourceSnapshot>;
}

/** Bounded <= 32-operation, 3-family auxiliary performance supplement conforming
 * strictly to specs/009-cache-and-scaling/contracts/performance.schema.json. */
export function createCachePerformanceTracker(options: CachePerformanceOptions = {}) {
  const instance = options.instance ?? randomUUID();
  const clock = options.clock ?? Date.now;
  const counterMax = Math.min(MAX_SAFE, Math.max(1, options.counterMax ?? MAX_SAFE));
  let windowStart = Math.floor(clock() / WINDOW_MS) * WINDOW_MS;
  let counterSaturated = false;

  const cacheMap = new Map<CacheFamily, CacheFamilyCounters>(
    FAMILIES.map((family) => [family, emptyFamily(family)]),
  );
  const ops = new Map<string, PerformanceOperationCounters>();
  const overloadMarkedResponses = new WeakSet<Response>();

  function markOverloadRejected(res: Response) {
    overloadMarkedResponses.add(res);
  }

  // Fixed bounded in-memory budget: 3 families + <=32 operations (~16 KiB, << 4 MiB limit).
  const budgetBytes = 64 * 1024;

  function rotate(at: number) {
    const next = Math.floor(at / WINDOW_MS) * WINDOW_MS;
    if (next === windowStart) return;
    windowStart = next;
    counterSaturated = false;
    for (const family of FAMILIES) cacheMap.set(family, emptyFamily(family));
    for (const key of ops.keys()) ops.set(key, emptyOperation(key));
  }

  function recordCache(family: CacheFamily, field: CacheMetricField) {
    rotate(clock());
    const entry = cacheMap.get(family);
    if (!entry) return;
    if (entry[field] >= counterMax) {
      counterSaturated = true;
      return;
    }
    entry[field]++;
  }

  function recordRedisLatency(family: CacheFamily, durationMs: number) {
    rotate(clock());
    const entry = cacheMap.get(family);
    if (!entry) return;
    const safe = Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 0;
    if (entry.redisLatency.count >= counterMax) {
      counterSaturated = true;
      return;
    }
    entry.redisLatency.count++;
    entry.redisLatency.totalMs = Math.min(
      MAX_SAFE,
      Number((entry.redisLatency.totalMs + safe).toFixed(3)),
    );
    if (safe > entry.redisLatency.maxMs) {
      entry.redisLatency.maxMs = Math.min(MAX_SAFE, Number(safe.toFixed(3)));
    }
  }

  function recordOperation(operation: string, outcome: PerformanceOutcomeField) {
    rotate(clock());
    if (!STATIC_OP_RE.test(operation)) return;
    let entry = ops.get(operation);
    if (!entry) {
      if (ops.size >= MAX_OPERATIONS) return;
      entry = emptyOperation(operation);
      ops.set(operation, entry);
    }
    if (entry.completed >= counterMax) {
      counterSaturated = true;
      return;
    }
    entry.completed++;
    entry[outcome]++;
  }

  function snapshot(): CachePerformanceSnapshot {
    const cut = clock();
    rotate(cut);
    const raw = options.readResources?.() ?? {};
    const state = options.readState?.() ?? 'CLOSED';
    const cacheTuple: [CacheFamilyCounters, CacheFamilyCounters, CacheFamilyCounters] = [
      structuredClone(cacheMap.get('specialties')!),
      structuredClone(cacheMap.get('rooms')!),
      structuredClone(cacheMap.get('offer')!),
    ];
    return {
      schemaVersion: 1,
      instance,
      windowStart: new Date(windowStart).toISOString(),
      windowEnd: new Date(windowStart + WINDOW_MS).toISOString(),
      cut: new Date(cut).toISOString(),
      state,
      counterSaturated,
      cache: cacheTuple,
      operations: Array.from(ops.values(), (row) => ({ ...row })),
      resources: {
        poolTotal: clampNonNegInt(raw.poolTotal ?? 0),
        poolIdle: clampNonNegInt(raw.poolIdle ?? 0),
        poolWaiting: clampNonNegInt(raw.poolWaiting ?? 0),
        dedicated: clampNonNegInt(raw.dedicated ?? 0),
        redisClients: clampNonNegInt(raw.redisClients ?? 0),
        inFlight: clampNonNegInt(raw.inFlight ?? 0),
        admissionWaiting: clampNonNegInt(raw.admissionWaiting ?? 0),
        refreshInFlight: clampNonNegInt(raw.refreshInFlight ?? 0),
        refreshQueued: clampNonNegInt(raw.refreshQueued ?? 0),
      },
    };
  }

  const middleware: RequestHandler = (req, res, next) => {
    const registry = options.registry;
    if (!registry) {
      next();
      return;
    }
    function complete() {
      res.removeListener('close', cancel);
      const opId = mapRegistryOperationToPerformanceId(registry!.resolve(req, res));
      const outcome = classifyHttpPerformanceOutcome(res, true, overloadMarkedResponses.has(res));
      recordOperation(opId, outcome);
    }
    function cancel() {
      res.removeListener('finish', complete);
      const opId = mapRegistryOperationToPerformanceId(registry!.resolve(req, res));
      recordOperation(opId, 'interrupted');
    }
    res.once('finish', complete);
    res.once('close', cancel);
    next();
  };

  return {
    budgetBytes,
    middleware,
    markOverloadRejected,
    recordCache,
    recordRedisLatency,
    recordOperation,
    snapshot,
  };
}
