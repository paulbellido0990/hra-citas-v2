import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createReferralHttpFixture } from './referrals-fixture.js';

let fixture: Awaited<ReturnType<typeof createReferralHttpFixture>>;
beforeAll(async () => {
  fixture = await createReferralHttpFixture();
}, 45_000);
afterAll(async () => await fixture?.dispose());

it('keeps acceptance separate from scheduling and removes access after link or session revocation', async () => {
  const worker = await fixture.employee(['receive']);
  const reviewer = await fixture.employee(['start_review', 'decide']);
  const holder = await fixture.holder(worker.account.id, 0);
  const unlinked = await fixture.holder(worker.account.id);
  const { body } = await worker
    .send('post', '/admin/referrals', fixture.intake('SYN-ACCEPT-OWN'), randomUUID())
    .expect(201);
  const root = '/admin/referrals/' + body.referralId;
  await reviewer
    .send('post', root + '/start-review', { expectedVersion: 1 }, randomUUID())
    .expect(200);
  await reviewer
    .send(
      'post',
      root + '/decide',
      {
        expectedVersion: 2,
        decision: 'ACCEPT',
        reasonCode: 'ADMINISTRATIVE_REQUIREMENTS_MET',
      },
      randomUUID(),
    )
    .expect(200);
  const own = '/referrals/' + body.referralId;
  const accepted = await holder.get(own).expect(200);
  expect(accepted.body).toEqual({
    referralId: body.referralId,
    folio: 'SYN-ACCEPT-OWN',
    state: 'ACCEPTED',
    referenceVersion: 3,
    programming: 'NOT_SCHEDULED',
    appointmentId: null,
    ticketId: null,
    simulationLabel: 'Referencia simulada - no es REFCON oficial',
  });
  await unlinked.get(own).expect(403);
  await fixture.db.prisma.accountHospitalLink.delete({ where: { accountId: holder.account.id } });
  await holder.get(own).expect(403);
  await fixture.db.prisma.session.updateMany({
    where: { accountId: holder.account.id },
    data: { status: 'REVOKED', revokedAt: new Date(), revokedReason: 'PASSWORD_RECOVERY' },
  });
  await holder.get(own).expect(401);
  expect(await fixture.db.prisma.appointment.count()).toBe(0);
});
