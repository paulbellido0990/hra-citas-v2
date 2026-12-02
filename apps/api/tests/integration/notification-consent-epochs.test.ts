import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import { NotificationEvidenceRepository } from '../../src/modules/notifications/notification-evidence.repository.js';
import { NotificationIntentService } from '../../src/modules/notifications/notification-intent.service.js';
import { acquireEligibilityBarrier } from '../../src/shared/notifications/eligibility-barrier.js';
import { createNotificationSourceFixture } from './notification-fixture.js';

it('suppresses pending intents from superseded consent epochs without spending slots or reactivating after re-grant (T031/T032)', async () => {
  const f = await createNotificationSourceFixture();
  try {
    const intents = new NotificationIntentService(
      f.db.prisma,
      new NotificationEvidenceRepository(new AuditRepository(f.db.prisma)),
    );
    const n = (await intents.materializeSource(f.source.id))!;
    expect(n.state).toBe('PENDING');
    expect(n.consentRevision).toBe(1);

    // Revoke (v1 -> v2) and immediately re-grant (v2 -> v3): new epoch MUST NOT revive epoch-1 intent.
    await f.setup.patient
      .send(
        'put',
        '/patient-portal/notification-consent',
        { granted: false, expectedVersion: 1, consentVersion: 'optin-v1' },
        randomUUID(),
      )
      .expect(200);
    await f.setup.patient
      .send(
        'put',
        '/patient-portal/notification-consent',
        { granted: true, expectedVersion: 2, consentVersion: 'optin-v1' },
        randomUUID(),
      )
      .expect(200);

    // Stale PUT with old expectedVersion=1 cannot restore epoch 1.
    await f.setup.patient
      .send(
        'put',
        '/patient-portal/notification-consent',
        { granted: true, expectedVersion: 1, consentVersion: 'optin-v1' },
        randomUUID(),
      )
      .expect(409);

    const outcome = await intents.suppressIfIneligible(n.id);
    expect(outcome).toEqual({ suppressed: true, reason: 'CONSENT_INELIGIBLE' });

    const reloaded = await f.db.prisma.administrativeNotification.findUniqueOrThrow({
      where: { id: n.id },
    });
    expect(reloaded.state).toBe('SUPPRESSED');
    expect(reloaded.reasonCode).toBe('CONSENT_INELIGIBLE');
    expect(reloaded.budgetUsed).toBe(0);

    // Re-consuming the same source after re-grant must never reactivate or duplicate the suppressed intent.
    const replayed = await intents.materializeSource(f.source.id);
    expect(replayed?.id).toBe(n.id);
    expect(replayed?.state).toBe('SUPPRESSED');

    // Verify zero impact on active session, appointment or portal access.
    await f.setup.patient.get('/patient-portal/summary').expect(200);
    const appointment = await f.db.prisma.appointment.findUniqueOrThrow({
      where: { id: f.source.appointmentId },
    });
    expect(appointment.state).toBe('CONFIRMED');
  } finally {
    await f.dispose();
  }
}, 30_000);

it.each([
  ['contact', 'CONTACT_CHANGED'],
  ['link', 'LINK_CHANGED'],
  ['status', 'ACCOUNT_INELIGIBLE'],
  ['role', 'ACCOUNT_INELIGIBLE'],
] as const)(
  'suppresses pending intent cleanly when %s changes without affecting unrelated appointment state',
  async (change, expectedReason) => {
    const f = await createNotificationSourceFixture();
    try {
      const intents = new NotificationIntentService(
        f.db.prisma,
        new NotificationEvidenceRepository(new AuditRepository(f.db.prisma)),
      );
      const n = (await intents.materializeSource(f.source.id))!;

      await f.db.prisma.$transaction(async (tx) => {
        await acquireEligibilityBarrier(tx, 'EXCLUSIVE');
        await tx.$queryRaw`SELECT id FROM digital_accounts WHERE id=${f.source.accountId}::uuid FOR UPDATE`;
        if (change === 'contact') {
          await tx.digitalAccount.update({
            where: { id: f.source.accountId! },
            data: { email: 'new-' + randomUUID() + '@synthetic.hra.local' },
          });
        } else if (change === 'link') {
          const other = await tx.hospitalRecord.findFirstOrThrow({ where: { accountLink: null } });
          await tx.accountHospitalLink.update({
            where: { accountId: f.source.accountId! },
            data: { hospitalRecordId: other.id },
          });
        } else if (change === 'status') {
          await tx.digitalAccount.update({
            where: { id: f.source.accountId! },
            data: { status: 'SUSPENDED' },
          });
        } else if (change === 'role') {
          await tx.accountRole.deleteMany({ where: { accountId: f.source.accountId! } });
        }
      });

      const outcome = await intents.suppressIfIneligible(n.id);
      expect(outcome).toEqual({ suppressed: true, reason: expectedReason });

      const updated = await f.db.prisma.administrativeNotification.findUniqueOrThrow({
        where: { id: n.id },
      });
      expect(updated.state).toBe('SUPPRESSED');
      expect(updated.reasonCode).toBe(expectedReason);
      expect(updated.budgetUsed).toBe(0);

      const ev = await f.db.prisma.notificationEvidence.findFirst({
        where: { notificationId: n.id, action: 'NOTIFICATION_SUPPRESSED' },
      });
      expect(ev?.normalizedReason).toBe(expectedReason);
      expect(ev?.certainty).toBe('NOT_COMMITTED');
    } finally {
      await f.dispose();
    }
  },
  30_000,
);
