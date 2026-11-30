import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Response } from 'supertest';
import { createReferralHttpFixture } from '../integration/referrals-fixture.js';
import { expectReferralResponse } from './referrals-openapi-contract.js';

let fixture: Awaited<ReturnType<typeof createReferralHttpFixture>>;
beforeAll(async () => {
  fixture = await createReferralHttpFixture();
}, 45_000);
afterAll(async () => {
  await fixture?.dispose();
});

function contract(operation: string, response: Response, status: number) {
  expectReferralResponse(operation, response, status, String(response.headers['x-correlation-id']));
}

it('validates the four real reception operations, their bodies, security headers and invalid input', async () => {
  const worker = await fixture.employee(['read_work', 'receive']);
  const root = '/admin/referrals';
  const origins = await worker.get(root + '/origins?limit=1');
  contract('listSyntheticReferralOrigins', origins, 200);
  expect(origins.body.items).toHaveLength(1);
  const body = fixture.intake('SYN-HTTP');
  const rejected = await worker.send(
    'post',
    root,
    { ...body, externalAccount: randomUUID() },
    randomUUID(),
  );
  contract('receiveSyntheticReferral', rejected, 400);
  const registered = await worker.send('post', root, body, randomUUID());
  contract('receiveSyntheticReferral', registered, 201);
  const details = await worker.get(root + '/' + registered.body.referralId);
  contract('getReceivedReferral', details, 200);
  expect(details.body.item.folio).toBe(body.folio);
  const list = await worker.get(root + '?state=RECEIVED&limit=1');
  contract('listReceivedReferrals', list, 200);
  expect(list.body.items).toHaveLength(1);
  const outsider = await fixture.employee([]);
  contract('listReceivedReferrals', await outsider.get(root), 403);
});
