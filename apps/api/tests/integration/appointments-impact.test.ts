import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { expectAppointmentResponse } from '../contract/appointments-openapi-contract.js';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
} from './appointments-fixture.js';

it('requires scoped holder consent and retains the original occupancy and ticket on express resolution', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const { patient, other, admission, draft, path, clock } = await publishedAppointmentFixture(f);
    const offer = (await patient.get(path).expect(200)).body;
    const targetSlotId = offer.items[0].id;
    const a = (
      await patient
        .send(
          'post',
          '/appointments',
          {
            targetSlotId,
            modality: 'SIS',
            confirmed: true,
          },
          randomUUID(),
        )
        .expect(201)
    ).body;
    const cause = (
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
    const pg = await f.connect();
    const impactRows = await pg.query<{ id: string }>(
      'SELECT id FROM appointment_impacts WHERE appointment_id=$1',
      [a.appointmentId],
    );
    expect(impactRows.rows).toHaveLength(1);
    const impactIds = impactRows.rows.map((row) => row.id);
    const setting = {
      employeeAccountId: admission.account.id,
      modality: 'SIS',
      targetSlotId,
      purpose: 'IMPACT_RESOLVE',
      appointmentId: a.appointmentId,
      sourceAssignmentId: a.assignmentId,
      expectedVersion: a.version,
      confirmed: true,
      impactIds,
    };
    await other.send('post', '/appointments/assistance-grants', setting, randomUUID()).expect(404);
    const issued = await patient
      .send('post', '/appointments/assistance-grants', setting, randomUUID())
      .expect(201);
    expectAppointmentResponse(
      'createOwnAssistanceGrant',
      issued,
      201,
      issued.headers['x-correlation-id']!,
    );
    const protectedRole = await f.db.prisma.permission.findUniqueOrThrow({
      where: { resource_action: { resource: 'appointment', action: 'resolve_impact' } },
    });
    const role = await f.db.prisma.role.findUniqueOrThrow({ where: { code: 'ADMISION_HRA' } });
    await f.db.prisma.rolePermission.delete({
      where: { roleId_permissionId: { roleId: role.id, permissionId: protectedRole.id } },
    });
    const endpoint = '/admin/appointments/' + a.appointmentId + '/resolve-impact';
    const input = {
      grantId: issued.body.id,
      expectedVersion: a.version,
      confirmed: true,
      reasonCode: 'SCHEDULE_IMPACT',
    };
    await admission.send('post', endpoint, input, randomUUID()).expect(403);
    await f.db.prisma.rolePermission.create({
      data: { roleId: role.id, permissionId: protectedRole.id },
    });
    await admission.send('post', endpoint, input, randomUUID()).expect(409);
    await admission
      .send('post', '/admin/scheduling/exceptions/' + cause.id + '/end', {
        reasonCode: 'SCHEDULE_CORRECTION',
      })
      .expect(200);
    const ticket = '/appointments/' + a.appointmentId + '/tickets/' + a.ticketId;
    expect((await patient.get(ticket).expect(200)).body.validity).toBe('AFFECTED');
    await pg.query(`
      CREATE FUNCTION rollback_test_impact() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action='APPOINTMENT_IMPACT_RESOLVED' AND NEW.outcome='SUCCESS' THEN
          RAISE EXCEPTION 'synthetic audit failure';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER rollback_test_impact BEFORE INSERT ON security_audit_logs
        FOR EACH ROW EXECUTE FUNCTION rollback_test_impact()
    `);
    await admission.send('post', endpoint, input, randomUUID()).expect(500);
    expect(
      (await pg.query('SELECT resolved_at FROM appointment_impacts WHERE id=$1', [impactIds[0]]))
        .rows,
    ).toEqual([{ resolved_at: null }]);
    expect(
      (
        await pg.query('SELECT consumed_at FROM appointment_assistance_grants WHERE id=$1', [
          issued.body.id,
        ])
      ).rows,
    ).toEqual([{ consumed_at: null }]);
    expect(
      (await f.db.prisma.appointment.findUniqueOrThrow({ where: { id: a.appointmentId } })).version,
    ).toBe(1);
    await pg.query('DROP TRIGGER rollback_test_impact ON security_audit_logs');
    const keys = [randomUUID(), randomUUID()];
    const [first, second] = await Promise.all(
      keys.map((key) => admission.send('post', endpoint, input, key)),
    );
    const results = [first!, second!];
    expect(results.map((reply) => reply.status).sort()).toEqual([200, 409]);
    const winner = results.findIndex((reply) => reply.status === 200);
    const resolved = results[winner]!;
    expectAppointmentResponse(
      'resolveOriginalAppointmentImpact',
      resolved,
      200,
      resolved.headers['x-correlation-id']!,
    );
    expect(resolved.body).toEqual({ ...a, version: 2, outcome: 'IMPACT_RESOLVED' });
    const replay = await admission.send('post', endpoint, input, keys[winner]).expect(200);
    expect(replay.headers['idempotency-replayed']).toBe('true');
    expect((await patient.get(ticket).expect(200)).body.validity).toBe('CURRENT');
    expect(
      await f.db.prisma.appointmentOccupancy.findUnique({
        where: { appointmentId: a.appointmentId },
        select: { assignmentId: true, slotId: true },
      }),
    ).toEqual({ assignmentId: a.assignmentId, slotId: targetSlotId });
    const { rows: unsettled } = await pg.query(
      'SELECT id FROM appointment_impacts WHERE resolved_at IS NULL',
    );
    expect(unsettled).toHaveLength(0);
    clock.set('2026-12-01T12:16:00Z');
    await f.db.prisma.session.updateMany({
      where: { accountId: admission.account.id },
      data: { idleExpiresAt: new Date(clock.now().getTime() + 15 * 60_000) },
    });
    await admission.refreshCsrf();
    const durableReplay = await admission.send('post', endpoint, input, keys[winner]).expect(200);
    expect(durableReplay.headers['idempotency-replayed']).toBe('true');
    expect(durableReplay.body).toEqual(resolved.body);
    await admission.send('post', endpoint, input, randomUUID()).expect(409);
  } finally {
    await f.dispose();
  }
}, 35_000);

it('moves an affected appointment with its exact grant and leaves the original ticket historical', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const { patient, admission, draft, path } = await publishedAppointmentFixture(f);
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
    await admission
      .send('post', '/admin/scheduling/exceptions', {
        date: '2026-12-01',
        startLocal: '08:00',
        endLocal: '08:20',
        targetType: 'SCHEDULE',
        targetId: draft.id,
        reasonCode: 'ABSENCE',
      })
      .expect(201);
    const detail = (await patient.get('/appointments/' + a.appointmentId).expect(200)).body;
    expect(detail.impacts).toHaveLength(1);
    const impactId = detail.impacts[0].id;
    const grant = (
      await patient
        .send(
          'post',
          '/appointments/assistance-grants',
          {
            purpose: 'IMPACT_RESCHEDULE',
            employeeAccountId: admission.account.id,
            targetSlotId: slots[1].id,
            modality: 'SIS',
            confirmed: true,
            impactId,
            appointmentId: a.appointmentId,
            sourceAssignmentId: a.assignmentId,
            expectedVersion: 1,
          },
          randomUUID(),
        )
        .expect(201)
    ).body;
    const context = await admission
      .get('/admin/appointments/assistance-grants/' + grant.id)
      .expect(200);
    expectAppointmentResponse(
      'getAssignedAssistanceContext',
      context,
      200,
      context.headers['x-correlation-id']!,
    );
    expect(context.body.impactId).toBe(impactId);
    const movePath = '/admin/appointments/' + a.appointmentId + '/impact-reschedule';
    const input = {
      expectedVersion: 1,
      confirmed: true,
      reasonCode: 'SCHEDULE_IMPACT',
      grantId: grant.id,
    };
    await admission
      .send('post', movePath, { ...input, impactId: randomUUID() }, randomUUID())
      .expect(404);
    const reply = await admission
      .send('post', movePath, { ...input, impactId }, randomUUID())
      .expect(200);
    expectAppointmentResponse(
      'rescheduleImpactedAppointment',
      reply,
      200,
      reply.headers['x-correlation-id']!,
    );
    expect(reply.body).toMatchObject({
      appointmentId: a.appointmentId,
      version: 2,
      outcome: 'RESCHEDULED',
    });
    expect(reply.body.ticketId).not.toBe(a.ticketId);
    const previous = await patient
      .get('/appointments/' + a.appointmentId + '/tickets/' + a.ticketId)
      .expect(200);
    expect(previous.body.validity).toBe('HISTORICAL');
    expect(
      (await patient.get('/scheduling/availability?date=2026-12-01').expect(200)).body.total,
    ).toBe(0);
  } finally {
    await f.dispose();
  }
}, 35_000);

it('rejects resolution at the exact start even with valid consent and recovered resources', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const { patient, admission, draft, path, clock } = await publishedAppointmentFixture(f);
    const slot = (await patient.get(path).expect(200)).body.items[0];
    const a = (
      await patient
        .send(
          'post',
          '/appointments',
          { targetSlotId: slot.id, modality: 'SIS', confirmed: true },
          randomUUID(),
        )
        .expect(201)
    ).body;
    const exception = (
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
    await admission
      .send('post', '/admin/scheduling/exceptions/' + exception.id + '/end', {
        reasonCode: 'SCHEDULE_CORRECTION',
      })
      .expect(200);
    clock.set('2026-12-01T12:59:59.999Z');
    await f.db.prisma.session.updateMany({
      data: { idleExpiresAt: new Date('2026-12-01T13:10:00Z') },
    });
    await Promise.all([patient.refreshCsrf(), admission.refreshCsrf()]);
    const detail = (await patient.get('/appointments/' + a.appointmentId).expect(200)).body;
    const impactId = detail.impacts[0].id;
    const grant = (
      await patient
        .send(
          'post',
          '/appointments/assistance-grants',
          {
            employeeAccountId: admission.account.id,
            modality: 'SIS',
            purpose: 'IMPACT_RESOLVE',
            targetSlotId: slot.id,
            appointmentId: a.appointmentId,
            sourceAssignmentId: a.assignmentId,
            expectedVersion: 1,
            confirmed: true,
            impactIds: [impactId],
          },
          randomUUID(),
        )
        .expect(201)
    ).body;
    clock.set('2026-12-01T13:00:00.000Z');
    await admission
      .send(
        'post',
        '/admin/appointments/' + a.appointmentId + '/resolve-impact',
        {
          grantId: grant.id,
          expectedVersion: 1,
          confirmed: true,
          reasonCode: 'SCHEDULE_IMPACT',
        },
        randomUUID(),
      )
      .expect(404);
    expect(
      (await f.db.prisma.assistanceGrant.findUniqueOrThrow({ where: { id: grant.id } })).consumedAt,
    ).toBeNull();
    expect(
      (await f.db.prisma.appointmentImpact.findUniqueOrThrow({ where: { id: impactId } }))
        .resolvedAt,
    ).toBeNull();
    expect(await f.db.prisma.appointmentOccupancy.count()).toBe(1);
  } finally {
    await f.dispose();
  }
}, 35_000);
