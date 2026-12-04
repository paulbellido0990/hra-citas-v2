import { expect, it } from 'vitest';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import {
  seedSpec009Actors,
  startSpec009TwoApis,
  publishSpec009Offer,
  waitSpec009Envelope,
  spec009Exchange,
} from '../support/spec009-two-api-fixture.js';

it('T045 old cached offer cannot confirm a second booking and the other API reflects committed occupancy', async () => {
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
        const initial = await spec009Exchange(
          apis.instances[1]!,
          actors.patient2.cookie,
          offer.path,
        );
        expect(initial.status).toBe(200);
        const keys = await waitSpec009Envelope(f, 'offer');
        const saved = await Promise.all(
          keys.map(async (key) => ({ key, raw: (await f.redis!.command(['GET', key])) as string })),
        );
        const slot = offer.slots[0]!.id;
        const won = await spec009Exchange(
          apis.instances[0]!,
          actors.patient.cookie,
          '/appointments',
          'POST',
          { targetSlotId: slot, modality: 'SIS', confirmed: true },
        );
        expect(won.status).toBe(201);
        for (const entry of saved)
          await f.redis!.command(['SET', entry.key, entry.raw, 'PX', '5000']);
        const lost = await spec009Exchange(
          apis.instances[1]!,
          actors.patient2.cookie,
          '/appointments',
          'POST',
          { targetSlotId: slot, modality: 'SIS', confirmed: true },
        );
        expect(lost.status).toBe(409);
        const after = await spec009Exchange(apis.instances[1]!, actors.patient2.cookie, offer.path);
        expect(after.status).toBe(200);
        expect(after.body.total).toBe(2);
        expect((after.body.items as { id: string }[]).some((row) => row.id === slot)).toBe(false);
        const durable = await f.client.query(
          'SELECT count(*)::int AS n FROM appointment_occupancies WHERE slot_id=$1',
          [slot],
        );
        expect(durable.rows[0].n).toBe(1);
      } finally {
        await apis.close();
      }
    },
    { redis: true, twoApis: true },
  );
}, 120000);
