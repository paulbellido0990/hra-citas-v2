import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { schedulingOrigin } from './scheduling-http-fixture.js';
import { expect, it } from 'vitest';
import { expectAppointmentResponse } from '../contract/appointments-openapi-contract.js';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
} from './appointments-fixture.js';

it('confirms a synthetic patient, removes the slot from the offer and isolates the ticket', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const { patient, other, path, app, clock } = await publishedAppointmentFixture(f);
    const offer = await patient.get(path).expect(200);
    expect(offer.body.total).toBe(2);
    const input = { targetSlotId: offer.body.items[0].id, modality: 'SIS', confirmed: true };
    const key = randomUUID();
    await request(app.app)
      .post('/api/v1/appointments')
      .set('Cookie', patient.cookie)
      .send(input)
      .expect(403);
    for (const rejected of [
      { ...input, modality: 'REFERIDO' },
      { ...input, dni: '98000000' },
      { ...input, modality: 'PARTICULAR' },
    ]) {
      const invalid = await patient
        .send('post', '/appointments', rejected, randomUUID())
        .expect(400);
      expectAppointmentResponse(
        'confirmOwnAppointment',
        invalid,
        400,
        invalid.headers['x-correlation-id']!,
      );
    }
    const noCoverage = await patient
      .send(
        'post',
        '/appointments',
        { ...input, modality: 'PARTICULAR', acceptsDemoTerms: true },
        randomUUID(),
      )
      .expect(403);
    expect(noCoverage.body.code).toBe('DEMO_ELIGIBILITY_REQUIRED');
    const confirmed = await patient.send('post', '/appointments', input, key);
    expectAppointmentResponse(
      'confirmOwnAppointment',
      confirmed,
      201,
      confirmed.headers['x-correlation-id']!,
    );
    const { appointmentId, ticketId, assignmentId } = confirmed.body;
    const replay = await patient.send('post', '/appointments', input, key).expect(201);
    expect(replay.headers['idempotency-replayed']).toBe('true');
    expect(replay.body).toEqual(confirmed.body);
    const recipient = await other.send('post', '/appointments', input, randomUUID()).expect(409);
    expect(recipient.body.code).toBe('SLOT_UNAVAILABLE');
    const ticketPath = '/appointments/' + appointmentId + '/tickets/' + ticketId;
    const ticket = await patient.get(ticketPath).expect(200);
    expectAppointmentResponse('getOwnTicket', ticket, 200, ticket.headers['x-correlation-id']!);
    expect(ticket.body).toMatchObject({
      id: ticketId,
      assignmentId,
      validity: 'CURRENT',
      canPresent: true,
    });
    await other.get(ticketPath).expect(404);
    const available = (await patient.get(path).expect(200)).body;
    expect(available.total).toBe(1);
    expect(available.items[0].id).not.toBe(input.targetSlotId);
    expect(await f.db.prisma.appointmentReceipt.count()).toBe(1);
    expect(
      await f.db.prisma.securityAuditLog.count({
        where: { action: 'APPOINTMENT_CONFIRMED', outcome: 'SUCCESS' },
      }),
    ).toBe(1);
    const pg = await f.connect();
    const rollbackSlot = available.items[0].id;
    await pg.query(`
      CREATE FUNCTION reject_test_appointment_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action='APPOINTMENT_CONFIRMED' AND NEW.outcome='SUCCESS' THEN
          RAISE EXCEPTION 'synthetic failure of transaction audit';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER reject_test_appointment_audit BEFORE INSERT ON security_audit_logs
        FOR EACH ROW EXECUTE FUNCTION reject_test_appointment_audit()
    `);
    const denied = await other
      .send('post', '/appointments', { ...input, targetSlotId: rollbackSlot }, randomUUID())
      .expect(500);
    expect(
      await f.db.prisma.appointmentOccupancy.findUnique({ where: { slotId: rollbackSlot } }),
    ).toBeNull();
    expect(await f.db.prisma.appointmentReceipt.count()).toBe(1);
    expect(
      await f.db.prisma.securityAuditLog.count({
        where: {
          correlationId: denied.headers['x-correlation-id'],
          action: 'APPOINTMENT_CONFIRMED',
          outcome: 'FAILED',
        },
      }),
    ).toBe(1);
    await pg.query('DROP TRIGGER reject_test_appointment_audit ON security_audit_logs');
    const subject = await f.db.prisma.accountHospitalLink.findUniqueOrThrow({
      where: { accountId: other.account.id },
    });
    for (const adverse of [
      { decision: 'INELIGIBLE', validUntil: null },
      { decision: 'ELIGIBLE', validUntil: clock.now() },
    ] as const) {
      const condition = await f.db.prisma.demoEligibility.create({
        data: {
          id: randomUUID(),
          patientId: subject.hospitalRecordId,
          modality: 'PARTICULAR',
          validFrom: new Date('2026-11-30T12:00:00Z'),
          fixtureRef: 'PARTICULAR_NEGATIVE',
          ...adverse,
        },
      });
      const refusal = await other
        .send(
          'post',
          '/appointments',
          {
            ...input,
            targetSlotId: rollbackSlot,
            modality: 'PARTICULAR',
            acceptsDemoTerms: true,
          },
          randomUUID(),
        )
        .expect(403);
      expect(refusal.body.code).toBe('DEMO_ELIGIBILITY_REQUIRED');
      expectAppointmentResponse(
        'confirmOwnAppointment',
        refusal,
        403,
        refusal.headers['x-correlation-id']!,
      );
      expect(
        await f.db.prisma.appointmentOccupancy.findUnique({ where: { slotId: rollbackSlot } }),
      ).toBeNull();
      await f.db.prisma.demoEligibility.delete({ where: { id: condition.id } });
    }
    await f.db.prisma.demoEligibility.create({
      data: {
        id: randomUUID(),
        patientId: subject.hospitalRecordId,
        modality: 'PARTICULAR',
        decision: 'ELIGIBLE',
        validFrom: new Date('2026-12-01T12:00:00Z'),
        validUntil: new Date('2026-12-01T13:00:00Z'),
        fixtureRef: 'PARTICULAR_TEST',
      },
    });
    const particular = await other
      .send(
        'post',
        '/appointments',
        {
          ...input,
          targetSlotId: rollbackSlot,
          modality: 'PARTICULAR',
          acceptsDemoTerms: true,
        },
        randomUUID(),
      )
      .expect(201);
    expectAppointmentResponse(
      'confirmOwnAppointment',
      particular,
      201,
      particular.headers['x-correlation-id']!,
    );
    await pg.query(`
      DELETE FROM role_permissions rp USING roles r,permissions p
      WHERE rp.role_id=r.id AND rp.permission_id=p.id AND r.code='PACIENTE'
      AND p.resource='appointment' AND p.action='book_own'
    `);
    await patient.send('post', '/appointments', input, key).expect(403);
    const assignmentRole = await f.db.prisma.role.findUniqueOrThrow({
      where: { code: 'PACIENTE' },
    });
    const selectedPermission = await f.db.prisma.permission.findUniqueOrThrow({
      where: { resource_action: { resource: 'appointment', action: 'book_own' } },
    });
    await f.db.prisma.rolePermission.create({
      data: { roleId: assignmentRole.id, permissionId: selectedPermission.id },
    });
    clock.set('2026-12-02T13:00:00Z');
    const session = await app.services.sessionService.createSession({
      accountId: patient.account.id,
      authLevel: 'STANDARD',
    });
    const sid = 'hra_sid=' + session.rawToken;
    const agent = request(app.app);
    const csrf = await agent.get('/api/v1/auth/csrf-token').set('Cookie', sid).expect(200);
    const headers = csrf.headers['set-cookie'] as unknown as string[];
    const csrfCookie = headers.find((entry) => entry.startsWith('hra_csrf='))!.split(';')[0]!;
    const late = await agent
      .post('/api/v1/appointments')
      .set('Cookie', [sid, csrfCookie])
      .set('Origin', schedulingOrigin)
      .set('X-CSRF-Token', String(csrf.body.csrfToken))
      .set('Idempotency-Key', key)
      .send(input)
      .expect(201);
    expect(late.headers['idempotency-replayed']).toBe('true');
    expect(late.body).toEqual(confirmed.body);
  } finally {
    await f.dispose();
  }
}, 35_000);
