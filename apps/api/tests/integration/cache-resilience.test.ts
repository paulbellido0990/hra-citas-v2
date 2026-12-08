import { expect, it } from 'vitest';
import { readCacheGenerationVector } from '../../src/shared/cache/cache-generations.js';
import { canonicalCacheQuery, buildCacheKey } from '../../src/shared/cache/cache-key.js';
import { decodeCacheEnvelope } from '../../src/shared/cache/cache-envelope.js';
import { setTimeout as delay } from 'node:timers/promises';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import {
  seedSpec009Actors,
  startSpec009TwoApis,
  spec009Exchange,
  waitSpec009Envelope,
} from '../support/spec009-two-api-fixture.js';

for (const fault of ['pause', 'stop'] as const) {
  it(`T050 detects real Redis ${fault}, including the idle API, and recovers coherently`, async () => {
    await withSpec009GenerationDatabase(
      async (f) => {
        let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
        const apis = await startSpec009TwoApis(f, {
          cacheMode: 'shared',
          observeCache: true,
          prepare: async () => {
            actors = await seedSpec009Actors(f);
          },
        });
        let faulty = false;
        try {
          for (const api of apis.instances)
            expect(
              (await spec009Exchange(api, actors.patient.cookie, '/catalogs/specialties')).status,
            ).toBe(200);
          await waitSpec009Envelope(f, 'specialties');
          await Promise.all([apis.inspectCache(0, true), apis.inspectCache(1, true)]);
          await f.redisControl(fault);
          faulty = true;
          const t0 = performance.now();
          const responses = await Promise.all(
            Array.from({ length: 8 }, async () => {
              const start = performance.now();
              const response = await spec009Exchange(
                apis.instances[0]!,
                actors.patient.cookie,
                '/catalogs/specialties',
              );
              return { response, elapsed: performance.now() - start };
            }),
          );
          expect(responses).toHaveLength(8);
          console.info(
            'SPEC009_RESILIENCE_FAILURES',
            JSON.stringify((await apis.inspectCache(0)).failures),
          );
          expect(
            (await apis.inspectCache(0)).pressure.originActive,
            'Redis failure must use the original canonical SQL path, not reconstruct a cache candidate',
          ).toBe(0);
          for (const row of responses) {
            expect(row.response.status).toBe(200);
            expect(row.elapsed).toBeLessThanOrEqual(1000);
          }
          let observed;
          do {
            observed = await Promise.all([apis.inspectCache(0), apis.inspectCache(1)]);
            if (observed.every((row) => row.cache?.health?.state === 'DEGRADED')) break;
            await delay(5);
          } while (performance.now() - t0 < 2000);

          expect(observed!.map((row) => row.cache?.health?.state)).toEqual([
            'DEGRADED',
            'DEGRADED',
          ]);
          expect(performance.now() - t0).toBeLessThanOrEqual(2000);
          for (const row of observed!) {
            expect(row.cache!.redis.dataPending).toBe(0);
            expect(row.cache!.redis.probePending).toBeLessThanOrEqual(1);
            expect(row.cache!.redis.pending).toBe(
              row.cache!.redis.dataPending + row.cache!.redis.probePending,
            );
            expect(row.cache!.publication.pending).toBe(0);
          }
          for (const api of apis.instances) {
            const start = performance.now();
            expect((await fetch(api.url + '/ready')).status).toBe(200);
            expect(performance.now() - start).toBeLessThanOrEqual(5000);
            expect((await fetch(api.url + '/health')).status).toBe(200);
          }
          await f.client.query(
            "UPDATE specialties SET name='Especialidad sintetica recuperada',name_normalized='especialidad sintetica recuperada' WHERE id=(SELECT id FROM specialties WHERE is_active ORDER BY id LIMIT 1)",
          );
          await f.redisControl(fault === 'pause' ? 'unpause' : 'start');
          faulty = false;
          const tS = performance.now(),
            end = tS + 30000;
          let recovered = false;
          do {
            const states = await Promise.all([apis.inspectCache(0), apis.inspectCache(1)]);
            if (states.every((row) => row.cache?.health?.state === 'NORMAL')) {
              for (const row of states) expect(row.cache?.health?.successes).toBe(3);
              recovered = true;
              break;
            }
            await delay(25);
          } while (performance.now() < end);
          expect(recovered).toBe(true);
          expect(performance.now() - tS).toBeLessThanOrEqual(30000);
          for (const api of apis.instances) {
            const reply = await spec009Exchange(
              api,
              actors.patient.cookie,
              '/catalogs/specialties',
            );
            expect(reply.status).toBe(200);
            expect(JSON.stringify(reply.body.items)).toContain('Especialidad sintetica recuperada');
          }
          console.info(
            'SPEC009_RESILIENCE',
            JSON.stringify({
              fault,
              fallbackMs: Math.round(Math.max(...responses.map((row) => row.elapsed))),
              recoveryMs: Math.round(performance.now() - tS),
            }),
          );
        } finally {
          if (faulty) await f.redisControl(fault === 'pause' ? 'unpause' : 'start');
          await apis.close();
          expect(await apis.observeClosed()).toEqual({ processes: 0, listeners: 0, backends: 0 });
        }
      },
      { redis: true, twoApis: true },
    );
  }, 120000);
}

it('T050 isolates an asymmetric real TCP disconnect from the healthy API and recovers after three probes', async () => {
  await withSpec009GenerationDatabase(
    async (f) => {
      let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
      const apis = await startSpec009TwoApis(f, {
        cacheMode: 'shared',
        observeCache: true,
        prepare: async () => {
          actors = await seedSpec009Actors(f);
        },
      });
      let timer: ReturnType<typeof setInterval> | undefined, cutting: Promise<void> | undefined;
      try {
        for (const api of apis.instances)
          expect(
            (await spec009Exchange(api, actors.patient.cookie, '/catalogs/specialties')).status,
          ).toBe(200);
        await waitSpec009Envelope(f, 'specialties');
        const prefix = `spec009-${f.runId}-${apis.instances[1]!.instanceId}-`;
        const disconnect = async () => {
          const clients = String(await f.redis!.command(['CLIENT', 'LIST']))
            .trim()
            .split('\n')
            .map((line) => Object.fromEntries(line.split(' ').map((part) => part.split('='))));
          const owned = clients.filter((client) => client.name?.startsWith(prefix));
          for (const client of owned) {
            expect(client.name).toMatch(new RegExp(prefix + '[0-4]$'));
            await f.redis!.command(['CLIENT', 'KILL', 'ID', client.id!]);
          }
          return owned.length;
        };
        expect(await disconnect(), 'Exact owned API TCP clients required').toBe(5);
        timer = setInterval(() => {
          if (!cutting)
            cutting = disconnect()
              .then(() => {})
              .finally(() => {
                cutting = undefined;
              });
        }, 25);
        const end = performance.now() + 2000;
        let degraded = false;
        do {
          const state = await apis.inspectCache(1);
          if (state.cache?.health?.state === 'DEGRADED') {
            degraded = true;
            break;
          }
          await delay(5);
        } while (performance.now() < end);
        expect(degraded).toBe(true);
        expect((await apis.inspectCache(0)).cache?.health?.state).toBe('NORMAL');
        expect(
          (
            await spec009Exchange(
              apis.instances[0]!,
              actors.patient.cookie,
              '/catalogs/specialties',
            )
          ).status,
        ).toBe(200);
        clearInterval(timer);
        timer = undefined;
        await cutting;
        const recoveredAt = performance.now();
        let recovered = false;
        do {
          if ((await apis.inspectCache(1)).cache?.health?.state === 'NORMAL') {
            recovered = true;
            break;
          }
          await delay(25);
        } while (performance.now() - recoveredAt < 30000);
        expect(recovered).toBe(true);
        expect(
          (
            await spec009Exchange(
              apis.instances[1]!,
              actors.patient.cookie,
              '/catalogs/specialties',
            )
          ).status,
        ).toBe(200);
      } finally {
        clearInterval(timer);
        await cutting;
        await apis.close();
      }
    },
    { redis: true, twoApis: true },
  );
}, 120000);

it('T055 healthy Redis cannot serve a protected hot representation during a primary SQL blackhole', async () => {
  await withSpec009GenerationDatabase(
    async (f) => {
      let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
      const apis = await startSpec009TwoApis(f, {
        cacheMode: 'shared',
        observeCache: true,
        prepare: async () => {
          actors = await seedSpec009Actors(f);
        },
      });
      let pgPaused = false,
        gate: ReturnType<typeof apis.arm> | undefined;
      const cancellation = new AbortController();
      let pending:
        | Promise<{ status: number; body: Record<string, unknown> } | { aborted: boolean }>
        | undefined;
      try {
        for (const api of apis.instances)
          expect(
            (await spec009Exchange(api, actors.patient.cookie, '/catalogs/specialties')).status,
          ).toBe(200);
        const vector = await readCacheGenerationVector(
          (statement) =>
            f.client.query(statement.text, statement.values).then((result) => result.rows),
          f.hraId,
          'specialties',
        );
        expect(vector).not.toBeNull();
        const query = canonicalCacheQuery('specialties', f.hraId, { limit: '20' }, true),
          key = buildCacheKey(f.runId, 'specialties', vector!.digest, query.queryDigest);
        const end = performance.now() + 1500;
        let raw: unknown;
        do {
          raw = await f.redis!.command(['GET', key]);
          if (raw) break;
          await delay(5);
        } while (performance.now() < end);
        const now = (await f.client.query('SELECT clock_timestamp() AS now')).rows[0].now as Date;
        expect(
          decodeCacheEnvelope(
            typeof raw === 'string' || Buffer.isBuffer(raw) ? raw : null,
            { ...query, vectorDigest: vector!.digest },
            now,
          ),
        ).not.toBeNull();
        gate = apis.arm('get', 0);
        await f.pausePostgres(true);
        pgPaused = true;
        let status: number | undefined;
        pending = fetch(apis.instances[0]!.url + '/api/v1/catalogs/specialties', {
          headers: { cookie: actors.patient.cookie },
          signal: cancellation.signal,
        })
          .then(async (reply) => {
            status = reply.status;
            return { status: reply.status, body: (await reply.json()) as Record<string, unknown> };
          })
          .catch(() => ({ aborted: cancellation.signal.aborted }));
        expect((await fetch(apis.instances[0]!.url + '/health')).status).toBe(200);
        const readyAt = performance.now();
        expect((await fetch(apis.instances[0]!.url + '/ready')).status).toBe(503);
        expect(performance.now() - readyAt).toBeLessThanOrEqual(5000);
        expect((await apis.inspectCache(0)).cache?.health?.state).toBe('NORMAL');
        expect(gate.arrived(), 'SQL authority must precede any protected cache GET').toBe(false);
        expect(status === undefined || status === 503).toBe(true);
        cancellation.abort();
        const result = await pending;
        if ('body' in result) {
          expect(result.body).not.toHaveProperty('items');
          expect(result.body.code).toBe('SERVICE_UNAVAILABLE');
        } else expect(result.aborted).toBe(true);
        gate.cancel();
        gate = undefined;
        await f.pausePostgres(false);
        pgPaused = false;
        console.info(
          'SPEC009_PRIMARY_BLACKHOLE',
          JSON.stringify({
            protectedStatus: status ?? 'client_cancelled',
            readiness: 503,
            cacheGet: false,
          }),
        );
      } finally {
        cancellation.abort();
        await pending;
        gate?.cancel();
        if (pgPaused) await f.pausePostgres(false);
        await apis.close();
        expect(await apis.observeClosed()).toEqual({ processes: 0, listeners: 0, backends: 0 });
      }
    },
    { redis: true, twoApis: true },
  );
}, 120000);

it('T054 drains real SQL and closes in-flight Redis publication sockets within the shutdown envelope', async () => {
  await withSpec009GenerationDatabase(
    async (f) => {
      let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
      const apis = await startSpec009TwoApis(f, {
        cacheMode: 'shared',
        observeCache: true,
        prepare: async () => {
          actors = await seedSpec009Actors(f);
        },
      });
      const blocker = await f.connect();
      let locked = false,
        paused = false;
      let trap: ReturnType<typeof apis.arm> | undefined;
      let room:
        Promise<PromiseSettledResult<Awaited<ReturnType<typeof spec009Exchange>>>[]> | undefined;
      try {
        for (const api of apis.instances)
          expect(
            (await spec009Exchange(api, actors.patient.cookie, '/catalogs/specialties')).status,
          ).toBe(200);
        await waitSpec009Envelope(f, 'specialties');
        const blockerPid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0]
          .pid as number;
        await blocker.query('BEGIN');
        await blocker.query('LOCK TABLE consultation_rooms IN ACCESS EXCLUSIVE MODE');
        locked = true;
        room = Promise.allSettled([
          spec009Exchange(
            apis.instances[1]!,
            actors.patient2.cookie,
            '/catalogs/consultation-rooms?limit=82',
          ),
        ]);
        const end = performance.now() + 1000;
        let sqlInFlight = false;
        do {
          sqlInFlight =
            (
              await f.client.query(
                'SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name=$1 AND $2=ANY(pg_blocking_pids(pid))',
                ['spec009-pool:' + apis.instances[1]!.instanceId, blockerPid],
              )
            ).rows[0].n > 0;
          if (sqlInFlight) break;
          await delay(5);
        } while (performance.now() < end);
        expect(sqlInFlight).toBe(true);
        trap = apis.arm('publish', 0);
        expect(
          (
            await spec009Exchange(
              apis.instances[0]!,
              actors.patient.cookie,
              '/catalogs/specialties?limit=81',
            )
          ).status,
        ).toBe(200);
        await trap.wait();
        await f.redisControl('pause');
        paused = true;
        trap.release();
        trap = undefined;
        const commandBy = performance.now() + 500;
        let redisInFlight = false;
        do {
          redisInFlight = ((await apis.inspectCache(0)).cache?.dataCommands ?? 0) > 0;
          if (redisInFlight) break;
          await delay(5);
        } while (performance.now() < commandBy);
        expect(redisInFlight, 'Publication command reached a real data socket before close').toBe(
          true,
        );
        const closing = apis.close();
        await blocker.query('ROLLBACK');
        locked = false;
        await closing;
        const completed = await room;
        expect(completed[0]!.status).toBe('fulfilled');
        if (completed[0]!.status === 'fulfilled') expect(completed[0]!.value.status).toBe(200);
        const closed = [apis.redisClosure(0), apis.redisClosure(1)];
        console.info('SPEC009_REDIS_CLOSE', JSON.stringify(closed));
        expect(closed.some((row) => row.before.pending > 0)).toBe(true);
        for (const row of closed) {
          expect(row.elapsedMs).toBeLessThanOrEqual(250);
          expect(row.after).toMatchObject({ pending: 0, ready: 0, connecting: 0 });
        }
        expect(await apis.observeClosed()).toEqual({ processes: 0, listeners: 0, backends: 0 });
        console.info(
          'SPEC009_SHUTDOWN',
          JSON.stringify(
            closed.map((row) => ({
              before: row.before.pending,
              elapsedMs: row.elapsedMs,
              after: row.after.pending,
            })),
          ),
        );
      } finally {
        trap?.cancel();
        if (locked) await blocker.query('ROLLBACK');
        await room;
        if (paused) await f.redisControl('unpause');
        await blocker.end();
        await apis.close();
      }
    },
    { redis: true, twoApis: true },
  );
}, 120000);
