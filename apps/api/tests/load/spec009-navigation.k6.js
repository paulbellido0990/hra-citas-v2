/* global __ENV, __ITER */
import http from 'k6/http';
import { sleep } from 'k6';

export const PROFILE_B_CONTRACT = Object.freeze({
  profile: 'B',
  requiresReadyPreflight: true,
  mutualExclusionRequired: true,
  durationSeconds: 300,
  perOperationPercentiles: true,
  maxP95Ms: 500,
  operations: ['listActiveSpecialties', 'listActiveConsultationRooms', 'listAvailability'],
});

export const options = {
  scenarios: {
    navigation: {
      executor: 'constant-vus',
      vus: 20,
      duration: '300s',
    },
  },
};

export default function (data) {
  const baseUrl = data?.apiBaseUrls?.[0] ?? __ENV.API_URL ?? 'http://127.0.0.1:49152';
  const paths = [
    { op: 'listActiveSpecialties', path: '/api/v1/catalogs/specialties?limit=20' },
    { op: 'listActiveConsultationRooms', path: '/api/v1/catalogs/consultation-rooms?limit=20' },
    { op: 'listAvailability', path: data?.offerPath ?? '/api/v1/scheduling/availability?limit=20' },
  ];
  const pick = paths[__ITER % paths.length];
  http.get(`${baseUrl}${pick.path}`, {
    headers: { cookie: data?.cookie ?? '' },
    tags: { operationId: pick.op },
  });
  sleep(1);
}
