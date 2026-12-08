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

export const PROFILE_D_CONTRACT = Object.freeze({
  profile: 'D',
  requiresReadyPreflight: true,
  mutualExclusionRequired: true,
  minContenders: 100,
  initialRetries: 0,
  separateIdempotentReplay: true,
  observableBarrier: true,
  topologies: [1, 2],
  oracleChecks: ['appointments=1', 'occupancies=1', 'receipts=1', 'conflicts=99', 'server503=0'],
});

export const options = runtimeOptions({
  scenarios: {
    synchronized_contention: {
      executor: 'per-vu-iterations',
      vus: 100,
      iterations: 1,
      maxDuration: '60s',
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
  const actor = data?.actors?.[vu - 1] ?? {
    actorOpaque: `d-vu-${vu}`,
    cookie: '',
    csrfToken: '',
    idempotencyKey: deterministicUuidV4(202620, vu, 1),
  };
  const slotId = data?.targetSlotId ?? '';
  const idempotencyKey = actor.idempotencyKey || deterministicUuidV4(202620, vu, 1);
  const correlationId = deterministicUuidV4(202621, vu, 1);
  const emittedMs = Date.now();
  const emit = buildEmitEvent({
    runId: data?.runId ?? '00000000-0000-4000-8000-000000000000',
    actorOpaque: actor.actorOpaque ?? `d-vu-${vu}`,
    ordinal: 1,
    operationId: 'confirmOwnAppointment',
    category: 'M',
    instanceId,
    emittedMs,
    legitimacy: slotId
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
      tags: { operationId: 'confirmOwnAppointment', category: 'M', phase: 'initial_contention' },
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

/** Separate idempotent replay verification using the exact winning actor and Idempotency-Key. */
export function runIdempotentReplay(data) {
  const urls = data?.apiBaseUrls ?? [__ENV.API_URL ?? 'http://127.0.0.1:49152'];
  const instanceIds = data?.instanceIds ?? ['00000000-0000-4000-8000-000000000001'];
  const targetIdx = urls.length > 1 ? 1 : 0;
  const targetUrl = urls[targetIdx];
  const instanceId = instanceIds[targetIdx % instanceIds.length];
  const actor = data?.winningActor ?? { actorOpaque: 'winner', cookie: '', csrfToken: '' };
  const idempotencyKey = data?.winningIdempotencyKey ?? '';
  const correlationId = deterministicUuidV4(202622, 1, 2);
  const emittedMs = Date.now();
  const emit = buildEmitEvent({
    runId: data?.runId ?? '00000000-0000-4000-8000-000000000000',
    actorOpaque: actor.actorOpaque ?? 'winner',
    ordinal: 2,
    operationId: 'confirmOwnAppointment',
    category: 'M',
    instanceId,
    emittedMs,
    correlationId,
    idempotencyDigest: idempotencyKey,
  });
  const res = http.post(
    `${targetUrl}/api/v1/appointments`,
    JSON.stringify({ targetSlotId: data?.targetSlotId ?? '', modality: 'SIS', confirmed: true }),
    {
      headers: {
        'content-type': 'application/json',
        cookie: actor.cookie,
        'x-csrf-token': actor.csrfToken,
        'idempotency-key': idempotencyKey,
        'x-correlation-id': correlationId,
        origin: data?.origin ?? targetUrl,
      },
      tags: { operationId: 'confirmOwnAppointment', category: 'M', phase: 'idempotent_replay' },
    },
  );
  const finishedMs = Date.now();
  const classified = classifyHttpAttempt(res, [201]);
  const fin = buildFinEvent({
    runId: emit.attemptId.runId,
    actorOpaque: emit.attemptId.actorOpaque,
    ordinal: 2,
    emittedMs,
    finishedMs,
    ...classified,
    receiptRef: idempotencyKey,
  });
  return { emit, fin, response: res };
}
