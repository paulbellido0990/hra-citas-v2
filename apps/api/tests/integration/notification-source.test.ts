import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
} from './appointments-fixture.js';
import { activateNotificationFixture } from './notification-fixture.js';

async function consent(
  patient: Awaited<ReturnType<typeof publishedAppointmentFixture>>['patient'],
) {
  await patient
    .send(
      'put',
      '/patient-portal/notification-consent',
      { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
      randomUUID(),
    )
    .expect(200);
}

it('captures historical own eligibility atomically, preserves replay identity, and never backfills later consent (T018/T019)', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const setup = await publishedAppointmentFixture(f);
    await activateNotificationFixture(f);
    await consent(setup.patient);
    const offer = await setup.patient.get(setup.path).expect(200),
      key = randomUUID();
    const input = { targetSlotId: offer.body.items[0].id, modality: 'SIS', confirmed: true };
    const booked = await setup.patient.send('post', '/appointments', input, key).expect(201);
    const source = await f.db.prisma.notificationSourceSnapshot.findMany();
    expect(source).toHaveLength(1);
    expect(source[0]).toMatchObject({
      decision: 'ELIGIBLE',
      accountId: setup.patient.account.id,
      verifiedEmail: setup.patient.account.email,
      kind: 'CONFIRMATION',
      appointmentId: booked.body.appointmentId,
    });
    const event = await f.db.prisma.appointmentEvent.findUniqueOrThrow({
      where: { id: source[0]!.sourceEventId },
    });
    expect(source[0]!.eventAt).toEqual(event.recordedAt);
    await setup.patient.send('post', '/appointments', input, key).expect(201);
    expect(await f.db.prisma.notificationSourceSnapshot.findMany()).toEqual(source);
    await setup.other
      .send(
        'post',
        '/appointments',
        { ...input, targetSlotId: offer.body.items[1].id },
        randomUUID(),
      )
      .expect(201);
    const ineligible = await f.db.prisma.notificationSourceSnapshot.findFirstOrThrow({
      where: { decision: 'INELIGIBLE' },
    });
    expect(ineligible.accountId).toBeNull();
    expect(ineligible.verifiedEmail).toBeNull();
    await consent(setup.other);
    expect(
      await f.db.prisma.notificationSourceSnapshot.findUniqueOrThrow({
        where: { id: ineligible.id },
      }),
    ).toEqual(ineligible);
    expect(await f.db.prisma.administrativeNotification.count()).toBe(0);
  } finally {
    await f.dispose();
  }
}, 30_000);

it('directs assisted confirmation only to its consented holder and rolls back booking when source persistence fails', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const setup = await publishedAppointmentFixture(f);
    await activateNotificationFixture(f);
    await consent(setup.patient);
    await consent(setup.other);
    const offer = await setup.patient.get(setup.path).expect(200);
    const grant = await setup.patient
      .send(
        'post',
        '/appointments/assistance-grants',
        {
          purpose: 'BOOK',
          targetSlotId: offer.body.items[0].id,
          modality: 'SIS',
          employeeAccountId: setup.admission.account.id,
          confirmed: true,
        },
        randomUUID(),
      )
      .expect(201);
    await setup.admission
      .send(
        'post',
        '/admin/appointments',
        { grantId: grant.body.id, confirmed: true },
        randomUUID(),
      )
      .expect(201);
    const snapshot = await f.db.prisma.notificationSourceSnapshot.findFirstOrThrow();
    expect(snapshot.accountId).toBe(setup.patient.account.id);
    expect(snapshot.verifiedEmail).not.toBe(setup.admission.account.email);
    const c = await f.connect();
    await c.query(`CREATE FUNCTION reject_source_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'TEST source unavailable'; END $$;
      CREATE TRIGGER reject_source_test BEFORE INSERT ON notification_source_snapshots FOR EACH ROW EXECUTE FUNCTION reject_source_test()`);
    try {
      const failed = await setup.other.send(
        'post',
        '/appointments',
        { targetSlotId: offer.body.items[1].id, modality: 'SIS', confirmed: true },
        randomUUID(),
      );
      expect(failed.status).toBeGreaterThanOrEqual(500);
      expect(await f.db.prisma.appointment.count()).toBe(1);
      expect(await f.db.prisma.appointmentEvent.count({ where: { kind: 'CONFIRMED' } })).toBe(1);
      expect(await f.db.prisma.notificationSourceSnapshot.count()).toBe(1);
    } finally {
      await c.query(
        'DROP TRIGGER reject_source_test ON notification_source_snapshots; DROP FUNCTION reject_source_test()',
      );
    }
  } finally {
    await f.dispose();
  }
}, 30_000);
