/* global __ENV, open */
import http from 'k6/http';
import exec from 'k6/execution';
import { sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

const fixture = JSON.parse(open(__ENV.HRA_REFERRAL_LOAD));
const unexpected = new Rate('referral_unexpected');
const conflicts = new Counter('referral_conflicts');
const confirmed = new Counter('referral_confirmed');
const latency = new Trend('referral_latency_ms', true);
export const options = {
  scenarios: {
    warmup: { executor: 'constant-vus', vus: 1, duration: '30s' },
    normal: { executor: 'constant-vus', vus: 10, duration: '180s', startTime: '35s' },
  },
  summaryTrendStats: ['min', 'med', 'p(95)', 'p(99)', 'max'],
  thresholds: {
    referral_latency_ms: ['p(95)<1500'],
    referral_unexpected: ['rate<0.01'],
    referral_conflicts: ['count==0'],
  },
};
export default function () {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(fixture.base) || fixture.requests.length < 1480) {
    throw new Error('Expected sufficient TEST offers on loopback.');
  }
  const measured = exec.scenario.name === 'normal';
  const position = exec.scenario.iterationInTest + (measured ? 40 : 0);
  const request = fixture.requests[position];
  if (!request) exec.test.abort('Distinct offer exhausted.');
  const response = http.post(fixture.base + request.route, JSON.stringify(request.body), {
    redirects: 0,
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': request.key,
      'X-CSRF-Token': request.csrf,
      Cookie: request.cookies,
      Origin: fixture.origin,
    },
  });
  let body;
  try {
    body = response.json();
  } catch {
    body = {};
  }
  const ok =
    response.status === 201 &&
    body.status === 'COMMITTED' &&
    ['appointmentId', 'attemptId', 'referralId', 'ticketId'].every(
      (key) => typeof body[key] === 'string',
    );
  const sold = response.status === 409 && body.code === 'SLOT_UNAVAILABLE';
  if (measured) {
    confirmed.add(ok ? 1 : 0);
    conflicts.add(sold ? 1 : 0);
    unexpected.add(!ok && !sold);
    latency.add(response.timings.duration);
  } else if (!ok) {
    exec.test.abort('Warmup booking did not confirm.');
  }
  sleep(1.25);
}
export function handleSummary(data) {
  return {
    stdout:
      JSON.stringify(
        Object.fromEntries(
          [
            'http_reqs',
            'referral_confirmed',
            'referral_conflicts',
            'referral_unexpected',
            'referral_latency_ms',
          ].map((name) => [name, data.metrics[name]?.values]),
        ),
      ) + '\n',
  };
}
