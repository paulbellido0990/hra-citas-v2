/* global __ENV, __VU, __ITER */
import http from 'k6/http';
import { sleep } from 'k6';

export const PROFILE_G_CONTRACT = Object.freeze({
  profile: 'G',
  requiresReadyPreflight: true,
  mutualExclusionRequired: true,
  phases: ['off', 'cold', 'warm'],
  phaseDurationSeconds: 300,
  vus: 100,
  mixPct: { specialties: 50, rooms: 10, offer: 40 },
  fixedSet: { specialtyPages: 2, roomPages: 1, offerQueries: 5 },
  mutationIntervalSeconds: 60,
  keepExpirationsInDenominator: true,
  minWarmHitRatioPct: 90,
  netSqlAccountingEnabled: true,
});

export const options = {
  scenarios: {
    cache_efficiency: {
      executor: 'constant-vus',
      vus: 100,
      duration: '300s',
    },
  },
};

export default function (data) {
  const urls = data?.apiBaseUrls ?? [__ENV.API_URL ?? 'http://127.0.0.1:49152'];
  const targetUrl = urls[(__ITER + __VU) % urls.length];
  const bucket = __ITER % 10;
  let path = '/api/v1/catalogs/specialties?limit=20';
  let op = 'listActiveSpecialties';
  if (bucket === 5) {
    path = '/api/v1/catalogs/consultation-rooms?limit=20';
    op = 'listActiveConsultationRooms';
  } else if (bucket >= 6) {
    const offers = data?.offerPaths ?? ['/api/v1/scheduling/availability?limit=20'];
    path = offers[__ITER % offers.length];
    op = 'listAvailability';
  }
  http.get(`${targetUrl}${path}`, {
    headers: { cookie: data?.cookie ?? '' },
    tags: { operationId: op },
  });
  sleep(1 + ((__VU + __ITER) % 3));
}
