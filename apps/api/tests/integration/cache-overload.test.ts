import { expect, it } from 'vitest';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createConnection } from 'node:net';
import { CacheCoalescer } from '../../src/shared/cache/cache-coalescer.js';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import {
  seedSpec009Actors,
  startSpec009TwoApis,
  spec009Exchange,
  waitSpec009Envelope,
  prepareSpec009Write,
} from '../support/spec009-two-api-fixture.js';

// Submit the real 400-request HTTP burst across 8 pre-connected sockets (50
// pipelined requests each, ~9.5 KB/socket — well under the 64 KB loopback MTU
// and Node socket highWaterMark) flushed simultaneously once all sockets are
// connected. A single 76 KB write splits at 64 KB (~343 reqs = 256 active + 87
// waiting), letting queued waiters expire past the 100ms HTTP_WAIT_MS deadline
// before the second chunk is read.
function httpBurst(host: string, port: number, cookies: string[], lanes = 8) {
  const chunkSize = Math.ceil(cookies.length / lanes);
  const chunks: string[][] = [];
  for (let i = 0; i < cookies.length; i += chunkSize) {
    chunks.push(cookies.slice(i, i + chunkSize));
  }

  return new Promise<Awaited<ReturnType<typeof spec009Exchange>>[]>((resolve, reject) => {
    const laneSockets = chunks.map((laneCookies) => ({
      cookies: laneCookies,
      payload: laneCookies
        .map(
          (cookie) =>
            `GET /api/v1/catalogs/specialties HTTP/1.1\r\nHost: ${host}:${port}\r\nCookie: ${cookie}\r\nX-Correlation-ID: ${randomUUID()}\r\nConnection: keep-alive\r\n\r\n`,
        )
        .join(''),
      socket: createConnection({ host, port }),
      buffer: Buffer.alloc(0),
      replies: [] as Awaited<ReturnType<typeof spec009Exchange>>[],
    }));

    let settled = false;
    let connected = 0;
    let completedLanes = 0;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const lane of laneSockets) lane.socket.destroy();
      reject(error);
    };
    const timer = setTimeout(() => fail(Error('TEST_HTTP_BURST_DEADLINE')), 8000);

    for (const lane of laneSockets) {
      lane.socket.on('connect', () => {
        connected++;
        if (connected === laneSockets.length) {
          for (const ready of laneSockets) ready.socket.write(ready.payload);
        }
      });
      lane.socket.on('data', (data) => {
        lane.buffer = Buffer.concat([lane.buffer, data]);
        try {
          while (lane.replies.length < lane.cookies.length) {
            const end = lane.buffer.indexOf('\r\n\r\n');
            if (end < 0) break;
            const lines = lane.buffer.subarray(0, end).toString('utf8').split('\r\n');
            const status = Number(/^HTTP\/1\.1 (\d{3}) /.exec(lines.shift()!)?.[1]);
            const headers = new Headers(
              lines.map((line) => {
                const colon = line.indexOf(':');
                return [line.slice(0, colon), line.slice(colon + 1).trim()] as [string, string];
              }),
            );
            if (!Number.isInteger(status) || !headers.has('content-length'))
              throw Error('TEST_HTTP_BURST_INVALID_RESPONSE');
            const length = Number(headers.get('content-length'));
            if (lane.buffer.length < end + 4 + length) break;
            lane.replies.push({
              status,
              headers,
              body: JSON.parse(lane.buffer.subarray(end + 4, end + 4 + length).toString('utf8')),
            });
            lane.buffer = lane.buffer.subarray(end + 4 + length);
          }
          if (lane.replies.length === lane.cookies.length) {
            lane.socket.destroy();
            completedLanes++;
            if (completedLanes === laneSockets.length && !settled) {
              settled = true;
              clearTimeout(timer);
              resolve(laneSockets.flatMap((entry) => entry.replies));
            }
          }
        } catch (error) {
          fail(error instanceof Error ? error : Error(String(error)));
        }
      });
      lane.socket.on('error', (error) => fail(error));
      lane.socket.on('close', () => {
        if (!settled && lane.replies.length !== lane.cookies.length) {
          fail(Error('TEST_HTTP_BURST_INCOMPLETE'));
        }
      });
    }
  });
}

it('T051 bounds HTTP 256+128 and SQL saturation on two APIs without classifying it as abuse', async () => {
  await withSpec009GenerationDatabase(
    async (f) => {
      let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
      const apis = await startSpec009TwoApis(f, {
        cacheMode: 'shared',
        observeCache: true,
        prepare: async () => {
          actors = await seedSpec009Actors(f, 100);
        },
      });
      const blocker = await f.connect();
      let locked = false;
      let settlement:
        Promise<PromiseSettledResult<Awaited<ReturnType<typeof spec009Exchange>>>[]> | undefined;
      try {
        for (const api of apis.instances)
          expect(
            (await spec009Exchange(api, actors.patient.cookie, '/catalogs/specialties')).status,
          ).toBe(200);
        await waitSpec009Envelope(f, 'specialties');
        await Promise.all([apis.inspectCache(0, true), apis.inspectCache(1, true)]);
        await blocker.query('BEGIN');
        await blocker.query('LOCK TABLE cache_generations IN ACCESS EXCLUSIVE MODE');
        locked = true;
        settlement = Promise.all(
          apis.instances.map((api, index) =>
            httpBurst(
              api.host,
              api.port,
              Array.from({ length: 400 }, (_, i) => actors.patients[(i * 2 + index) % 100]!.cookie),
            ),
          ),
        ).then((replies) =>
          replies.flat().map((value) => ({ status: 'fulfilled' as const, value })),
        );
        const until = performance.now() + 1500;
        let pressure;
        do {
          pressure = await Promise.all([apis.inspectCache(0), apis.inspectCache(1)]);
          if (
            pressure.every(
              (row) => row.pressure.httpActive === 256 && row.pressure.httpWaiting === 128,
            )
          )
            break;
          await delay(10);
        } while (performance.now() < until);
        for (const row of pressure!) {
          expect(row.pressure.httpActive).toBe(256);
          expect(row.pressure.httpWaiting).toBe(128);
          expect(row.admission.sql.foreground).toBeLessThanOrEqual(17);
        }
        await blocker.query('ROLLBACK');
        locked = false;
        const replies = (await settlement!).map((result) => {
          if (result.status === 'rejected') throw result.reason;
          return result.value;
        });
        console.info(
          'SPEC009_OVERLOAD_OUTCOMES',
          JSON.stringify({
            statuses: replies.reduce<Record<string, number>>((map, r) => {
              map[r.status] = (map[r.status] ?? 0) + 1;
              return map;
            }, {}),
            states: await Promise.all([apis.inspectCache(0), apis.inspectCache(1)]),
          }),
        );
        expect(replies.some((r) => r.status === 503)).toBe(true);
        for (const reply of replies) {
          expect([200, 503]).toContain(reply.status);
          if (reply.status === 503) {
            expect(reply.body.code).toBe('SERVICE_UNAVAILABLE');
            expect(reply.headers.get('retry-after')).toBe('1');
            expect(reply.headers.get('cache-control')).toBe('no-store');
            expect(reply.headers.get('x-correlation-id')).toBe(reply.body.correlationId);
          }
        }
        const end = performance.now() + 2000;
        let clean = false;
        do {
          const state = await Promise.all([apis.inspectCache(0), apis.inspectCache(1)]);
          if (
            state.every(
              (row) => row.admission.http.active === 0 && row.admission.pendingCleanup === 0,
            )
          ) {
            clean = true;
            break;
          }
          await delay(10);
        } while (performance.now() < end);
        if (!clean) {
          const retained = await Promise.all([apis.inspectCache(0), apis.inspectCache(1)]);
          for (const row of retained)
            expect(row.admission.http.active).toBeLessThanOrEqual(row.admission.pendingCleanup);
        }
        await apis.close();
        expect(await apis.observeClosed()).toEqual({ processes: 0, listeners: 0, backends: 0 });
      } finally {
        if (locked) await blocker.query('ROLLBACK');
        await settlement;
        await blocker.end();
        await apis.close();
      }
    },
    { redis: true, twoApis: true },
  );
}, 120000);

it('T051 bounds origin reloads, followers and queues before the real canonical snapshot', async () => {
  await withSpec009GenerationDatabase(
    async (f) => {
      let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
      const apis = await startSpec009TwoApis(f, {
        cacheMode: 'shared',
        observeCache: true,
        prepare: async () => {
          actors = await seedSpec009Actors(f, 66);
        },
      });
      const releases: (() => void)[] = [];
      let settled:
        Promise<PromiseSettledResult<Awaited<ReturnType<typeof spec009Exchange>>>[]> | undefined;
      try {
        for (const api of apis.instances)
          expect(
            (await spec009Exchange(api, actors.patient.cookie, '/catalogs/specialties')).status,
          ).toBe(200);
        await waitSpec009Envelope(f, 'specialties');
        for (const index of [0, 1]) {
          const subjects = actors.patients.slice(index * 33, index * 33 + 33);
          await Promise.all(
            subjects.map((actor) => prepareSpec009Write(apis.instances[index]!, actor.cookie)),
          );
          await apis.inspectCache(index, true);
          const releaseGet = apis.holdCachePhase('get', index),
            releaseOrigin = apis.holdCachePhase('origin', index);
          releases.push(releaseGet, releaseOrigin);
          settled = Promise.allSettled(
            subjects.map((actor) =>
              spec009Exchange(
                apis.instances[index]!,
                actor.cookie,
                '/catalogs/specialties?limit=' + (91 + index),
              ),
            ),
          );
          const alignedBy = performance.now() + 2000;
          let aligned = false;
          let lastHoldsGet = 0;
          do {
            lastHoldsGet = (await apis.inspectCache(index)).holds.get;
            if (lastHoldsGet === 33) {
              aligned = true;
              break;
            }
            await delay(5);
          } while (performance.now() < alignedBy);
          expect(
            aligned,
            `33 readers passed actual initial SQL authority and actual GET (observed holds.get=${lastHoldsGet})`,
          ).toBe(true);
          releaseGet();
          const end = performance.now() + 2000;
          let row;
          do {
            row = await apis.inspectCache(index);
            if (
              row.pressure.originActive === 8 &&
              row.pressure.originQueued === 16 &&
              row.pressure.followers === 32
            )
              break;
            await delay(5);
          } while (performance.now() < end);
          releaseOrigin();
          const replies = (await settled).map((result) => {
            if (result.status === 'rejected') throw result.reason;
            return result.value;
          });
          console.info(
            'SPEC009_ORIGIN_PRESSURE',
            JSON.stringify({ index, pressure: row!.pressure, failures: row!.failures }),
          );
          expect(row!.pressure.originActive).toBe(8);
          expect(row!.pressure.originQueued).toBe(16);
          expect(row!.pressure.followers).toBe(32);
          expect(row!.pressure.originKeys).toBeLessThanOrEqual(128);
          for (const reply of replies) expect([200, 503]).toContain(reply.status);
          expect(replies.some((reply) => reply.status === 503)).toBe(true);
        }
      } finally {
        for (const release of releases) release();
        await settled;
        await apis.close();
      }
    },
    { redis: true, twoApis: true },
  );
}, 120000);

it('T051 enforces the physical 4096-key quota including locks and survives corruption, mass expiry and real eviction', async () => {
  const script = readFileSync(
    new URL('../../src/shared/cache/cache-quota.lua', import.meta.url),
    'utf8',
  );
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
      const namespace = `hra:spec009:${f.runId}:v1`,
        prefix = namespace + ':fixture:';
      const seed = async (start: number, body: string) => {
        let accepted = 0;
        for (let offset = 0; offset < 4096; offset += 16)
          await Promise.all(
            Array.from({ length: 16 }, async (_, j) => {
              const key = prefix + (start + offset + j),
                lock = key + ':publish',
                token = randomUUID();
              if ((await f.redis!.command(['EVAL', script, '1', lock, 'acquire', token])) !== 1)
                return;
              try {
                if (
                  (await f.redis!.command([
                    'EVAL',
                    script,
                    '2',
                    lock,
                    key,
                    'publish',
                    token,
                    body,
                    '1800000',
                  ])) === 1
                )
                  accepted++;
              } finally {
                await f.redis!.command(['EVAL', script, '1', lock, 'release', token]);
              }
            }),
          );
        return accepted;
      };
      const drained = async () => {
        const end = performance.now() + 1500;
        let empty = false;
        do {
          const rows = await Promise.all([apis.inspectCache(0), apis.inspectCache(1)]);
          if (rows.every((row) => row.cache?.publication.pending === 0)) {
            empty = true;
            break;
          }
          await delay(5);
        } while (performance.now() < end);
        expect(empty).toBe(true);
      };
      try {
        for (const api of apis.instances)
          expect(
            (await spec009Exchange(api, actors.patient.cookie, '/catalogs/specialties')).status,
          ).toBe(200);
        const original = await waitSpec009Envelope(f, 'specialties');
        await drained();
        expect(await seed(0, 'synthetic quota entry')).toBeGreaterThan(4000);
        for (let i = 0; i < 16 && Number(await f.redis!.command(['DBSIZE'])) < 4095; i++) {
          const key = prefix + 'finish-' + i,
            lock = key + ':publish',
            owner = randomUUID();
          if ((await f.redis!.command(['EVAL', script, '1', lock, 'acquire', owner])) !== 1)
            continue;
          try {
            await f.redis!.command([
              'EVAL',
              script,
              '2',
              lock,
              key,
              'publish',
              owner,
              'synthetic quota entry',
              '1800000',
            ]);
          } finally {
            await f.redis!.command(['EVAL', script, '1', lock, 'release', owner]);
          }
        }
        expect(await f.redis!.command(['DBSIZE'])).toBe(4095);
        const finalLock = prefix + 'quota-final-lock',
          token = randomUUID();
        expect(await f.redis!.command(['EVAL', script, '1', finalLock, 'acquire', token])).toBe(1);
        expect(await f.redis!.command(['DBSIZE'])).toBe(4096);
        let peak = 4096,
          observing: Promise<void> | undefined;
        const timer = setInterval(() => {
          if (!observing)
            observing = f
              .redis!.command(['DBSIZE'])
              .then((n) => {
                peak = Math.max(peak, Number(n));
              })
              .finally(() => {
                observing = undefined;
              });
        }, 10);
        try {
          const reads = await Promise.all(
            apis.instances.map((api, i) =>
              spec009Exchange(
                api,
                actors.patients[i]!.cookie,
                '/catalogs/specialties?limit=' + (98 + i),
              ),
            ),
          );
          for (const read of reads) expect(read.status).toBe(200);
        } finally {
          clearInterval(timer);
          await observing;
        }
        expect(peak).toBeLessThanOrEqual(4096);
        // Test fault changes only an already-owned key; it creates no extra key.
        expect(await f.redis!.command(['SET', original[0]!, 'corrupt', 'PX', '5000', 'XX'])).toBe(
          'OK',
        );
        const repaired = await spec009Exchange(
          apis.instances[1]!,
          actors.patient.cookie,
          '/catalogs/specialties',
        );
        expect(repaired.status).toBe(200);
        expect(repaired.body).toHaveProperty('items');
        await drained();
        const all = (await f.redis!.command(['KEYS', namespace + ':*'])) as string[];
        expect(all.every((key) => key.startsWith(namespace + ':'))).toBe(true);
        for (let offset = 0; offset < all.length; offset += 32)
          await Promise.all(
            all.slice(offset, offset + 32).map((key) => f.redis!.command(['PEXPIRE', key, '1'])),
          );
        await delay(10);
        // Redis can retain physically expired keys until active/lazy expiry.
        // Verify their actual expiry through Redis, without deleting a namespace.
        for (let offset = 0; offset < all.length; offset += 32) {
          const expired = (await f.redis!.command([
            'MGET',
            ...all.slice(offset, offset + 32),
          ])) as unknown[];
          expect(expired.every((value) => value === null)).toBe(true);
        }
        expect(await f.redis!.command(['DBSIZE'])).toBe(0);
        const refilled = await Promise.all(
          Array.from({ length: 80 }, (_, i) =>
            spec009Exchange(
              apis.instances[i % 2]!,
              actors.patients[i % 2]!.cookie,
              '/catalogs/specialties',
            ),
          ),
        );
        for (const reply of refilled) expect([200, 503]).toContain(reply.status);
        await drained();
        const number = (info: unknown, key: string) =>
          Number(new RegExp('(?:^|\\n)' + key + ':([0-9]+)').exec(String(info))?.[1] ?? -1);
        expect(number(await f.redis!.command(['INFO', 'memory']), 'maxmemory')).toBe(
          256 * 1024 * 1024,
        );
        const before = number(await f.redis!.command(['INFO', 'stats']), 'evicted_keys');
        await seed(10000, 'x'.repeat(65536));
        const after = number(await f.redis!.command(['INFO', 'stats']), 'evicted_keys');
        expect(after).toBeGreaterThan(before);
        expect(Number(await f.redis!.command(['DBSIZE']))).toBeLessThanOrEqual(4096);
        for (const api of apis.instances) {
          const read = await spec009Exchange(api, actors.patient.cookie, '/catalogs/specialties');
          expect(read.status).toBe(200);
          expect(read.body).toHaveProperty('items');
        }
        console.info(
          'SPEC009_REDIS_QUOTA',
          JSON.stringify({
            peak,
            expired: all.length,
            evictions: after - before,
            maxmemory: 256 * 1024 * 1024,
          }),
        );
      } finally {
        await apis.close();
      }
    },
    { redis: true, twoApis: true },
  );
}, 120000);

it('T051 bounds the real auxiliary publisher queue at sixteen and discards overflow', async () => {
  await withSpec009GenerationDatabase(
    async (f) => {
      let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
      const apis = await startSpec009TwoApis(f, {
        cacheMode: 'shared',
        observeCache: true,
        prepare: async () => {
          actors = await seedSpec009Actors(f, 32);
        },
      });
      let release: (() => void) | undefined;
      try {
        for (const api of apis.instances)
          expect(
            (await spec009Exchange(api, actors.patient.cookie, '/catalogs/specialties')).status,
          ).toBe(200);
        await waitSpec009Envelope(f, 'specialties');
        await Promise.all(
          actors.patients.map((actor) => prepareSpec009Write(apis.instances[0]!, actor.cookie)),
        );
        await apis.inspectCache(0, true);
        release = apis.holdCachePhase('publisher', 0);
        for (let offset = 0; offset < 16; offset += 4) {
          const replies = await Promise.all(
            Array.from({ length: 4 }, (_, j) =>
              spec009Exchange(
                apis.instances[0]!,
                actors.patients[offset + j]!.cookie,
                '/catalogs/specialties?limit=' + (offset + j + 2),
              ),
            ),
          );
          for (const reply of replies) expect(reply.status).toBe(200);
        }
        const full = await apis.inspectCache(0);
        expect(full.pressure.publisher).toBe(16);
        const overflow = await spec009Exchange(
          apis.instances[0]!,
          actors.patients[16]!.cookie,
          '/catalogs/specialties?limit=19',
        );
        expect(overflow.status).toBe(200);
        const result = await apis.inspectCache(0);
        console.info(
          'SPEC009_PUBLISHER_PRESSURE',
          JSON.stringify({ pressure: result.pressure, failures: result.failures }),
        );
        expect(result.pressure.publisherRejected).toBeGreaterThan(0);
        expect(result.failures.some((row) => row.code === 'TEST_PUBLISHER_HOLD_TIMEOUT')).toBe(
          false,
        );
        release();
        release = undefined;
        const end = performance.now() + 1250;
        let drained = false;
        do {
          if ((await apis.inspectCache(0)).cache?.publication.pending === 0) {
            drained = true;
            break;
          }
          await delay(5);
        } while (performance.now() < end);
        expect(drained).toBe(true);
      } finally {
        release?.();
        await apis.close();
      }
    },
    { redis: true, twoApis: true },
  );
}, 120000);

it('T051/T055 separates REPORT_BUSY and shared PostgreSQL abuse rejection while Redis is down', async () => {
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
        redisStopped = false;
      let first:
        Promise<PromiseSettledResult<Awaited<ReturnType<typeof spec009Exchange>>>[]> | undefined;
      try {
        const day = (
          await f.client.query(
            "SELECT (clock_timestamp() AT TIME ZONE 'America/Lima')::date::text AS day",
          )
        ).rows[0].day as string;
        const path = '/admin/reports/appointments?from=' + day + '&to=' + day;
        await blocker.query('BEGIN');
        await blocker.query('LOCK TABLE appointments IN ACCESS EXCLUSIVE MODE');
        locked = true;
        first = Promise.allSettled([
          spec009Exchange(apis.instances[0]!, actors.admission.cookie, path),
        ]);
        const blockerPid = (await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))
          .rows[0]!.pid;
        const end = performance.now() + 2000;
        let held = false;
        let blockedOnLock = false;
        do {
          const observed = (
            await f.client.query<{ guards: number; blocked: boolean }>(
              `SELECT
                 (SELECT count(*)::int FROM report_admission_guard WHERE token IS NOT NULL) AS guards,
                 EXISTS(
                   SELECT 1 FROM pg_stat_activity
                   WHERE application_name = $1 AND $2 = ANY(pg_blocking_pids(pid))
                 ) AS blocked`,
              ['spec009-pool:' + apis.instances[0]!.instanceId, blockerPid],
            )
          ).rows[0]!;
          held = observed.guards === 1;
          blockedOnLock = observed.blocked;
          if (held && blockedOnLock) break;
          await delay(5);
        } while (performance.now() < end);
        expect(held).toBe(true);
        expect(blockedOnLock).toBe(true);
        const busy = await spec009Exchange(apis.instances[1]!, actors.admission.cookie, path);
        expect(busy.status).toBe(429);
        expect(busy.body.code).toBe('REPORT_BUSY');
        expect(busy.headers.get('retry-after')).toBe('1');
        // Keep blocker holding ACCESS EXCLUSIVE until first deterministically hits lock_timeout (500ms) -> 503
        const reports = await first;
        await blocker.query('ROLLBACK');
        locked = false;
        expect(reports[0]!.status).toBe('fulfilled');
        if (reports[0]!.status === 'fulfilled') expect(reports[0]!.value.status).toBe(503);
        if (reports[0]!.status === 'fulfilled')
          expect(reports[0]!.value.body.code).toBe('REPORT_UNAVAILABLE');
        await f.redisControl('stop');
        redisStopped = true;
        for (let i = 0; i < 4; i++)
          expect(
            (
              await spec009Exchange(apis.instances[i % 2]!, '', '/auth/login', 'POST', {
                email: 'absent-synthetic@hra.local',
                password: 'Invalid synthetic password!',
              })
            ).status,
          ).toBe(401);
        for (const api of apis.instances) {
          const limited = await spec009Exchange(api, '', '/auth/login', 'POST', {
            email: 'absent-synthetic@hra.local',
            password: 'Invalid synthetic password!',
          });
          if (limited.status !== 429)
            console.info(
              'SPEC009_ABUSE_FAILURE',
              JSON.stringify(await apis.inspectCache(apis.instances.indexOf(api))),
            );
          expect(limited.status).toBe(429);
          expect(limited.body.code).toBe('ABUSE_LIMIT_TRIGGERED');
          expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
        }
        expect(
          (
            await f.client.query(
              "SELECT count(*)::int AS n FROM security_audit_logs WHERE action='ABUSE_LIMIT_TRIGGERED'",
            )
          ).rows[0].n,
        ).toBeGreaterThan(0);
        expect(
          (
            await f.client.query(
              'SELECT count(*)::int AS n FROM report_admission_guard WHERE token IS NOT NULL',
            )
          ).rows[0].n,
        ).toBe(0);
      } finally {
        if (locked) await blocker.query('ROLLBACK');
        await first;
        if (redisStopped) await f.redisControl('start');
        await blocker.end();
        await apis.close();
      }
    },
    { redis: true, twoApis: true },
  );
}, 120000);

it('T053 queued reloads preserve the requesting async authorization and admission context', async () => {
  const context = new AsyncLocalStorage<string>(),
    origins = new CacheCoalescer();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const active = Array.from({ length: 8 }, (_, i) =>
    context.run('active-' + i, () =>
      origins.loadOwn(async () => {
        await gate;
        return context.getStore();
      }),
    ),
  );
  const queued = context.run('queued-caller', () =>
    origins.loadOwn(async () => context.getStore()),
  );
  release();
  await Promise.all(active);
  expect(await queued).toBe('queued-caller');
});
