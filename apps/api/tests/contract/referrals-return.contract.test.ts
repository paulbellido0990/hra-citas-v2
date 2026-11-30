import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import type { Response } from 'supertest';
import { createReferredBookingFixture } from '../integration/referrals-scheduling-fixture.js';
import { expectReferralResponse } from './referrals-openapi-contract.js';

function contract(operation: string, response: Response, status: number) {
  expectReferralResponse(operation, response, status, String(response.headers['x-correlation-id']));
  return response.body;
}

it('validates separately authorized return and closure real HTTP bodies and rejects an injected appointment id', async () => {
  const f = await createReferredBookingFixture();
  try {
    const ref = await f.book('SYN-RETURN-CONTRACT');
    await f.outcome(ref.appointmentId, 'ATTENDED');
    contract(
      'recordSyntheticReferralReturn',
      await f.admission.send(
        'post',
        ref.root + '/return',
        { expectedVersion: 4, appointmentId: randomUUID() },
        randomUUID(),
      ),
      400,
    );
    const returned = contract(
      'recordSyntheticReferralReturn',
      await f.admission.send('post', ref.root + '/return', { expectedVersion: 4 }, randomUUID()),
      201,
    );
    expect(returned).toMatchObject({
      appointmentId: ref.appointmentId,
      outcome: 'ATTENDED',
      state: 'ACCEPTED',
      version: 5,
    });
    const closed = contract(
      'closeReferral',
      await f.admission.send(
        'post',
        ref.root + '/close',
        { expectedVersion: 5, reasonCode: 'ADMINISTRATIVE_FOLLOWUP_COMPLETED' },
        randomUUID(),
      ),
      200,
    );
    expect(closed).toMatchObject({ state: 'CLOSED', version: 6 });
    const detail = await f.patient.get(ref.own).expect(200);
    expect(detail.body).not.toHaveProperty('returnId');
  } finally {
    await f.dispose();
  }
}, 30_000);
