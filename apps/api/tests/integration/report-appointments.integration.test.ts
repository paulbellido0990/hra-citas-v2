import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { appointmentReport } from '../../src/modules/reports/appointment-report.service.js';
import { authorizeReportAction } from '../../src/modules/reports/reports.routes.js';
import {
  createReportTransaction,
  type ReportSql,
} from '../../src/modules/reports/report-transaction.js';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
  queryOne,
  waitForBlock,
} from './appointments-fixture.js';
import { readAppointmentOracle } from './report-appointments-oracle.js';

it.each([false, true])(
  'classifies the slot at the initial snapshot with session expiry during authorization = %s',
  async (expire) => {
    const f = await createAppointmentsTestDatabase();
    try {
      const future = new Date(Date.now() + 2 * 86_400_000);
      while ([0, 6].includes(future.getUTCDay())) future.setUTCDate(future.getUTCDate() + 1);
      const date = future.toISOString().slice(0, 10);
      const { admission, draft } = await publishedAppointmentFixture(
        f,
        1,
        date,
        new Date(Date.now() - 86_400_000),
      );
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
      const now = await f.connect();
      const blocker = await f.connect();
      const { pid: blockerPid } = await queryOne<{ pid: number }>(
        blocker,
        'SELECT pg_backend_pid() AS pid',
      );
      const session = await f.db.prisma.session.findFirstOrThrow({
        where: { accountId: admission.account.id, status: 'ACTIVE' },
      });
      const actor = {
        session: { sessionId: session.id, accountId: admission.account.id },
      } as Parameters<typeof authorizeReportAction>[1];
      await now.query(
        `UPDATE sessions SET idle_expires_at=clock_timestamp()+interval '2 minutes',
        absolute_expires_at=clock_timestamp()+interval '5 minutes' WHERE id=$1`,
        [session.id],
      );
      await now.query(
        `UPDATE physician_availability
       SET starts_at=clock_timestamp()-interval '1 minute', ends_at=clock_timestamp()+interval '3 hours'
       WHERE physician_id=$1`,
        [draft.physicianId],
      );
      await blocker.query('BEGIN');
      await blocker.query('SELECT id FROM digital_accounts WHERE id=$1 FOR UPDATE', [
        actor.session.accountId,
      ]);
      let observe!: (pid: number) => void;
      const observed = new Promise<number>((resolve) => {
        observe = resolve;
      });
      const { starts, civil } = await queryOne<{ starts: string; civil: string }>(
        now,
        `WITH boundary AS (SELECT clock_timestamp()+interval '300 milliseconds' AS at)
       UPDATE availability_slots SET ends_at=at+(ends_at-starts_at), starts_at=at
       FROM boundary WHERE schedule_id=$1 RETURNING starts_at::text AS starts,
         (starts_at AT TIME ZONE 'America/Lima')::date::text AS civil`,
        [draft.id],
      );
      if (expire) {
        await now.query('UPDATE sessions SET idle_expires_at=$2::timestamptz WHERE id=$1', [
          session.id,
          starts,
        ]);
      }
      const report = createReportTransaction(f.db.pool).run(
        session.id,
        new AbortController().signal,
        async (sql) => {
          const { rows } = await sql.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
          observe(rows[0]!.pid);
          await authorizeReportAction(sql, actor, 'appointments_read');
          return appointmentReport(sql, hra.id, { from: civil, to: civil });
        },
      );
      void report.catch(() => undefined);
      try {
        const waiting = await observed;
        await waitForBlock(now, waiting, blockerPid);
        const timing = await queryOne<{ queryBeforeStart: boolean; backendXmin: boolean }>(
          now,
          `SELECT query_start < $2::timestamptz AS "queryBeforeStart",
         backend_xmin IS NOT NULL AS "backendXmin" FROM pg_stat_activity WHERE pid=$1`,
          [waiting, starts],
        );
        expect(timing).toEqual({ queryBeforeStart: true, backendXmin: true });
        await now.query("SELECT pg_sleep_until($1::timestamptz + interval '1 microsecond')", [
          starts,
        ]);
      } finally {
        await blocker.query('ROLLBACK');
        await report.catch(() => undefined);
      }
      if (expire) {
        await expect(report).rejects.toMatchObject({ statusCode: 401, code: 'UNAUTHENTICATED' });
        return;
      }
      const result = await report;
      expect(result.capacity.values.eligible).toBe(1);
      expect(result.cut).toMatch(/\.\d{6}Z$/);
      expect(
        await queryOne<{ included: boolean }>(
          now,
          'SELECT $1::timestamptz < $2::timestamptz AS included',
          [result.cut, starts],
        ),
      ).toEqual({ included: true });
    } finally {
      await f.dispose();
    }
  },
  60_000,
);

it('uses the last assignment for the census and preserves each reschedule destination', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const { patient, admission, draft, path } = await publishedAppointmentFixture(f);
    const room = await f.db.prisma.consultationRoom.findFirstOrThrow({
      where: { isActive: true, specialtyId: { not: draft.specialtyId } },
    });
    const operator = '/admin/scheduling';
    const physician = (
      await admission
        .send('post', operator + '/physicians', {
          code: 'MED-SYN-REPORT',
          displayName: 'Personal de prueba',
          specialtyIds: [room.specialtyId],
        })
        .expect(201)
    ).body;
    await admission
      .send('put', operator + '/physicians/' + physician.id + '/availability', {
        expectedVersion: physician.version,
        reasonCode: 'SCHEDULE_CORRECTION',
        windows: [{ date: '2026-12-02', startLocal: '08:00', endLocal: '12:00' }],
      })
      .expect(200);
    const alternate = (
      await admission
        .send('post', operator + '/schedules', {
          date: '2026-12-02',
          shiftCode: 'AM',
          physicianId: physician.id,
          specialtyId: room.specialtyId,
          roomId: room.id,
          startLocal: '08:00',
          endLocal: '09:00',
          capacity: 1,
        })
        .expect(201)
    ).body;
    await admission
      .send('post', operator + '/schedules/' + alternate.id + '/publish', {
        expectedVersion: alternate.version,
        reasonCode: 'SCHEDULE_CORRECTION',
      })
      .expect(200);
    const slots = (await patient.get(path).expect(200)).body.items;
    const target = (
      await patient
        .get('/scheduling/availability?date=2026-12-02&physicianId=' + physician.id)
        .expect(200)
    ).body.items[0];
    const booking = (
      await patient
        .send(
          'post',
          '/appointments',
          {
            targetSlotId: slots[0].id,
            confirmed: true,
            modality: 'SIS',
          },
          randomUUID(),
        )
        .expect(201)
    ).body;
    for (const [position, slotId] of [target.id, slots[1].id].entries()) {
      await patient
        .send(
          'post',
          '/appointments/' + booking.appointmentId + '/reschedule',
          {
            targetSlotId: slotId,
            expectedVersion: position + 1,
            confirmed: true,
            reasonCode: 'PATIENT_REQUEST',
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
    await f.db.pool.query(
      `UPDATE sessions SET idle_expires_at=clock_timestamp()+interval '30 minutes',
        absolute_expires_at=clock_timestamp()+interval '1 hour' WHERE account_id=$1`,
      [admission.account.id],
    );
    const from = '2026-12-01';
    const report = async (specialtyId: string) => {
      const { code } = await f.db.prisma.specialty.findUniqueOrThrow({
        where: { id: specialtyId },
      });
      return (
        await admission
          .get('/admin/reports/appointments?from=' + from + '&to=2026-12-02&specialty=' + code)
          .expect(200)
      ).body.report;
    };
    const original = await report(draft.specialtyId);
    const destination = await report(room.specialtyId);
    expect(original.appointments.values.visibleTotal).toBe(1);
    expect(destination.appointments.values.visibleTotal).toBe(0);
    expect(original.rescheduling.values.events).toBe(1);
    expect(destination.rescheduling.values.events).toBe(1);
  } finally {
    await f.dispose();
  }
}, 60_000);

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
    const plans: string[] = [];
    const transaction = createReportTransaction(f.db.pool);
    await transaction.run('fixture-explain', new AbortController().signal, (sql) => {
      const query: ReportSql['query'] = async (text, params) => {
        if (text.includes('LIMIT 50001')) {
          const plan = await sql.query<{ 'QUERY PLAN': string }>('EXPLAIN ' + text, params);
          plans.push(plan.rows.map((row) => row['QUERY PLAN']).join('\n'));
        }
        return sql.query(text, params);
      };
      return appointmentReport({ ...sql, query }, hra.id, { from: date, to: date });
    });
    expect(plans).toHaveLength(3);
    expect(plans.every((plan) => plan.includes('Limit'))).toBe(true);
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
    await createReportTransaction(f.db.pool).run(
      'snapshot-check',
      new AbortController().signal,
      async (sql) => {
        const filters = { from: '2026-12-01', to: '2026-12-01' };
        const before = await appointmentReport(sql, hra.id, filters);
        await f.db.pool.query(
          `INSERT INTO appointment_events
          (id,appointment_id,kind,from_assignment_id,to_assignment_id,actor_account_id,reason_code,recorded_at,correlation_id)
        SELECT gen_random_uuid(),e.appointment_id,e.kind,e.from_assignment_id,e.to_assignment_id,e.actor_account_id,
          e.reason_code,t.at,gen_random_uuid()
        FROM appointment_events e CROSS JOIN (VALUES ('2026-12-01T04:59:59.999999Z'::timestamptz),
          ('2026-12-01T05:00:00.000000Z'),('2026-12-02T04:59:59.999999Z'),('2026-12-02T05:00:00.000000Z')) t(at)
        WHERE e.appointment_id=$1 AND e.kind='RESCHEDULED'`,
          [booking.appointmentId],
        );
        expect((await appointmentReport(sql, hra.id, filters)).rescheduling).toEqual(
          before.rescheduling,
        );
      },
    );
    const after = (await admission.get(url).expect(200)).body.report;
    expect(after.rescheduling.values.events).toBe(3);
  } finally {
    await f.dispose();
  }
}, 60_000);
