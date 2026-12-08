import { runtimeOptions } from './spec009-runtime.js';
export { setup } from './spec009-runtime.js';
/* global __ENV, __VU, __ITER */
import http from 'k6/http';
import { sleep } from 'k6';
import {
  buildEmitEvent,
  buildFinEvent,
  buildMacrocycle21_6_3,
  classifyHttpAttempt,
  deterministicUuidV4,
} from './spec009-ledger.js';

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

export const options = runtimeOptions({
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
});

const MACROCYCLE = buildMacrocycle21_6_3();

// Strictly VU-local lifecycle state (never a SharedArray mutation).
const vuLifecycleState = new Map();

export function resetCapacityActorState() {
  vuLifecycleState.clear();
}

export function deterministicPauseSeconds(seed, vu, iter) {
  const hash = (((seed * 2654435761) ^ (vu * 2246822519) ^ (iter * 3266489917)) >>> 0) % 2001;
  return 1 + hash / 1000;
}

function getVuState(vuKey) {
  let state = vuLifecycleState.get(vuKey);
  if (!state) {
    state = { slotCursor: 0, appointmentId: null, version: 1 };
    vuLifecycleState.set(vuKey, state);
  }
  return state;
}

function tryParseJson(raw) {
  if (typeof raw !== 'string' || !raw.length) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export default function (data) {
  const vu = __VU || 1;
  const iter = __ITER || 0;
  const step = MACROCYCLE[iter % MACROCYCLE.length];
  const urls = data?.apiBaseUrls ?? [__ENV.API_URL ?? 'http://127.0.0.1:49152'];
  const instanceIds = data?.instanceIds ?? ['00000000-0000-4000-8000-000000000001'];
  const ordinal = iter + 1;
  const targetIdx = ordinal % urls.length;
  const baseUrl = urls[targetIdx];
  const instanceId = instanceIds[targetIdx % instanceIds.length];

  const actor = data?.actors?.[Math.max(0, vu - 1)] ?? {
    actorOpaque: `actor-${vu}`,
    cookie: data?.cookie ?? '',
    csrfToken: data?.csrfToken ?? '',
    slotIds: data?.disjointSlots ?? [],
  };
  const actorOpaque = actor.actorOpaque ?? `actor-${vu}`;
  const state = getVuState(actorOpaque);
  const correlationId = deterministicUuidV4(Number(data?.pauseSeed ?? 2026009), vu, ordinal);
  const idempotencyKey =
    step.category === 'M'
      ? deterministicUuidV4(Number(data?.pauseSeed ?? 2026009) + 99, vu, ordinal)
      : null;

  let legitimacy = { legitimate: true, source: 'LEGITIMATE' };
  let res;
  let emit;
  const recordEmit = () => {
    emit = buildEmitEvent({
      runId: data?.runId ?? '00000000-0000-4000-8000-000000000000',
      actorOpaque,
      ordinal,
      operationId: step.operationId,
      category: step.category,
      instanceId,
      emittedMs,
      legitimacy,
      correlationId,
      idempotencyDigest: idempotencyKey,
    });
  };
  let expectedStatuses = [200];
  let emittedMs = Date.now();

  if (step.operationId === 'confirmOwnAppointment') {
    const slotId = actor.slotIds?.[state.slotCursor] ?? '';
    state.slotCursor++;
    if (!slotId) legitimacy = { legitimate: false, source: 'FIXTURE_DEFECT' };
    expectedStatuses = [201];
    emittedMs = Date.now();
    recordEmit();
    res = http.post(
      `${baseUrl}/api/v1/appointments`,
      JSON.stringify({ targetSlotId: slotId, modality: 'SIS', confirmed: true }),
      {
        headers: {
          'content-type': 'application/json',
          cookie: actor.cookie,
          'x-csrf-token': actor.csrfToken ?? '',
          'idempotency-key': idempotencyKey,
          'x-correlation-id': correlationId,
          origin: data?.origin ?? baseUrl,
        },
        tags: { operationId: step.operationId, category: step.category },
      },
    );
    const parsed = tryParseJson(res.body);
    if (res.status === 201 && parsed?.appointmentId) {
      state.appointmentId = parsed.appointmentId;
      state.version = Number(parsed.version ?? 1);
    }
  } else if (step.operationId === 'rescheduleOwnAppointment') {
    const targetSlotId = actor.slotIds?.[state.slotCursor] ?? '';
    state.slotCursor++;
    const appointmentId = state.appointmentId ?? '';
    if (!appointmentId || !targetSlotId) {
      legitimacy = { legitimate: false, source: 'FIXTURE_DEFECT' };
    }
    expectedStatuses = [200];
    emittedMs = Date.now();
    recordEmit();
    res = http.post(
      `${baseUrl}/api/v1/appointments/${appointmentId}/reschedule`,
      JSON.stringify({
        expectedVersion: state.version,
        confirmed: true,
        targetSlotId,
        reasonCode: 'PATIENT_REQUEST',
      }),
      {
        headers: {
          'content-type': 'application/json',
          cookie: actor.cookie,
          'x-csrf-token': actor.csrfToken ?? '',
          'idempotency-key': idempotencyKey,
          'x-correlation-id': correlationId,
          origin: data?.origin ?? baseUrl,
        },
        tags: { operationId: step.operationId, category: step.category },
      },
    );
    const parsed = tryParseJson(res.body);
    if (res.status === 200 && parsed?.version) {
      state.version = Number(parsed.version);
    }
  } else if (step.operationId === 'cancelOwnAppointment') {
    const appointmentId = state.appointmentId ?? '';
    if (!appointmentId) {
      legitimacy = { legitimate: false, source: 'FIXTURE_DEFECT' };
    }
    expectedStatuses = [200];
    emittedMs = Date.now();
    recordEmit();
    res = http.post(
      `${baseUrl}/api/v1/appointments/${appointmentId}/cancel`,
      JSON.stringify({
        expectedVersion: state.version,
        confirmed: true,
      }),
      {
        headers: {
          'content-type': 'application/json',
          cookie: actor.cookie,
          'x-csrf-token': actor.csrfToken ?? '',
          'idempotency-key': idempotencyKey,
          'x-correlation-id': correlationId,
          origin: data?.origin ?? baseUrl,
        },
        tags: { operationId: step.operationId, category: step.category },
      },
    );
    if (res.status === 200) {
      state.appointmentId = null;
      state.version = 1;
    }
  } else {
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
    emittedMs = Date.now();
    recordEmit();
    res = http.get(`${baseUrl}${path}`, {
      headers: { cookie: actor.cookie, 'x-correlation-id': correlationId },
      tags: { operationId: step.operationId, category: step.category },
    });
  }

  const finishedMs = Date.now();

  const classified = classifyHttpAttempt(res, expectedStatuses);
  const fin = buildFinEvent({
    runId: emit.attemptId.runId,
    actorOpaque,
    ordinal,
    emittedMs,
    finishedMs,
    ...classified,
    receiptRef: idempotencyKey,
  });

  sleep(deterministicPauseSeconds(Number(data?.pauseSeed ?? 2026009), vu, iter));
  return { emit, fin };
}
