import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
} from './appointments-fixture.js';
import { readAppointmentOracle } from './report-appointments-oracle.js';

it('matches the independent appointment oracle and keeps cancellation and capacity denominators stable', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const { patient, path, admission } = await publishedAppointmentFixture(f);
    const slot = (await patient.get(path).expect(200)).body.items[0];
    await patient
      .send(
        'post',
        '/appointments',
        {
          targetSlotId: slot.id,
          modality: 'SIS',
          confirmed: true,
        },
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
  } finally {
    await f.dispose();
  }
}, 60_000);
