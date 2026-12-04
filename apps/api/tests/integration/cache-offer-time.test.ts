import { expect, it } from 'vitest';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import {
  seedSpec009Actors,
  startSpec009TwoApis,
  publishSpec009Offer,
  waitSpec009Envelope,
  prepareSpec009Clock,
  spec009Exchange,
} from '../support/spec009-two-api-fixture.js';

for (const boundary of [
  'slot-outside-page',
  'policy-until',
  'policy-from',
  'lima-midnight',
] as const) {
  it(`T043 rejects a temporal candidate at ${boundary} with unchanged generations`, async () => {
    await withSpec009GenerationDatabase(
      async (f) => {
        let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
        const apis = await startSpec009TwoApis(f, {
          cacheMode: 'shared',
          databaseClock: true,
          prepare: async () => {
            actors = await seedSpec009Actors(f);
            await prepareSpec009Clock(f);
          },
        });
        try {
          const offer = await publishSpec009Offer(f, apis, actors);
          const at =
            boundary === 'lima-midnight'
              ? new Date(offer.day + 'T04:59:58.000Z')
              : new Date(offer.slots[0]!.starts_at.getTime() - 2000);
          await f.client.query('UPDATE spec009_test_clock SET observed_at=$1', [at]);
          let edge = new Date(offer.slots[0]!.starts_at),
            expectedBefore = 3,
            expectedAfter = 2;
          if (boundary === 'policy-until') {
            edge = new Date(at.getTime() + 1000);
            expectedAfter = 0;
            await f.client.query('UPDATE scheduling_policy_revisions SET effective_until=$1', [
              edge,
            ]);
          }
          if (boundary === 'policy-from') {
            edge = new Date(at.getTime() + 1000);
            expectedBefore = 0;
            expectedAfter = 3;
            await f.client.query('UPDATE scheduling_policy_revisions SET effective_from=$1', [
              edge,
            ]);
          }
          if (boundary === 'lima-midnight') {
            edge = new Date(offer.day + 'T05:00:00Z');
            expectedBefore = 0;
            expectedAfter = 3;
            await f.client.query('UPDATE scheduling_policy_revisions SET horizon_days=1');
          }
          let path = offer.path + '&limit=1';
          if (boundary === 'slot-outside-page') {
            const all = await spec009Exchange(apis.instances[0]!, actors.patient.cookie, path);
            path += '&cursor=' + String(all.body.nextCursor);
          }
          const initial = await spec009Exchange(apis.instances[0]!, actors.patient.cookie, path);
          expect(initial.status).toBe(200);
          const keys = await waitSpec009Envelope(f, 'offer');
          expect(initial.body.total).toBe(expectedBefore);
          const entries = await Promise.all(
            keys.map(async (key) => JSON.parse((await f.redis!.command(['GET', key])) as string)),
          );
          expect(entries.every((e) => Date.parse(e.validUntil) <= edge.getTime())).toBe(true);
          const vector = await f.client.query(
            'SELECT family,shard,generation::text FROM cache_generations ORDER BY family,shard',
          );
          await f.client.query('UPDATE spec009_test_clock SET observed_at=$1', [
            new Date(edge.getTime() + 1),
          ]);
          const after = await spec009Exchange(apis.instances[1]!, actors.patient.cookie, path);
          expect(after.status).toBe(200);
          expect(after.body.total).toBe(expectedAfter);
          expect(
            (
              await f.client.query(
                'SELECT family,shard,generation::text FROM cache_generations ORDER BY family,shard',
              )
            ).rows,
          ).toEqual(vector.rows);
          expect(Date.parse(String(after.body.asOf))).toBeGreaterThanOrEqual(edge.getTime());
        } finally {
          await apis.close();
        }
      },
      { redis: true, twoApis: true },
    );
  }, 120000);
}
