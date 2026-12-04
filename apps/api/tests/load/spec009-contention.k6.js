/* global __ENV, __VU */
import http from 'k6/http';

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

export const options = {
  scenarios: {
    synchronized_contention: {
      executor: 'per-vu-iterations',
      vus: 100,
      iterations: 1,
      maxDuration: '60s',
    },
  },
};

export default function (data) {
  const urls = data?.apiBaseUrls ?? [__ENV.API_URL ?? 'http://127.0.0.1:49152'];
  const targetUrl = urls[(__VU - 1) % urls.length];
  const actor = data?.actors?.[__VU - 1] ?? {
    cookie: '',
    csrfToken: '',
    idempotencyKey: `d-${__VU}`,
  };
  return http.post(
    `${targetUrl}/api/v1/appointments`,
    JSON.stringify({ targetSlotId: data?.targetSlotId ?? '', modality: 'SIS', confirmed: true }),
    {
      headers: {
        'content-type': 'application/json',
        cookie: actor.cookie,
        'x-csrf-token': actor.csrfToken,
        'idempotency-key': actor.idempotencyKey,
        origin: data?.origin ?? targetUrl,
      },
      tags: { operationId: 'confirmOwnAppointment' },
    },
  );
}
