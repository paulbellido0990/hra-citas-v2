import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
} from './appointments-fixture.js';

it('computes offer rows and totals together while occupancy, withdrawal and policy expiry change', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const { patient, admission, draft, path, clock } = await publishedAppointmentFixture(f);
    const initial = (await patient.get(path + '&limit=1').expect(200)).body;
    expect(initial.items).toHaveLength(1);
    expect(initial.total).toBe(2);
    const first = initial.items[0].id;
    await patient
      .send(
        'post',
        '/appointments',
        { targetSlotId: first, modality: 'SIS', confirmed: true },
        randomUUID(),
      )
      .expect(201);
    const offer = (await patient.get(path).expect(200)).body;
    expect(offer.total).toBe(1);
    expect(offer.items.map((slot: { id: string }) => slot.id)).not.toContain(first);
    const current = await f.db.prisma.schedule.findUniqueOrThrow({ where: { id: draft.id } });
    await admission
      .send('post', '/admin/scheduling/schedules/' + draft.id + '/withdraw', {
        expectedVersion: current.version,
        reasonCode: 'SCHEDULE_CORRECTION',
      })
      .expect(200);
    expect((await patient.get(path).expect(200)).body).toMatchObject({ total: 0, items: [] });
    expect(await f.db.prisma.appointmentOccupancy.count()).toBe(1);
    await f.db.prisma.schedulingPolicyRevision.updateMany({
      data: { effectiveUntil: clock.now() },
    });
    expect((await patient.get(path).expect(200)).body).toMatchObject({ total: 0, items: [] });
  } finally {
    await f.dispose();
  }
}, 35_000);
