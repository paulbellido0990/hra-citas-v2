/* global __ENV, __VU */
import http from 'k6/http';

export const PROFILE_E_CONTRACT = Object.freeze({
  profile: 'E',
  requiresReadyPreflight: true,
  mutualExclusionRequired: true,
  disjointSlotTargets: [100, 500],
  repetitions: 3,
  fixedDemandAndResources: true,
  decomposedMetrics: ['checkoutMs', 'hraWaitMs', 'hraHoldMs', 'sqlMs', 'retries'],
});

export const options = {
  scenarios: {
    independent_slots: {
      executor: 'per-vu-iterations',
      vus: 100,
      iterations: 1,
      maxDuration: '120s',
    },
  },
};

export default function (data) {
  const urls = data?.apiBaseUrls ?? [__ENV.API_URL ?? 'http://127.0.0.1:49152'];
  const targetUrl = urls[(__VU - 1) % urls.length];
  const slotId = data?.disjointSlots?.[__VU - 1] ?? '';
  const actor = data?.actors?.[__VU - 1] ?? {
    cookie: '',
    csrfToken: '',
    idempotencyKey: `e-${__VU}`,
  };
  return http.post(
    `${targetUrl}/api/v1/appointments`,
    JSON.stringify({ targetSlotId: slotId, modality: 'SIS', confirmed: true }),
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
