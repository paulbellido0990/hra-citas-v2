import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createReferredBookingFixture } from './referrals-scheduling-fixture.js';

let fixture: Awaited<ReturnType<typeof createReferredBookingFixture>>;
beforeAll(async () => {
  fixture = await createReferredBookingFixture();
}, 45_000);
afterAll(async () => await fixture?.dispose());

it('keeps the generic holder booking endpoint closed to REFERRED', async () => {
  const body = {
    targetSlotId: fixture.slot.slotId ?? fixture.slot.id,
    modality: 'REFERRED',
    confirmed: true,
  };
  await fixture.patient.send('post', '/appointments', body, randomUUID()).expect(400);
  expect(await fixture.db.prisma.appointment.count()).toBe(0);
});

it('refuses consent for an ineligible referral without changing the SIS path', async () => {
  const { body } = await fixture.admission
    .send(
      'post',
      '/admin/referrals',
      {
        originId: (await fixture.db.prisma.referralOrigin.findFirstOrThrow()).id,
        folio: 'SYN-REF-PRE-ACCEPT',
        patientId: (
          await fixture.db.prisma.accountHospitalLink.findUniqueOrThrow({
            where: { accountId: fixture.patient.account.id },
          })
        ).hospitalRecordId,
        issueDate: '2026-12-01',
        requestedSpecialtyId: fixture.draft.specialtyId,
        sourceRef: 'SYN-SOURCE-001',
        sourceReceivedAt: fixture.clock.now().toISOString(),
      },
      randomUUID(),
    )
    .expect(201);
  await fixture.patient
    .get('/referrals/' + body.referralId + '/scheduling-options?expectedVersion=1')
    .expect(409);
  const slot = fixture.slot.slotId ?? fixture.slot.id;
  await fixture.patient
    .send(
      'post',
      '/appointments',
      { targetSlotId: slot, modality: 'SIS', confirmed: true },
      randomUUID(),
    )
    .expect(201);
});

it('rejects referred consent at the exact expiry and preserves the booking routes', async () => {
  const f = await createReferredBookingFixture();
  try {
    const ref = await f.accepted('SYN-EXACT-EXPIRY');
    const options = await f.patient
      .get(ref.own + '/scheduling-options?expectedVersion=3')
      .expect(200);
    const grant = await f.patient
      .send(
        'post',
        ref.own + '/scheduling-grants',
        {
          expectedVersion: 3,
          recipientOption: options.body.items[0].recipientOption,
          targetSlotId: f.slot.id,
          confirmed: true,
        },
        randomUUID(),
      )
      .expect(201);
    await f.patient
      .send(
        'post',
        '/appointments/assistance-grants/' + grant.body.grantId + '/revoke',
        {},
        randomUUID(),
      )
      .expect(404);
    const saved = await f.db.prisma.assistanceGrant.findUniqueOrThrow({
      where: { id: grant.body.grantId },
    });
    const actor = saved.employeeAccountId === f.admission.account.id ? f.admission : f.recipient;
    expect(saved.expiresAt.getTime() - saved.confirmedAt.getTime()).toBe(15 * 60_000);
    f.clock.set(saved.expiresAt.toISOString());
    await f.db.prisma.session.updateMany({
      where: { accountId: actor.account.id },
      data: {
        idleExpiresAt: new Date(f.clock.now().getTime() + 10 * 60_000),
      },
    });
    await actor.refreshCsrf();
    const empty = await actor.get('/admin/referrals/assigned-scheduling-grants').expect(200);
    expect(empty.body.items).toEqual([]);
    await actor
      .send(
        'post',
        ref.root + '/schedule',
        {
          expectedVersion: 3,
          grantId: saved.id,
          confirmed: true,
        },
        randomUUID(),
      )
      .expect(404);
    expect(await f.db.prisma.appointment.count()).toBe(0);
    expect(await f.db.prisma.referralSchedulingAttempt.count()).toBe(0);
  } finally {
    await f.dispose();
  }
}, 25_000);

it('preserves distinct specialty and time conflict codes through referred scheduling', async () => {
  const f = await createReferredBookingFixture();
  try {
    const ref = await f.accepted('SYN-DISTINCT-CONFLICTS');
    const { body: offer } = await f.patient.get(f.path).expect(200);
    const { body: options } = await f.patient
      .get(ref.own + '/scheduling-options?expectedVersion=3')
      .expect(200);
    const grant = await f.patient
      .send(
        'post',
        ref.own + '/scheduling-grants',
        {
          expectedVersion: 3,
          recipientOption: options.items[0].recipientOption,
          targetSlotId: offer.items[0].id,
          confirmed: true,
        },
        randomUUID(),
      )
      .expect(201);
    const saved = await f.db.prisma.assistanceGrant.findUniqueOrThrow({
      where: { id: grant.body.grantId },
    });
    const employee = saved.employeeAccountId === f.admission.account.id ? f.admission : f.recipient;
    const ownBook = (targetSlotId: string) =>
      f.patient.send(
        'post',
        '/appointments',
        {
          targetSlotId,
          modality: 'SIS',
          confirmed: true,
        },
        randomUUID(),
      );
    const referredBook = () =>
      employee.send(
        'post',
        ref.root + '/schedule',
        {
          expectedVersion: 3,
          grantId: saved.id,
          confirmed: true,
        },
        randomUUID(),
      );
    const first = await ownBook(offer.items[1].id).expect(201);
    expect((await referredBook().expect(409)).body.code).toBe('PATIENT_SPECIALTY_DATE_CONFLICT');
    await f.patient
      .send(
        'post',
        '/appointments/' + first.body.appointmentId + '/cancel',
        {
          expectedVersion: 1,
          confirmed: true,
        },
        randomUUID(),
      )
      .expect(200);

    const admin = '/admin/scheduling';
    const room = await f.db.prisma.consultationRoom.findFirstOrThrow({
      where: { code: 'CONS-201' },
    });
    expect(room.specialtyId).not.toBe(f.draft.specialtyId);
    const { body: physician } = await f.admission
      .send('post', admin + '/physicians', {
        code: 'MED-SYN-OVERLAP',
        displayName: 'Medico sintetico de otra especialidad',
        specialtyIds: [room.specialtyId],
      })
      .expect(201);
    await f.admission
      .send('put', admin + '/physicians/' + physician.id + '/availability', {
        expectedVersion: physician.version,
        reasonCode: 'SCHEDULE_CORRECTION',
        windows: [{ date: '2026-12-01', startLocal: '08:00', endLocal: '09:00' }],
      })
      .expect(200);
    const { body: draft } = await f.admission
      .send('post', admin + '/schedules', {
        date: '2026-12-01',
        shiftCode: 'AM',
        physicianId: physician.id,
        specialtyId: room.specialtyId,
        roomId: room.id,
        startLocal: '08:00',
        endLocal: '09:00',
        capacity: 1,
      })
      .expect(201);
    await f.admission
      .send('post', admin + '/schedules/' + draft.id + '/publish', {
        expectedVersion: draft.version,
        reasonCode: 'SCHEDULE_CORRECTION',
      })
      .expect(200);
    const overlap = await f.patient
      .get('/scheduling/availability?date=2026-12-01&physicianId=' + physician.id)
      .expect(200);
    await ownBook(overlap.body.items[0].id).expect(201);
    expect((await referredBook().expect(409)).body.code).toBe('PATIENT_TIME_CONFLICT');
    expect(await f.db.prisma.appointment.count({ where: { referralId: ref.id } })).toBe(0);
    expect(
      await f.db.prisma.referralSchedulingAttempt.count({
        where: { referralId: ref.id, status: 'NOT_COMMITTED' },
      }),
    ).toBe(2);
  } finally {
    await f.dispose();
  }
}, 45_000);
