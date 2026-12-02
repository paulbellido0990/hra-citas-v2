import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import { notificationPertinenceSql } from '../../src/modules/appointments/appointment-eligibility.js';
import { DemoMailCaptureRepository } from '../../src/modules/notifications/demo-mail-capture.repository.js';
import { NotificationAttemptService } from '../../src/modules/notifications/notification-attempt.service.js';
import { NotificationDispatchService } from '../../src/modules/notifications/notification-dispatch.service.js';
import { NotificationEvidenceRepository } from '../../src/modules/notifications/notification-evidence.repository.js';
import { NotificationIntentService } from '../../src/modules/notifications/notification-intent.service.js';
import { NotificationRecoveryService } from '../../src/modules/notifications/notification-recovery.service.js';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
} from './appointments-fixture.js';
import {
  activateNotificationFixture,
  installNotificationResourceClock,
} from './notification-fixture.js';

it('captures CANCELLED snapshot using cancelled T, suppresses reminders, ignores failed cancels, and never promises open slots (T051/T052)', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const setup = await publishedAppointmentFixture(f, 2);
    await activateNotificationFixture(f);
    await setup.patient
      .send(
        'put',
        '/patient-portal/notification-consent',
        { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
        randomUUID(),
      )
      .expect(200);

    const offer = await setup.patient.get(setup.path).expect(200);
    const booked = await setup.patient
      .send(
        'post',
        '/appointments',
        { targetSlotId: offer.body.items[0].id, modality: 'SIS', confirmed: true },
        randomUUID(),
      )
      .expect(201);

    // Failed cancel (wrong expectedVersion) produces NO CANCELLED snapshot
    await setup.patient
      .send(
        'post',
        `/appointments/${booked.body.appointmentId}/cancel`,
        { expectedVersion: 99, confirmed: true },
        randomUUID(),
      )
      .expect(409);
    expect(
      await f.db.prisma.notificationSourceSnapshot.count({ where: { kind: 'CANCELLED' } }),
    ).toBe(0);

    const evidence = new NotificationEvidenceRepository(new AuditRepository(f.db.prisma));
    const intents = new NotificationIntentService(f.db.prisma, evidence);
    const confirmSource = await f.db.prisma.notificationSourceSnapshot.findFirstOrThrow({
      where: { appointmentId: booked.body.appointmentId, kind: 'CONFIRMATION' },
    });
    const confirmIntent = (await intents.materializeSource(confirmSource.id))!;

    const reminderId = randomUUID();
    await f.db.prisma.$executeRaw`
      INSERT INTO administrative_notifications
        (id,source_snapshot_id,source_event_id,account_id,assignment_id,type,establishment_id,link_id,
         recipient_email,consent_event_id,consent_revision,eligible_at,expires_at,event_at,starts_at,correlation_id)
      SELECT ${reminderId}::uuid,source_snapshot_id,source_event_id,account_id,assignment_id,'REMINDER',establishment_id,link_id,
        recipient_email,consent_event_id,consent_revision,eligible_at,expires_at,event_at,starts_at,correlation_id
      FROM administrative_notifications WHERE id=${confirmIntent.id}::uuid`;

    setup.clock.set('2026-12-01T12:15:00Z');
    await setup.patient
      .send(
        'post',
        `/appointments/${booked.body.appointmentId}/cancel`,
        { expectedVersion: 1, confirmed: true },
        randomUUID(),
      )
      .expect(200);

    const cancelSource = await f.db.prisma.notificationSourceSnapshot.findFirst({
      where: { appointmentId: booked.body.appointmentId, kind: 'CANCELLED' },
    });
    expect(cancelSource).not.toBeNull();
    expect(cancelSource!.decision).toBe('ELIGIBLE');
    expect(cancelSource!.startsAt).toEqual(confirmSource.startsAt);

    const cancelIntent = (await intents.materializeSource(cancelSource!.id))!;
    const expectedExpiry = new Date(
      Math.min(cancelSource!.eventAt.getTime() + 24 * 3_600_000, cancelSource!.startsAt.getTime()),
    );
    expect(cancelIntent.expiresAt).toEqual(expectedExpiry);

    await installNotificationResourceClock(f, new Date('2026-12-01T12:15:00Z'));
    const attempts = new NotificationAttemptService(f.url, evidence);
    const captures = new DemoMailCaptureRepository(
      setup.app.services.env.CSRF_SECRET,
      evidence,
      notificationPertinenceSql,
      { url: f.url, useResourceClock: true },
    );
    const recovery = new NotificationRecoveryService(f.url, evidence, {
      url: f.url,
      useResourceClock: true,
    });
    const dispatch = new NotificationDispatchService(
      f.db.prisma,
      attempts,
      captures,
      recovery,
      'http://127.0.0.1:5173',
      { url: f.url, useResourceClock: true },
      evidence,
    );

    // Pending reminder for cancelled appointment MUST be suppressed
    expect(await dispatch.processNotification(reminderId)).toMatchObject({
      status: 'SUPPRESSED',
      reason: 'EVENT_OBSOLETE',
    });

    // Cancellation notice accepted with generic MIME, no slot-available promise
    expect((await dispatch.processNotification(cancelIntent.id)).status).toBe('ACCEPTED');
    const capture = await f.db.prisma.demoMailCapture.findUniqueOrThrow({
      where: { notificationId: cancelIntent.id },
    });
    const text = Buffer.from(capture.rfc822Bytes).toString('utf8');
    expect(text).toContain('Aviso de cancelacion');
    expect(text).toContain('Este aviso no reserva ni garantiza cupo.');
    expect(text).not.toMatch(/cupo disponible|lista de espera/i);
  } finally {
    await f.dispose();
  }
}, 45_000);
