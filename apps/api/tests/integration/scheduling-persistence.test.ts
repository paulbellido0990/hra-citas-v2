import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { seedSyntheticData } from '../../prisma/seeds/synthetic.seed.js';
import {
  createSchedulingTestDatabase,
  queryOne,
  schedulingClock,
  waitForBlock,
} from './scheduling-fixture.js';

it('creates separate TEST connections and observes a real dependency before proceeding', async () => {
  const fixture = await createSchedulingTestDatabase();
  try {
    const first = await fixture.connect();
    const second = await fixture.connect();
    const observer = await fixture.connect();
    const pid = (client: typeof first) =>
      queryOne<{ pid: number }>(client, 'SELECT pg_backend_pid() AS pid');
    const [holder, waiter] = await Promise.all([pid(first), pid(second)]);
    expect(holder.pid).not.toBe(waiter.pid);
    const clock = schedulingClock('2026-12-01T12:59:59Z');
    await first.query('BEGIN');
    await first.query('SELECT pg_advisory_xact_lock(333601)');
    const waiting = second.query('SELECT pg_advisory_xact_lock(333601)').then(() => clock.now());
    try {
      expect(await waitForBlock(observer, waiter.pid, holder.pid)).toBeGreaterThanOrEqual(0);
      clock.set('2026-12-01T13:00:00Z');
    } finally {
      await first.query('ROLLBACK');
      expect((await waiting).toISOString()).toBe('2026-12-01T13:00:00.000Z');
    }
  } finally {
    await fixture.dispose();
  }
}, 15_000);

it('adds SPEC-003 on a clean database with physical exclusion on each resource', async () => {
  const fixture = await createSchedulingTestDatabase();
  try {
    fixture.deploy();
    await seedSyntheticData(fixture.db.prisma, { historicalCatalogsOnly: true });
    const client = await fixture.connect();
    const { id: establishment } = await queryOne<{ id: string }>(
      client,
      'SELECT id FROM hra_establishment',
    );
    const physicians = [randomUUID(), randomUUID()];
    for (const [index, id] of physicians.entries()) {
      await client.query(
        'INSERT INTO physicians(id, establishment_id, code_normalized, display_name) VALUES ($1,$2,$3,$4)',
        [id, establishment, 'MED-TEST-' + index, 'Médico sintético ' + index],
      );
    }
    const { rows: rooms } = await client.query<{ id: string; specialty_id: string }>(
      'SELECT id, specialty_id FROM consultation_rooms ORDER BY code LIMIT 2',
    );
    const [r1, r2] = rooms;
    if (!r1 || !r2) throw new Error('Two synthetic rooms required.');
    const policy = randomUUID();
    await client.query(
      "INSERT INTO scheduling_policy_revisions(id,establishment_id,version,effective_from,zone,horizon_days,slot_minutes,weekdays) VALUES ($1,$2,1,'2026-12-01','America/Lima',30,20,ARRAY[1,2,3,4,5,6])",
      [policy, establishment],
    );
    const shift = randomUUID();
    await client.query(
      "INSERT INTO scheduling_shift_windows(id,policy_id,code,start_local,end_local,max_capacity) VALUES ($1,$2,'AM','08:00','12:00',12)",
      [shift, policy],
    );
    async function occupy(
      physician: string,
      room: NonNullable<typeof r1>,
      start: string,
      end: string,
    ) {
      const schedule = randomUUID();
      const revision = randomUUID();
      await client.query('BEGIN');
      try {
        await client.query(
          'INSERT INTO schedules(id,establishment_id,current_revision_id) VALUES ($1,$2,$3)',
          [schedule, establishment, revision],
        );
        await client.query(
          "INSERT INTO schedule_revisions(id,schedule_id,revision,policy_id,shift_id,physician_id,specialty_id,room_id,local_date,starts_at,ends_at,capacity) VALUES ($1,$2,1,$3,$4,$5,$6,$7,'2026-12-01',$8,$9,0)",
          [revision, schedule, policy, shift, physician, room.specialty_id, room.id, start, end],
        );
        await client.query(
          'INSERT INTO schedule_occupancies(schedule_id,physician_id,room_id,starts_at,ends_at) VALUES ($1,$2,$3,$4,$5)',
          [schedule, physician, room.id, start, end],
        );
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
    const one = physicians[0]!;
    const two = physicians[1]!;
    const start = '2026-12-01T13:00Z';
    const end = '2026-12-01T14:00Z';
    await occupy(one, r1, start, end);
    await expect(occupy(one, r2, start, end)).rejects.toMatchObject({
      code: '23P01',
      constraint: 'schedule_occupancies_physician_overlap',
    });
    await expect(occupy(two, r1, start, end)).rejects.toMatchObject({
      code: '23P01',
      constraint: 'schedule_occupancies_room_overlap',
    });
    await expect(occupy(two, r2, end, start)).rejects.toMatchObject({ code: '23514' });
    await expect(occupy(randomUUID(), r2, start, end)).rejects.toMatchObject({ code: '23503' });
    await occupy(one, r1, end, '2026-12-01T15:00Z');
    expect(
      (await queryOne<{ count: number }>(client, 'SELECT count(*)::int FROM schedule_occupancies'))
        .count,
    ).toBe(2);
  } finally {
    await fixture.dispose();
  }
}, 30_000);

it('migrates a populated SPEC-002 database and preserves historical migrations, rows and grants', async () => {
  const fixture = await createSchedulingTestDatabase();
  try {
    await fixture.deployLegacy();
    await seedSyntheticData(fixture.db.prisma, { historicalCatalogsOnly: true });
    const client = await fixture.connect();
    const history = () =>
      client.query(
        'SELECT migration_name, checksum FROM _prisma_migrations ORDER BY migration_name',
      );
    const previous = (await history()).rows;
    const before = await client.query('SELECT id, code, name FROM specialties ORDER BY id');
    const grants = await client.query(
      'SELECT role_id, permission_id FROM role_permissions ORDER BY role_id, permission_id',
    );
    fixture.deploy();
    const after = (await history()).rows;
    expect(after.slice(0, 2)).toEqual(previous);
    expect(after.slice(2, 4).map((row) => row.migration_name)).toEqual([
      '0003_medical_schedules',
      '0004_scheduling_audit_actions',
    ]);
    expect((await client.query('SELECT id, code, name FROM specialties ORDER BY id')).rows).toEqual(
      before.rows,
    );
    expect(
      (
        await client.query(
          'SELECT role_id, permission_id FROM role_permissions ORDER BY role_id, permission_id',
        )
      ).rows,
    ).toEqual(grants.rows);
    await seedSyntheticData(fixture.db.prisma);
    const expanded = await client.query('SELECT role_id, permission_id FROM role_permissions');
    expect(expanded.rows).toEqual(expect.arrayContaining(grants.rows));
    expect(expanded.rows.length).toBeGreaterThan(grants.rows.length);
  } finally {
    await fixture.dispose();
  }
}, 30_000);
