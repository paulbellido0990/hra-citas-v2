import { runtimeOptions } from './spec009-runtime.js';
export { setup } from './spec009-runtime.js';
/* global __ENV, __VU, __ITER, console */
import http from 'k6/http';
import { sleep } from 'k6';
import {
  buildEmitEvent,
  buildFinEvent,
  classifyHttpAttempt,
  deterministicUuidV4,
} from './spec009-ledger.js';

export const PROFILE_H_CONTRACT = Object.freeze({
  profile: 'H',
  requiresReadyPreflight: true,
  mutualExclusionRequired: true,
  minFaultDurationSeconds: 300,
  continuityVus: 100,
  overloadVus: 2000,
  ownedRedisOnly: true,
  probes: ['t0', 't1', 'tD', 'tG', 'tS', 'tR'],
  boundsMs: { degradedDetection: 1000, fallback: 2000, recovery: 30000, readiness: 5000 },
});

export const options = runtimeOptions({
  scenarios: {
    continuity_100vu: {
      executor: 'constant-vus',
      vus: 100,
      duration: '360s',
      exec: 'default',
    },
    overload_2000vu: {
      executor: 'constant-vus',
      vus: 2000,
      duration: '360s',
      startTime: '420s',
      exec: 'default',
    },
    independent_probes: {
      executor: 'constant-arrival-rate',
      rate: 2,
      timeUnit: '1s',
      duration: '780s',
      preAllocatedVUs: 2,
      maxVUs: 4,
      exec: 'runProbes',
    },
  },
});

export default function (data) {
  const vu = __VU || 1;
  const iter = __ITER || 0;
  const ordinal = iter + 1;
  const urls = data?.apiBaseUrls ?? [__ENV.API_URL ?? 'http://127.0.0.1:49152'];
  const instanceIds = data?.instanceIds ?? ['00000000-0000-4000-8000-000000000001'];
  const targetIdx = (iter + vu) % urls.length;
  const targetUrl = urls[targetIdx];
  const instanceId = instanceIds[targetIdx % instanceIds.length];
  const actor = data?.actors?.[Math.max(0, vu - 1)] ?? {
    actorOpaque: `h-vu-${vu}`,
    cookie: data?.cookie ?? '',
  };
  const correlationId = deterministicUuidV4(202650, vu, ordinal);
  const emittedMs = Date.now();
  const emit = buildEmitEvent({
    runId: data?.runId ?? '00000000-0000-4000-8000-000000000000',
    actorOpaque: actor.actorOpaque,
    ordinal,
    operationId: 'listActiveSpecialties',
    category: 'F',
    instanceId,
    emittedMs,
    correlationId,
  });
  const res = http.get(`${targetUrl}/api/v1/catalogs/specialties?limit=20`, {
    headers: { cookie: actor.cookie, 'x-correlation-id': correlationId },
    tags: { operationId: 'listActiveSpecialties', category: 'F' },
  });
  const finishedMs = Date.now();
  // Never count 503 overload rejections as SUCCESS: classifyHttpAttempt maps 503 -> SATURATION / S
  const classified = classifyHttpAttempt(res, [200]);
  const fin = buildFinEvent({
    runId: emit.attemptId.runId,
    actorOpaque: emit.attemptId.actorOpaque,
    ordinal,
    emittedMs,
    finishedMs,
    ...classified,
  });
  sleep(1);
  return { emit, fin };
}

/** Independent probes for health (must remain 200 independent of Redis) and readiness (<=5s). */
export function runProbes(data) {
  const urls = data?.apiBaseUrls ?? [__ENV.API_URL ?? 'http://127.0.0.1:49152'];
  const targetUrl = urls[(__ITER || 0) % urls.length];
  const t0 = Date.now();
  const health = http.get(`${targetUrl}/health`, { tags: { probe: 'health' } });
  const t1 = Date.now();
  const ready = http.get(`${targetUrl}/ready`, { tags: { probe: 'ready' } });
  const t2 = Date.now();
  const probe = {
    observedAtUtc: new Date(t0).toISOString(),
    targetUrl,
    healthStatus: health.status,
    healthMs: Math.max(0, t1 - t0),
    readyStatus: ready.status,
    readyMs: Math.max(0, t2 - t1),
  };
  if (globalThis.spec009LedgerSink) console.log(JSON.stringify({ type: 'PROBE', ...probe }));
  return probe;
}
