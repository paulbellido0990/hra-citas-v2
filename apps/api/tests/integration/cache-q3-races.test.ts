import { setTimeout as delay } from 'node:timers/promises';
import { readCacheGenerationVector } from '../../src/shared/cache/cache-generations.js';
import { buildCacheKey, canonicalCacheQuery } from '../../src/shared/cache/cache-key.js';
import { expect, it } from 'vitest';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import {
  seedSpec009Actors,
  startSpec009TwoApis,
  spec009Exchange,
  waitSpec009Envelope,
  publishSpec009Offer,
} from '../support/spec009-two-api-fixture.js';

for (const phase of ['snapshot', 'publish'] as const) {
  it(`T037 uses coherent snapshot and immutable generation keys across the ${phase} barrier`, async () => {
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
          const readVector = () =>
            readCacheGenerationVector(
              async (statement) => (await f.client.query(statement.text, statement.values)).rows,
              f.hraId,
              'specialties',
            );
          const oldVector = await readVector();
          expect(oldVector).not.toBeNull();
          const digest = canonicalCacheQuery('specialties', f.hraId, { limit: '100' }).queryDigest;
          const oldKey = buildCacheKey(f.runId, 'specialties', oldVector!.digest, digest);
          const barrier = apis.arm(phase, 0, phase === 'publish' ? 'ack-lost' : undefined);
          const request = spec009Exchange(
            apis.instances[0]!,
            actors.patient.cookie,
            '/catalogs/specialties?limit=100',
          );
          try {
            const reached = await barrier.wait();
            expect(reached.pid).toBe(apis.instances[0]!.pid);
            const target = (
              await f.client.query('SELECT id FROM specialties WHERE is_active ORDER BY id LIMIT 1')
            ).rows[0].id;
            await f.client.query(
              "UPDATE specialties SET description='Synthetic post-commit description',updated_at=clock_timestamp() WHERE id=$1",
              [target],
            );
            const vector = (
              await f.client.query(
                "SELECT generation::text FROM cache_generations WHERE establishment_id=$1 AND family='specialties'",
                [f.hraId],
              )
            ).rows[0].generation;
            barrier.release();
            const prior = await request;
            expect(prior.status).toBe(200);
            const fresh = await spec009Exchange(
              apis.instances[1]!,
              actors.patient.cookie,
              '/catalogs/specialties?limit=100',
            );
            expect(fresh.status).toBe(200);
            expect(
              (fresh.body.items as { id: string; description: string }[]).find(
                (r) => r.id === target,
              )?.description,
            ).toBe('Synthetic post-commit description');
            const current = await readVector();
            expect(current!.digest).not.toBe(oldVector!.digest);
            const activeKey = buildCacheKey(f.runId, 'specialties', current!.digest, digest);
            const waitKey = async (key: string) => {
              const end = performance.now() + 1600;
              do {
                const raw = await f.redis!.command(['GET', key]);
                if (typeof raw === 'string') return JSON.parse(raw);
                await delay(10);
              } while (performance.now() < end);
              throw new Error('Expected exact generation envelope');
            };
            const active = await waitKey(activeKey);
            expect(active.vectorDigest).toBe(current!.digest);
            expect(
              active.payload.items.find((row: { id: string }) => row.id === target).description,
            ).toBe('Synthetic post-commit description');
            if (phase === 'publish') {
              const residue = await waitKey(oldKey);
              expect(residue.vectorDigest).toBe(oldVector!.digest);
              expect(
                residue.payload.items.find((row: { id: string }) => row.id === target).description,
              ).not.toBe('Synthetic post-commit description');
            }
            const keys = await waitSpec009Envelope(f, 'specialties');
            // Actual late bytes may remain under the captured old key. No alias
            // named current or payload retagged with the new durable generation.
            for (const key of keys) {
              expect(key).not.toContain(':current:');
              const envelope = JSON.parse((await f.redis!.command(['GET', key])) as string);
              expect(envelope.family).toBe('specialties');
            }
            expect(BigInt(vector)).toBeGreaterThan(1n);
          } finally {
            barrier.release();
            await request.catch(() => {});
          }
        } finally {
          await apis.close();
        }
      },
      { redis: true, twoApis: true },
    );
  }, 120000);
}
it('T037 rollback leaves vector/data unchanged and recovered old Redis bytes remain inaccessible', async () => {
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
        const initial = await spec009Exchange(
          apis.instances[0]!,
          actors.patient.cookie,
          '/catalogs/specialties?limit=100',
        );
        expect(initial.status).toBe(200);
        const keys = await waitSpec009Envelope(f, 'specialties');
        const saved = await Promise.all(
          keys.map(async (key) => ({ key, raw: (await f.redis!.command(['GET', key])) as string })),
        );
        const before = (
          await f.client.query(
            "SELECT generation::text FROM cache_generations WHERE establishment_id=$1 AND family='specialties'",
            [f.hraId],
          )
        ).rows[0].generation;
        await f.client.query('BEGIN');
        await f.client.query("UPDATE specialties SET description='Synthetic rolled back'");
        await f.client.query('ROLLBACK');
        expect(
          (
            await f.client.query(
              "SELECT generation::text FROM cache_generations WHERE establishment_id=$1 AND family='specialties'",
              [f.hraId],
            )
          ).rows[0].generation,
        ).toBe(before);
        expect(
          (
            await spec009Exchange(
              apis.instances[1]!,
              actors.patient.cookie,
              '/catalogs/specialties?limit=100',
            )
          ).body,
        ).toEqual(initial.body);
        const mutation = await f.connect();
        try {
          await mutation.query('BEGIN');
          await mutation.query(
            "UPDATE specialties SET description='Synthetic committed replacement',updated_at=clock_timestamp()",
          );
          const lostAck = async () => {
            await mutation.query('COMMIT');
            await mutation.end();
            throw new Error('TEST_COMMIT_ACK_LOST');
          };
          await expect(lostAck()).rejects.toThrow('TEST_COMMIT_ACK_LOST');
        } finally {
          await mutation.end();
        }
        await f.redisControl('restart');
        const ready = performance.now() + 5000;
        while (f.redis!.snapshot().ready !== 5 && performance.now() < ready) await delay(10);
        expect(f.redis!.snapshot().ready).toBe(5);
        for (const savedEntry of saved)
          await f.redis!.command(['SET', savedEntry.key, savedEntry.raw, 'PX', '10000']);
        const actual = await spec009Exchange(
          apis.instances[1]!,
          actors.patient.cookie,
          '/catalogs/specialties?limit=100',
        );
        expect(
          (actual.body.items as { description: string }[]).every(
            (r) => r.description === 'Synthetic committed replacement',
          ),
        ).toBe(true);
      } finally {
        await apis.close();
      }
    },
    { redis: true, twoApis: true },
  );
}, 120000);

for (const phase of ['snapshot', 'publish'] as const) {
  it(`T048 offer Q3 remains coherent across ${phase} and all 65 primary generations`, async () => {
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
          const vector = () =>
            readCacheGenerationVector(
              async (q) => (await f.client.query(q.text, q.values)).rows,
              f.hraId,
              'offer',
            );
          const old = await vector();
          expect(old!.entries).toHaveLength(65);
          const digest = canonicalCacheQuery('offer', f.hraId, {
            date: offer.day,
            physicianId: offer.physicianId,
            limit: '100',
          }).queryDigest;
          const trap = apis.arm(phase, 0, phase === 'publish' ? 'ack-lost' : undefined);
          const pending = spec009Exchange(
            apis.instances[0]!,
            actors.patient.cookie,
            offer.path + '&limit=100',
          );
          try {
            await trap.wait();
            await f.client.query(
              "UPDATE physicians SET display_name='Medico sintetico actualizado' WHERE id=$1",
              [offer.physicianId],
            );
            trap.release();
            expect((await pending).status).toBe(200);
            const fresh = await spec009Exchange(
              apis.instances[1]!,
              actors.patient.cookie,
              offer.path + '&limit=100',
            );
            expect(fresh.status).toBe(200);
            expect(
              (fresh.body.items as { physicianName: string }[]).every(
                (row) => row.physicianName === 'Medico sintetico actualizado',
              ),
            ).toBe(true);
            const current = await vector();
            expect(current!.digest).not.toBe(old!.digest);
            const exact = async (key: string) => {
              const end = performance.now() + 1600;
              do {
                const raw = await f.redis!.command(['GET', key]);
                if (typeof raw === 'string') return JSON.parse(raw);
                await delay(10);
              } while (performance.now() < end);
              throw new Error('Exact offer generation not published');
            };
            const active = await exact(buildCacheKey(f.runId, 'offer', current!.digest, digest));
            expect(active.vectorDigest).toBe(current!.digest);
            if (phase === 'publish') {
              const residue = await exact(buildCacheKey(f.runId, 'offer', old!.digest, digest));
              expect(residue.payload.items[0].physicianName).not.toBe(
                'Medico sintetico actualizado',
              );
            }
          } finally {
            trap.release();
            await pending.catch(() => {});
          }
        } finally {
          await apis.close();
        }
      },
      { redis: true, twoApis: true },
    );
  }, 120000);
}
