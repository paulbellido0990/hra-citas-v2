/* global __ENV, __VU, __ITER */
import http from 'k6/http';
import { sleep } from 'k6';
import { buildEmitEvent, buildFinEvent } from './spec009-ledger.js';

export const PROFILE_A_CONTRACT = Object.freeze({
  profile: 'A',
  requiresReadyPreflight: true,
  mutualExclusionRequired: true,
  bookingWarmupSeconds: 30,
  gapSeconds: 5,
  bookingSteadySeconds: 180,
  bookingPauseSeconds: 1.25,
  catalogsVus: 10,
  catalogsSeconds: 180,
  thresholds: { catalogP95Ms: 800, bookingP95Ms: 1500, maxUnexpectedPct: 1 },
  comparableCacheModes: ['off', 'shared'],
});

export const options = {
  scenarios: {
    booking_warmup: {
      executor: 'constant-vus',
      vus: 1,
      duration: '30s',
      startTime: '0s',
      exec: 'runBooking',
    },
    booking_steady: {
      executor: 'constant-vus',
      vus: 10,
      duration: '180s',
      startTime: '35s',
      exec: 'runBooking',
    },
    catalogs_steady: {
      executor: 'constant-vus',
      vus: 10,
      duration: '180s',
      startTime: '220s',
      exec: 'runCatalogs',
    },
  },
};

export function runCatalogs(data) {
  const baseUrl = data?.apiBaseUrls?.[0] ?? __ENV.API_URL ?? 'http://127.0.0.1:49152';
  const emittedMs = Date.now();
  const res = http.get(`${baseUrl}/api/v1/catalogs/specialties?limit=20`, {
    headers: { cookie: data?.cookie ?? '' },
  });
  const finishedMs = Date.now();
  const emit = buildEmitEvent({
    runId: data?.runId ?? '00000000-0000-4000-8000-000000000000',
    actorOpaque: `vu-${__VU}`,
    ordinal: __ITER + 1,
    operationId: 'listActiveSpecialties',
    category: 'F',
    instanceId: data?.instanceIds?.[0] ?? '00000000-0000-4000-8000-000000000001',
    emittedMs,
  });
  const fin = buildFinEvent({
    runId: emit.attemptId.runId,
    actorOpaque: emit.attemptId.actorOpaque,
    ordinal: emit.attemptId.ordinal,
    emittedMs,
    finishedMs,
    operationalOutcome: res.status === 200 ? 'SUCCESS' : 'TECHNICAL_FAILURE',
    httpOutcome: { status: res.status, complete: res.status === 200 && Boolean(res.body) },
    acceptanceClass: res.status === 200 ? 'SUCCESS' : 'T',
  });
  sleep(1.25);
  return { emit, fin };
}

export function runBooking(data) {
  return runCatalogs(data);
}

export default function (data) {
  return runCatalogs(data);
}
