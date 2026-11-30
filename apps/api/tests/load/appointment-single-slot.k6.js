/* global __ENV, console, open */
import http from 'k6/http';
import { Counter } from 'k6/metrics';

const fixture = JSON.parse(open(__ENV.HRA_BOOKING_FIXTURE));
const confirmed = new Counter('confirmed');
const unavailable = new Counter('unavailable');
const unexpected = new Counter('unexpected');
const leaked = new Counter('leaked');
const exactKeys = (object, fields) => Object.keys(object).sort().join(',') === fields;
export const options = {
  vus: 1,
  iterations: 1,
  batch: 100,
  batchPerHost: 100,
  thresholds: {
    confirmed: ['count==1'],
    unavailable: ['count==99'],
    unexpected: ['count==0'],
    leaked: ['count==0'],
  },
};
export default function () {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(fixture.base) || fixture.actors.length !== 100) {
    throw new Error('Expected 100 participants and an isolated loopback fixture.');
  }
  http.setResponseCallback(http.expectedStatuses(201, 409));
  const responses = http.batch(
    fixture.actors.map(({ cookies, csrf, key }) => ({
      method: 'POST',
      url: fixture.base + '/api/v1/appointments',
      body: JSON.stringify({ targetSlotId: fixture.slot, modality: 'SIS', confirmed: true }),
      params: {
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
          'Idempotency-Key': key,
          Cookie: cookies,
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
    const ok = response.status === 201 && body.outcome === 'CONFIRMED';
    const sold = response.status === 409 && body.code === 'SLOT_UNAVAILABLE';
    confirmed.add(ok ? 1 : 0);
    unavailable.add(sold ? 1 : 0);
    unexpected.add(ok || sold ? 0 : 1);
    if (!ok && !sold) console.error('Unexpected HTTP status ' + response.status);
    leaked.add(
      (sold && !exactKeys(body, 'code,correlationId,message')) ||
        (ok && !exactKeys(body, 'appointmentId,assignmentId,outcome,ticketId,version'))
        ? 1
        : 0,
    );
  }
}
