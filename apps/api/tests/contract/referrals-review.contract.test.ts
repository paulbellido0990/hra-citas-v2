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

it('validates the six review operations and refuses missing or unrelated reasons and identity changes', async () => {
  const preparer = await fixture.employee(['receive', 'correct', 'resubmit']);
  const evaluator = await fixture.employee(['start_review', 'observe', 'decide', 'read_work']);
  const intake = fixture.intake('SYN-REVIEW-CONTRACT');
  const initial = await preparer.send('post', '/admin/referrals', intake, randomUUID()).expect(201);
  const root = '/admin/referrals/' + initial.body.referralId;
  const send = (worker: typeof preparer, step: string, body: object) =>
    worker.send('post', root + '/' + step, body, randomUUID());
  contract(
    'startReferralReview',
    await send(evaluator, 'start-review', { expectedVersion: 1 }),
    200,
  );
  contract('observeReferral', await send(evaluator, 'observe', { expectedVersion: 2 }), 400);
  contract(
    'observeReferral',
    await send(evaluator, 'observe', {
      expectedVersion: 2,
      reasonCode: 'ADMINISTRATIVE_INFORMATION_INCOMPLETE',
    }),
    200,
  );
  const { issueDate, requestedSpecialtyId, sourceRef, sourceReceivedAt } = intake;
  const correction = {
    expectedVersion: 3,
    issueDate,
    requestedSpecialtyId,
    sourceRef,
    sourceReceivedAt,
    reasonCode: 'ADMINISTRATIVE_INFORMATION_CORRECTED',
  };
  contract(
    'correctObservedReferral',
    await send(preparer, 'correct', { ...correction, patientId: randomUUID() }),
    400,
  );
  contract('correctObservedReferral', await send(preparer, 'correct', correction), 200);
  contract(
    'resubmitObservedReferral',
    await send(preparer, 'resubmit', { expectedVersion: 4 }),
    200,
  );
  contract(
    'decideReferral',
    await send(evaluator, 'decide', {
      expectedVersion: 5,
      decision: 'ACCEPT',
      reasonCode: 'ADMINISTRATIVE_REQUIREMENTS_NOT_MET',
    }),
    400,
  );
  contract(
    'decideReferral',
    await send(evaluator, 'decide', {
      expectedVersion: 5,
      decision: 'ACCEPT',
      reasonCode: 'ADMINISTRATIVE_REQUIREMENTS_MET',
    }),
    200,
  );
  const history = await evaluator.get(root + '/history?limit=2');
  contract('listReferralHistory', history, 200);
  expect(history.body.items).toHaveLength(2);
  expect(history.body.nextCursor).toEqual(expect.any(String));
});
