import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { Pool } from 'pg';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import { canonicalCacheQuery, buildCacheKey } from '../../src/shared/cache/cache-key.js';
import { encodeCacheEnvelope, decodeCacheEnvelope } from '../../src/shared/cache/cache-envelope.js';
import { readCacheGenerationVector } from '../../src/shared/cache/cache-generations.js';

const coalescerPath = '../../src/shared/cache/' + 'cache-coalescer.js';
const publisherPath = '../../src/shared/cache/' + 'cache-publisher.js';

it('coalesces local SQL only, bounds leaders/followers/queues, and cleans every map entry after origin failure', async () => {
  const { CacheCoalescer } = await import(coalescerPath);
  const { CacheReadAttempt } = await import(publisherPath);
  const remoteCalls: { args: readonly string[]; budget: number | undefined }[] = [];
  const read = new CacheReadAttempt({
    command: async (args: readonly string[], budget?: number) => {
      remoteCalls.push({ args, budget });
      throw new Error('controlled Redis miss');
    },
  });
  expect(await read.get('captured-immutable-key')).toBeNull();
  expect(await read.get('captured-immutable-key')).toBeNull();
  expect(remoteCalls).toHaveLength(1);
  expect(remoteCalls[0]!.args).toEqual(['GET', 'captured-immutable-key']);
  expect(remoteCalls[0]!.budget).toBeLessThanOrEqual(750);
  const coalescer = new CacheCoalescer();
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  let active = 0,
    peak = 0,
    calls = 0;
  const origin = async () => {
    calls++;
    active++;
    peak = Math.max(peak, active);
    try {
      await barrier;
      return 'synthetic-projection';
    } finally {
      active--;
    }
  };
  const leader = coalescer.load('same-generation-query', origin);
  const followers = Array.from({ length: 32 }, () =>
    coalescer.load('same-generation-query', origin),
  );
  const excess = coalescer.load('same-generation-query', origin).catch(() => null);
  expect(coalescer.snapshot().followers).toBe(32);
  expect(coalescer.snapshot().keys).toBeLessThanOrEqual(128);
  const others = Array.from({ length: 22 }, (_, i) => coalescer.load(`independent-${i}`, origin));
  expect(coalescer.snapshot().active).toBe(8);
  expect(coalescer.snapshot().queued).toBe(16);
  const rejected = coalescer.load('queue-full', origin).catch(() => null);
  release();
  expect(await leader).toBe('synthetic-projection');
  expect(await Promise.all(followers)).toEqual(Array(32).fill('synthetic-projection'));
  await Promise.all(others);
  expect(await excess).toBe('synthetic-projection');
  expect(await rejected).toBeNull();
  expect(peak).toBe(8);
  expect(calls).toBe(24);
  await expect(
    coalescer.load('origin-error', async () => {
      throw new Error('controlled TEST origin failure');
    }),
  ).rejects.toThrow();
  expect(coalescer.snapshot()).toMatchObject({ active: 0, queued: 0, keys: 0, followers: 0 });
  let finish!: () => void;
  const held = coalescer.load(
    'slow-key',
    () =>
      new Promise((resolve) => {
        finish = () => resolve('leader');
      }),
  );
  const began = performance.now();
  expect(await coalescer.load('slow-key', async () => 'bounded SQL fallback')).toBe(
    'bounded SQL fallback',
  );
  expect(performance.now() - began).toBeGreaterThanOrEqual(90);
  expect(performance.now() - began).toBeLessThan(250);
  finish();
  await held;
  const otherInstance = new CacheCoalescer();
  let duplicateOrigins = 0;
  await Promise.all([
    coalescer.load('shared-generation', async () => {
      duplicateOrigins++;
      return 1;
    }),
    otherInstance.load('shared-generation', async () => {
      duplicateOrigins++;
      return 1;
    }),
  ]);
  expect(duplicateOrigins).toBe(2); // No Redis NX serializes origins across instances.
});

it('publishes only after SQL cleanup, rechecks generations, and atomically enforces owner/size/key quotas in exclusive Redis', async () => {
  await withSpec009GenerationDatabase(
    async (f) => {
      const redis = f.redis!;
      expect(await redis.command(['PING'])).toBe('PONG');
      expect(
        await redis.command([
          'CONFIG',
          'GET',
          'maxmemory',
          'maxmemory-policy',
          'maxclients',
          'databases',
        ]),
      ).toEqual({
        maxmemory: '268435456',
        'maxmemory-policy': 'allkeys-lru',
        maxclients: '32',
        databases: '1',
      });
      const { CachePublisher, CacheReadAttempt } = await import(publisherPath);
      const script = readFileSync(
        new URL('../../src/shared/cache/cache-quota.lua', import.meta.url),
        'utf8',
      );
      const query = canonicalCacheQuery('specialties', f.hraId, {});
      await f.migrate(false);
      await f.client.query(
        `INSERT INTO hra_establishment(id,institutional_code,name,address,contact_channel,general_hours,updated_at) VALUES($1,'HRA-SYN-PIPE','HRA TEST','Synthetic TEST address','synthetic.invalid','TEST',now())`,
        [f.hraId],
      );
      await f.bootstrap(f.hraId);
      const vector = await readCacheGenerationVector(
        (statement) =>
          f.client.query(statement.text, statement.values).then((result) => result.rows),
        f.hraId,
        'specialties',
      );
      const vectorDigest = vector!.digest;
      const expected = { ...query, vectorDigest };
      const observedAt = new Date(
          (await f.client.query('SELECT clock_timestamp() AS now')).rows[0].now,
        ).toISOString(),
        validUntil = new Date(Date.parse(observedAt) + 4500).toISOString();
      const envelope = encodeCacheEnvelope(
        expected,
        { items: [], nextCursor: null },
        observedAt,
        validUntil,
      )!;
      const key = buildCacheKey(f.runId, 'specialties', vectorDigest, query.queryDigest);
      const lock = key + ':publish';
      await f.verifyTarget(f.connection);
      const pool = new Pool({
        connectionString: f.connection,
        max: 1,
        connectionTimeoutMillis: 1000,
        application_name: `spec009-${f.runId}-publication-test`,
      });
      const transport = {
        command: (...args: Parameters<typeof redis.command>) => {
          expect(pool.idleCount).toBe(pool.totalCount);
          return redis.command(...args);
        },
      };
      const recheck = async () => {
        const sql = await pool.connect();
        try {
          await sql.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
          const current = await readCacheGenerationVector(
            (statement) =>
              sql.query(statement.text, statement.values).then((result) => result.rows),
            f.hraId,
            'specialties',
          );
          const now = (await sql.query('SELECT clock_timestamp() AS now')).rows[0].now;
          await sql.query('COMMIT');
          return { vectorDigest: current!.digest, now };
        } finally {
          sql.release();
        }
      };
      const publisher = new CachePublisher({
        redis: transport,
        script,
        runId: f.runId,
        clock: () => Date.now(),
      });
      try {
        const publicationKeys: string[] = [];
        expect(
          publisher.enqueue({
            key,
            lockKey: lock,
            envelope,
            vectorDigest,
            validUntil,
            context: expected,
            recheck,
          }),
        ).toBe(true);
        await publisher.drain();
        expect(await redis.command(['GET', key])).toBe(envelope);
        expect(await redis.command(['GET', lock])).toBeNull();
        await redis.command(['DEL', key]);
        await f.client.query(
          "UPDATE cache_generations SET generation=generation+1 WHERE family='specialties'",
        );
        expect(
          publisher.enqueue({
            key,
            lockKey: lock,
            envelope,
            vectorDigest,
            validUntil,
            context: expected,
            recheck,
          }),
        ).toBe(true);
        await publisher.drain();
        expect(await redis.command(['GET', key])).toBeNull();
        // A real generation commit after recheck, followed by an application
        // ACK loss after the real Lua SET, can leave only an old immutable key.
        const freshVector = await readCacheGenerationVector(
          (statement) =>
            f.client.query(statement.text, statement.values).then((result) => result.rows),
          f.hraId,
          'specialties',
        );
        const context2 = { ...query, vectorDigest: freshVector!.digest };
        const key2 = buildCacheKey(
          f.runId,
          'specialties',
          context2.vectorDigest,
          query.queryDigest,
        );
        publicationKeys.push(key2, key2 + ':publish');
        const observed2 = (
          await f.client.query('SELECT clock_timestamp() AS now')
        ).rows[0].now.toISOString();
        const until2 = new Date(Date.parse(observed2) + 4500).toISOString();
        const envelope2 = encodeCacheEnvelope(
          context2,
          { items: [], nextCursor: null },
          observed2,
          until2,
        )!;
        let publishCalls = 0;
        const lateTransport = {
          command: async (args: readonly string[], budget?: number) => {
            expect(pool.idleCount).toBe(pool.totalCount);
            if (args[0] === 'EVAL' && args[5] === 'publish') {
              publishCalls++;
              await f.client.query(
                "UPDATE cache_generations SET generation=generation+1 WHERE family='specialties'",
              );
              await redis.command(args, budget);
              throw new Error('Controlled application ACK loss after real Redis SET');
            }
            return redis.command(args, budget);
          },
        };
        const latePublisher = new CachePublisher({ redis: lateTransport, script, runId: f.runId });
        try {
          expect(
            latePublisher.enqueue({
              key: key2,
              lockKey: key2 + ':publish',
              envelope: envelope2,
              vectorDigest: context2.vectorDigest,
              validUntil: until2,
              context: context2,
              recheck,
            }),
          ).toBe(true);
          await latePublisher.drain();
          expect(publishCalls).toBe(1);
          expect(await redis.command(['GET', key2])).toBe(envelope2);
          const newest = await readCacheGenerationVector(
            (statement) =>
              f.client.query(statement.text, statement.values).then((result) => result.rows),
            f.hraId,
            'specialties',
          );
          expect(
            await redis.command([
              'GET',
              buildCacheKey(f.runId, 'specialties', newest!.digest, query.queryDigest),
            ]),
          ).toBeNull();
          expect(
            decodeCacheEnvelope(envelope2, { ...query, vectorDigest: newest!.digest }, new Date()),
          ).toBeNull();
          expect(
            latePublisher.enqueue({
              key: buildCacheKey(f.runId, 'specialties', newest!.digest, query.queryDigest),
              lockKey: key2 + ':publish',
              envelope: envelope2,
              vectorDigest: newest!.digest,
              validUntil: until2,
              context: { ...query, vectorDigest: newest!.digest },
              recheck,
            }),
          ).toBe(false);
          // Loss/eviction of a publisher lock never permits an unowned SET,
          // and compare-delete cannot erase the subsequent owner's token.
          const context3 = { ...query, vectorDigest: newest!.digest };
          const key3 = buildCacheKey(
            f.runId,
            'specialties',
            context3.vectorDigest,
            query.queryDigest,
          );
          publicationKeys.push(key3, key3 + ':publish');
          const observed3 = (
            await f.client.query('SELECT clock_timestamp() AS now')
          ).rows[0].now.toISOString();
          const until3 = new Date(Date.parse(observed3) + 4500).toISOString();
          const envelope3 = encodeCacheEnvelope(
            context3,
            { items: [], nextCursor: null },
            observed3,
            until3,
          )!;
          expect(
            publisher.enqueue({
              key: key3,
              lockKey: key3 + ':publish',
              envelope: envelope3,
              vectorDigest: context3.vectorDigest,
              validUntil: until3,
              context: context3,
              recheck: async () => {
                const current = await recheck();
                expect(pool.idleCount).toBe(pool.totalCount);
                await redis.command(['DEL', key3 + ':publish']);
                await redis.command(['SET', key3 + ':publish', 'subsequent-owner', 'PX', '1500']);
                return current;
              },
            }),
          ).toBe(true);
          await publisher.drain();
          expect(await redis.command(['GET', key3])).toBeNull();
          expect(await redis.command(['GET', key3 + ':publish'])).toBe('subsequent-owner');
          await redis.command(['DEL', key3 + ':publish']);
          const observedExpiry = (
            await f.client.query('SELECT clock_timestamp() AS now')
          ).rows[0].now.toISOString();
          const untilExpiry = new Date(Date.parse(observedExpiry) + 1).toISOString();
          const expiring = encodeCacheEnvelope(
            context3,
            { items: [], nextCursor: null },
            observedExpiry,
            untilExpiry,
          )!;
          expect(
            publisher.enqueue({
              key: key3,
              lockKey: key3 + ':publish',
              envelope: expiring,
              vectorDigest: context3.vectorDigest,
              validUntil: untilExpiry,
              context: context3,
              recheck: async () => {
                let current = await recheck();
                while (current.now.getTime() < Date.parse(untilExpiry)) current = await recheck();
                return current;
              },
            }),
          ).toBe(true);
          await publisher.drain();
          expect(await redis.command(['GET', key3])).toBeNull();
        } finally {
          await latePublisher.close();
        }
        await redis.command(['DEL', ...publicationKeys]);
        // A stale owner's release cannot delete a newer publisher's lock.
        expect(await redis.command(['EVAL', script, '1', lock, 'acquire', 'owner-a'])).toBe(1);
        expect(await redis.command(['EVAL', script, '1', lock, 'release', 'owner-b'])).toBe(0);
        expect(await redis.command(['GET', lock])).toBe('owner-a');
        await redis.command(['EVAL', script, '1', lock, 'release', 'owner-a']);
        const quotaKeys = Array.from(
          { length: 4096 },
          (_, i) => `hra:spec009:${f.runId}:quota:${i}`,
        );
        for (let i = 0; i < quotaKeys.length; i += 64)
          await Promise.all(
            quotaKeys.slice(i, i + 64).map((key) => redis.command(['SET', key, 'synthetic'])),
          );
        expect(await redis.command(['DBSIZE'])).toBe(4096);
        expect(await redis.command(['EVAL', script, '1', lock, 'acquire', 'quota-owner'])).toBe(0);
        await redis.command(['DEL', quotaKeys[0]!]);
        expect(await redis.command(['EVAL', script, '1', lock, 'acquire', 'quota-owner'])).toBe(1);
        expect(
          await redis.command([
            'EVAL',
            script,
            '2',
            lock,
            key,
            'publish',
            'quota-owner',
            envelope,
            '1000',
          ]),
        ).toBe(0);
        await redis.command(['DEL', quotaKeys[1]!]);
        expect(
          await redis.command([
            'EVAL',
            script,
            '2',
            lock,
            key,
            'publish',
            'wrong-owner',
            envelope,
            '1000',
          ]),
        ).toBe(0);
        expect(
          await redis.command([
            'EVAL',
            script,
            '2',
            lock,
            key,
            'publish',
            'quota-owner',
            'x'.repeat(65537),
            '1000',
          ]),
        ).toBe(0);
        expect(
          await redis.command([
            'EVAL',
            script,
            '2',
            lock,
            key,
            'publish',
            'quota-owner',
            envelope,
            '1000',
          ]),
        ).toBe(1);
        expect(await redis.command(['DBSIZE'])).toBe(4096);
        // Exercise physical allkeys-lru after the exact key-count cases.
        // Redis retains its ratified 256MiB; only known TEST keys are updated.
        await redis.command(['EVAL', script, '1', lock, 'release', 'quota-owner']);
        await redis.command(['DEL', key]);
        const infoBefore = String(await redis.command(['INFO', 'stats']));
        const evictedBefore = Number(/^evicted_keys:(\d+)/m.exec(infoBefore)?.[1] ?? -1);
        const large = 'L'.repeat(65536);
        for (let i = 0; i < quotaKeys.length; i += 64) {
          await Promise.all(
            quotaKeys.slice(i, i + 64).map((key) => redis.command(['SET', key, large])),
          );
          expect(Number(await redis.command(['DBSIZE']))).toBeLessThanOrEqual(4096);
        }
        const infoAfter = String(await redis.command(['INFO', 'stats']));
        expect(Number(/^evicted_keys:(\d+)/m.exec(infoAfter)?.[1])).toBeGreaterThan(evictedBefore);
        await redis.command(['CLIENT', 'PAUSE', '1000', 'ALL']);
        let foregroundGets = 0;
        const foreground = new CacheReadAttempt({
          command: async (args: readonly string[], budget?: number) => {
            foregroundGets++;
            return transport.command(args, budget);
          },
        });
        const foregroundStarted = performance.now();
        expect(await foreground.get(key)).toBeNull();
        expect(await foreground.get(key)).toBeNull();
        expect(foregroundGets).toBe(1);
        expect(performance.now() - foregroundStarted).toBeLessThan(850);
        expect(publisher.enqueueDeletion(key)).toBe(true);
        await publisher.drain(); // Auxiliary work never extended foreground waiting.
      } finally {
        await publisher.close();
        await pool.end();
      }
    },
    { redis: true },
  );
}, 120000);

it('retains active cleanup, bounds auxiliary jobs to 16 and expires queued work at its original 1250ms deadline', async () => {
  await withSpec009GenerationDatabase(
    async (f) => {
      const { CachePublisher } = await import(publisherPath);
      const redis = f.redis!;
      const script = readFileSync(
        new URL('../../src/shared/cache/cache-quota.lua', import.meta.url),
        'utf8',
      );
      await f.migrate(false);
      await f.client.query(
        `INSERT INTO hra_establishment(id,institutional_code,name,address,contact_channel,general_hours,updated_at) VALUES($1,'HRA-SYN-QUEUE','HRA TEST','Synthetic TEST address','synthetic.invalid','TEST',now())`,
        [f.hraId],
      );
      await f.bootstrap(f.hraId);
      const vector = await readCacheGenerationVector(
        (statement) =>
          f.client.query(statement.text, statement.values).then((result) => result.rows),
        f.hraId,
        'specialties',
      );
      const observedAt = (
        await f.client.query('SELECT clock_timestamp() AS now')
      ).rows[0].now.toISOString();
      const validUntil = new Date(Date.parse(observedAt) + 4500).toISOString();
      const publisher = new CachePublisher({ redis, script, runId: f.runId });
      let release!: () => void, aborted!: () => void, abortFailed!: (error: Error) => void;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const abortBarrier = new Promise<void>((resolve, reject) => {
        aborted = resolve;
        abortFailed = reject;
      });
      let rechecks = 0;
      let acquiredAt = 0;
      const started = performance.now();
      try {
        const keys: string[] = [];
        for (let i = 1; i <= 16; i++) {
          const context = {
            ...canonicalCacheQuery('specialties', f.hraId, { limit: String(i) }),
            vectorDigest: vector!.digest,
          };
          const key = buildCacheKey(
            f.runId,
            'specialties',
            context.vectorDigest,
            context.queryDigest,
          );
          keys.push(key);
          const envelope = encodeCacheEnvelope(
            context,
            { items: [], nextCursor: null },
            observedAt,
            validUntil,
          )!;
          expect(
            publisher.enqueue({
              key,
              lockKey: key + ':publish',
              envelope,
              vectorDigest: context.vectorDigest,
              validUntil,
              context,
              recheck: async (signal: AbortSignal) => {
                rechecks++;
                if (acquiredAt === 0) acquiredAt = performance.now();
                const now = (await f.client.query('SELECT clock_timestamp() AS now')).rows[0].now;
                await new Promise<void>((resolve) => {
                  const onAbort = () => {
                    aborted();
                    void released.then(resolve);
                  };
                  if (signal.aborted) onAbort();
                  else signal.addEventListener('abort', onAbort, { once: true });
                });
                return { vectorDigest: context.vectorDigest, now };
              },
            }),
          ).toBe(true);
        }
        expect(publisher.snapshot()).toMatchObject({ active: 1, pending: 16, queued: 15 });
        const context = {
          ...canonicalCacheQuery('specialties', f.hraId, {}),
          vectorDigest: vector!.digest,
        };
        expect(
          publisher.enqueue({
            key: keys[0],
            lockKey: keys[0] + ':publish',
            envelope: '{}',
            vectorDigest: context.vectorDigest,
            validUntil,
            context,
            recheck: async () => ({ vectorDigest: context.vectorDigest, now: new Date() }),
          }),
        ).toBe(false);
        const barrierTimer = setTimeout(
          () => abortFailed(new Error('Publication abort barrier absent')),
          2000,
        );
        try {
          await abortBarrier;
        } finally {
          clearTimeout(barrierTimer);
        }
        const cleanupDeadline = performance.now() + 500;
        while (publisher.snapshot().queued > 0) {
          if (performance.now() > cleanupDeadline)
            throw new Error('Expired auxiliary queue did not clear');
          await yieldTurn();
        }
        expect(publisher.snapshot()).toMatchObject({ active: 1, pending: 1, queued: 0 });
        expect(rechecks).toBe(1);
        release();
        await publisher.drain();
        expect(performance.now() - started).toBeLessThan(1500);
        expect(publisher.snapshot().pending).toBe(0);
        expect(await Promise.all(keys.map((key) => redis.command(['GET', key])))).toEqual(
          Array(16).fill(null),
        );
        expect(acquiredAt).toBeGreaterThan(0);
        const pttlCheckAt = performance.now();
        const ttl = Number(await redis.command(['PTTL', keys[0] + ':publish']));
        const elapsedSinceAcquire = Math.max(0, pttlCheckAt - acquiredAt);
        const maxRemainingTtl = Math.max(0, Math.ceil(1500 - elapsedSinceAcquire) + 50);
        expect(
          ttl === -2 || (ttl >= 0 && ttl <= maxRemainingTtl && ttl <= 1500),
          JSON.stringify({ ttl, elapsedSinceAcquire, maxRemainingTtl }),
        ).toBe(true);
        if (ttl > 40) {
          await new Promise((r) => setTimeout(r, 30));
          const ttlAfter = Number(await redis.command(['PTTL', keys[0] + ':publish']));
          expect(ttlAfter === -2 || ttlAfter < ttl, JSON.stringify({ ttl, ttlAfter })).toBe(true);
        }
      } finally {
        release();
        await publisher.close();
      }
    },
    { redis: true },
  );
}, 120000);
