import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createReferralsTestDatabase } from './referrals-fixture.js';
import { createReferredBookingFixture } from './referrals-scheduling-fixture.js';

it('installs the referred enum separately and declares restrictive linkage and terminal attempt guards', async () => {
  const fixture = await createReferralsTestDatabase();
  try {
    fixture.deploy();
    const connection = await fixture.connect();
    const enumValues = await connection.query<{ value: string }>(
      'SELECT unnest(enum_range(NULL::"AppointmentModality"))::text AS value',
    );
    expect(enumValues.rows.map(({ value }) => value)).toEqual(['SIS', 'PARTICULAR', 'REFERRED']);
    const structures = await connection.query<{ name: string }>(
      "SELECT relname AS name FROM pg_class WHERE relname IN ('referral_scheduling_attempts','appointment_active_referral_key','referral_pending_attempt_key')",
    );
    expect(structures.rows.map(({ name }) => name).sort()).toEqual([
      'appointment_active_referral_key',
      'referral_pending_attempt_key',
      'referral_scheduling_attempts',
    ]);
  } finally {
    await fixture.dispose();
  }
}, 45_000);

it('protects one noncancelled appointment, its referral, and terminal attempt history in PostgreSQL', async () => {
  const f = await createReferredBookingFixture();
  try {
    const ref = await f.book('SYN-PHYSICAL-LINK');
    const client = await f.connect();
    const other = await f.accepted('SYN-OTHER-HOLDER', f.other.account.id);
    const insert = (patientId: string, referralId: string) =>
      client.query(
        `INSERT INTO appointments(id,patient_id,state,version,modality,channel,referral_id)
       VALUES($1,$2,'CONFIRMED',1,'REFERRED','ASSISTED',$3)`,
        [randomUUID(), patientId, referralId],
      );
    await expect(insert(ref.patientId, ref.id)).rejects.toMatchObject({ code: '23505' });
    await expect(insert(ref.patientId, other.id)).rejects.toMatchObject({ code: '23503' });
    await expect(
      client.query('UPDATE appointments SET referral_id=$1,version=2 WHERE id=$2', [
        other.id,
        ref.appointmentId,
      ]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      client.query(
        "UPDATE referral_scheduling_attempts SET status='NOT_COMMITTED',appointment_id=NULL WHERE referral_id=$1",
        [ref.id],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      client.query("UPDATE referrals SET state='CLOSED',version=version+1 WHERE id=$1", [ref.id]),
    ).rejects.toMatchObject({ code: '23514' });
    const attempt = await f.db.prisma.referralSchedulingAttempt.findFirstOrThrow({
      where: { referralId: ref.id },
    });
    const insertAttempt = (status: string, resolvedAt: Date | null) =>
      client.query(
        'INSERT INTO referral_scheduling_attempts(id,referral_id,actor_account_id,grant_id,requested_version,key_digest,intent_digest,status,opened_at,resolved_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
        [
          randomUUID(),
          ref.id,
          attempt.actorAccountId,
          attempt.grantId,
          attempt.requestedVersion,
          randomUUID().replaceAll('-', '').repeat(2),
          'f'.repeat(64),
          status,
          f.clock.now(),
          resolvedAt,
        ],
      );
    await expect(insertAttempt('NOT_COMMITTED', f.clock.now())).rejects.toMatchObject({
      code: '23514',
    });
    await expect(insertAttempt('PENDING', f.clock.now())).rejects.toMatchObject({ code: '23514' });
    await insertAttempt('PENDING', null);
    await expect(insertAttempt('PENDING', null)).rejects.toMatchObject({ code: '23505' });
    await f.outcome(ref.appointmentId, 'NO_SHOW');
    await expect(insert(ref.patientId, ref.id)).rejects.toMatchObject({ code: '23505' });
  } finally {
    await f.dispose();
  }
}, 35_000);
