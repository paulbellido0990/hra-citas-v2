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
