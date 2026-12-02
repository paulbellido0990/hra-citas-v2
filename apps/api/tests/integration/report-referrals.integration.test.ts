import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createReferredBookingFixture } from './referrals-scheduling-fixture.js';

it('counts canonical booked and unbooked referrals at the same cut without exposing their identities', async () => {
  const f = await createReferredBookingFixture();
  try {
    const book = await f.book('REPORT-HRA-WITH-BOOKING');
    await f.accepted('REPORT-HRA-UNBOOKED', f.other.account.id);
    const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    await f.db.prisma.reportScope.create({
      data: {
        accountId: f.admission.account.id,
        establishmentId: hra.id,
        action: 'referrals_read',
        generation: randomUUID(),
        updatedAt: new Date(),
      },
    });
    await f.db.pool.query(
      `UPDATE sessions SET idle_expires_at=clock_timestamp()+interval '30 minutes',
      absolute_expires_at=clock_timestamp()+interval '1 hour' WHERE account_id=$1`,
      [f.admission.account.id],
    );
    const control = await f.db.pool.query<{ expected: number }>(
      "SELECT count(*)::int AS expected FROM referrals WHERE state='ACCEPTED'",
    );
    const received = await f.admission
      .get('/admin/reports/referrals?from=2026-12-01&to=2026-12-01&state=ACCEPTED')
      .expect(200);
    expect(received.body.report.referrals.values).toMatchObject({
      total: control.rows[0]!.expected,
      states: { ACCEPTED: 2 },
      historicallyScheduledReferrals: 1,
      historicallyCommittedAppointments: 1,
      activeConfirmedReferrals: 1,
      pendingReferrals: 0,
      inconsistentReferrals: 0,
      attempts: { COMMITTED: 1, PENDING: 0, NOT_COMMITTED: 0 },
    });
    expect(received.text).not.toContain(book.id);
    expect(received.text).not.toContain(book.appointmentId);
    expect(received.text).not.toContain('REPORT-HRA-');
    expect(await f.db.prisma.referralSchedulingAttempt.count()).toBe(1);
    const attempt = await f.db.prisma.referralSchedulingAttempt.findFirstOrThrow({
      where: { referralId: book.id },
    });
    const planned = {
      referralId: book.id,
      grantId: attempt.grantId,
      actorAccountId: attempt.actorAccountId,
      requestedVersion: attempt.requestedVersion,
      intentDigest: attempt.intentDigest,
      openedAt: new Date(),
    };
    const rejected = await f.db.prisma.referralSchedulingAttempt.create({
      data: { ...planned, keyDigest: '1'.repeat(64) },
    });
    await f.db.prisma.referralSchedulingAttempt.update({
      where: { id: rejected.id },
      data: { status: 'NOT_COMMITTED', resolvedAt: new Date() },
    });
    await f.db.prisma.referralSchedulingAttempt.create({
      data: { ...planned, keyDigest: '2'.repeat(64) },
    });
    const pending = await f.admission
      .get('/admin/reports/referrals?from=2026-12-01&to=2026-12-01&state=ACCEPTED')
      .expect(200);
    expect(pending.body.report.referrals.values).toMatchObject({
      historicallyScheduledReferrals: 1,
      activeConfirmedReferrals: 1,
      pendingReferrals: 1,
      attempts: { PENDING: 1, COMMITTED: 1, NOT_COMMITTED: 1 },
    });
    const before = await f.db.prisma.appointmentReceipt.count();
    // Inject inconsistency into this disposable TEST database and restore its immutable trigger.
    await f.db.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`ALTER TABLE appointment_receipts DISABLE TRIGGER appointment_receipt_immutable`;
      await tx.appointmentReceipt.updateMany({
        where: {
          actorAccountId: attempt.actorAccountId,
          keyDigest: attempt.keyDigest,
          operation: 'scheduleReferredAppointment',
        },
        data: { resultProjection: { synthetic: 'inconsistent-evidence' } },
      });
      await tx.$executeRaw`ALTER TABLE appointment_receipts ENABLE TRIGGER appointment_receipt_immutable`;
    });
    const inconsistent = await f.admission
      .get('/admin/reports/referrals?from=2026-12-01&to=2026-12-01&state=ACCEPTED')
      .expect(200);
    expect(inconsistent.body.report.referrals.values).toMatchObject({
      historicallyScheduledReferrals: 0,
      historicallyCommittedAppointments: 0,
      activeConfirmedReferrals: 0,
      inconsistentReferrals: 1,
      attempts: { COMMITTED: 1 },
    });
    expect(await f.db.prisma.referralSchedulingAttempt.count()).toBe(3);
    expect(await f.db.prisma.appointmentReceipt.count()).toBe(before);
  } finally {
    await f.dispose();
  }
}, 60_000);
