/* global __ENV, __VU, __ITER */
import http from 'k6/http';
import { sleep } from 'k6';
import { buildEmitEvent, buildFinEvent, buildMacrocycle21_6_3 } from './spec009-ledger.js';

export const PROFILE_C_CONTRACT = Object.freeze({
  profile: 'C',
  requiresReadyPreflight: true,
  mutualExclusionRequired: true,
  macrocycle: { F: 21, P: 6, M: 3 },
  progressionVus: [100, 500, 1000, 1500, 2000],
  warmupSeconds: 120,
  minEffectiveSeconds: 1800,
  rampDownSeconds: 60,
  pauseRangeSeconds: [1, 3],
  repetitions: 3,
  alternateApiByOrdinal: true,
  useHttpReqFailedForTS: false,
  mutableSharedArrayCounters: false,
  zeroDroppedIterationsRequired: true,
});

export const options = {
  scenarios: {
    capacity_c: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '120s', target: 100 }, // warmup outside measurement window
        { duration: '30s', target: 100 },
        { duration: '120s', target: 100 },
        { duration: '30s', target: 500 },
        { duration: '120s', target: 500 },
        { duration: '30s', target: 1000 },
        { duration: '120s', target: 1000 },
        { duration: '30s', target: 1500 },
        { duration: '120s', target: 1500 },
        { duration: '30s', target: 2000 },
        { duration: '1800s', target: 2000 }, // >= 30 min effective window
        { duration: '60s', target: 0 },
      ],
      gracefulRampDown: '15s',
      gracefulStop: '15s',
    },
  },
};

const MACROCYCLE = buildMacrocycle21_6_3();

export function deterministicPauseSeconds(seed, vu, iter) {
  const hash = (((seed * 2654435761) ^ (vu * 2246822519) ^ (iter * 3266489917)) >>> 0) % 2001;
  return 1 + hash / 1000;
}

export default function (data) {
  const step = MACROCYCLE[__ITER % MACROCYCLE.length];
  const urls = data?.apiBaseUrls ?? [__ENV.API_URL ?? 'http://127.0.0.1:49152'];
  const instanceIds = data?.instanceIds ?? ['00000000-0000-4000-8000-000000000001'];
  const ordinal = __ITER + 1;
  const targetIdx = ordinal % urls.length;
  const baseUrl = urls[targetIdx];
  const instanceId = instanceIds[targetIdx % instanceIds.length];
  const actorOpaque = `actor-${__VU}`;
  const emittedMs = Date.now();
  const emit = buildEmitEvent({
    runId: data?.runId ?? '00000000-0000-4000-8000-000000000000',
    actorOpaque,
    ordinal,
    operationId: step.operationId,
    category: step.category,
    instanceId,
    emittedMs,
  });

  let path = '/api/v1/catalogs/specialties?limit=20';
  if (step.operationId === 'listActiveConsultationRooms') {
    path = '/api/v1/catalogs/consultation-rooms?limit=20';
  } else if (step.operationId === 'listAvailability') {
    path = data?.offerPath ?? '/api/v1/scheduling/availability?limit=20';
  } else if (step.operationId === 'getPatientPortalSummary') {
    path = '/api/v1/patient-portal/summary';
  } else if (step.operationId === 'listOwnAppointments') {
    path = '/api/v1/appointments';
  }

  const res = http.get(`${baseUrl}${path}`, {
    headers: { cookie: data?.cookie ?? '' },
    tags: { operationId: step.operationId, category: step.category },
  });
  const finishedMs = Date.now();
  const complete = Boolean(res.body) && res.status !== 0;
  const fin = buildFinEvent({
    runId: emit.attemptId.runId,
    actorOpaque,
    ordinal,
    emittedMs,
    finishedMs,
    operationalOutcome:
      res.status === 200 && complete
        ? 'SUCCESS'
        : res.status === 503
          ? 'SATURATION'
          : 'TECHNICAL_FAILURE',
    httpOutcome: { status: res.status || null, complete },
    acceptanceClass: res.status === 200 && complete ? 'SUCCESS' : res.status === 503 ? 'S' : 'T',
  });

  sleep(deterministicPauseSeconds(Number(data?.pauseSeed ?? 2026009), __VU, __ITER));
  return { emit, fin };
}
