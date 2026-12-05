import { runtimeOptions } from './spec009-runtime.js';
export { setup } from './spec009-runtime.js';
/* global __ENV, __VU */
import http from 'k6/http';
import {
  buildEmitEvent,
  buildFinEvent,
  classifyHttpAttempt,
  deterministicUuidV4,
} from './spec009-ledger.js';

export const PROFILE_E_CONTRACT = Object.freeze({
  profile: 'E',
  requiresReadyPreflight: true,
  mutualExclusionRequired: true,
  disjointSlotTargets: [100, 500],
  repetitions: 3,
  fixedDemandAndResources: true,
  decomposedMetrics: ['checkoutMs', 'hraWaitMs', 'hraHoldMs', 'sqlMs', 'retries'],
});

export const options = runtimeOptions({
  scenarios: {
    independent_slots: {
      executor: 'per-vu-iterations',
      vus: 100,
      iterations: 1,
      maxDuration: '120s',
    },
  },
});

export default function (data) {
  const vu = __VU || 1;
  const urls = data?.apiBaseUrls ?? [__ENV.API_URL ?? 'http://127.0.0.1:49152'];
  const instanceIds = data?.instanceIds ?? ['00000000-0000-4000-8000-000000000001'];
  const targetIdx = (vu - 1) % urls.length;
  const targetUrl = urls[targetIdx];
  const instanceId = instanceIds[targetIdx % instanceIds.length];
  const slotId = data?.disjointSlots?.[vu - 1] ?? '';
  const hasSlot = Boolean(slotId);
  const actor = data?.actors?.[vu - 1] ?? {
    actorOpaque: `e-vu-${vu}`,
    cookie: '',
    csrfToken: '',
    idempotencyKey: deterministicUuidV4(202630, vu, 1),
  };
  const idempotencyKey = actor.idempotencyKey || deterministicUuidV4(202630, vu, 1);
  const correlationId = deterministicUuidV4(202631, vu, 1);
  const emittedMs = Date.now();
  const emit = buildEmitEvent({
    runId: data?.runId ?? '00000000-0000-4000-8000-000000000000',
    actorOpaque: actor.actorOpaque ?? `e-vu-${vu}`,
    ordinal: 1,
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
    `${targetUrl}/api/v1/appointments`,
    JSON.stringify({ targetSlotId: slotId, modality: 'SIS', confirmed: true }),
    {
      headers: {
        'content-type': 'application/json',
        cookie: actor.cookie,
        'x-csrf-token': actor.csrfToken,
        'idempotency-key': idempotencyKey,
        'x-correlation-id': correlationId,
        origin: data?.origin ?? targetUrl,
      },
      tags: { operationId: 'confirmOwnAppointment', category: 'M' },
    },
  );
  const finishedMs = Date.now();
  const classified = classifyHttpAttempt(res, [201]);
  const fin = buildFinEvent({
    runId: emit.attemptId.runId,
    actorOpaque: emit.attemptId.actorOpaque,
    ordinal: 1,
    emittedMs,
    finishedMs,
    ...classified,
    receiptRef: idempotencyKey,
  });
  return { emit, fin, response: res };
}
