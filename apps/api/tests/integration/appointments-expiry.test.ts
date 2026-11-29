import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { sweepAppointmentImpacts } from '../../src/modules/appointments/appointment-impact-sweep.js';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
  queryOne,
} from './appointments-fixture.js';

it('reconciles a policy gap once across two PostgreSQL sweep workers', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const { app, path, patient, clock } = await publishedAppointmentFixture(f);
    const pg = await f.connect();
    await pg.query(
      "UPDATE appointment_impact_checkpoints SET scanned_through='2026-12-01T12:00:00Z' WHERE scope='HRA'",
    );
    const offered = (await patient.get(path).expect(200)).body;
    const a = (
      await patient
        .send(
          'post',
          '/appointments',
          {
            targetSlotId: offered.items[0].id,
            modality: 'SIS',
            confirmed: true,
          },
          randomUUID(),
        )
        .expect(201)
    ).body;
    await f.db.prisma.schedulingPolicyRevision.updateMany({
      data: { effectiveUntil: new Date('2026-12-01T12:05:00Z') },
    });
    clock.set('2026-12-01T12:05:00Z');
    expect((await patient.get(path).expect(200)).body.total).toBe(0);
    await Promise.all(
      [1, 2].map(() =>
        sweepAppointmentImpacts(f.db.prisma, app.services.auditRepository, clock.now),
      ),
    );
    const result = await queryOne<{ kind: string; effective_at: Date; resolved_at: Date | null }>(
      pg,
      `
      SELECT cause_kind AS kind,effective_at,resolved_at FROM appointment_impacts WHERE appointment_id=$1
    `,
      [a.appointmentId],
    );
    expect(result).toEqual({ kind: 'VENCIMIENTO', effective_at: clock.now(), resolved_at: null });
    expect(await f.db.prisma.appointmentOccupancy.count()).toBe(1);
    expect(
      await f.db.prisma.securityAuditLog.count({
        where: { action: 'APPOINTMENT_IMPACT_OPENED', outcome: 'SUCCESS' },
      }),
    ).toBe(1);
    await sweepAppointmentImpacts(f.db.prisma, app.services.auditRepository, clock.now);
    expect(
      await f.db.prisma.securityAuditLog.count({
        where: { action: 'APPOINTMENT_IMPACT_OPENED', outcome: 'SUCCESS' },
      }),
    ).toBe(1);
  } finally {
    await f.dispose();
  }
}, 35_000);
