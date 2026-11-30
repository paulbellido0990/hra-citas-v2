/* global __ENV, open */
import http from 'k6/http';
import { Counter, Trend } from 'k6/metrics';

const fixture = JSON.parse(open(__ENV.HRA_REFERRAL_LOAD));
const confirmed = new Counter('confirmed');
const unavailable = new Counter('unavailable');
const unexpected = new Counter('unexpected');
const leaked = new Counter('leaked');
const duration = new Trend('referral_request_ms', true);
const exact = (body, fields) => Object.keys(body).sort().join(',') === fields;
export const options = {
  vus: 1,
  iterations: 1,
  batch: 100,
  batchPerHost: 100,
  summaryTrendStats: ['med', 'p(95)', 'p(99)', 'max'],
  thresholds: {
    confirmed: ['count==1'],
    unavailable: ['count==99'],
    unexpected: ['count==0'],
    leaked: ['count==0'],
  },
};
export default function () {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(fixture.base) || fixture.requests.length !== 100) {
    throw new Error('Expected 100 eligible TEST participants on loopback.');
  }
  const responses = http.batch(
    fixture.requests.map((request) => ({
      method: 'POST',
      url: fixture.base + request.route,
      body: JSON.stringify(request.body),
      params: {
        redirects: 0,
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': request.key,
          'X-CSRF-Token': request.csrf,
          Cookie: request.cookies,
          Origin: fixture.origin,
        },
      },
    })),
  );
  for (const response of responses) {
    let body;
    try {
      body = response.json();
    } catch {
      body = {};
    }
    const good = response.status === 201 && body.status === 'COMMITTED';
    const sold = response.status === 409 && body.code === 'SLOT_UNAVAILABLE';
    confirmed.add(good ? 1 : 0);
    unavailable.add(sold ? 1 : 0);
    unexpected.add(good || sold ? 0 : 1);
    leaked.add(
      (good &&
        !exact(body, 'appointmentId,attemptId,referralId,simulationLabel,status,ticketId')) ||
        (sold && !exact(body, 'code,correlationId,message'))
        ? 1
        : 0,
    );
    duration.add(response.timings.duration);
  }
}
export function handleSummary(data) {
  return {
    stdout:
      JSON.stringify(
        Object.fromEntries(
          ['confirmed', 'unavailable', 'unexpected', 'leaked', 'referral_request_ms'].map(
            (name) => [name, data.metrics[name]?.values],
          ),
        ),
      ) + '\n',
  };
}
