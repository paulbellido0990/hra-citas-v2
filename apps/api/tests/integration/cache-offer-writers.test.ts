import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import {
  seedSpec009Actors,
  startSpec009TwoApis,
  publishSpec009Offer,
  waitSpec009Envelope,
  spec009Exchange,
  withSpec009Oracle,
} from '../support/spec009-two-api-fixture.js';
import { spec009WriterTables, spec009OfferWriterSql } from '../support/spec009-writer-inventory.js';
import { readCacheGenerationVector } from '../../src/shared/cache/cache-generations.js';
import { listAvailability } from '../../src/modules/medical-schedules/availability.service.js';

it('T044 every writer table changes the active primary vector admitted by both APIs, with RF063 and private-write exclusions', async () => {
  await withSpec009GenerationDatabase(
    async (f) => {
      let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
      const apis = await startSpec009TwoApis(f, {
        cacheMode: 'shared',
        prepare: async () => {
          actors = await seedSpec009Actors(f);
        },
      });
      try {
        const offer = await publishSpec009Offer(f, apis, actors);
        const read = async (index: number) => {
          const reply = await spec009Exchange(
            apis.instances[index]!,
            actors.patient.cookie,
            offer.path,
          );
          expect(reply.status).toBe(200);
          const page = { ...reply.body };
          delete page.asOf;
          return page;
        };
        expect((await read(0)).total).toBe(3);
        await waitSpec009Envelope(f, 'offer');
        const booked = await spec009Exchange(
          apis.instances[0]!,
          actors.patient.cookie,
          '/appointments',
          'POST',
          { targetSlotId: offer.slots[0]!.id, modality: 'SIS', confirmed: true },
        );
        expect(booked.status).toBe(201);
        expect((await read(1)).total).toBe(2);
        const exception = await spec009Exchange(
          apis.instances[0]!,
          actors.admission.cookie,
          '/admin/scheduling/exceptions',
          'POST',
          {
            date: offer.day,
            startLocal: '08:20',
            endLocal: '08:40',
            targetType: 'ROOM',
            targetId: offer.roomId,
            reasonCode: 'RESOURCE_UNAVAILABLE',
          },
        );
        expect(exception.status).toBe(201);
        expect((await read(1)).total).toBe(1);
        const ended = await spec009Exchange(
          apis.instances[1]!,
          actors.admission.cookie,
          '/admin/scheduling/exceptions/' + exception.body.id + '/end',
          'POST',
          { reasonCode: 'SCHEDULE_CORRECTION' },
        );
        expect(ended.status).toBe(200);
        await f.client.query(
          "INSERT INTO scheduling_calendar_overrides(id,policy_id,local_date,mode,shift_codes) SELECT $1,id,$2::date+5,'CLOSED',ARRAY[]::varchar[] FROM scheduling_policy_revisions LIMIT 1",
          [randomUUID(), offer.day],
        );
        const vector = () =>
          readCacheGenerationVector(
            async (q) => (await f.client.query(q.text, q.values)).rows,
            f.hraId,
            'offer',
          );
        const baseline = await vector();
        await f.client.query(
          "UPDATE digital_accounts SET email='private-sentinel@synthetic.hra.local' WHERE id=$1",
          [actors.patient2.accountId],
        );
        expect((await vector())!.digest).toBe(baseline!.digest);
        const observed: string[] = [];
        for (const [table, sql] of Object.entries(spec009OfferWriterSql)) {
          const before = await vector();
          await f.client.query('BEGIN');
          try {
            if (table === 'appointment_occupancies')
              await f.client.query("UPDATE appointments SET state='CANCELLED',version=version+1");
            const mutation = await f.client.query(sql);
            expect(mutation.rowCount, table + ' fixture must be nonempty').toBeGreaterThan(0);
            await f.client.query('SET CONSTRAINTS ALL IMMEDIATE');
            await f.client.query('COMMIT');
          } catch (error) {
            await f.client.query('ROLLBACK');
            throw error;
          }
          const current = await vector();
          expect(current!.digest, table).not.toBe(before!.digest);
          const expected = await withSpec009Oracle(f, (prisma) =>
            prisma.$transaction(async (tx) => {
              const [row] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
              return listAvailability(tx, row!.now, {
                date: offer.day,
                physicianId: offer.physicianId,
                limit: 20,
              });
            }),
          );
          const projection = { ...expected } as Record<string, unknown>;
          delete projection.asOf;
          expect(await read(0), table).toEqual(projection);
          expect(await read(1), table).toEqual(projection);
          observed.push(table);
        }
        expect(observed.sort()).toEqual(Object.keys(spec009WriterTables).sort());
      } finally {
        await apis.close();
      }
    },
    { redis: true, twoApis: true },
  );
}, 120000);
