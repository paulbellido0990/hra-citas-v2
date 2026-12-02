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

it('captures RESCHEDULED snapshot with new assignment E/T, invalidates old reminders, and ignores failed reschedules (T049/T050)', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const setup = await publishedAppointmentFixture(f, 3);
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

    // Failed reschedule (stale expectedVersion=99) produces NO RESCHEDULED snapshot
    await setup.patient
      .send(
        'post',
        `/appointments/${booked.body.appointmentId}/reschedule`,
        {
          targetSlotId: offer.body.items[1].id,
          expectedVersion: 99,
          confirmed: true,
          reasonCode: 'PATIENT_REQUEST',
        },
        randomUUID(),
      )
      .expect(409);
    expect(
      await f.db.prisma.notificationSourceSnapshot.count({ where: { kind: 'RESCHEDULED' } }),
    ).toBe(0);

    const evidence = new NotificationEvidenceRepository(new AuditRepository(f.db.prisma));
    const intents = new NotificationIntentService(f.db.prisma, evidence);
    const confirmSource = await f.db.prisma.notificationSourceSnapshot.findFirstOrThrow({
      where: { appointmentId: booked.body.appointmentId, kind: 'CONFIRMATION' },
    });
    const confirmIntent = (await intents.materializeSource(confirmSource.id))!;

    // Insert a pending REMINDER for the old assignment (ordinal 1)
    const oldReminderId = randomUUID();
    await f.db.prisma.$executeRaw`
      INSERT INTO administrative_notifications
        (id,source_snapshot_id,source_event_id,account_id,assignment_id,type,establishment_id,link_id,
         recipient_email,consent_event_id,consent_revision,eligible_at,expires_at,event_at,starts_at,correlation_id)
      SELECT ${oldReminderId}::uuid,source_snapshot_id,source_event_id,account_id,assignment_id,'REMINDER',establishment_id,link_id,
        recipient_email,consent_event_id,consent_revision,eligible_at,expires_at,event_at,starts_at,correlation_id
      FROM administrative_notifications WHERE id=${confirmIntent.id}::uuid`;

    // Consolidate reschedule to slot 1
    setup.clock.set('2026-12-01T12:10:00Z');
    const rescheduled = await setup.patient
      .send(
        'post',
        `/appointments/${booked.body.appointmentId}/reschedule`,
        {
          targetSlotId: offer.body.items[1].id,
          expectedVersion: 1,
          confirmed: true,
          reasonCode: 'PATIENT_REQUEST',
        },
        randomUUID(),
      )
      .expect(200);

    // Must capture RESCHEDULED snapshot for the new assignment
    const reschedSource = await f.db.prisma.notificationSourceSnapshot.findFirst({
      where: { appointmentId: booked.body.appointmentId, kind: 'RESCHEDULED' },
    });
    expect(reschedSource).not.toBeNull();
    expect(reschedSource!.assignmentId).toBe(rescheduled.body.assignmentId);
    expect(reschedSource!.decision).toBe('ELIGIBLE');

    await installNotificationResourceClock(f, new Date('2026-12-01T12:10:00Z'));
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

    // Old reminder for superseded assignment MUST be suppressed (EVENT_OBSOLETE), zero capture
    const oldOutcome = await dispatch.processNotification(oldReminderId);
    expect(oldOutcome).toMatchObject({ status: 'SUPPRESSED', reason: 'EVENT_OBSOLETE' });
    expect(
      await f.db.prisma.demoMailCapture.count({ where: { notificationId: oldReminderId } }),
    ).toBe(0);

    // New RESCHEDULED intent materializes cleanly with generic MIME
    const reschedIntent = (await intents.materializeSource(reschedSource!.id))!;
    const newOutcome = await dispatch.processNotification(reschedIntent.id);
    expect(newOutcome.status).toBe('ACCEPTED');
    const capture = await f.db.prisma.demoMailCapture.findUniqueOrThrow({
      where: { notificationId: reschedIntent.id },
    });
    const text = Buffer.from(capture.rfc822Bytes).toString('utf8');
    expect(text).toContain('Aviso de reprogramacion');
    expect(text).not.toContain(booked.body.appointmentId);
  } finally {
    await f.dispose();
  }
}, 45_000);
