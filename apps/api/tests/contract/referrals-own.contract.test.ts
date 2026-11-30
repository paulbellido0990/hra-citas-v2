import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { expectReferralResponse } from './referrals-openapi-contract.js';
import { createReferralHttpFixture } from '../integration/referrals-fixture.js';

let fixture: Awaited<ReturnType<typeof createReferralHttpFixture>>;
beforeAll(async () => {
  fixture = await createReferralHttpFixture();
}, 45_000);
afterAll(async () => await fixture?.dispose());

it('enforces the own referral response schemas and hides foreign objects and cursor ownership', async () => {
  const worker = await fixture.employee(['receive']);
  const holder = await fixture.holder(worker.account.id, 0);
  const other = await fixture.holder(worker.account.id, 1);
  const registered = [];
  for (const suffix of ['001', '002']) {
    const { body } = await worker
      .send('post', '/admin/referrals', fixture.intake('SYN-OWN-' + suffix), randomUUID())
      .expect(201);
    registered.push(String(body.referralId));
  }
  const list = await holder.get('/referrals?limit=1');
  expectReferralResponse('listOwnReferrals', list, 200, String(list.headers['x-correlation-id']));
  expect(list.body.nextCursor).toEqual(expect.any(String));
  const wrong = await other.get(
    '/referrals?limit=1&cursor=' + encodeURIComponent(list.body.nextCursor),
  );
  expectReferralResponse('listOwnReferrals', wrong, 400, String(wrong.headers['x-correlation-id']));
  const path = '/referrals/' + registered[0];
  const detail = await holder.get(path);
  expectReferralResponse('getOwnReferral', detail, 200, String(detail.headers['x-correlation-id']));
  expect(detail.body).toMatchObject({
    state: 'RECEIVED',
    programming: 'NOT_SCHEDULED',
    appointmentId: null,
    ticketId: null,
  });
  const foreign = await other.get(path);
  expectReferralResponse(
    'getOwnReferral',
    foreign,
    404,
    String(foreign.headers['x-correlation-id']),
  );
  const missing = await other.get('/referrals/' + randomUUID()).expect(404);
  expect({ ...foreign.body, correlationId: undefined }).toEqual({
    ...missing.body,
    correlationId: undefined,
  });
});
