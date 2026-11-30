/* global __ENV, open */
import http from 'k6/http';
import exec from 'k6/execution';
import { sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

const fixture = JSON.parse(open(__ENV.HRA_BOOKING_FIXTURE));
const unexpected = new Rate('booking_unexpected');
const conflicts = new Counter('booking_conflicts');
const confirmed = new Counter('booking_confirmed');
const latency = new Trend('booking_latency_ms', true);
export const options = {
  scenarios: {
    warmup: { executor: 'constant-vus', vus: 1, duration: '30s' },
    normal: { executor: 'constant-vus', vus: 10, duration: '3m', startTime: '35s' },
  },
  summaryTrendStats: ['min', 'med', 'p(95)', 'p(99)', 'max'],
  thresholds: {
    booking_latency_ms: ['p(95)<1500'],
    booking_unexpected: ['rate<0.01'],
    booking_conflicts: ['count==0'],
  },
};

export default function () {
  if (
    !/^http:\/\/127\.0\.0\.1:\d+$/.test(fixture.base) ||
    fixture.actors.length !== 100 ||
    fixture.slots.length < 1480 ||
    new Set(fixture.slots).size !== fixture.slots.length
  ) {
    throw new Error('Normal profile requires isolated loopback and sufficient distinct slots.');
  }
  const measured = exec.scenario.name === 'normal';
  const index = exec.scenario.iterationInTest + (measured ? 40 : 0);
  const slot = fixture.slots[index];
  if (!slot) throw new Error('Distinct slot supply exhausted.');
  const actor = fixture.actors[index % fixture.actors.length];
  http.setResponseCallback(http.expectedStatuses(201, 409));
  const response = http.post(
    fixture.base + '/api/v1/appointments',
    JSON.stringify({ targetSlotId: slot, modality: 'SIS', confirmed: true }),
    {
      redirects: 0,
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': actor.csrf,
        'Idempotency-Key': 'normal-' + fixture.run + '-' + index,
        Cookie: actor.cookies,
        Origin: fixture.origin,
      },
    },
  );
  let body;
  try {
    body = response.json();
  } catch {
    body = {};
  }
  const success =
    response.status === 201 &&
    body.outcome === 'CONFIRMED' &&
    body.version === 1 &&
    ['appointmentId', 'assignmentId', 'ticketId'].every((key) => typeof body[key] === 'string');
  const conflict = response.status === 409 && body.code === 'SLOT_UNAVAILABLE';
  if (measured) {
    unexpected.add(!success && !conflict);
    conflicts.add(conflict ? 1 : 0);
    confirmed.add(success ? 1 : 0);
    latency.add(response.timings.duration);
  } else if (!success) {
    exec.test.abort('Warmup fixture did not produce a valid booking.');
  }
  sleep(1.25);
}

export function handleSummary(data) {
  const { booking_unexpected, booking_conflicts, booking_confirmed, booking_latency_ms } =
    data.metrics;
  return {
    stdout:
      JSON.stringify({
        durationMs: data.state.testRunDurationMs,
        httpRequests: data.metrics.http_reqs?.values.count,
        httpRate: data.metrics.http_reqs?.values.rate,
        normal: {
          success: booking_confirmed?.values.count,
          conflicts: booking_conflicts?.values.count,
          unexpected: booking_unexpected?.values,
          latencyMs: booking_latency_ms?.values,
        },
      }) + '\n',
  };
}
