import { createHash } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';

export type GenerationFamily = 'specialties' | 'rooms' | 'offer_control' | 'offer_shard';
export type CacheFamily = 'specialties' | 'rooms' | 'offer';
export interface CacheGeneration {
  establishment_id: string;
  family: GenerationFamily;
  shard: number;
  generation: string;
  updated_at: Date;
}
export type GenerationQuery = (statement: Prisma.Sql) => Promise<readonly CacheGeneration[]>;
const order: readonly GenerationFamily[] = ['specialties', 'rooms', 'offer_control', 'offer_shard'];

/** Reads a new primary snapshot every time; no process-local generation cache.
 * The caller owns authorization and the SQL lease/snapshot, never Redis. */
export async function readCacheGenerationVector(
  query: GenerationQuery,
  establishmentId: string,
  family: CacheFamily | 'all',
) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(establishmentId)) {
    throw new Error('Invalid institutional generation scope.');
  }
  const scope = establishmentId.toLowerCase();
  const families: readonly GenerationFamily[] =
    family === 'all'
      ? order
      : family === 'offer'
        ? ['offer_control', 'offer_shard']
        : family === 'rooms'
          ? ['specialties', 'rooms']
          : ['specialties'];
  const rows = await query(Prisma.sql`
    SELECT establishment_id::text, family::text, shard, generation::text, updated_at
    FROM cache_generations
    WHERE establishment_id=${scope}::uuid AND family::text IN (${Prisma.join(families)})
    ORDER BY family,shard
  `);
  const expected = families.flatMap((value) =>
    value === 'offer_shard'
      ? Array.from({ length: 64 }, (_, shard) => `${value}:${shard}`)
      : [`${value}:0`],
  );
  if (rows.length !== expected.length) return null;
  const seen = new Set<string>();
  for (const row of rows) {
    const key = `${row.family}:${row.shard}`;
    if (
      row.establishment_id !== scope ||
      !expected.includes(key) ||
      seen.has(key) ||
      typeof row.generation !== 'string' ||
      !/^[1-9]\d*$/.test(row.generation) ||
      BigInt(row.generation) > 9223372036854775807n ||
      !(row.updated_at instanceof Date) ||
      !Number.isFinite(row.updated_at.getTime())
    )
      return null;
    seen.add(key);
  }
  const entries = [...rows].sort(
    (a, b) => order.indexOf(a.family) - order.indexOf(b.family) || a.shard - b.shard,
  );
  const digest = createHash('sha256')
    .update(
      JSON.stringify(
        entries.map((row) => [row.establishment_id, row.family, row.shard, row.generation]),
      ),
    )
    .digest('hex');
  return { digest, entries };
}

export async function assertCacheGenerationBootstrap(
  query: GenerationQuery,
  establishmentId: string,
) {
  if (!(await readCacheGenerationVector(query, establishmentId, 'all'))) {
    throw new Error('Explicit generation bootstrap is missing or incomplete.');
  }
}
