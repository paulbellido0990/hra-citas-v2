import { once } from 'node:events';
import { startServer } from '../../src/server.js';
import { createDatabaseContext } from '../../src/shared/db/prisma.js';
import { createLogger } from '../../src/shared/observability/logger.js';
import { parseEnv } from '../../src/config/env.js';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { sweepAppointmentImpacts } from '../../src/modules/appointments/appointment-impact-sweep.js';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
  queryOne,
  waitForBlockedTransactions,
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

const expiry = '2026-12-01T12:05:00Z';
const detected = '2026-12-01T12:10:00Z';

async function expiryFixture() {
  const f = await createAppointmentsTestDatabase();
  try {
    const setup = await publishedAppointmentFixture(f, 3);
    const policy = await f.db.prisma.schedulingPolicyRevision.findFirstOrThrow({
      include: { shifts: true },
    });
    await f.db.prisma.impactCheckpoint.update({
      where: { scope: 'HRA' },
      data: { scannedThrough: setup.clock.now() },
    });
    async function renewal(start: string) {
      await f.db.prisma.schedulingPolicyRevision.create({
        data: {
          establishmentId: policy.establishmentId,
          version: 2,
          effectiveFrom: new Date(start),
          zone: policy.zone,
          horizonDays: policy.horizonDays,
          slotMinutes: policy.slotMinutes,
          weekdays: policy.weekdays,
          shifts: {
            create: policy.shifts.map(({ code, startLocal, endLocal, maxCapacity }) => ({
              code,
              startLocal,
              endLocal,
              maxCapacity,
            })),
          },
        },
      });
    }
    const endPolicy = async (at = expiry) => {
      await f.db.prisma.schedulingPolicyRevision.update({
        where: { id: policy.id },
        data: { effectiveUntil: new Date(at) },
      });
    };
    const slots = (await setup.patient.get(setup.path).expect(200)).body.items;
    async function book(holder: typeof setup.patient, index: number) {
      return (
        await holder
          .send(
            'post',
            '/appointments',
            {
              targetSlotId: slots[index].id,
              modality: 'SIS',
              confirmed: true,
            },
            randomUUID(),
          )
          .expect(201)
      ).body as { appointmentId: string; assignmentId: string; ticketId: string };
    }
    return {
      f,
      ...setup,
      policy,
      slots,
      book,
      renewal,
      endPolicy,
      sweep: () =>
        sweepAppointmentImpacts(f.db.prisma, setup.app.services.auditRepository, setup.clock.now),
    };
  } catch (error) {
    await f.dispose();
    throw error;
  }
}

it.each([
  ['continuous renewal', expiry, 0],
  ['renewal after a gap', '2026-12-01T12:06:00Z', 1],
])(
  'distinguishes %s before the sweeper has run',
  async (_label, start, count) => {
    const lab = await expiryFixture();
    try {
      const a = await lab.book(lab.patient, 0);
      await lab.endPolicy();
      await lab.renewal(start);
      lab.clock.set(detected);
      await lab.sweep();
      const results = await lab.f.db.prisma.appointmentImpact.findMany({
        where: { appointmentId: a.appointmentId },
      });
      expect(results).toHaveLength(count);
      if (count) {
        expect(results[0]).toMatchObject({
          assignmentId: a.assignmentId,
          effectiveAt: new Date(expiry),
          detectedAt: new Date(detected),
          resolvedAt: null,
        });
        const ticket = (
          await lab.patient
            .get('/appointments/' + a.appointmentId + '/tickets/' + a.ticketId)
            .expect(200)
        ).body;
        expect(ticket.validity).toBe('AFFECTED');
      }
    } finally {
      await lab.f.dispose();
    }
  },
  35_000,
);

it('reconstructs the original assignments after a later move and cancellation without reopening them', async () => {
  const lab = await expiryFixture();
  try {
    const moved = await lab.book(lab.patient, 0);
    const cancelled = await lab.book(lab.other, 1);
    await lab.endPolicy();
    await lab.renewal('2026-12-01T12:06:00Z');
    const changedAt = '2026-12-01T12:07:00Z';
    lab.clock.set(changedAt);
    const newAssignment = (
      await lab.patient
        .send(
          'post',
          '/appointments/' + moved.appointmentId + '/reschedule',
          {
            targetSlotId: lab.slots[2].id,
            expectedVersion: 1,
            reasonCode: 'PATIENT_REQUEST',
            confirmed: true,
          },
          randomUUID(),
        )
        .expect(200)
    ).body.assignmentId;
    await lab.other
      .send(
        'post',
        '/appointments/' + cancelled.appointmentId + '/cancel',
        {
          expectedVersion: 1,
          confirmed: true,
        },
        randomUUID(),
      )
      .expect(200);
    lab.clock.set(detected);
    await lab.sweep();

    const prisma = lab.f.db.prisma;
    const impacts = await prisma.appointmentImpact.findMany({
      where: { causeKind: 'VENCIMIENTO' },
    });
    expect(impacts).toHaveLength(2);
    for (const a of [moved, cancelled]) {
      const impact = impacts.find((row) => row.appointmentId === a.appointmentId);
      expect(impact).toMatchObject({
        assignmentId: a.assignmentId,
        effectiveAt: new Date(expiry),
        detectedAt: new Date(detected),
        resolvedAt: new Date(changedAt),
      });
      const event = await prisma.appointmentEvent.findFirstOrThrow({
        where: { appointmentId: a.appointmentId, kind: 'IMPACT_OPENED' },
      });
      expect(event).toMatchObject({
        fromAssignmentId: a.assignmentId,
        actorAccountId: null,
        recordedAt: new Date(detected),
      });
      const audit = await prisma.securityAuditLog.findFirstOrThrow({
        where: { targetId: a.appointmentId, action: 'APPOINTMENT_IMPACT_OPENED' },
      });
      expect(audit).toMatchObject({
        actorAccountId: null,
        correlationId: event.correlationId,
        outcome: 'SUCCESS',
      });
    }
    expect(
      await prisma.appointmentOccupancy.findMany({
        select: { appointmentId: true, assignmentId: true },
      }),
    ).toEqual([{ appointmentId: moved.appointmentId, assignmentId: newAssignment }]);
    expect(
      await prisma.appointment.findUnique({
        where: { id: cancelled.appointmentId },
        select: { state: true, version: true },
      }),
    ).toEqual({ state: 'CANCELLED', version: 2 });
    await lab.sweep();
    expect(await prisma.appointmentImpact.count()).toBe(2);
  } finally {
    await lab.f.dispose();
  }
}, 35_000);

it('excludes the slot starting at policy expiry and detects the slot starting later', async () => {
  const lab = await expiryFixture();
  try {
    await lab.book(lab.patient, 0);
    const later = await lab.book(lab.other, 1);
    await lab.endPolicy('2026-12-01T13:00:00Z');
    lab.clock.set('2026-12-01T13:00:00Z');
    await lab.sweep();
    const found = await lab.f.db.prisma.appointmentImpact.findMany({
      select: { appointmentId: true },
    });
    expect(found).toEqual([{ appointmentId: later.appointmentId }]);
  } finally {
    await lab.f.dispose();
  }
}, 35_000);

it('rolls back an entire failed page and resumes a 51-row boundary across fresh API connections', async () => {
  const lab = await expiryFixture();
  try {
    await lab.book(lab.patient, 0);
    const pg = await lab.f.connect();
    await pg.query(`
      BEGIN;
      CREATE TEMP TABLE synthetic_expiry_page AS
      SELECT gen_random_uuid() AS patient_id, gen_random_uuid() AS appointment_id,
          gen_random_uuid() AS assignment_id, gen_random_uuid() AS slot_id, i,
          a.schedule_id, a.physician_id, a.specialty_id, a.room_id,
          a.starts_at + i * interval '1 day' AS starts_at, a.ends_at + i * interval '1 day' AS ends_at
      FROM (SELECT * FROM availability_slots ORDER BY starts_at LIMIT 1) a
      CROSS JOIN generate_series(1,50) i;
      INSERT INTO hospital_records(id,synthetic_dni,hra_history_code,full_name)
        SELECT patient_id,'99'||lpad(i::text,6,'0'),'HRA-SYN-PAGE-'||i,'Paciente sintetico' FROM synthetic_expiry_page;
      INSERT INTO availability_slots(id,schedule_id,physician_id,specialty_id,room_id,starts_at,ends_at)
        SELECT slot_id,schedule_id,physician_id,specialty_id,room_id,starts_at,ends_at FROM synthetic_expiry_page;
      INSERT INTO appointments(id,patient_id,state,version,modality,channel,created_at)
        SELECT appointment_id,patient_id,'CONFIRMED',1,'SIS','OWN','2026-12-01T12:01:00Z' FROM synthetic_expiry_page;
      INSERT INTO appointment_assignments(id,appointment_id,slot_id,ordinal,specialty_id,local_date,starts_at,ends_at,recorded_at)
        SELECT assignment_id,appointment_id,slot_id,1,specialty_id,(starts_at AT TIME ZONE 'America/Lima')::date,
           starts_at,ends_at,'2026-12-01T12:01:00Z' FROM synthetic_expiry_page;
      INSERT INTO appointment_occupancies(appointment_id,assignment_id,slot_id,patient_id,specialty_id,local_date,starts_at,ends_at)
        SELECT appointment_id,assignment_id,slot_id,patient_id,specialty_id,(starts_at AT TIME ZONE 'America/Lima')::date,
           starts_at,ends_at FROM synthetic_expiry_page;
      INSERT INTO appointment_tickets(id,assignment_id,establishment_name,specialty_name)
        SELECT gen_random_uuid(),assignment_id,'HRA','Especialidad sintetica' FROM synthetic_expiry_page;
      COMMIT;
    `);
    await lab.endPolicy();
    lab.clock.set(detected);
    const prisma = lab.f.db.prisma;
    const checkpoint = () => prisma.impactCheckpoint.findUniqueOrThrow({ where: { scope: 'HRA' } });
    const baseline = await checkpoint();
    await pg.query(`
      CREATE FUNCTION fail_expiry_page() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action='APPOINTMENT_IMPACT_OPENED' AND
          (SELECT count(*) FROM appointment_impacts) > 3 THEN
          RAISE EXCEPTION 'synthetic expiry audit failure';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER fail_expiry_page BEFORE INSERT ON security_audit_logs
        FOR EACH ROW EXECUTE FUNCTION fail_expiry_page()
    `);
    await expect(lab.sweep()).rejects.toThrow();
    expect(await checkpoint()).toEqual(baseline);
    expect(await prisma.appointmentImpact.count()).toBe(0);
    expect(await prisma.appointmentEvent.count({ where: { kind: 'IMPACT_OPENED' } })).toBe(0);
    await pg.query('DROP TRIGGER fail_expiry_page ON security_audit_logs');

    const { pid } = await queryOne<{ pid: number }>(pg, 'SELECT pg_backend_pid() AS pid');
    const observer = await lab.f.connect();
    const launch = () =>
      startServer({
        db: createDatabaseContext(lab.f.url),
        clock: lab.clock.now,
        logger: createLogger({ level: 'silent' }),
        env: {
          ...parseEnv({
            ...process.env,
            DATABASE_URL: lab.f.url,
            NODE_ENV: 'test',
            COOKIE_SECURE: 'false',
          }),
          API_PORT: 0,
          API_HOST: '127.0.0.1',
        },
      });
    async function startWhileBlocked() {
      await pg.query('BEGIN');
      await pg.query('SELECT id FROM hra_establishment WHERE singleton_key=1 FOR UPDATE');
      const api = launch();
      try {
        if (!api.server.listening) await once(api.server, 'listening');
        await waitForBlockedTransactions(observer, pid, 1);
        let closed = false;
        const closing = api.close().then(() => {
          closed = true;
        });
        await once(api.server, 'close');
        expect(closed).toBe(false);
        await pg.query('ROLLBACK');
        await closing;
      } finally {
        await pg.query('ROLLBACK');
        await api.close();
      }
    }
    await startWhileBlocked();
    expect(await prisma.appointmentImpact.count()).toBe(50);
    expect(await checkpoint()).toMatchObject({
      scannedThrough: baseline.scannedThrough,
      boundaryRevisionId: lab.policy.id,
      afterAppointmentId: expect.any(String),
    });
    await startWhileBlocked();
    expect(await checkpoint()).toMatchObject({
      scannedThrough: new Date(expiry),
      boundaryRevisionId: null,
      afterAppointmentId: null,
    });
    const replicas = [launch(), launch()];
    try {
      await Promise.all(
        replicas.map(async (api) => {
          if (!api.server.listening) await once(api.server, 'listening');
        }),
      );
    } finally {
      await Promise.all(replicas.map((api) => api.close()));
    }
    expect(await prisma.appointmentImpact.count()).toBe(51);
    expect(
      await prisma.securityAuditLog.count({
        where: { action: 'APPOINTMENT_IMPACT_OPENED', outcome: 'SUCCESS' },
      }),
    ).toBe(51);
  } finally {
    await lab.f.dispose();
  }
}, 50_000);
