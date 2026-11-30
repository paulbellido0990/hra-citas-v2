import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Response } from 'supertest';
import { createReferredBookingFixture } from '../integration/referrals-scheduling-fixture.js';
import { expectReferralResponse } from './referrals-openapi-contract.js';
import { parseEnv } from '../../src/config/env.js';

let fixture: Awaited<ReturnType<typeof createReferredBookingFixture>>;
beforeAll(async () => {
  fixture = await createReferredBookingFixture();
}, 45_000);
afterAll(async () => await fixture?.dispose());

function contract(operation: string, response: Response, status: number) {
  expectReferralResponse(operation, response, status, String(response.headers['x-correlation-id']));
  return response.body;
}

it('validates options, private assigned grants, exact booking and minimal attempt recovery', async () => {
  const ref = await fixture.accepted('SYN-REFERRED-CONTRACT');
  const { patient, admission, recipient, other, slot } = fixture;
  const options = contract(
    'listOwnReferredSchedulingOptions',
    await patient.get(ref.own + '/scheduling-options?expectedVersion=3'),
    200,
  );
  expect(options.items).toHaveLength(2);
  expect(options.items[0].recipientOption).toMatch(/^[\w-]{43}$/);
  expect(JSON.stringify(options)).not.toContain(admission.account.id);
  contract(
    'listOwnReferredSchedulingOptions',
    await other.get(ref.own + '/scheduling-options?expectedVersion=3'),
    404,
  );
  const selection = {
    expectedVersion: 3,
    recipientOption: options.items[0].recipientOption,
    targetSlotId: slot.slotId ?? slot.id,
    confirmed: true,
  };
  const created = contract(
    'createOwnReferredSchedulingGrant',
    await patient.send('post', ref.own + '/scheduling-grants', selection, randomUUID()),
    201,
  );
  const lists = await Promise.all(
    [admission, recipient].map((actor) => actor.get('/admin/referrals/assigned-scheduling-grants')),
  );
  const observed = lists.map((reply) =>
    contract('listAssignedReferredSchedulingGrants', reply, 200),
  );
  const receiver = observed[0].items.length ? admission : recipient;
  const wrong = receiver === admission ? recipient : admission;
  expect(observed.map(({ items }) => items.length).sort()).toEqual([0, 1]);
  const contextPath = ref.root + '/scheduling-context?grantId=' + created.grantId;
  contract('getAssignedReferredSchedulingContext', await wrong.get(contextPath), 404);
  contract('getAssignedReferredSchedulingContext', await receiver.get(contextPath), 200);
  const payload = { expectedVersion: 3, grantId: created.grantId, confirmed: true };
  const key = randomUUID();
  const first = contract(
    'scheduleReferredAppointment',
    await receiver.send('post', ref.root + '/schedule', payload, key),
    201,
  );
  const replay = await receiver.send('post', ref.root + '/schedule', payload, key);
  expect(replay.headers['idempotency-replayed']).toBe('true');
  expect(contract('scheduleReferredAppointment', replay, 201)).toEqual(first);
  const attempt = ref.root + '/scheduling-attempts/' + first.attemptId;
  const read = contract('getReferredSchedulingAttempt', await wrong.get(attempt), 200);
  expect(read).not.toHaveProperty('appointmentId');
  const recovered = await wrong.send('post', attempt + '/reconcile', {}, randomUUID());
  expect(contract('reconcileReferredSchedulingAttempt', recovered, 200)).toMatchObject({
    status: 'COMMITTED',
  });
});

it('enforces the scheduling selector budget with a documented Retry-After header', async () => {
  const isolated = await createReferredBookingFixture();
  try {
    const ref = await isolated.accepted('SYN-REFERRED-HTTP-BUDGET');
    const route = ref.own + '/scheduling-options?expectedVersion=3';
    const limit = parseEnv({ ...process.env, DATABASE_URL: isolated.url }).ABUSE_REGISTER_THRESHOLD;
    for (let request = 1; request < limit; request++) await isolated.patient.get(route).expect(200);
    const limited = await isolated.patient.get(route);
    contract('listOwnReferredSchedulingOptions', limited, 429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
  } finally {
    await isolated.dispose();
  }
}, 25_000);
