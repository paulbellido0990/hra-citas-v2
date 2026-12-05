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

export const PROFILE_B_CONTRACT = Object.freeze({
  profile: 'B',
  requiresReadyPreflight: true,
  mutualExclusionRequired: true,
  durationSeconds: 300,
  perOperationPercentiles: true,
  maxP95Ms: 500,
  operations: ['listActiveSpecialties', 'listActiveConsultationRooms', 'listAvailability'],
});

export const options = runtimeOptions({
  scenarios: {
    navigation: {
      executor: 'constant-vus',
      vus: 20,
      duration: '300s',
    },
  },
});

export default function (data) {
  const urls = data?.apiBaseUrls ?? [__ENV.API_URL ?? 'http://127.0.0.1:49152'];
  const instanceIds = data?.instanceIds ?? ['00000000-0000-4000-8000-000000000001'];
  const ordinal = (__ITER || 0) + 1;
  const targetIdx = ordinal % urls.length;
  const baseUrl = urls[targetIdx];
  const instanceId = instanceIds[targetIdx % instanceIds.length];
  const paths = [
    { op: 'listActiveSpecialties', path: '/api/v1/catalogs/specialties?limit=20' },
    { op: 'listActiveConsultationRooms', path: '/api/v1/catalogs/consultation-rooms?limit=20' },
    { op: 'listAvailability', path: data?.offerPath ?? '/api/v1/scheduling/availability?limit=20' },
  ];
  const pick = paths[(__ITER || 0) % paths.length];
  const actor = data?.actors?.[Math.max(0, (__VU || 1) - 1)] ?? {
    actorOpaque: `vu-${__VU || 1}`,
    cookie: data?.cookie ?? '',
  };
  const correlationId = deterministicUuidV4(202610, __VU || 1, ordinal);
  const emittedMs = Date.now();
  const emit = buildEmitEvent({
    runId: data?.runId ?? '00000000-0000-4000-8000-000000000000',
    actorOpaque: actor.actorOpaque,
    ordinal,
    operationId: pick.op,
    category: 'F',
    instanceId,
    emittedMs,
    correlationId,
  });
  const res = http.get(`${baseUrl}${pick.path}`, {
    headers: { cookie: actor.cookie, 'x-correlation-id': correlationId },
    tags: { operationId: pick.op, category: 'F' },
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
  sleep(1);
  return { emit, fin };
}
