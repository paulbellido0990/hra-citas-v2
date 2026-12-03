import { createHash, randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool, type Client } from 'pg';
import type { EventEmitter } from 'node:events';
import type { Duplex } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import { spec009WriterTables } from '../support/spec009-writer-inventory.js';
import { publishedAppointmentFixture } from './appointments-fixture.js';

const shard = (id: string) =>
  createHash('md5').update(id.toLowerCase()).digest().readUInt32BE(0) % 64;

it('invalidates all 17 SQL writer tables atomically and rolls generations back with the writer', async () => {
  await withSpec009GenerationDatabase(async (fixture) => {
    await fixture.migrate(false);
    await fixture.verifyTarget(fixture.connection);
    // One bounded maintenance connection; no additional API pool is introduced.
    const pool = new Pool({
      connectionString: fixture.connection,
      max: 1,
      connectionTimeoutMillis: 1000,
    });
    const prisma = new PrismaClient({
      adapter: new PrismaPg(pool),
      transactionOptions: { maxWait: 1000, timeout: 20_000 },
    });
    const disconnect = async () => {
      await prisma.$disconnect();
      await pool.end();
    };
    const db = { pool, prisma, disconnect };
    vi.stubEnv('CSRF_SECRET', 'spec009_synthetic_only_csrf_'.repeat(2));
    vi.stubEnv('MFA_ENCRYPTION_KEY', 'a'.repeat(64));
    vi.stubEnv('REPORT_SEAL_KEY', 'b'.repeat(64));
    const client = fixture.client;
    try {
      // Reuse the domain fixture over the independently verified exclusive
      // server. Its historical factory (personal maintenance URL) is never run.
      const fixtureClients: Client[] = [];
      const adapter = {
        db,
        url: fixture.connection,
        connect: async () => {
          const connection = await fixture.connect();
          fixtureClients.push(connection);
          return connection;
        },
        verifyTarget: fixture.verifyTarget,
        deploy: () => {
          /* Already deployed above, before creating the adapter. */
        },
        deployLegacy: async () => {
          throw new Error('Use the independently guarded migration fixture');
        },
        dispose: disconnect,
      };
      const f = await publishedAppointmentFixture(adapter);
      for (const connection of fixtureClients) await connection.end();
      const hra = await prisma.hraEstablishment.findUniqueOrThrow({ where: { singletonKey: 1 } });
      const firstSchedule = await prisma.schedule.findFirstOrThrow({
        include: { currentRevision: true },
      });
      const room = await prisma.consultationRoom.findUniqueOrThrow({
        where: { id: firstSchedule.currentRevision.roomId },
      });
      const policy = firstSchedule.currentRevision.policyId;
      await client.query(
        `INSERT INTO scheduling_calendar_overrides(id,policy_id,local_date,mode,shift_codes)
        VALUES($1,$2,'2026-12-09','CLOSED',ARRAY[]::varchar[])`,
        [randomUUID(), policy],
      );
      await client.query(
        `INSERT INTO schedule_exceptions(id,establishment_id,room_id,starts_at,ends_at,reason_code)
        VALUES($1,$2,$3,'2026-12-09T13:00:00Z','2026-12-09T13:20:00Z','SPEC009_SYNTHETIC')`,
        [randomUUID(), hra.id, room.id],
      );
      const offer = (await f.patient.get(f.path).expect(200)).body;
      const bookingKey = randomUUID();
      const booking = (
        await f.patient
          .send(
            'post',
            '/appointments',
            {
              targetSlotId: offer.items[0].id,
              modality: 'SIS',
              confirmed: true,
            },
            bookingKey,
          )
          .expect(201)
      ).body;
      await client.query(
        `INSERT INTO slot_suppressions(slot_id,suppressed_at,reason_code) VALUES($1,now(),'SPEC009_SYNTHETIC')`,
        [offer.items[1].id],
      );
      const targetSchedule = [
        '00000000-0000-4000-8000-000000000001',
        'ffffffff-ffff-4fff-bfff-ffffffffffff',
        '12345678-1234-4abc-8def-1234567890ab',
      ].find((id) => shard(id) !== shard(firstSchedule.id))!;
      expect(targetSchedule, 'Two distinct deterministic shard inputs').toBeDefined();
      const targetRevision = randomUUID();
      await client.query('BEGIN');
      try {
        // Fresh legal offer two hours later, same policy/resources and capacity.
        // No constraints, triggers, horizon or authorization rules are disabled.
        await client.query(
          `INSERT INTO schedules(id,establishment_id,current_revision_id,state)
          SELECT $1,establishment_id,$2,state FROM schedules WHERE id=$3`,
          [targetSchedule, targetRevision, firstSchedule.id],
        );
        await client.query(
          `INSERT INTO schedule_revisions(id,schedule_id,revision,policy_id,shift_id,physician_id,specialty_id,room_id,local_date,starts_at,ends_at,capacity)
          SELECT $1,$2,1,policy_id,shift_id,physician_id,specialty_id,room_id,local_date,starts_at+interval '2 hours',ends_at+interval '2 hours',capacity
          FROM schedule_revisions WHERE id=$3`,
          [targetRevision, targetSchedule, firstSchedule.currentRevisionId],
        );
        const slots = (
          await client.query(
            'SELECT * FROM availability_slots WHERE schedule_id=$1 ORDER BY starts_at',
            [firstSchedule.id],
          )
        ).rows;
        for (const [ordinal, slot] of slots.entries()) {
          const id = randomUUID();
          await client.query(
            `INSERT INTO availability_slots(id,schedule_id,physician_id,specialty_id,room_id,starts_at,ends_at)
            SELECT $1,$2,physician_id,specialty_id,room_id,starts_at+interval '2 hours',ends_at+interval '2 hours' FROM availability_slots WHERE id=$3`,
            [id, targetSchedule, slot.id],
          );
          await client.query(
            'INSERT INTO schedule_revision_slots(schedule_id,revision_id,slot_id,ordinal) VALUES($1,$2,$3,$4)',
            [targetSchedule, targetRevision, id, ordinal],
          );
        }
        await client.query(
          `INSERT INTO schedule_occupancies(schedule_id,physician_id,room_id,starts_at,ends_at)
          SELECT $1,physician_id,room_id,starts_at+interval '2 hours',ends_at+interval '2 hours' FROM schedule_occupancies WHERE schedule_id=$2`,
          [targetSchedule, firstSchedule.id],
        );
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
      await client.query('SELECT spec009_bootstrap_cache_generations($1::uuid)', [hra.id]);
      const vector = async () =>
        (
          await client.query<{ family: string; shard: number; generation: string }>(
            'SELECT family,shard,generation::text FROM cache_generations WHERE establishment_id=$1 ORDER BY family,shard',
            [hra.id],
          )
        ).rows;
      const changes: Record<keyof typeof spec009WriterTables, string> = {
        specialties: "UPDATE specialties SET name=name || ' TEST'",
        consultation_rooms: 'UPDATE consultation_rooms SET updated_at=clock_timestamp()',
        hra_establishment: "UPDATE hra_establishment SET name=name || ' TEST'",
        physicians: "UPDATE physicians SET display_name=display_name || ' TEST'",
        physician_specialties: 'UPDATE physician_specialties SET is_active=NOT is_active',
        physician_availability: 'UPDATE physician_availability SET is_active=NOT is_active',
        scheduling_policy_revisions:
          'UPDATE scheduling_policy_revisions SET horizon_days=horizon_days-1',
        scheduling_shift_windows: 'UPDATE scheduling_shift_windows SET max_capacity=max_capacity-1',
        scheduling_calendar_overrides:
          'UPDATE scheduling_calendar_overrides SET local_date=local_date+1',
        schedules: 'UPDATE schedules SET version=version+1',
        schedule_revisions: 'UPDATE schedule_revisions SET revision=revision+10',
        schedule_revision_slots: 'UPDATE schedule_revision_slots SET ordinal=ordinal+100',
        availability_slots: `UPDATE availability_slots s SET ends_at=s.ends_at-interval '1 minute'
          WHERE NOT EXISTS (SELECT 1 FROM appointment_assignments a WHERE a.slot_id=s.id)`,
        schedule_occupancies: "UPDATE schedule_occupancies SET ends_at=ends_at-interval '1 minute'",
        schedule_exceptions: "UPDATE schedule_exceptions SET reason_code='SPEC009_UPDATED'",
        slot_suppressions: "UPDATE slot_suppressions SET reason_code='SPEC009_UPDATED'",
        appointment_occupancies: 'DELETE FROM appointment_occupancies',
      };
      for (const [table, sql] of Object.entries(changes) as [keyof typeof changes, string][]) {
        const before = await vector();
        await client.query('BEGIN');
        try {
          if (table === 'appointment_occupancies')
            await client.query("UPDATE appointments SET state='CANCELLED',version=version+1");
          const mutation = await client.query(sql);
          expect(mutation.rowCount, `Nonempty causal writer fixture: ${table}`).toBeGreaterThan(0);
          const after = await vector();
          const changed = after.filter((row, i) => row.generation !== before[i]!.generation);
          expect
            .soft([...new Set(changed.map((row) => row.family))].sort(), table)
            .toEqual([...spec009WriterTables[table].family].sort());
          if (spec009WriterTables[table].family.some((family) => family === 'offer_shard')) {
            const expected = ['slot_suppressions', 'appointment_occupancies'].includes(table)
              ? [shard(firstSchedule.id)]
              : [shard(firstSchedule.id), shard(targetSchedule)].sort((a, b) => a - b);
            expect
              .soft(
                changed
                  .filter((row) => row.family === 'offer_shard')
                  .map((row) => row.shard)
                  .sort((a, b) => a - b),
                `${table}: distinct affected schedules`,
              )
              .toEqual(expected);
          }
          for (const row of changed) {
            const prior = before.find(
              (item) => item.family === row.family && item.shard === row.shard,
            )!;
            expect
              .soft(BigInt(row.generation), `${table}: one increment per distinct key/statement`)
              .toBe(BigInt(prior.generation) + 1n);
          }
          await client.query('SET CONSTRAINTS ALL IMMEDIATE');
        } finally {
          await client.query('ROLLBACK');
        }
        expect(await vector(), `${table}: rollback restores content generation`).toEqual(before);
      }
      // A committed mutation, a statement touching many rows, and replay without
      // writes are distinct from the rollback cases above.
      const before = await vector();
      await client.query('GRANT SELECT,UPDATE ON specialties TO spec009_api');
      await client.query('SET ROLE spec009_api');
      try {
        await client.query("UPDATE specialties SET name=name || ' committed'");
      } finally {
        await client.query('RESET ROLE');
      }
      const committed = await vector();
      expect
        .soft(committed.find((row) => row.family === 'specialties')!.generation)
        .toBe(
          (BigInt(before.find((row) => row.family === 'specialties')!.generation) + 1n).toString(),
        );
      await f.patient
        .send(
          'post',
          '/appointments',
          { targetSlotId: offer.items[0].id, modality: 'SIS', confirmed: true },
          bookingKey,
        )
        .expect(201);
      expect(await vector()).toEqual(committed);
      expect(
        (await prisma.appointment.findUniqueOrThrow({ where: { id: booking.appointmentId } }))
          .state,
      ).toBe('CONFIRMED');
      const targetSlot = (
        await client.query(
          'SELECT id FROM availability_slots WHERE schedule_id=$1 ORDER BY starts_at LIMIT 1',
          [targetSchedule],
        )
      ).rows[0].id;
      const beforeMove = await vector();
      await f.patient
        .send(
          'post',
          `/appointments/${booking.appointmentId}/reschedule`,
          {
            targetSlotId: targetSlot,
            expectedVersion: 1,
            confirmed: true,
            reasonCode: 'PATIENT_REQUEST',
          },
          randomUUID(),
        )
        .expect(200);
      const afterMove = await vector();
      expect
        .soft(
          afterMove
            .filter((row, i) => row.generation !== beforeMove[i]!.generation)
            .map((row) => row.shard)
            .sort((a, b) => a - b),
          'A move changes both distinct schedule shards',
        )
        .toEqual([shard(firstSchedule.id), shard(targetSchedule)].sort((a, b) => a - b));

      // Two independent SQL writers contend on the shared control generation.
      // The observer proves the actual lock barrier before releasing the first
      // transaction; no timer determines when either writer may proceed.
      const left = await fixture.connect();
      const right = await fixture.connect();
      try {
        await left.query('BEGIN');
        await right.query('BEGIN');
        await left.query("SET LOCAL lock_timeout='5s'");
        await right.query("SET LOCAL lock_timeout='5s'");
        const leftPid = (await left.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        const rightPid = (await right.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        const prior = await vector();
        await left.query('UPDATE specialties SET updated_at=clock_timestamp()');
        const pending = right.query('UPDATE consultation_rooms SET updated_at=clock_timestamp()');
        // Attach both outcomes immediately, including unexpected server errors.
        const observed = pending.then(
          () => null,
          (error: unknown) => error,
        );
        try {
          const deadline = performance.now() + 5000;
          let blocked = false;
          while (performance.now() < deadline) {
            blocked = (
              await client.query('SELECT $1::int = ANY(pg_blocking_pids($2::int)) AS blocked', [
                leftPid,
                rightPid,
              ])
            ).rows[0].blocked;
            if (blocked) break;
          }
          expect(blocked, 'Second trigger reached the generation lock barrier').toBe(true);
          await left.query('COMMIT');
          expect(await observed).toBeNull();
          await right.query('COMMIT');
          const after = await vector();
          for (const family of ['specialties', 'rooms', 'offer_control']) {
            const delta = family === 'offer_control' ? 2n : 1n;
            expect(BigInt(after.find((row) => row.family === family)!.generation)).toBe(
              BigInt(prior.find((row) => row.family === family)!.generation) + delta,
            );
          }
        } finally {
          await left.query('ROLLBACK');
          await observed;
          await right.query('ROLLBACK');
        }
      } finally {
        await left.end();
        await right.end();
      }

      const observer = await fixture.connect();
      try {
        const baseline = (
          await observer.query(
            "SELECT generation::text FROM cache_generations WHERE establishment_id=$1 AND family='specialties'",
            [hra.id],
          )
        ).rows[0].generation;
        const protocol = (client as unknown as { connection: EventEmitter & { stream: Duplex } })
          .connection;
        const originalEmit = protocol.emit.bind(protocol);
        let commitSeen = false;
        let reached!: () => void;
        const ackBoundary = new Promise<void>((resolve) => {
          reached = resolve;
        });
        protocol.emit = (type, ...args) => {
          if (type === 'commandComplete' && (args[0] as { text?: string })?.text === 'COMMIT') {
            commitSeen = true;
            return true;
          }
          if (type === 'readyForQuery' && commitSeen) {
            reached();
            return true;
          }
          return originalEmit(type, ...args);
        };
        client.on('error', () => {});
        await client.query('BEGIN');
        await client.query("UPDATE specialties SET name=name || ' uncertain'");
        const outcome = client.query('COMMIT').then(
          () => 'ACKNOWLEDGED',
          () => 'UNCERTAIN',
        );
        try {
          await Promise.race([
            ackBoundary,
            delay(5000).then(() => {
              throw new Error('Missing COMMIT protocol barrier');
            }),
          ]);
          // Independent SQL sees the real durable commit while the application
          // has no acknowledgement. Close the real socket; no abandoned promise.
          const durable = (
            await observer.query(
              "SELECT generation::text FROM cache_generations WHERE establishment_id=$1 AND family='specialties'",
              [hra.id],
            )
          ).rows[0].generation;
          expect
            .soft(durable, 'Durable generation after uncertain acknowledgement')
            .toBe((BigInt(baseline) + 1n).toString());
        } finally {
          protocol.emit = originalEmit;
          protocol.stream.destroy(new Error('SPEC009 controlled acknowledgement loss'));
          expect(await outcome).toBe('UNCERTAIN');
        }
      } finally {
        await observer.end();
      }
    } finally {
      vi.unstubAllEnvs();
      await disconnect();
    }
  });
}, 120_000);

it('uses unsigned MD5 schedule shards in SQL and JavaScript without precision loss', async () => {
  await withSpec009GenerationDatabase(async ({ client, migrate }) => {
    await migrate(false);
    for (const id of [
      '00000000-0000-4000-8000-000000000001',
      'ffffffff-ffff-4fff-bfff-ffffffffffff',
      '12345678-1234-4abc-8def-1234567890ab',
    ]) {
      expect(
        (await client.query('SELECT spec009_schedule_shard($1::uuid) AS shard', [id])).rows[0]
          .shard,
      ).toBe(shard(id));
    }
  });
}, 90_000);

it('rejects a restored database incarnation under the old run identity before allowing reuse', async () => {
  await withSpec009GenerationDatabase(async (fixture) => {
    await fixture.migrate(false);
    await fixture.verifyTarget(fixture.connection);
    await fixture.recreateForIsolationTest();
    await expect(fixture.verifyTarget(fixture.connection)).rejects.toThrow(/identity|incarnation/i);
  });
}, 90_000);
