import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { expectAppointmentResponse } from '../contract/appointments-openapi-contract.js';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
} from './appointments-fixture.js';
import { schedulingActor } from './scheduling-http-fixture.js';

it('limits a synthetic booking grant to the admitted employee and consumes it once', async () => {
  const db = await createAppointmentsTestDatabase();
  try {
    const { app, admission, patient, other, path } = await publishedAppointmentFixture(db);
    const second = await schedulingActor(app, 'ADMISION_HRA');
    const { items } = (await patient.get(path).expect(200)).body;
    async function issue(holder: typeof patient, targetSlotId: string) {
      const reply = await holder
        .send(
          'post',
          '/appointments/assistance-grants',
          {
            purpose: 'BOOK',
            targetSlotId,
            modality: 'SIS',
            employeeAccountId: admission.account.id,
            confirmed: true,
          },
          randomUUID(),
        )
        .expect(201);
      expectAppointmentResponse(
        'createOwnAssistanceGrant',
        reply,
        201,
        reply.headers['x-correlation-id']!,
      );
      return reply.body.id;
    }
    const grantId = await issue(patient, items[0].id);
    const context = '/admin/appointments/assistance-grants/' + grantId;
    await second.get(context).expect(404);
    const result = await admission.get(context).expect(200);
    expectAppointmentResponse(
      'getAssignedAssistanceContext',
      result,
      200,
      result.headers['x-correlation-id']!,
    );
    expect(result.body.eligibility).toBe('ELIGIBLE');
    const key = randomUUID();
    const input = { grantId, confirmed: true };
    const confirmed = await admission.send('post', '/admin/appointments', input, key).expect(201);
    expectAppointmentResponse(
      'confirmAssistedAppointment',
      confirmed,
      201,
      confirmed.headers['x-correlation-id']!,
    );
    const replay = await admission.send('post', '/admin/appointments', input, key).expect(201);
    expect(replay.headers['idempotency-replayed']).toBe('true');
    await admission.send('post', '/admin/appointments', input, randomUUID()).expect(404);
    const revocable = await issue(other, items[1].id);
    const revoked = await other
      .send('post', '/appointments/assistance-grants/' + revocable + '/revoke', {}, randomUUID())
      .expect(204);
    expectAppointmentResponse(
      'revokeOwnAssistanceGrant',
      revoked,
      204,
      revoked.headers['x-correlation-id']!,
    );
    await admission.get('/admin/appointments/assistance-grants/' + revocable).expect(404);
    await admission
      .send('post', '/admin/appointments', { grantId: revocable, confirmed: true }, randomUUID())
      .expect(404);
  } finally {
    await db.dispose();
  }
}, 35_000);

it('serializes own and assisted booking, preserves consent on failed audit and rejects expired grants', async () => {
  const db = await createAppointmentsTestDatabase();
  try {
    const { admission, patient, other, path, clock } = await publishedAppointmentFixture(db);
    const { items } = (await patient.get(path).expect(200)).body;
    async function grant(holder: typeof patient, slot: string) {
      return (
        await holder
          .send(
            'post',
            '/appointments/assistance-grants',
            {
              purpose: 'BOOK',
              targetSlotId: slot,
              modality: 'SIS',
              employeeAccountId: admission.account.id,
              confirmed: true,
            },
            randomUUID(),
          )
          .expect(201)
      ).body.id as string;
    }
    const competing = await grant(patient, items[0].id);
    const sql = await db.connect();
    await sql.query(`
      CREATE FUNCTION reject_assisted_test_write() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action='APPOINTMENT_CONFIRMED' AND NEW.outcome='SUCCESS' THEN
          RAISE EXCEPTION 'synthetic audit failure';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER reject_assisted_test_write BEFORE INSERT ON security_audit_logs
        FOR EACH ROW EXECUTE FUNCTION reject_assisted_test_write()
    `);
    await admission
      .send('post', '/admin/appointments', { grantId: competing, confirmed: true }, randomUUID())
      .expect(500);
    expect(
      (await db.db.prisma.assistanceGrant.findUniqueOrThrow({ where: { id: competing } }))
        .consumedAt,
    ).toBeNull();
    expect(await db.db.prisma.appointmentOccupancy.count()).toBe(0);
    await sql.query('DROP TRIGGER reject_assisted_test_write ON security_audit_logs');
    const [own, assisted] = await Promise.all([
      patient.send(
        'post',
        '/appointments',
        { targetSlotId: items[0].id, modality: 'SIS', confirmed: true },
        randomUUID(),
      ),
      admission.send(
        'post',
        '/admin/appointments',
        { grantId: competing, confirmed: true },
        randomUUID(),
      ),
    ]);
    expect([own.status, assisted.status].sort()).toEqual([201, 409]);
    expect(await db.db.prisma.appointmentOccupancy.count()).toBe(1);
    expect(
      Boolean(
        (await db.db.prisma.assistanceGrant.findUniqueOrThrow({ where: { id: competing } }))
          .consumedAt,
      ),
    ).toBe(assisted.status === 201);
    const expiring = await grant(other, items[1].id);
    clock.set('2026-12-01T12:15:00Z');
    await db.db.prisma.session.updateMany({
      where: { accountId: admission.account.id },
      data: { idleExpiresAt: new Date('2026-12-01T12:30:00Z') },
    });
    await admission.refreshCsrf();
    await admission
      .send('post', '/admin/appointments', { grantId: expiring, confirmed: true }, randomUUID())
      .expect(404);
  } finally {
    await db.dispose();
  }
}, 35_000);
