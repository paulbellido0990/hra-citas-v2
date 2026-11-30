import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createReferredBookingFixture } from './referrals-scheduling-fixture.js';

it('records no-show return once, guards premature actions, and closes with a distinct authorized command', async () => {
  const f = await createReferredBookingFixture();
  try {
    const ref = await f.book('SYN-RETURN-NO-SHOW');
    const payload = { expectedVersion: 4 };
    const close = { ...payload, reasonCode: 'ADMINISTRATIVE_FOLLOWUP_COMPLETED' };
    await f.admission.send('post', ref.root + '/return', payload, randomUUID()).expect(409);
    await f.admission.send('post', ref.root + '/close', close, randomUUID()).expect(409);
    await f.outcome(ref.appointmentId, 'NO_SHOW');
    await f.recipient.send('post', ref.root + '/return', payload, randomUUID()).expect(403);
    const key = randomUUID();
    const first = await f.admission.send('post', ref.root + '/return', payload, key).expect(201);
    expect(first.body).toMatchObject({ outcome: 'NO_SHOW', state: 'ACCEPTED' });
    expect(
      (await f.admission.send('post', ref.root + '/return', payload, key).expect(201)).body,
    ).toEqual(first.body);
    await f.admission
      .send('post', ref.root + '/return', { expectedVersion: 5 }, randomUUID())
      .expect(409);
    await f.recipient
      .send('post', ref.root + '/close', { ...close, expectedVersion: 5 }, randomUUID())
      .expect(403);
    await f.admission
      .send('post', ref.root + '/close', { ...close, expectedVersion: 5 }, randomUUID())
      .expect(200);
    expect((await f.patient.get(ref.own).expect(200)).body).toMatchObject({
      state: 'CLOSED',
      programming: 'NO_SHOW',
      ticketId: ref.ticketId,
    });
  } finally {
    await f.dispose();
  }
}, 35_000);

it('rolls back mandatory return evidence on an audit failure and retains the successful return immutably', async () => {
  const f = await createReferredBookingFixture();
  try {
    const ref = await f.book('SYN-RETURN-AUDIT');
    await f.outcome(ref.appointmentId, 'ATTENDED');
    const client = await f.connect();
    await client.query(`
      CREATE FUNCTION fail_referral_return_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action='REFERRAL_RETURN_RECORDED' AND NEW.outcome='SUCCESS' THEN
          RAISE EXCEPTION 'synthetic audit fault';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER fail_referral_return_audit BEFORE INSERT ON security_audit_logs
        FOR EACH ROW EXECUTE FUNCTION fail_referral_return_audit();
    `);
    const call = (worker = f.admission) =>
      worker.send('post', ref.root + '/return', { expectedVersion: 4 }, randomUUID());
    const denied = await call().expect(500);
    const prisma = f.db.prisma;
    expect(await prisma.referralReturn.count()).toBe(0);
    expect(await prisma.referral.findUniqueOrThrow({ where: { id: ref.id } })).toMatchObject({
      state: 'ACCEPTED',
      version: 4,
    });
    expect(
      await prisma.securityAuditLog.count({
        where: { correlationId: denied.headers['x-correlation-id'], outcome: 'FAILED' },
      }),
    ).toBe(1);
    await client.query('DROP TRIGGER fail_referral_return_audit ON security_audit_logs');
    await f.grantReferralScope(f.recipient.account.id, ['record_return', 'close']);
    const response = await Promise.all([
      call(),
      f.recipient.send(
        'post',
        ref.root + '/close',
        {
          expectedVersion: 4,
          reasonCode: 'ADMINISTRATIVE_FOLLOWUP_COMPLETED',
        },
        randomUUID(),
      ),
    ]);
    expect(response.map((r) => r.status)).toEqual([201, 409]);
    const id = response[0].body.returnId;
    await expect(
      client.query('DELETE FROM referral_returns WHERE id=$1', [id]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      client.query("UPDATE referral_returns SET outcome='NO_SHOW' WHERE id=$1", [id]),
    ).rejects.toMatchObject({ code: '23514' });
  } finally {
    await f.dispose();
  }
}, 35_000);
