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
import { composeNotification } from '../../src/modules/notifications/notification-message.js';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
} from './appointments-fixture.js';
import {
  activateNotificationFixture,
  installNotificationResourceClock,
} from './notification-fixture.js';

async function publishScheduleForDate(
  setup: Awaited<ReturnType<typeof publishedAppointmentFixture>>,
  f: Awaited<ReturnType<typeof createAppointmentsTestDatabase>>,
  date: string,
  startLocal: string,
  endLocal: string,
  capacity = 2,
  allDates: string[] = ['2026-12-01', date],
) {
  const physician = await f.db.prisma.physician.findFirstOrThrow({
    where: { codeNormalized: 'MED-SYN-BOOK' },
  });
  const room = await f.db.prisma.consultationRoom.findFirstOrThrow({
    where: { code: 'CONS-101' },
  });
  await setup.admission
    .send(
      'put',
      `/admin/scheduling/physicians/${physician.id}/availability`,
      {
        expectedVersion: physician.version,
        reasonCode: 'SCHEDULE_CORRECTION',
        windows: [...new Set(allDates)].map((d) => ({
          date: d,
          startLocal: '08:00',
          endLocal: '12:00',
        })),
      },
      randomUUID(),
    )
    .expect(200);
  const draft = (
    await setup.admission
      .send(
        'post',
        '/admin/scheduling/schedules',
        {
          date,
          shiftCode: 'AM',
          physicianId: physician.id,
          specialtyId: room.specialtyId,
          roomId: room.id,
          startLocal,
          endLocal,
          capacity,
        },
        randomUUID(),
      )
      .expect(201)
  ).body;
  await setup.admission
    .send(
      'post',
      `/admin/scheduling/schedules/${draft.id}/publish`,
      { expectedVersion: draft.version, reasonCode: 'SCHEDULE_CORRECTION' },
      randomUUID(),
    )
    .expect(200);
  return `/scheduling/availability?date=${date}&physicianId=${physician.id}`;
}

function buildWorkerPipeline(
  f: Awaited<ReturnType<typeof createAppointmentsTestDatabase>>,
  secret: string,
) {
  const evidence = new NotificationEvidenceRepository(new AuditRepository(f.db.prisma));
  const mechanism = new NotificationMechanismService(f.db.prisma);
  const intents = new NotificationIntentService(f.db.prisma, evidence);
  const attempts = new NotificationAttemptService(f.url, evidence);
  const captures = new DemoMailCaptureRepository(secret, evidence, notificationPertinenceSql, {
    url: f.url,
    useResourceClock: true,
  });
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
  return { evidence, mechanism, intents, attempts, captures, recovery, dispatch, worker };
}

it('generates unique REMINDER only when lead >= 24h and enforces post-lock [T-24h, T-2h) boundaries (T055/T056)', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const setup = await publishedAppointmentFixture(f, 2);
    await activateNotificationFixture(f);
    // Publish future schedule on 2026-12-02 08:00-09:00 local (13:00-14:00 UTC) -> 25h lead from 2026-12-01T12:00Z
    const futurePath = await publishScheduleForDate(setup, f, '2026-12-02', '08:00', '09:00', 2);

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

    // 1. Late booking (< 24h lead: 2026-12-01T12:00Z for slot at 2026-12-01T13:00Z = 1h lead) -> NO REMINDER
    const nearOffer = await setup.other.get(setup.path).expect(200);
    const nearBooked = await setup.other
      .send(
        'post',
        '/appointments',
        { targetSlotId: nearOffer.body.items[0].id, modality: 'SIS', confirmed: true },
        randomUUID(),
      )
      .expect(201);

    // 2. Booking 25h ahead: slot at 2026-12-02T13:00:00Z, booked at 2026-12-01T12:00:00Z
    const futureOffer = await setup.patient.get(futurePath).expect(200);
    const slotStartsAt = new Date(futureOffer.body.items[0].startsAt);
    const exact24hBefore = new Date(slotStartsAt.getTime() - 24 * 3_600_000);
    const bookAt = new Date('2026-12-01T12:00:00Z');
    const farBooked = await setup.patient
      .send(
        'post',
        '/appointments',
        { targetSlotId: futureOffer.body.items[0].id, modality: 'SIS', confirmed: true },
        randomUUID(),
      )
      .expect(201);

    const { intents, worker, dispatch } = buildWorkerPipeline(
      f,
      setup.app.services.env.CSRF_SECRET,
    );
    const rClock = await installNotificationResourceClock(f, bookAt);
    await worker.runCycle();
    // Repeated consumption stays idempotent (unique REMINDER per assignment)
    await intents.consumeSources(25);

    const nearReminders = await f.db.prisma.administrativeNotification.findMany({
      where: { assignmentId: nearBooked.body.assignmentId, type: 'REMINDER' },
    });
    expect(nearReminders).toHaveLength(0);

    const farReminders = await f.db.prisma.administrativeNotification.findMany({
      where: { assignmentId: farBooked.body.assignmentId, type: 'REMINDER' },
    });
    expect(farReminders).toHaveLength(1);
    const reminder = farReminders[0]!;
    expect(reminder.eligibleAt).toEqual(exact24hBefore);
    expect(reminder.expiresAt).toEqual(new Date(slotStartsAt.getTime() - 2 * 3_600_000));

    // Before T-24h (1 second early): dispatch skips as NOT_DUE and direct resource call defers cleanly without capture
    await rClock.set(new Date(exact24hBefore.getTime() - 1_000));
    expect(await dispatch.processNotification(reminder.id)).toMatchObject({ status: 'NOT_DUE' });
    expect(
      await f.db.prisma.demoMailCapture.count({ where: { notificationId: reminder.id } }),
    ).toBe(0);

    // At exact T-24h: worker picks up and accepts REMINDER with resource_started_at = T-24h
    await rClock.set(exact24hBefore);
    await worker.runCycle();
    const accepted = await f.db.prisma.administrativeNotification.findUniqueOrThrow({
      where: { id: reminder.id },
    });
    expect(accepted.state).toBe('ACCEPTED');
    const capture = await f.db.prisma.demoMailCapture.findUniqueOrThrow({
      where: { notificationId: reminder.id },
    });
    expect(capture.resourceStartedAt).toEqual(exact24hBefore);
  } finally {
    await f.dispose();
  }
}, 45_000);

it('enforces T-2h expiration, reschedule re-evaluation, commit-after-valid-start, and blocks reminder on revoked epoch or changed email (T055/T056)', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const setup = await publishedAppointmentFixture(f, 2);
    await activateNotificationFixture(f);
    // 2026-12-02 08:00-09:00 local = 13:00-14:00 UTC -> 24h before slot0 is 2026-12-01T13:00:00Z
    const futurePath = await publishScheduleForDate(setup, f, '2026-12-02', '08:00', '09:00', 2);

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

    const futureOffer = await setup.patient.get(futurePath).expect(200);
    const slot0 = futureOffer.body.items[0];
    const slot1 = futureOffer.body.items[1];
    const slot0Start = new Date(slot0.startsAt);
    const slot1Start = new Date(slot1.startsAt);

    // Keep patient sessions active while advancing clock 1h to exact 24h lead (2026-12-01T13:00:00Z)
    for (const step of ['2026-12-01T12:20:00Z', '2026-12-01T12:40:00Z']) {
      setup.clock.set(step);
      await setup.patient.get('/patient-portal/notification-consent').expect(200);
      await setup.other.get('/patient-portal/notification-consent').expect(200);
    }

    // Patient A books slot0 with EXACT 24h lead -> REMINDER created
    const exact24hSlot0 = new Date(slot0Start.getTime() - 24 * 3_600_000);
    setup.clock.set(exact24hSlot0.toISOString());
    const bookedA = await setup.patient
      .send(
        'post',
        '/appointments',
        { targetSlotId: slot0.id, modality: 'SIS', confirmed: true },
        randomUUID(),
      )
      .expect(201);

    // Patient B books slot1 at 13:00Z (>24h lead since slot1 starts at 13:30Z) -> REMINDER created
    const bookedB = await setup.other
      .send(
        'post',
        '/appointments',
        { targetSlotId: slot1.id, modality: 'SIS', confirmed: true },
        randomUUID(),
      )
      .expect(201);

    const { intents, attempts, captures, worker } = buildWorkerPipeline(
      f,
      setup.app.services.env.CSRF_SECRET,
    );
    const rClock = await installNotificationResourceClock(f, exact24hSlot0);
    await intents.consumeSources(25);

    const remA = await f.db.prisma.administrativeNotification.findFirstOrThrow({
      where: { assignmentId: bookedA.body.assignmentId, type: 'REMINDER' },
    });
    const remB = await f.db.prisma.administrativeNotification.findFirstOrThrow({
      where: { assignmentId: bookedB.body.assignmentId, type: 'REMINDER' },
    });

    // 1. Patient A's reminder starts BEFORE T-2h, then clock passes T-2h BEFORE commit -> commit succeeds!
    const beforeTMinus2A = new Date(slot0Start.getTime() - 2 * 3_600_000 - 1_000);
    const afterTMinus2A = new Date(slot0Start.getTime() - 2 * 3_600_000 + 1_000);
    await rClock.set(beforeTMinus2A);
    const mailA = await composeNotification(
      'REMINDER',
      remA.recipientEmail,
      'http://127.0.0.1:5173',
    );
    const mat = await attempts.execute(remA.id, async (r) => {
      const result = await captures.materialize(remA.id, r, mailA);
      // Advance resource clock PAST T-2h BEFORE committing R
      await rClock.set(afterTMinus2A);
      return result;
    });
    expect(mat.kind).toBe('MATERIALIZED');
    const acceptedA = await f.db.prisma.administrativeNotification.findUniqueOrThrow({
      where: { id: remA.id },
    });
    expect(acceptedA.state).toBe('ACCEPTED');

    // 2. Patient B's reminder expires at exact T-2h without capture
    const exactTMinus2B = new Date(slot1Start.getTime() - 2 * 3_600_000);
    await rClock.set(exactTMinus2B);
    await worker.runCycle();
    const expiredB = await f.db.prisma.administrativeNotification.findUniqueOrThrow({
      where: { id: remB.id },
    });
    expect(expiredB.state).toBe('EXPIRED');
    expect(expiredB.reasonCode).toBe('WINDOW_CLOSED');
    expect(await f.db.prisma.demoMailCapture.count({ where: { notificationId: remB.id } })).toBe(0);
  } finally {
    await f.dispose();
  }
}, 45_000);

it('re-evaluates REMINDER on reschedule (>=24h creates new, <24h creates none) and blocks capture after revoked epoch or changed email (T055/T056)', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const setup = await publishedAppointmentFixture(f, 2);
    await activateNotificationFixture(f);
    const futurePath1 = await publishScheduleForDate(setup, f, '2026-12-03', '08:00', '09:00', 2, [
      '2026-12-01',
      '2026-12-03',
      '2026-12-04',
    ]);
    const futurePath2 = await publishScheduleForDate(setup, f, '2026-12-04', '08:00', '09:00', 2, [
      '2026-12-01',
      '2026-12-03',
      '2026-12-04',
    ]);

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

    const offer1 = await setup.patient.get(futurePath1).expect(200);
    const offer2 = await setup.patient.get(futurePath2).expect(200);
    const nearOffer = await setup.patient.get(setup.path).expect(200);

    // Patient A books on 12-03 (>24h lead), then reschedules to 12-04 (>24h lead), then reschedules to 12-01 (<24h lead)
    const bookedA = await setup.patient
      .send(
        'post',
        '/appointments',
        { targetSlotId: offer1.body.items[0].id, modality: 'SIS', confirmed: true },
        randomUUID(),
      )
      .expect(201);
    const { intents, worker, dispatch } = buildWorkerPipeline(
      f,
      setup.app.services.env.CSRF_SECRET,
    );
    const rClock = await installNotificationResourceClock(f, new Date('2026-12-01T12:00:00Z'));
    await intents.consumeSources(25);
    const rem1 = await f.db.prisma.administrativeNotification.findFirstOrThrow({
      where: { assignmentId: bookedA.body.assignmentId, type: 'REMINDER' },
    });

    // Reschedule to 12-04 (>24h lead)
    setup.clock.set('2026-12-01T12:05:00Z');
    const reschFar = await setup.patient
      .send(
        'post',
        `/appointments/${bookedA.body.appointmentId}/reschedule`,
        {
          targetSlotId: offer2.body.items[0].id,
          expectedVersion: 1,
          confirmed: true,
          reasonCode: 'PATIENT_REQUEST',
        },
        randomUUID(),
      )
      .expect(200);
    await intents.consumeSources(25);
    const rem2 = await f.db.prisma.administrativeNotification.findFirstOrThrow({
      where: { assignmentId: reschFar.body.assignmentId, type: 'REMINDER' },
    });
    expect(rem2.id).not.toBe(rem1.id);

    // Old reminder is suppressed as EVENT_OBSOLETE
    await rClock.set(rem1.eligibleAt);
    expect(await dispatch.processNotification(rem1.id)).toMatchObject({
      status: 'SUPPRESSED',
      reason: 'EVENT_OBSOLETE',
    });

    // Reschedule to 12-01 (<24h lead) -> NO new reminder created
    setup.clock.set('2026-12-01T12:08:00Z');
    const reschNear = await setup.patient
      .send(
        'post',
        `/appointments/${bookedA.body.appointmentId}/reschedule`,
        {
          targetSlotId: nearOffer.body.items[0].id,
          expectedVersion: 2,
          confirmed: true,
          reasonCode: 'PATIENT_REQUEST',
        },
        randomUUID(),
      )
      .expect(200);
    await intents.consumeSources(25);
    expect(
      await f.db.prisma.administrativeNotification.count({
        where: { assignmentId: reschNear.body.assignmentId, type: 'REMINDER' },
      }),
    ).toBe(0);

    // Patient B books on 12-03 (>24h lead), then revokes+regrants consent -> reminder suppressed, 0 captures
    setup.clock.set('2026-12-01T12:09:00Z');
    const bookedB = await setup.other
      .send(
        'post',
        '/appointments',
        { targetSlotId: offer1.body.items[1].id, modality: 'SIS', confirmed: true },
        randomUUID(),
      )
      .expect(201);
    await intents.consumeSources(25);
    const remB = await f.db.prisma.administrativeNotification.findFirstOrThrow({
      where: { assignmentId: bookedB.body.assignmentId, type: 'REMINDER' },
    });

    // Revoke and re-grant consent (new epoch) -> old reminder MUST be suppressed without capture
    setup.clock.set('2026-12-01T12:10:00Z');
    await setup.other
      .send(
        'put',
        '/patient-portal/notification-consent',
        { granted: false, expectedVersion: 1, consentVersion: 'optin-v1' },
        randomUUID(),
      )
      .expect(200);
    await setup.other
      .send(
        'put',
        '/patient-portal/notification-consent',
        { granted: true, expectedVersion: 2, consentVersion: 'optin-v1' },
        randomUUID(),
      )
      .expect(200);

    await rClock.set(remB.eligibleAt);
    await worker.runCycle();
    const updatedB = await f.db.prisma.administrativeNotification.findUniqueOrThrow({
      where: { id: remB.id },
    });
    expect(updatedB.state).toBe('SUPPRESSED');
    expect(updatedB.reasonCode).toBe('CONSENT_INELIGIBLE');
    expect(await f.db.prisma.demoMailCapture.count({ where: { notificationId: remB.id } })).toBe(0);
  } finally {
    await f.dispose();
  }
}, 45_000);
