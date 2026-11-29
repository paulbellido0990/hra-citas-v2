import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { seedSyntheticData } from '../../prisma/seeds/synthetic.seed.js';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { expectAppointmentResponse } from '../contract/appointments-openapi-contract.js';
import { createAppointmentsTestDatabase, schedulingClock } from './appointments-fixture.js';
import { schedulingActor, schedulingOrigin } from './scheduling-http-fixture.js';

it('confirms a synthetic patient, removes the slot from the offer and isolates the ticket', async () => {
  const f = await createAppointmentsTestDatabase();
  const clock = schedulingClock('2026-12-01T12:00:00Z');
  try {
    f.deploy();
    await seedSyntheticData(f.db.prisma);
    await f.db.prisma.schedulingPolicyRevision.updateMany({
      data: { effectiveFrom: new Date('2026-11-30T00:00:00Z') },
    });
    const app = createApp({
      db: f.db,
      clock: clock.now,
      env: parseEnv({
        ...process.env,
        DATABASE_URL: f.url,
        NODE_ENV: 'test',
        COOKIE_SECURE: 'false',
        WEB_BASE_URL: schedulingOrigin,
      }),
    });
    const patient = await schedulingActor(app, 'PACIENTE');
    const other = await schedulingActor(app, 'PACIENTE');
    const admission = await schedulingActor(app, 'ADMISION_HRA');
    for (const [index, subject] of [patient, other].entries()) {
      const record = await f.db.prisma.hospitalRecord.findFirstOrThrow({
        orderBy: { id: 'asc' },
        skip: index,
      });
      await f.db.prisma.accountHospitalLink.create({
        data: {
          accountId: subject.account.id,
          hospitalRecordId: record.id,
          linkedByAccountId: admission.account.id,
          reason: 'Fixture sintetica',
        },
      });
      const client = await f.connect();
      await client.query(
        `
        INSERT INTO appointment_demo_eligibility (id,patient_id,modality,decision,valid_from,fixture_ref)
        VALUES($1,$2,'SIS','ELIGIBLE','2026-11-30','BOOKING_TEST')
      `,
        [randomUUID(), record.id],
      );
    }
    const room = await f.db.prisma.consultationRoom.findFirstOrThrow({
      where: { code: 'CONS-101' },
    });
    const admin = '/admin/scheduling';
    const physician = (
      await admission
        .send('post', admin + '/physicians', {
          code: 'MED-SYN-BOOK',
          displayName: 'Medico sintetico',
          specialtyIds: [room.specialtyId],
        })
        .expect(201)
    ).body;
    await admission
      .send('put', admin + '/physicians/' + physician.id + '/availability', {
        expectedVersion: physician.version,
        reasonCode: 'SCHEDULE_CORRECTION',
        windows: [{ date: '2026-12-01', startLocal: '08:00', endLocal: '12:00' }],
      })
      .expect(200);
    const draft = (
      await admission
        .send('post', admin + '/schedules', {
          date: '2026-12-01',
          shiftCode: 'AM',
          physicianId: physician.id,
          specialtyId: room.specialtyId,
          roomId: room.id,
          startLocal: '08:00',
          endLocal: '09:00',
          capacity: 2,
        })
        .expect(201)
    ).body;
    await admission
      .send('post', admin + '/schedules/' + draft.id + '/publish', {
        expectedVersion: draft.version,
        reasonCode: 'SCHEDULE_CORRECTION',
      })
      .expect(200);
    const path = '/scheduling/availability?date=2026-12-01&physicianId=' + physician.id;
    const offer = await patient.get(path).expect(200);
    expect(offer.body.total).toBe(2);
    const input = { targetSlotId: offer.body.items[0].id, modality: 'SIS', confirmed: true };
    const key = randomUUID();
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
  } finally {
    await f.dispose();
  }
}, 35_000);
