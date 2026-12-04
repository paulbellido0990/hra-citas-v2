import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { expect, it } from 'vitest';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import {
  seedSpec009Actors,
  startSpec009TwoApis,
  publishSpec009Offer,
  waitSpec009Envelope,
  withSpec009Oracle,
} from '../support/spec009-two-api-fixture.js';
import { listAvailability } from '../../src/modules/medical-schedules/availability.service.js';
import { checkSchedulingResponse } from './scheduling-contract.js';

it('T042 keeps canonical offer DTOs, filters, pages, no-store and fresh asOf without private caching', async () => {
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
        const read = async (index: number, path = offer.path + '&limit=1') => {
          const correlation = randomUUID();
          const response = await request(apis.instances[index]!.url)
            .get('/api/v1' + path)
            .set('Cookie', actors.patient.cookie)
            .set('X-Correlation-Id', correlation);
          expect(response.status).toBe(200);
          checkSchedulingResponse('get', path, response, correlation);
          expect(response.headers['cache-control']).toBe('no-store');
          return response.body;
        };
        const cold = await read(0);
        expect(cold.items).toHaveLength(1);
        expect(cold.total).toBe(3);
        await waitSpec009Envelope(f, 'offer');
        const hot = await read(1);
        const projection = (page: Record<string, unknown>) => {
          const copy = { ...page };
          delete copy.asOf;
          return copy;
        };
        expect(projection(hot)).toEqual(projection(cold));
        expect(Date.parse(hot.asOf)).toBeGreaterThanOrEqual(Date.parse(cold.asOf));
        const sql = await withSpec009Oracle(f, (prisma) =>
          prisma.$transaction(async (tx) => {
            const [row] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
            return listAvailability(tx, row!.now, {
              date: offer.day,
              physicianId: offer.physicianId,
              limit: 1,
            });
          }),
        );
        expect(projection(hot)).toEqual(projection(sql));
        const page2 = await read(1, offer.path + '&limit=1&cursor=' + cold.nextCursor);
        expect(page2.items[0].id).not.toBe(cold.items[0].id);
        expect(page2.total).toBe(3);
        const filter = await read(
          0,
          offer.path + '&specialtyId=' + offer.specialtyId.toUpperCase(),
        );
        expect(filter.total).toBe(3);
        const invalid = await request(apis.instances[1]!.url)
          .get('/api/v1' + offer.path + '&cursor=invalid')
          .set('Cookie', actors.patient.cookie);
        expect(invalid.status).toBe(400);
        const keys = (await f.redis!.command([
          'KEYS',
          `hra:spec009:${f.runId}:v1:offer:*`,
        ])) as string[];
        for (const key of keys.filter((k) => !k.endsWith(':publish'))) {
          const envelope = JSON.parse((await f.redis!.command(['GET', key])) as string);
          expect(envelope.payload).not.toHaveProperty('asOf');
          expect(JSON.stringify(envelope)).not.toMatch(
            /"(?:patientId|accountId|email|token|address|contactChannel)"/,
          );
          expect(
            Date.parse(envelope.validUntil) - Date.parse(envelope.observedAt),
          ).toBeLessThanOrEqual(5000);
        }
      } finally {
        await apis.close();
      }
    },
    { redis: true, twoApis: true },
  );
}, 120000);
