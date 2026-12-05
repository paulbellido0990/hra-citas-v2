import { runtimeOptions } from './spec009-runtime.js';
export { setup } from './spec009-runtime.js';
/* global __ENV, __VU, __ITER */
import http from 'k6/http';
import { sleep } from 'k6';
import {
  buildEmitEvent,
  buildFinEvent,
  classifyHttpAttempt,
  deterministicUuidV4,
} from './spec009-ledger.js';

export const PROFILE_G_CONTRACT = Object.freeze({
  profile: 'G',
  requiresReadyPreflight: true,
  mutualExclusionRequired: true,
  phases: ['off', 'cold', 'warm'],
  phaseDurationSeconds: 300,
  vus: 100,
  mixPct: { specialties: 50, rooms: 10, offer: 40 },
  fixedSet: { specialtyPages: 2, roomPages: 1, offerQueries: 5 },
  mutationIntervalSeconds: 60,
  keepExpirationsInDenominator: true,
  minWarmHitRatioPct: 90,
  netSqlAccountingEnabled: true,
});

export const options = runtimeOptions({
  scenarios: {
    cache_efficiency: {
      executor: 'constant-vus',
      vus: 100,
      duration: '300s',
    },
    periodic_mutation: {
      executor: 'constant-arrival-rate',
      rate: 1,
      timeUnit: '60s',
      duration: '300s',
      preAllocatedVUs: 1,
      maxVUs: 2,
      exec: 'runScheduledMutation',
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

  const specialtyPages = data?.specialtyPages ?? [
    '/api/v1/catalogs/specialties?limit=20',
    '/api/v1/catalogs/specialties?limit=10',
  ];
  const roomPages = data?.roomPages ?? ['/api/v1/catalogs/consultation-rooms?limit=20'];
  const offerPaths = data?.offerPaths ?? [
    '/api/v1/scheduling/availability?limit=20',
    '/api/v1/scheduling/availability?limit=15',
    '/api/v1/scheduling/availability?limit=10',
    '/api/v1/scheduling/availability?limit=5',
    '/api/v1/scheduling/availability?limit=25',
  ];

  const bucket = iter % 10;
  let path;
  let op;
  if (bucket < 5) {
    path = specialtyPages[iter % specialtyPages.length];
    op = 'listActiveSpecialties';
  } else if (bucket === 5) {
    path = roomPages[iter % roomPages.length];
    op = 'listActiveConsultationRooms';
  } else {
    path = offerPaths[iter % offerPaths.length];
    op = 'listAvailability';
  }

  const actor = data?.actors?.[Math.max(0, vu - 1)] ?? {
    actorOpaque: `g-vu-${vu}`,
    cookie: data?.cookie ?? '',
  };
  const correlationId = deterministicUuidV4(202640, vu, ordinal);
  const emittedMs = Date.now();
  const emit = buildEmitEvent({
    runId: data?.runId ?? '00000000-0000-4000-8000-000000000000',
    actorOpaque: actor.actorOpaque,
    ordinal,
    operationId: op,
    category: 'F',
    instanceId,
    emittedMs,
    correlationId,
  });
  const res = http.get(`${targetUrl}${path}`, {
    headers: { cookie: actor.cookie, 'x-correlation-id': correlationId },
    tags: { operationId: op, category: 'F' },
  });
  const finishedMs = Date.now();
  const classified = classifyHttpAttempt(res, [200]);
  const fin = buildFinEvent({
    runId: emit.attemptId.runId,
    actorOpaque: emit.attemptId.actorOpaque,
    ordinal,
    emittedMs,
    finishedMs,
    ...classified,
  });
  sleep(1 + ((vu + iter) % 3));
  return { emit, fin };
}

/** Valid periodic catalog mutation every 60s to exercise real trigger invalidation in G. */
export function runScheduledMutation(data) {
  const iter = __ITER || 0;
  const ordinal = iter + 1;
  const urls = data?.apiBaseUrls ?? [__ENV.API_URL ?? 'http://127.0.0.1:49152'];
  const instanceIds = data?.instanceIds ?? ['00000000-0000-4000-8000-000000000001'];
  const targetIdx = iter % urls.length;
  const targetUrl = urls[targetIdx];
  const instanceId = instanceIds[targetIdx % instanceIds.length];
  const specialtyId = data?.mutationSpecialtyId ?? '';
  const correlationId = deterministicUuidV4(202641, 1, ordinal);
  const idempotencyKey = deterministicUuidV4(202642, 1, ordinal);
  const emittedMs = Date.now();
  const emit = buildEmitEvent({
    runId: data?.runId ?? '00000000-0000-4000-8000-000000000000',
    actorOpaque: 'g-mutator',
    ordinal,
    operationId: 'updateSpecialty',
    category: 'M',
    instanceId,
    emittedMs,
    legitimacy: specialtyId
      ? { legitimate: true, source: 'LEGITIMATE' }
      : { legitimate: false, source: 'FIXTURE_DEFECT' },
    correlationId,
    idempotencyDigest: idempotencyKey,
  });
  const res = http.patch(
    `${targetUrl}/api/v1/admin/specialties/${specialtyId}`,
    JSON.stringify({
      description: `Actualizacion valida ciclo G ${ordinal}`,
    }),
    {
      headers: {
        'content-type': 'application/json',
        cookie: data?.adminCookie ?? '',
        'x-csrf-token': data?.adminCsrfToken ?? '',
        'idempotency-key': idempotencyKey,
        'x-correlation-id': correlationId,
        origin: data?.origin ?? targetUrl,
      },
      tags: { operationId: 'updateSpecialty', category: 'M' },
    },
  );
  const finishedMs = Date.now();
  const classified = classifyHttpAttempt(res, [200]);
  const fin = buildFinEvent({
    runId: emit.attemptId.runId,
    actorOpaque: emit.attemptId.actorOpaque,
    ordinal,
    emittedMs,
    finishedMs,
    ...classified,
    receiptRef: idempotencyKey,
  });
  return { emit, fin };
}
