import { expect, it } from 'vitest';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import {
  seedSpec009Actors,
  startSpec009TwoApis,
  spec009Exchange,
} from '../support/spec009-two-api-fixture.js';
import { canonicalCacheQuery } from '../../src/shared/cache/cache-key.js';

it('T036 retains CRUD/normalization/empty baselines in both processes and caches only eligible projections', async () => {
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
        const read = async (family: string, index = 1, query = '') => {
          const reply = await spec009Exchange(
            apis.instances[index]!,
            actors.patient.cookie,
            `/catalogs/${family}${query}`,
          );
          expect(reply.status).toBe(200);
          expect(reply.headers.get('cache-control')).toBe('no-store');
          return reply.body as {
            items: { id: string; name: string; specialtyId?: string }[];
            nextCursor: string | null;
          };
        };
        for (const kind of ['specialties', 'consultation-rooms']) {
          const parent = (await read('specialties')).items[0]!.id;
          await read(kind, 0);
          const input = {
            code: kind === 'specialties' ? 'S009_NEW' : 'R009_NEW',
            name: kind === 'specialties' ? 'Synthetic new specialty' : 'Synthetic new room',
            ...(kind === 'specialties'
              ? { description: 'Synthetic description' }
              : { specialtyId: parent, internalLocation: 'Synthetic floor' }),
          };
          const created = await spec009Exchange(
            apis.instances[0]!,
            actors.admin.cookie,
            `/admin/${kind}`,
            'POST',
            input,
          );
          expect(created.status).toBe(201);
          const id = created.body.id as string;
          expect((await read(kind)).items.some((row) => row.id === id)).toBe(true);
          const changed = await spec009Exchange(
            apis.instances[0]!,
            actors.admin.cookie,
            `/admin/${kind}/${id}`,
            'PATCH',
            { name: 'Synthetic renamed ' + kind },
          );
          expect(changed.status).toBe(200);
          expect((await read(kind)).items.find((row) => row.id === id)?.name).toBe(
            'Synthetic renamed ' + kind,
          );
          for (const [action, visible] of [
            ['deactivate', false],
            ['reactivate', true],
          ] as const) {
            const reply = await spec009Exchange(
              apis.instances[0]!,
              actors.admin.cookie,
              `/admin/${kind}/${id}/${action}`,
              'POST',
              {},
            );
            expect(reply.status).toBe(200);
            expect((await read(kind)).items.some((row) => row.id === id)).toBe(visible);
          }
          const all = await read(kind, 0, '?limit=100');
          expect(await read(kind, 1, '?limit=100')).toEqual(all);
          const empty = await read(kind, 1, '?search=NoSyntheticMatch');
          expect(empty.items).toEqual([]);
          const invalid = await spec009Exchange(
            apis.instances[0]!,
            actors.patient.cookie,
            `/catalogs/${kind}?cursor=invalid`,
          );
          expect(invalid.status).toBe(400);
        }
        const specialtyId = (await read('specialties')).items[0]!.id;
        const filtered = await read(
          'consultation-rooms',
          0,
          '?specialtyId=' + specialtyId + '&limit=100',
        );
        expect(
          await read(
            'consultation-rooms',
            1,
            '?specialtyId=' + specialtyId.toUpperCase() + '&limit=100',
          ),
        ).toEqual(filtered);
        expect(filtered.items.every((row) => row.specialtyId === specialtyId)).toBe(true);
        for (const kind of ['specialties', 'consultation-rooms']) {
          const invalid = await spec009Exchange(
            apis.instances[1]!,
            actors.patient.cookie,
            `/catalogs/${kind}?cursor=00000000-0000-4000-8000-000000000000`,
          );
          expect(invalid.status).toBe(400);
        }
        const searched = canonicalCacheQuery('specialties', f.hraId, {
          search: 'NoSyntheticMatch',
        }).queryDigest;
        const keys = (await f.redis!.command(['KEYS', `hra:spec009:${f.runId}:v1:*`])) as string[];
        expect
          .soft(
            keys.some((key) => key.includes(':specialties:')),
            'catalog caching is new, baseline CRUD already works',
          )
          .toBe(true);
        expect(keys.some((key) => key.includes(searched))).toBe(false);
        const inactive = await f.client.query('SELECT id FROM specialties WHERE is_active=true');
        for (const row of inactive.rows)
          await f.client.query(
            'UPDATE specialties SET is_active=false,deactivated_at=clock_timestamp() WHERE id=$1',
            [row.id],
          );
        expect((await read('specialties')).items).toEqual([]);
        expect((await read('consultation-rooms')).items).toEqual([]);
      } finally {
        await apis.close();
      }
    },
    { redis: true, twoApis: true },
  );
}, 120000);
