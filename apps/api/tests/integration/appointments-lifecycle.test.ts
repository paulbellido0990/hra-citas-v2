import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { expectAppointmentResponse } from '../contract/appointments-openapi-contract.js';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
} from './appointments-fixture.js';

it('keeps identity and history on a move, protects ownership and releases the slot on cancellation', async () => {
  const db = await createAppointmentsTestDatabase();
  try {
    const { patient, other, path } = await publishedAppointmentFixture(db);
    const slots = (await patient.get(path).expect(200)).body.items;
    const a = (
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
    const root = '/appointments/' + a.appointmentId;
    await other.get(root).expect(404);
    const page = await patient.get('/appointments?limit=1').expect(200);
    expectAppointmentResponse('listOwnAppointments', page, 200, page.headers['x-correlation-id']!);
    expect(page.body.items[0].appointmentId).toBe(a.appointmentId);
    const payload = {
      targetSlotId: slots[1].id,
      expectedVersion: 1,
      confirmed: true,
      reasonCode: 'PATIENT_REQUEST',
    };
    await other.send('post', root + '/reschedule', payload, randomUUID()).expect(404);
    const move = await patient
      .send('post', root + '/reschedule', payload, randomUUID())
      .expect(200);
    expectAppointmentResponse(
      'rescheduleOwnAppointment',
      move,
      200,
      move.headers['x-correlation-id']!,
    );
    expect(move.body).toMatchObject({
      appointmentId: a.appointmentId,
      version: 2,
      outcome: 'RESCHEDULED',
    });
    expect(move.body.ticketId).not.toBe(a.ticketId);
    expect((await patient.get(root + '/tickets/' + a.ticketId).expect(200)).body.validity).toBe(
      'HISTORICAL',
    );
    const detail = await patient.get(root).expect(200);
    expectAppointmentResponse(
      'getOwnAppointment',
      detail,
      200,
      detail.headers['x-correlation-id']!,
    );
    expect(detail.body.history.map((event: { kind: string }) => event.kind).sort()).toEqual([
      'CONFIRMED',
      'RESCHEDULED',
    ]);
    const closed = await patient
      .send('post', root + '/cancel', { expectedVersion: 2, confirmed: true }, randomUUID())
      .expect(200);
    expectAppointmentResponse(
      'cancelOwnAppointment',
      closed,
      200,
      closed.headers['x-correlation-id']!,
    );
    expect((await patient.get(path).expect(200)).body.total).toBe(2);
  } finally {
    await db.dispose();
  }
}, 35_000);

it('rolls back an unsuccessful move and admits only one holder mutation before the cutoff', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const { patient, path, clock } = await publishedAppointmentFixture(f);
    const slots = (await patient.get(path).expect(200)).body.items;
    const a = (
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
    const base = '/appointments/' + a.appointmentId;
    const move = {
      targetSlotId: slots[1].id,
      expectedVersion: 1,
      confirmed: true,
      reasonCode: 'PATIENT_REQUEST',
    };
    const cancel = { expectedVersion: 1, confirmed: true };
    const sql = await f.connect();
    await sql.query(`
      CREATE FUNCTION reject_appointment_move_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action='APPOINTMENT_RESCHEDULED' AND NEW.outcome='SUCCESS' THEN
          RAISE EXCEPTION 'synthetic move audit failure';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER reject_appointment_move_audit BEFORE INSERT ON security_audit_logs
        FOR EACH ROW EXECUTE FUNCTION reject_appointment_move_audit()
    `);
    await patient.send('post', base + '/reschedule', move, randomUUID()).expect(500);
    const original = await f.db.prisma.appointmentOccupancy.findUniqueOrThrow({
      where: { appointmentId: a.appointmentId },
    });
    expect(original.assignmentId).toBe(a.assignmentId);
    expect(await f.db.prisma.appointmentAssignment.count()).toBe(1);
    await sql.query('DROP TRIGGER reject_appointment_move_audit ON security_audit_logs');

    clock.set('2026-12-01T12:59:59.999Z');
    await f.db.prisma.session.updateMany({
      where: { accountId: patient.account.id },
      data: { idleExpiresAt: new Date('2026-12-01T13:15:00Z') },
    });
    await patient.refreshCsrf();
    const [moved, cancelled] = await Promise.all([
      patient.send('post', base + '/reschedule', move, randomUUID()),
      patient.send('post', base + '/cancel', cancel, randomUUID()),
    ]);
    expect([moved.status, cancelled.status].sort()).toEqual([200, 409]);
    const loser = moved.status === 409 ? moved : cancelled;
    expect(loser.body.code).toBe('VERSION_CONFLICT');
    expect(
      (await f.db.prisma.appointment.findUniqueOrThrow({ where: { id: a.appointmentId } })).version,
    ).toBe(2);
  } finally {
    await f.dispose();
  }
}, 35_000);

it('preserves one destination under concurrent moves and protects a foreign cursor', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const { patient, other, path, clock } = await publishedAppointmentFixture(f, 3);
    const slots = (await patient.get(path).expect(200)).body.items;
    const a = (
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
    await other.get('/appointments?cursor=' + a.appointmentId).expect(404);
    const root = '/appointments/' + a.appointmentId;
    const attempt = (targetSlotId: string, key: string) =>
      patient.send(
        'post',
        root + '/reschedule',
        {
          targetSlotId,
          expectedVersion: 1,
          confirmed: true,
          reasonCode: 'PATIENT_REQUEST',
        },
        key,
      );
    const keys = [randomUUID(), randomUUID()];
    const [left, right] = await Promise.all([
      attempt(slots[1].id, keys[0]!),
      attempt(slots[2].id, keys[1]!),
    ]);
    expect([left.status, right.status].sort()).toEqual([200, 409]);
    const winner = left.status === 200 ? left : right;
    const key = left.status === 200 ? keys[0]! : keys[1]!;
    const occupied = await f.db.prisma.appointmentOccupancy.findUniqueOrThrow({
      where: { appointmentId: a.appointmentId },
    });
    expect(occupied.assignmentId).toBe(winner.body.assignmentId);
    expect((await attempt(occupied.slotId, key).expect(200)).body).toEqual(winner.body);
    const exactly = occupied.startsAt.getTime();
    for (const at of [exactly, exactly + 1]) {
      const now = new Date(at);
      clock.set(now.toISOString());
      await f.db.prisma.session.updateMany({
        where: { accountId: patient.account.id },
        data: { idleExpiresAt: new Date(at + 60_000) },
      });
      await patient.refreshCsrf();
      const abort = await patient
        .send('post', root + '/cancel', { expectedVersion: 2, confirmed: true }, randomUUID())
        .expect(409);
      expect(abort.body.code).toBe('APPOINTMENT_ALREADY_STARTED');
    }
    expect(await f.db.prisma.appointmentOccupancy.count()).toBe(1);
  } finally {
    await f.dispose();
  }
}, 35_000);
