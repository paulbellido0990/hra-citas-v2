import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { seedSyntheticData } from '../../prisma/seeds/synthetic.seed.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createAppointmentsTestDatabase,
  queryOne,
  schedulingClock,
  waitForBlock,
} from './appointments-fixture.js';

const historical = [
  '0001_init_auth_roles',
  '0002_hra_catalogs',
  '0003_medical_schedules',
  '0004_scheduling_audit_actions',
];
let fixture: Awaited<ReturnType<typeof createAppointmentsTestDatabase>>;

beforeAll(async () => {
  fixture = await createAppointmentsTestDatabase();
  fixture.deploy();
}, 60_000);

afterAll(async () => {
  await fixture?.dispose();
});

describe('appointment persistence', () => {
  it('observes a PostgreSQL wait between different clients before advancing the clock', async () => {
    const blocker = await fixture.connect();
    const waiter = await fixture.connect();
    const observer = await fixture.connect();
    const pid = (client: typeof blocker) =>
      queryOne<{ pid: number }>(client, 'SELECT pg_backend_pid() AS pid');
    const [first, second] = await Promise.all([pid(blocker), pid(waiter)]);
    expect(first.pid).not.toBe(second.pid);
    const { port, name } = await queryOne<{ port: number; name: string }>(
      observer,
      'SELECT inet_server_port() AS port,current_database() AS name',
    );
    expect(name).toMatch(/^hra_test_appointments_[a-f0-9]{32}$/);
    expect(port).toBe(5432); // Internal port of the service mapped to host port 5433.
    const clock = schedulingClock('2026-12-01T12:59:59Z');
    await blocker.query('BEGIN');
    await blocker.query('SELECT pg_advisory_xact_lock(449001)');
    const completed = waiter.query('SELECT pg_advisory_xact_lock(449001)').then(() => clock.now());
    try {
      expect(await waitForBlock(observer, second.pid, first.pid)).toBeGreaterThanOrEqual(0);
      clock.set('2026-12-01T13:00:00Z');
    } finally {
      await blocker.query('ROLLBACK');
      expect((await completed).toISOString()).toBe('2026-12-01T13:00:00.000Z');
    }
  }, 12_000);

  it('installs appointment tables without rewriting historical migrations', async () => {
    const client = await fixture.connect();
    const applied = await client.query<{ migration_name: string; checksum: string }>(
      'SELECT migration_name, checksum FROM _prisma_migrations ORDER BY migration_name',
    );
    expect(applied.rows.slice(0, historical.length)).toEqual(
      historical.map((name) => ({
        migration_name: name,
        checksum: createHash('sha256')
          .update(
            readFileSync(
              new URL('../../prisma/migrations/' + name + '/migration.sql', import.meta.url),
              'utf8',
            ),
          )
          .digest('hex'),
      })),
    );
    const tables = await queryOne<{ count: number }>(
      client,
      `
      SELECT count(*)::int AS count FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name IN (
        'appointments', 'appointment_assignments', 'appointment_occupancies',
        'appointment_tickets', 'appointment_events', 'appointment_receipts'
      )
    `,
    );
    expect(tables.count).toBe(6);
  });

  it('rejects committing a confirmed appointment with neither occupancy nor ticket', async () => {
    const client = await fixture.connect();
    const patientId = randomUUID();
    await client.query('BEGIN');
    try {
      await client.query(
        `
        INSERT INTO hospital_records (id, synthetic_dni, hra_history_code, full_name)
        VALUES ($1, '99000001', 'HRA-DEMO-APT-1', 'Paciente Sintetico')
      `,
        [patientId],
      );
      await client.query(
        `
        INSERT INTO appointments (id, patient_id, state, version, modality, channel)
        VALUES ($1, $2, 'CONFIRMED', 1, 'SIS', 'OWN')
      `,
        [randomUUID(), patientId],
      );
      await expect(client.query('COMMIT')).rejects.toMatchObject({ code: '23514' });
    } finally {
      await client.query('ROLLBACK');
    }
  });
  it('enforces unique slot, specialty per Lima day, overlap and immutable history', async () => {
    await seedSyntheticData(fixture.db.prisma);
    const client = await fixture.connect();
    const { id: establishment, name } = await queryOne<{ id: string; name: string }>(
      client,
      'SELECT id, name FROM hra_establishment',
    );
    const rooms = (
      await client.query<{ id: string; specialty_id: string }>(
        'SELECT DISTINCT ON (specialty_id) id,specialty_id FROM consultation_rooms ORDER BY specialty_id,id LIMIT 2',
      )
    ).rows;
    const { id: policy, shift_id: shift } = await queryOne<{ id: string; shift_id: string }>(
      client,
      `
      SELECT p.id,w.id AS shift_id FROM scheduling_policy_revisions p
      JOIN scheduling_shift_windows w ON w.policy_id=p.id WHERE w.code='AM' LIMIT 1
    `,
    );
    const patients = (
      await client.query<{ id: string }>('SELECT id FROM hospital_records ORDER BY id LIMIT 2')
    ).rows;
    async function slot(room: (typeof rooms)[number], start: string, end: string) {
      const [id, physician, schedule, revision] = Array.from({ length: 4 }, () => randomUUID());
      await client.query('BEGIN');
      try {
        await client.query(
          'INSERT INTO physicians(id,establishment_id,code_normalized,display_name) VALUES ($1,$2,$3,$4)',
          [
            physician,
            establishment,
            'MED-SYN-' + physician!.slice(0, 18).toUpperCase(),
            'Medico Sintetico',
          ],
        );
        await client.query(
          'INSERT INTO schedules(id,establishment_id,current_revision_id) VALUES ($1,$2,$3)',
          [schedule, establishment, revision],
        );
        await client.query(
          `
          INSERT INTO schedule_revisions(id,schedule_id,revision,policy_id,shift_id,physician_id,specialty_id,room_id,local_date,starts_at,ends_at,capacity)
          VALUES($1,$2,1,$3,$4,$5,$6,$7,'2026-12-01','2026-12-01T13:00Z','2026-12-01T15:00Z',0)
        `,
          [revision, schedule, policy, shift, physician, room.specialty_id, room.id],
        );
        await client.query(
          `
          INSERT INTO availability_slots(id,schedule_id,physician_id,specialty_id,room_id,starts_at,ends_at)
          VALUES($1,$2,$3,$4,$5,$6,$7)
        `,
          [id, schedule, physician, room.specialty_id, room.id, start, end],
        );
        await client.query('COMMIT');
        return id!;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
    const slot1 = await slot(rooms[0]!, '2026-12-01T13:00Z', '2026-12-01T13:20Z');
    const slotSameSpecialty = await slot(rooms[0]!, '2026-12-01T13:20Z', '2026-12-01T13:40Z');
    const slotOverlap = await slot(rooms[1]!, '2026-12-01T13:00Z', '2026-12-01T13:20Z');
    const slotAdjacent = await slot(rooms[1]!, '2026-12-01T13:20Z', '2026-12-01T13:40Z');

    async function reserve(patient: string, slotId: string) {
      const [appointment, assignment, ticket] = Array.from({ length: 3 }, () => randomUUID());
      await client.query('BEGIN');
      try {
        await client.query(
          "INSERT INTO appointments (id, patient_id, state, version, modality, channel) VALUES ($1,$2,'CONFIRMED',1,'SIS','OWN')",
          [appointment, patient],
        );
        await client.query(
          `
          INSERT INTO appointment_assignments (id,appointment_id,slot_id,ordinal,specialty_id,local_date,starts_at,ends_at)
          SELECT $1,$2,id,1,specialty_id,(starts_at AT TIME ZONE 'America/Lima')::date,starts_at,ends_at
          FROM availability_slots WHERE id=$3
        `,
          [assignment, appointment, slotId],
        );
        await client.query(
          `
          INSERT INTO appointment_occupancies (appointment_id,assignment_id,slot_id,patient_id,specialty_id,local_date,starts_at,ends_at)
          SELECT appointment_id,id,slot_id,$2,specialty_id,local_date,starts_at,ends_at
          FROM appointment_assignments WHERE id=$1
        `,
          [assignment, patient],
        );
        await client.query(
          'INSERT INTO appointment_tickets (id,assignment_id,establishment_name,specialty_name) VALUES ($1,$2,$3,$4)',
          [ticket, assignment, name, 'Especialidad sintetica'],
        );
        await client.query('COMMIT');
        return { appointment, assignment, ticket };
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
    const first = await reserve(patients[0]!.id, slot1);
    await expect(reserve(patients[1]!.id, slot1)).rejects.toMatchObject({
      constraint: 'appointment_slot_taken',
    });
    await expect(reserve(patients[0]!.id, slotSameSpecialty)).rejects.toMatchObject({
      constraint: 'appointment_same_specialty_day',
    });
    await expect(reserve(patients[0]!.id, slotOverlap)).rejects.toMatchObject({
      constraint: 'appointment_patient_overlap',
    });
    await reserve(patients[0]!.id, slotAdjacent);
    await expect(
      client.query('UPDATE appointment_assignments SET ordinal=2 WHERE id=$1', [first.assignment]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      client.query('DELETE FROM appointment_tickets WHERE id=$1', [first.ticket]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      client.query("UPDATE appointments SET state='CANCELLED', version=2 WHERE id=$1", [
        first.appointment,
      ]),
    ).rejects.toMatchObject({ code: '23514' });
  }, 15_000);

  it('upgrades a populated SPEC-003 database and preserves rows across repeated seeds', async () => {
    const previous = await createAppointmentsTestDatabase();
    try {
      await previous.deployLegacy(historical);
      await seedSyntheticData(previous.db.prisma);
      const client = await previous.connect();
      const snapshots = async () => {
        const history = (
          await client.query(
            'SELECT migration_name, checksum FROM _prisma_migrations ORDER BY migration_name LIMIT 4',
          )
        ).rows;
        const specialties = (
          await client.query('SELECT id, name, code FROM specialties ORDER BY id')
        ).rows;
        const rooms = (
          await client.query('SELECT id, name, code FROM consultation_rooms ORDER BY id')
        ).rows;
        const patients = (
          await client.query('SELECT id, hra_history_code FROM hospital_records ORDER BY id')
        ).rows;
        return { history, specialties, rooms, patients };
      };
      const before = await snapshots();
      previous.deploy();
      expect(await snapshots()).toEqual(before);
      await seedSyntheticData(previous.db.prisma);
      await seedSyntheticData(previous.db.prisma);
      expect(await snapshots()).toEqual(before);
    } finally {
      await previous.dispose();
    }
  }, 40_000);
});
