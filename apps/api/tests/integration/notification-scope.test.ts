import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import { notificationPertinenceSql } from '../../src/modules/appointments/appointment-eligibility.js';
import { DemoMailCaptureRepository } from '../../src/modules/notifications/demo-mail-capture.repository.js';
import { NotificationAttemptService } from '../../src/modules/notifications/notification-attempt.service.js';
import { NotificationDispatchService } from '../../src/modules/notifications/notification-dispatch.service.js';
import { NotificationEvidenceRepository } from '../../src/modules/notifications/notification-evidence.repository.js';
import { NotificationIntentService } from '../../src/modules/notifications/notification-intent.service.js';
import { NotificationMechanismService } from '../../src/modules/notifications/notification-mechanism.service.js';
import { NotificationRecoveryService } from '../../src/modules/notifications/notification-recovery.service.js';
import { NotificationWorker } from '../../src/modules/notifications/notification-worker.js';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
} from './appointments-fixture.js';
import {
  activateNotificationFixture,
  installNotificationResourceClock,
} from './notification-fixture.js';

it('opt-in, slot release, and notices never enroll in a waitlist, hold/offer slots, or trigger freed-slot notices (RF-031 deferred) (T058/T059)', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const setup = await publishedAppointmentFixture(f, 1);
    await activateNotificationFixture(f);

    // Both patient A and patient B opt in to administrative notifications
    for (const actor of [setup.patient, setup.other]) {
      await actor
        .send(
          'put',
          '/patient-portal/notification-consent',
          { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
          randomUUID(),
        )
        .expect(200);
    }

    // No waitlist endpoints exist in the API
    await setup.patient.get('/waitlist').expect(404);
    await setup.patient.get('/patient-portal/waitlist').expect(404);

    // Patient A books the only slot and then cancels it (releasing the slot)
    const offer = await setup.patient.get(setup.path).expect(200);
    const booked = await setup.patient
      .send(
        'post',
        '/appointments',
        { targetSlotId: offer.body.items[0].id, modality: 'SIS', confirmed: true },
        randomUUID(),
      )
      .expect(201);

    setup.clock.set('2026-12-01T12:05:00Z');
    await setup.patient
      .send(
        'post',
        `/appointments/${booked.body.appointmentId}/cancel`,
        { expectedVersion: 1, confirmed: true },
        randomUUID(),
      )
      .expect(200);

    const evidence = new NotificationEvidenceRepository(new AuditRepository(f.db.prisma));
    const mechanism = new NotificationMechanismService(f.db.prisma);
    const intents = new NotificationIntentService(f.db.prisma, evidence);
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
    const worker = new NotificationWorker(f.db.prisma, mechanism, intents, dispatch, {
      url: f.url,
      useResourceClock: true,
    });
    await installNotificationResourceClock(f, new Date('2026-12-01T12:05:00Z'));
    await worker.runCycle();

    // Patient B (opted-in bystander) receives ZERO snapshots, intents, captures, or automatic bookings
    expect(
      await f.db.prisma.notificationSourceSnapshot.count({
        where: { accountId: setup.other.account.id },
      }),
    ).toBe(0);
    expect(
      await f.db.prisma.administrativeNotification.count({
        where: { accountId: setup.other.account.id },
      }),
    ).toBe(0);
    const otherLink = await f.db.prisma.accountHospitalLink.findFirstOrThrow({
      where: { accountId: setup.other.account.id },
    });
    expect(
      await f.db.prisma.appointment.count({
        where: { patientId: otherLink.hospitalRecordId },
      }),
    ).toBe(0);

    // The released slot remains completely free (no automatic hold or reservation)
    expect(await f.db.prisma.appointmentOccupancy.count()).toBe(0);

    // Patient A's CANCELLED MIME never promises or reserves any slot
    const cancelNotice = await f.db.prisma.administrativeNotification.findFirstOrThrow({
      where: { accountId: setup.patient.account.id, type: 'CANCELLED' },
    });
    const cancelCapture = await f.db.prisma.demoMailCapture.findUniqueOrThrow({
      where: { notificationId: cancelNotice.id },
    });
    const mime = Buffer.from(cancelCapture.rfc822Bytes).toString('utf8');
    expect(mime).toContain('Este aviso no reserva ni garantiza cupo.');
    expect(mime).not.toMatch(/lista de espera|cupo liberado|reserva autom/i);

    // Verify no waitlist tables exist in public schema
    const waitlistTables = await f.db.prisma.$queryRaw<{ tablename: string }[]>`
      SELECT tablename FROM pg_tables
      WHERE schemaname='public' AND tablename ~* '(waitlist|lista_espera|slot_offer)'`;
    expect(waitlistTables).toHaveLength(0);
  } finally {
    await f.dispose();
  }
}, 45_000);
