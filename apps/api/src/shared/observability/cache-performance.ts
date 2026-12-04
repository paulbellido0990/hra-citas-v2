import { randomUUID } from 'node:crypto';
import type { CacheFamily } from '../cache/cache-generations.js';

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

export interface CachePerformanceOptions {
  instance?: string;
  clock?: () => number;
  counterMax?: number;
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

  return {
    budgetBytes,
    recordCache,
    recordRedisLatency,
    recordOperation,
    snapshot,
  };
}
