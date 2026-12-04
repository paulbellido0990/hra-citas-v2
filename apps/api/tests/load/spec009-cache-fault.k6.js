/* global __ENV, __VU, __ITER */
import http from 'k6/http';
import { sleep } from 'k6';

export const PROFILE_H_CONTRACT = Object.freeze({
  profile: 'H',
  requiresReadyPreflight: true,
  mutualExclusionRequired: true,
  minFaultDurationSeconds: 300,
  continuityVus: 100,
  overloadVus: 2000,
  ownedRedisOnly: true,
  probes: ['t0', 't1', 'tD', 'tG', 'tS', 'tR'],
  boundsMs: { degradedDetection: 1000, fallback: 2000, recovery: 30000, readiness: 5000 },
});

export const options = {
  scenarios: {
    continuity_100vu: {
      executor: 'constant-vus',
      vus: 100,
      duration: '360s',
    },
  },
};

export default function (data) {
  const urls = data?.apiBaseUrls ?? [__ENV.API_URL ?? 'http://127.0.0.1:49152'];
  const targetUrl = urls[(__ITER + __VU) % urls.length];
  http.get(`${targetUrl}/api/v1/catalogs/specialties?limit=20`, {
    headers: { cookie: data?.cookie ?? '' },
    tags: { operationId: 'listActiveSpecialties' },
  });
  sleep(1);
}
