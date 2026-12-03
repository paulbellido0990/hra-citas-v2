import type { Client } from 'pg';
import { describe, expect, it } from 'vitest';
import {
  readCacheGenerationVector,
  type CacheGeneration,
} from '../../src/shared/cache/cache-generations.js';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
const insertHra = async (client: Client, id: string) => {
  await client.query(
    `INSERT INTO hra_establishment(id,institutional_code,name,address,contact_channel,general_hours,updated_at)
    VALUES($1,'HRA-SYNTHETIC','HRA TEST','Synthetic TEST address','synthetic.invalid','TEST',now())`,
    [id],
  );
};

describe('SPEC-009 migration 0021 and bootstrap (T011/T013/T014)', () => {
  it('installs cleanly, bootstraps 67 rows after seed, preserves generations and API privileges', async () => {
    await withSpec009GenerationDatabase(async ({ client, hraId, migrate, bootstrap }) => {
      await migrate(false);
      await insertHra(client, hraId);
      expect(await bootstrap(hraId)).toContain('BOOTSTRAP_GENERATIONS_67_PASS');
      const triggers = await client.query(`
        SELECT tgname,tgtype,tgoldtable,tgnewtable FROM pg_trigger
        WHERE tgname IN ('spec009_cache_insert','spec009_cache_update','spec009_cache_delete')
      `);
      expect(triggers.rowCount).toBe(51);
      for (const trigger of triggers.rows) {
        expect(trigger.tgtype & 1, 'statement trigger, never row trigger').toBe(0);
        expect(trigger.tgoldtable).toBe(
          trigger.tgname.endsWith('insert') ? null : 'spec009_old_rows',
        );
        expect(trigger.tgnewtable).toBe(
          trigger.tgname.endsWith('delete') ? null : 'spec009_new_rows',
        );
      }
      const result = await client.query(
        'SELECT family,shard,generation::text FROM cache_generations WHERE establishment_id=$1 ORDER BY family,shard',
        [hraId],
      );
      expect(result.rowCount).toBe(67);
      expect(result.rows.every((row) => row.generation === '1')).toBe(true);
      await expect(
        client.query(
          "INSERT INTO cache_generations(establishment_id,family,shard) VALUES($1,'rooms',0)",
          [hraId],
        ),
      ).rejects.toMatchObject({ code: '23505' });
      await expect(
        client.query(
          "INSERT INTO cache_generations(establishment_id,family,shard) VALUES('00000000-0000-4000-8000-000000000099','rooms',0)",
        ),
      ).rejects.toMatchObject({ code: '23503' });
      await client.query(
        "UPDATE cache_generations SET generation=9007199254740993 WHERE establishment_id=$1 AND family='specialties'",
        [hraId],
      );
      await client.query('SELECT spec009_bootstrap_cache_generations($1::uuid)', [hraId]);
      expect(
        (
          await client.query(
            "SELECT generation::text FROM cache_generations WHERE establishment_id=$1 AND family='specialties'",
            [hraId],
          )
        ).rows[0].generation,
      ).toBe('9007199254740993');
      await client.query('GRANT SELECT ON cache_generations TO spec009_api');
      await client.query('SET ROLE spec009_api');
      for (const sql of [
        'DELETE FROM cache_generations',
        'UPDATE cache_generations SET generation=1',
        "INSERT INTO cache_generations(establishment_id,family,shard,generation) VALUES(gen_random_uuid(),'rooms',0,1)",
      ]) {
        await expect(client.query(sql)).rejects.toMatchObject({ code: '42501' });
      }
      await expect(
        client.query('SELECT spec009_bootstrap_cache_generations($1::uuid)', [hraId]),
      ).rejects.toMatchObject({ code: '42501' });
      await client.query('RESET ROLE');
      await expect(
        client.query(
          "UPDATE cache_generations SET generation=0 WHERE establishment_id=$1 AND family='specialties'",
          [hraId],
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        client.query(
          "UPDATE cache_generations SET shard=64 WHERE establishment_id=$1 AND family='offer_shard' AND shard=0",
          [hraId],
        ),
      ).rejects.toMatchObject({ code: '23514' });
      const read = (query: { text: string; values: unknown[] }) =>
        client.query(query.text, query.values).then((result) => result.rows);
      const rooms = await readCacheGenerationVector(read, hraId, 'rooms');
      expect(rooms?.entries.find((row) => row.family === 'specialties')?.generation).toBe(
        '9007199254740993',
      );
      expect(rooms).not.toBeNull();
      for (const overrides of [
        { generation: Number.MAX_SAFE_INTEGER },
        { generation: '0' },
        { generation: '9223372036854775808' },
        { establishment_id: '00000000-0000-4000-8000-000000000099' },
        { family: 'offer_shard' },
        { shard: 1 },
        { updated_at: new Date(NaN) },
      ]) {
        expect(
          await readCacheGenerationVector(
            async () =>
              [{ ...rooms!.entries[0]!, ...overrides }, rooms!.entries[1]!] as CacheGeneration[],
            hraId,
            'rooms',
          ),
        ).toBeNull();
      }
      await client.query(
        "UPDATE cache_generations SET generation=generation+1 WHERE establishment_id=$1 AND family='rooms'",
        [hraId],
      );
      expect((await readCacheGenerationVector(read, hraId, 'rooms'))?.digest).not.toBe(
        rooms?.digest,
      );
      await client.query(
        "DELETE FROM cache_generations WHERE establishment_id=$1 AND family='rooms'",
        [hraId],
      );
      await expect(
        client.query('SELECT spec009_bootstrap_cache_generations($1::uuid)', [hraId]),
      ).rejects.toMatchObject({ code: '23514' });
      expect(await readCacheGenerationVector(read, hraId, 'rooms')).toBeNull();
    });
  }, 120_000);

  it('upgrades populated 0020 without changing historical bytes or synthetic HRA data', async () => {
    await withSpec009GenerationDatabase(async ({ client, hraId, migrate }) => {
      await migrate(true);
      await insertHra(client, hraId);
      const before = (await client.query('SELECT * FROM hra_establishment WHERE id=$1', [hraId]))
        .rows[0];
      await migrate(false);
      expect(
        (await client.query('SELECT * FROM hra_establishment WHERE id=$1', [hraId])).rows[0],
      ).toEqual(before);
      expect(
        (
          await client.query(
            'SELECT count(*)::int AS count FROM cache_generations WHERE establishment_id=$1',
            [hraId],
          )
        ).rows[0].count,
      ).toBe(67);
    });
  }, 120_000);
});
