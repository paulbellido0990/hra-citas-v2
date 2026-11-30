import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { expectAppointmentResponse } from '../contract/appointments-openapi-contract.js';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
  queryOne,
  waitForBlockedTransactions,
} from './appointments-fixture.js';
import { schedulingActor } from './scheduling-http-fixture.js';

it('lists only the explicit admission scope and permits attendance exactly at start and absence exactly at end', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const { patient, other, admission, draft, path, clock, app } =
      await publishedAppointmentFixture(f);
    const unrelated = await schedulingActor(app, 'ADMISION_HRA');
    const pending = await schedulingActor(app, 'ADMISION_HRA', 'MFA_PENDING');
    const slots = (await patient.get(path).expect(200)).body.items;
    const book = async (holder: typeof patient, slotIndex: number) =>
      (
        await holder
          .send(
            'post',
            '/appointments',
            {
              targetSlotId: slots[slotIndex].id,
              modality: 'SIS',
              confirmed: true,
            },
            randomUUID(),
          )
          .expect(201)
      ).body;
    const a = await book(patient, 0);
    const b = await book(other, 1);
    const sql = await f.connect();
    await sql.query(
      'INSERT INTO appointment_outcome_scope(employee_account_id,schedule_id,fixture_ref) VALUES ($1,$2,$3)',
      [admission.account.id, draft.id, 'OUTCOME_TEST'],
    );
    const list = await admission.get('/admin/appointments?limit=1').expect(200);
    expectAppointmentResponse(
      'listAdmissionAppointments',
      list,
      200,
      list.headers['x-correlation-id']!,
    );
    expect(list.body.items).toHaveLength(1);
    const more = await admission
      .get('/admin/appointments?limit=1&cursor=' + list.body.nextCursor)
      .expect(200);
    expect([list.body.items[0].appointmentId, more.body.items[0].appointmentId].sort()).toEqual(
      [a.appointmentId, b.appointmentId].sort(),
    );
    expect((await unrelated.get('/admin/appointments').expect(200)).body.items).toEqual([]);
    await pending.get('/admin/appointments').expect(401);
    const send = (actor: typeof admission, entry: typeof a, result: 'ATTENDED' | 'NO_SHOW') =>
      actor.send(
        'post',
        '/admin/appointments/' + entry.appointmentId + '/outcome',
        {
          result,
          confirmed: true,
          expectedVersion: 1,
          reasonCode: result === 'ATTENDED' ? 'ATTENDANCE_CONFIRMED' : 'ABSENCE_CONFIRMED',
        },
        randomUUID(),
      );
    await send(unrelated, a, 'ATTENDED').expect(404);
    await send(admission, a, 'ATTENDED').expect(409);
    const now = async (iso: string) => {
      clock.set(iso);
      await f.db.prisma.session.updateMany({
        where: { accountId: admission.account.id },
        data: { idleExpiresAt: new Date(clock.now().getTime() + 15 * 60_000) },
      });
      await admission.refreshCsrf();
    };
    await now('2026-12-01T12:59:59.999Z');
    await send(admission, a, 'ATTENDED').expect(409);
    await now('2026-12-01T13:00:00.000Z');
    const attended = await send(admission, a, 'ATTENDED').expect(200);
    expectAppointmentResponse(
      'recordAppointmentOutcome',
      attended,
      200,
      attended.headers['x-correlation-id']!,
    );
    expect(attended.body.outcome).toBe('ATTENDED');
    await now('2026-12-01T13:39:59.999Z');
    await send(admission, b, 'NO_SHOW').expect(409);
    await now('2026-12-01T13:40:00.000Z');
    expect((await send(admission, b, 'NO_SHOW').expect(200)).body.outcome).toBe('NO_SHOW');
    expect(await f.db.prisma.appointmentOccupancy.count()).toBe(0);
  } finally {
    await f.dispose();
  }
}, 35_000);

it('keeps administrative results atomic, checks active impacts, and authorizes before every replay', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const { patient, admission, draft, path, clock } = await publishedAppointmentFixture(f);
    const { items } = (await patient.get(path).expect(200)).body;
    const a = (
      await patient
        .send(
          'post',
          '/appointments',
          {
            targetSlotId: items[0].id,
            modality: 'SIS',
            confirmed: true,
          },
          randomUUID(),
        )
        .expect(201)
    ).body;
    const sql = await f.connect();
    const scope = { employeeAccountId: admission.account.id, scheduleId: draft.id };
    await f.db.prisma.outcomeScope.create({ data: { ...scope, fixtureRef: 'OUTCOME_ATOMIC' } });
    const reasonCode = 'ATTENDANCE_CONFIRMED';
    const uri = '/admin/appointments/' + a.appointmentId + '/outcome';
    const attempt = (key: string) =>
      admission.send(
        'post',
        uri,
        {
          result: 'ATTENDED',
          expectedVersion: 1,
          reasonCode,
          confirmed: true,
        },
        key,
      );

    const block = (
      await admission
        .send('post', '/admin/scheduling/exceptions', {
          date: '2026-12-01',
          startLocal: '08:00',
          endLocal: '08:20',
          targetType: 'SCHEDULE',
          targetId: draft.id,
          reasonCode: 'ABSENCE',
        })
        .expect(201)
    ).body;
    async function at(time: string) {
      clock.set(time);
      await f.db.prisma.session.updateMany({
        where: { accountId: admission.account.id },
        data: {
          idleExpiresAt: new Date(clock.now().getTime() + 10 * 60_000),
        },
      });
      await admission.refreshCsrf();
    }
    await at('2026-12-01T13:00:00Z');
    expect((await attempt(randomUUID()).expect(409)).body.code).toBe('APPOINTMENT_NOT_ATTENDABLE');

    // Resolve this fixture's incidence through the holder's authorization just before start.
    await at('2026-12-01T12:59:55Z');
    await f.db.prisma.session.updateMany({
      where: { accountId: patient.account.id },
      data: {
        idleExpiresAt: new Date('2026-12-01T13:05:00Z'),
      },
    });
    await patient.refreshCsrf();
    await admission
      .send('post', '/admin/scheduling/exceptions/' + block.id + '/end', {
        reasonCode: 'SCHEDULE_CORRECTION',
      })
      .expect(200);
    const impact = await f.db.prisma.appointmentImpact.findFirstOrThrow();
    const grant = (
      await patient
        .send(
          'post',
          '/appointments/assistance-grants',
          {
            purpose: 'IMPACT_RESOLVE',
            appointmentId: a.appointmentId,
            sourceAssignmentId: a.assignmentId,
            targetSlotId: items[0].id,
            modality: 'SIS',
            expectedVersion: 1,
            confirmed: true,
            employeeAccountId: admission.account.id,
            impactIds: [impact.id],
          },
          randomUUID(),
        )
        .expect(201)
    ).body;
    await admission
      .send(
        'post',
        '/admin/appointments/' + a.appointmentId + '/resolve-impact',
        {
          grantId: grant.id,
          expectedVersion: 1,
          reasonCode: 'SCHEDULE_IMPACT',
          confirmed: true,
        },
        randomUUID(),
      )
      .expect(200);

    await at('2026-12-01T13:00:01Z');
    const submit = (key: string, result: 'ATTENDED' | 'NO_SHOW' = 'ATTENDED') =>
      admission.send(
        'post',
        uri,
        {
          result,
          expectedVersion: 2,
          reasonCode: result === 'ATTENDED' ? reasonCode : 'ABSENCE_CONFIRMED',
          confirmed: true,
        },
        key,
      );
    await sql.query(`
      CREATE FUNCTION fail_outcome_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action='APPOINTMENT_OUTCOME_RECORDED' AND NEW.outcome='SUCCESS' THEN
          RAISE EXCEPTION 'synthetic outcome audit failure';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER fail_outcome_audit BEFORE INSERT ON security_audit_logs
        FOR EACH ROW EXECUTE FUNCTION fail_outcome_audit()
    `);
    const failed = await submit(randomUUID()).expect(500);
    expect(await f.db.prisma.appointmentOccupancy.count()).toBe(1);
    expect(await f.db.prisma.appointmentEvent.count({ where: { kind: 'ATTENDED' } })).toBe(0);
    expect(
      await f.db.prisma.securityAuditLog.count({
        where: { correlationId: failed.headers['x-correlation-id'], outcome: 'FAILED' },
      }),
    ).toBe(1);
    await sql.query('DROP TRIGGER fail_outcome_audit ON security_audit_logs');

    const observer = await f.connect();
    const { pid } = await queryOne<{ pid: number }>(sql, 'SELECT pg_backend_pid() AS pid');
    await sql.query('BEGIN');
    await sql.query('SELECT id FROM hra_establishment WHERE singleton_key=1 FOR UPDATE');
    const blocked = submit(randomUUID()).then((reply) => reply);
    try {
      await waitForBlockedTransactions(observer, pid, 1);
      await sql.query(
        'DELETE FROM appointment_outcome_scope WHERE employee_account_id=$1 AND schedule_id=$2',
        [scope.employeeAccountId, scope.scheduleId],
      );
      await sql.query('COMMIT');
    } finally {
      await sql.query('ROLLBACK');
      await Promise.allSettled([blocked]);
    }
    expect((await blocked).status).toBe(404);
    expect(await f.db.prisma.appointmentOccupancy.count()).toBe(1);
    await f.db.prisma.outcomeScope.create({ data: { ...scope, fixtureRef: 'OUTCOME_ATOMIC' } });
    const keys = [randomUUID(), randomUUID()];
    await at('2026-12-01T13:20:00Z');
    const outcomes = ['ATTENDED', 'NO_SHOW'] as const;
    const both = await Promise.all(keys.map((key, index) => submit(key, outcomes[index]!)));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = both.findIndex((r) => r.status === 200);
    expect(both[winner]?.body.outcome).toBe(outcomes[winner]);
    const replay = await submit(keys[winner]!, outcomes[winner]!).expect(200);
    expect(replay.headers['idempotency-replayed']).toBe('true');
    expect(replay.body).toEqual(both[winner]!.body);
    await f.db.prisma.outcomeScope.delete({ where: { employeeAccountId_scheduleId: scope } });
    await submit(keys[winner]!, outcomes[winner]!).expect(404);
    expect(
      await f.db.prisma.appointmentEvent.count({ where: { kind: { in: [...outcomes] } } }),
    ).toBe(1);
    expect(await f.db.prisma.appointmentOccupancy.count()).toBe(0);
  } finally {
    await f.dispose();
  }
}, 35_000);
