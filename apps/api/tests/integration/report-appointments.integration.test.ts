import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
} from './appointments-fixture.js';
import { readAppointmentOracle } from './report-appointments-oracle.js';

it('includes attended and absent visits in the independently reconciled state census', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const { patient, other, admission, draft, path, clock } = await publishedAppointmentFixture(f);
    const { items } = (await patient.get(path).expect(200)).body;
    const visits = [];
    for (const [index, holder] of [patient, other].entries()) {
      visits.push(
        (
          await holder
            .send(
              'post',
              '/appointments',
              {
                targetSlotId: items[index].id,
                modality: 'SIS',
                confirmed: true,
              },
              randomUUID(),
            )
            .expect(201)
        ).body.appointmentId as string,
      );
    }
    await f.db.pool.query(
      "INSERT INTO appointment_outcome_scope(employee_account_id,schedule_id,fixture_ref) VALUES($1,$2,'REPORT_TEST')",
      [admission.account.id, draft.id],
    );
    clock.set('2026-12-01T13:40:00.000Z');
    await f.db.pool.query(
      `UPDATE sessions SET idle_expires_at=clock_timestamp()+interval '30 minutes',
        absolute_expires_at=clock_timestamp()+interval '1 hour' WHERE account_id=$1`,
      [admission.account.id],
    );
    await admission.refreshCsrf();
    for (const [index, result] of ['ATTENDED', 'NO_SHOW'].entries()) {
      await admission
        .send(
          'post',
          '/admin/appointments/' + visits[index] + '/outcome',
          {
            result,
            confirmed: true,
            expectedVersion: 1,
            reasonCode: index === 0 ? 'ATTENDANCE_CONFIRMED' : 'ABSENCE_CONFIRMED',
          },
          randomUUID(),
        )
        .expect(200);
    }
    const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    await f.db.prisma.reportScope.create({
      data: {
        accountId: admission.account.id,
        establishmentId: hra.id,
        action: 'appointments_read',
        generation: randomUUID(),
        updatedAt: new Date(),
      },
    });
    const report = (
      await admission.get('/admin/reports/appointments?from=2026-12-01&to=2026-12-01').expect(200)
    ).body.report;
    const expected = await readAppointmentOracle(f.db.pool);
    expect(expected).toEqual({ CONFIRMED: 0, CANCELLED: 0, ATTENDED: 1, NO_SHOW: 1 });
    expect(report.appointments.values.states).toEqual(expected);
  } finally {
    await f.dispose();
  }
}, 60_000);

it('counts eligible occupied and free future slots, then separates a suppressed occupation', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const future = new Date(Date.now() + 2 * 86_400_000);
    while ([0, 6].includes(future.getUTCDay())) future.setUTCDate(future.getUTCDate() + 1);
    const date = future.toISOString().slice(0, 10);
    const { patient, path, admission } = await publishedAppointmentFixture(
      f,
      2,
      date,
      new Date(Date.now() - 86_400_000),
    );
    const slots = (await patient.get(path).expect(200)).body.items;
    await patient
      .send(
        'post',
        '/appointments',
        { targetSlotId: slots[0].id, modality: 'SIS', confirmed: true },
        randomUUID(),
      )
      .expect(201);
    const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    await f.db.prisma.reportScope.create({
      data: {
        accountId: admission.account.id,
        establishmentId: hra.id,
        action: 'appointments_read',
        generation: randomUUID(),
        updatedAt: new Date(),
      },
    });
    const endpoint = '/admin/reports/appointments?from=' + date + '&to=' + date;
    const capacity = async (filters = '') =>
      (await admission.get(endpoint + filters).expect(200)).body.report.capacity.values;
    expect(await capacity()).toEqual({
      eligible: 2,
      occupied: 1,
      free: 1,
      occupiedOutsideEligible: 0,
      rate: 50,
    });
    const assignment = await f.db.prisma.appointmentAssignment.findFirstOrThrow({
      where: { slotId: slots[0].id },
    });
    await f.db.prisma.appointmentImpact.create({
      data: {
        id: randomUUID(),
        appointmentId: assignment.appointmentId,
        assignmentId: assignment.id,
        causeKind: 'AGENDA',
        causeKey: 'REPORT_TEST',
        effectiveAt: new Date(),
        detectedAt: new Date(),
      },
    });
    expect(
      (await admission.get(endpoint).expect(200)).body.report.appointments.values.openImpacted,
    ).toBe(1);
    expect(
      (await admission.get(endpoint + '&state=CANCELLED').expect(200)).body.report.appointments
        .values.openImpacted,
    ).toBe(0);
    await f.db.pool.query(
      "INSERT INTO slot_suppressions(slot_id,suppressed_at,reason_code) VALUES($1,clock_timestamp(),'REPORT_TEST')",
      [slots[0].id],
    );
    expect(await capacity('&state=CANCELLED&modality=REFERRED')).toEqual({
      eligible: 1,
      occupied: 0,
      free: 1,
      occupiedOutsideEligible: 1,
      rate: 0,
    });
  } finally {
    await f.dispose();
  }
}, 60_000);

it('matches the independent appointment oracle and keeps cancellation and capacity denominators stable', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const { patient, path, admission } = await publishedAppointmentFixture(f);
    const slots = (await patient.get(path).expect(200)).body.items;
    const booking = (
      await patient
        .send(
          'post',
          '/appointments',
          {
            targetSlotId: slots[0].id,
            modality: 'SIS',
            confirmed: true,
          },
          randomUUID(),
        )
        .expect(201)
    ).body;
    const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    await f.db.prisma.reportScope.create({
      data: {
        accountId: admission.account.id,
        establishmentId: hra.id,
        action: 'appointments_read',
        generation: randomUUID(),
        updatedAt: new Date(),
      },
    });
    const oracle = await readAppointmentOracle(f.db.pool);
    expect(oracle.CONFIRMED).toBe(1);
    // Booking uses the schedule fixture clock. The pg report enforces live database expiry.
    await f.db.pool.query(
      `UPDATE sessions SET idle_expires_at=clock_timestamp()+interval '30 minutes',
        absolute_expires_at=clock_timestamp()+interval '1 hour' WHERE account_id=$1`,
      [admission.account.id],
    );
    const url = '/admin/reports/appointments?from=2026-12-01&to=2026-12-01&modality=SIS';
    const unfiltered = (await admission.get(url).expect(200)).body.report;
    const filtered = (await admission.get(url + '&state=CANCELLED').expect(200)).body.report;
    expect(unfiltered.appointments.values).toEqual({
      states: oracle,
      visibleTotal: 1,
      openImpacted: 0,
    });
    expect(filtered.appointments.values.visibleTotal).toBe(0);
    expect(unfiltered.cancellations.values).toEqual({ cancelled: 0, baseTotal: 1, rate: 0 });
    expect(filtered.cancellations.values).toEqual(unfiltered.cancellations.values);
    expect(filtered.capacity.values).toEqual(unfiltered.capacity.values);
    const endpoint = '/appointments/' + booking.appointmentId;
    const reschedule = {
      targetSlotId: slots[1].id,
      expectedVersion: 1,
      confirmed: true,
      reasonCode: 'PATIENT_REQUEST',
    };
    const key = randomUUID();
    await patient.send('post', endpoint + '/reschedule', reschedule, key).expect(200);
    await patient.send('post', endpoint + '/reschedule', reschedule, key).expect(200);
    await patient
      .send('post', endpoint + '/cancel', { expectedVersion: 2, confirmed: true }, randomUUID())
      .expect(200);
    const closed = (await admission.get(url + '&state=CONFIRMED').expect(200)).body.report;
    const all = (await admission.get(url).expect(200)).body.report;
    expect(closed.cancellations.values).toEqual({ cancelled: 1, baseTotal: 1, rate: 100 });
    expect(closed.appointments.values.visibleTotal).toBe(0);
    expect(all.appointments.values.states).toEqual(await readAppointmentOracle(f.db.pool));
    expect(all.appointments.values.states.CANCELLED).toBe(1);
    expect(all.rescheduling.values.events).toBe(1);
    expect(closed.rescheduling).toEqual(all.rescheduling);
  } finally {
    await f.dispose();
  }
}, 60_000);
