import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { expectAppointmentResponse } from '../contract/appointments-openapi-contract.js';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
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
