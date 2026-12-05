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

export const options = runtimeOptions({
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
});

function pickActor(data) {
  const idx = Math.max(0, (__VU || 1) - 1);
  return (
    data?.actors?.[idx] ?? {
      actorOpaque: `vu-${__VU || 1}`,
      cookie: data?.cookie ?? '',
      csrfToken: data?.csrfToken ?? '',
      slotIds: data?.disjointSlots ?? (data?.targetSlotId ? [data.targetSlotId] : []),
    }
  );
}

export function runCatalogs(data) {
  const urls = data?.apiBaseUrls ?? [__ENV.API_URL ?? 'http://127.0.0.1:49152'];
  const instanceIds = data?.instanceIds ?? ['00000000-0000-4000-8000-000000000001'];
  const ordinal = (__ITER || 0) + 1;
  const targetIdx = ordinal % urls.length;
  const baseUrl = urls[targetIdx];
  const instanceId = instanceIds[targetIdx % instanceIds.length];
  const actor = pickActor(data);
  const routes = [
    { op: 'listActiveSpecialties', path: '/api/v1/catalogs/specialties?limit=20' },
    { op: 'listActiveConsultationRooms', path: '/api/v1/catalogs/consultation-rooms?limit=20' },
  ];
  const pick = routes[(__ITER || 0) % routes.length];
  const correlationId = deterministicUuidV4(202601, __VU || 1, ordinal);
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
  sleep(1.25);
  return { emit, fin };
}

export function runBooking(data) {
  const urls = data?.apiBaseUrls ?? [__ENV.API_URL ?? 'http://127.0.0.1:49152'];
  const instanceIds = data?.instanceIds ?? ['00000000-0000-4000-8000-000000000001'];
  const ordinal = (__ITER || 0) + 1;
  const targetIdx = ordinal % urls.length;
  const baseUrl = urls[targetIdx];
  const instanceId = instanceIds[targetIdx % instanceIds.length];
  const actor = pickActor(data);
  const slotId = actor.slotIds?.[__ITER || 0] ?? data?.targetSlotId ?? '';
  const hasSlot = Boolean(slotId);
  const correlationId = deterministicUuidV4(202602, __VU || 1, ordinal);
  const idempotencyKey =
    actor.idempotencyKey && (__ITER || 0) === 0
      ? actor.idempotencyKey
      : deterministicUuidV4(202603, __VU || 1, ordinal);
  const emittedMs = Date.now();
  const emit = buildEmitEvent({
    runId: data?.runId ?? '00000000-0000-4000-8000-000000000000',
    actorOpaque: actor.actorOpaque,
    ordinal,
    operationId: 'confirmOwnAppointment',
    category: 'M',
    instanceId,
    emittedMs,
    legitimacy: hasSlot
      ? { legitimate: true, source: 'LEGITIMATE' }
      : { legitimate: false, source: 'FIXTURE_DEFECT' },
    correlationId,
    idempotencyDigest: idempotencyKey,
  });
  const res = http.post(
    `${baseUrl}/api/v1/appointments`,
    JSON.stringify({ targetSlotId: slotId, modality: 'SIS', confirmed: true }),
    {
      headers: {
        'content-type': 'application/json',
        cookie: actor.cookie,
        'x-csrf-token': actor.csrfToken,
        'idempotency-key': idempotencyKey,
        'x-correlation-id': correlationId,
        origin: data?.origin ?? baseUrl,
      },
      tags: { operationId: 'confirmOwnAppointment', category: 'M' },
    },
  );
  const finishedMs = Date.now();
  const classified = classifyHttpAttempt(res, [201]);
  const fin = buildFinEvent({
    runId: emit.attemptId.runId,
    actorOpaque: emit.attemptId.actorOpaque,
    ordinal,
    emittedMs,
    finishedMs,
    ...classified,
    receiptRef: idempotencyKey,
  });
  sleep(1.25);
  return { emit, fin };
}

export default function (data) {
  return runCatalogs(data);
}
