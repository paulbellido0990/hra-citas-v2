import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import { notificationPertinenceSql } from '../../src/modules/appointments/appointment-eligibility.js';
import { sweepAppointmentImpacts } from '../../src/modules/appointments/appointment-impact-sweep.js';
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

it('captures direct schedule withdrawal IMPACT, invalidates reminder, and keeps reminder suppressed after resume (T053/T054)', async () => {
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

    // Withdraw published schedule -> direct registerAppointmentImpacts
    setup.clock.set('2026-12-01T12:05:00Z');
    const withdrawn = await setup.admission
      .send(
        'post',
        `/admin/scheduling/schedules/${setup.draft.id}/withdraw`,
        { expectedVersion: 2, reasonCode: 'SCHEDULE_CORRECTION' },
        randomUUID(),
      )
      .expect(200);

    const impactSource = await f.db.prisma.notificationSourceSnapshot.findFirst({
      where: { appointmentId: booked.body.appointmentId, kind: 'IMPACT' },
    });
    expect(impactSource).not.toBeNull();
    expect(impactSource!.decision).toBe('ELIGIBLE');
    expect(impactSource!.impactEffectiveAt).toEqual(impactSource!.eventAt);

    await installNotificationResourceClock(f, new Date('2026-12-01T12:05:00Z'));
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

    // Reminder invalidated by open impact
    expect(await dispatch.processNotification(reminderId)).toMatchObject({
      status: 'SUPPRESSED',
      reason: 'EVENT_OBSOLETE',
    });

    // IMPACT notice accepted with generic text (not cancellation)
    const impactIntent = (await intents.materializeSource(impactSource!.id))!;
    expect((await dispatch.processNotification(impactIntent.id)).status).toBe('ACCEPTED');
    const capture = await f.db.prisma.demoMailCapture.findUniqueOrThrow({
      where: { notificationId: impactIntent.id },
    });
    const text = Buffer.from(capture.rfc822Bytes).toString('utf8');
    expect(text).toContain('Aviso de afectacion');
    expect(text).not.toContain('Aviso de cancelacion');

    // Re-publishing the withdrawn schedule does NOT revive the suppressed reminder
    setup.clock.set('2026-12-01T12:06:00Z');
    await setup.admission
      .send(
        'post',
        `/admin/scheduling/schedules/${setup.draft.id}/publish`,
        { expectedVersion: withdrawn.body.version, reasonCode: 'SCHEDULE_CORRECTION' },
        randomUUID(),
      )
      .expect(200);
    expect(await dispatch.processNotification(reminderId)).toMatchObject({
      status: 'TERMINAL',
      state: 'SUPPRESSED',
    });
  } finally {
    await f.dispose();
  }
}, 45_000);

it('captures sweep IMPACT with impact_effective_at distinct from detection E and marks already-resolved sweep impacts INELIGIBLE', async () => {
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

    // Book a second appointment (other patient) and cancel it AFTER expiryAt (12:10Z) but BEFORE sweep detects it (12:30Z)
    await setup.other
      .send(
        'put',
        '/patient-portal/notification-consent',
        { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
        randomUUID(),
      )
      .expect(200);
    const booked2 = await setup.other
      .send(
        'post',
        '/appointments',
        { targetSlotId: offer.body.items[1].id, modality: 'SIS', confirmed: true },
        randomUUID(),
      )
      .expect(201);
    const expiryAt = new Date('2026-12-01T12:10:00Z');
    const detectedAt = new Date('2026-12-01T12:30:00Z');
    setup.clock.set('2026-12-01T12:15:00Z');
    await setup.other
      .send(
        'post',
        `/appointments/${booked2.body.appointmentId}/cancel`,
        { expectedVersion: 1, confirmed: true },
        randomUUID(),
      )
      .expect(200);

    // Create a policy expiry gap at 12:10Z while sweep runs later at 12:30Z
    await f.db.prisma.schedulingPolicyRevision.updateMany({
      data: { effectiveUntil: expiryAt },
    });
    await f.db.prisma
      .$executeRaw`UPDATE appointment_impact_checkpoints SET scanned_through='2026-12-01T12:00:00Z' WHERE scope='HRA'`;

    await sweepAppointmentImpacts(
      f.db.prisma,
      setup.app.services.auditRepository,
      () => detectedAt,
      setup.app.services.notificationSource,
    );

    const sweepSource = await f.db.prisma.notificationSourceSnapshot.findFirst({
      where: { appointmentId: booked.body.appointmentId, kind: 'IMPACT' },
    });
    expect(sweepSource).not.toBeNull();
    expect(sweepSource!.decision).toBe('ELIGIBLE');
    expect(sweepSource!.impactEffectiveAt).toEqual(expiryAt);
    expect(sweepSource!.eventAt).toEqual(detectedAt);

    const resolvedSweepSource = await f.db.prisma.notificationSourceSnapshot.findFirst({
      where: { appointmentId: booked2.body.appointmentId, kind: 'IMPACT' },
    });
    expect(resolvedSweepSource).not.toBeNull();
    expect(resolvedSweepSource!.decision).toBe('INELIGIBLE');
    expect(resolvedSweepSource!.reasonCode).toBe('EVENT_OBSOLETE');
    expect(resolvedSweepSource!.impactEffectiveAt).toEqual(expiryAt);

    // Re-running sweep later does NOT duplicate or rejuvenate E
    const later = new Date('2026-12-01T12:45:00Z');
    await sweepAppointmentImpacts(
      f.db.prisma,
      setup.app.services.auditRepository,
      () => later,
      setup.app.services.notificationSource,
    );
    expect(
      await f.db.prisma.notificationSourceSnapshot.count({
        where: { appointmentId: booked.body.appointmentId, kind: 'IMPACT' },
      }),
    ).toBe(1);
  } finally {
    await f.dispose();
  }
}, 45_000);
