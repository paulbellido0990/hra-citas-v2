import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  SqlQueryObserver,
  SQL_OPERATION_CATEGORIES,
  withSqlAccountingStage,
} from '../../src/shared/db/query-observer.js';
import { createDatabaseContext } from '../../src/shared/db/prisma.js';
import { CacheAside } from '../../src/shared/cache/cache-aside.js';
import { ReportAdmissionGuardService } from '../../src/modules/reports/report-admission-guard.service.js';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import {
  publishSpec009Offer,
  seedSpec009Actors,
  spec009Exchange,
  startSpec009TwoApis,
  waitSpec009Envelope,
} from '../support/spec009-two-api-fixture.js';

const execFileAsync = promisify(execFile);
const repoRoot = resolve(import.meta.dirname, '../../../..');
const sqlObserverScript = resolve(repoRoot, 'scripts/performance/spec009-sql-observer.ps1');
const luaScript = readFileSync(
  resolve(repoRoot, 'apps/api/src/shared/cache/cache-quota.lua'),
  'utf8',
);

function pwshBinary() {
  if (process.platform === 'win32') return 'powershell.exe';
  return existsSync('/home/usuario/.local/pwsh/pwsh') ? '/home/usuario/.local/pwsh/pwsh' : 'pwsh';
}

describe('T061/T062/T063/T066 net SQL accounting observer (I3)', () => {
  it('counts SQL statements and transactions separately across all I3 categories with zero raw SQL labels', async () => {
    await withSpec009GenerationDatabase(
      async (f) => {
        await f.migrate(false);
        await f.client.query(
          `INSERT INTO hra_establishment(id,institutional_code,name,address,contact_channel,general_hours,updated_at) VALUES($1,'HRA-SPEC009','Synthetic HRA','Synthetic address','Synthetic contact','Synthetic hours',clock_timestamp())`,
          [f.hraId],
        );
        await f.bootstrap(f.hraId);
        const observer = new SqlQueryObserver();
        const db = createDatabaseContext(f.connection, {
          resources: { runId: f.runId, instanceId: f.runId },
          observer,
        });
        const cache = new CacheAside(db, f.redis!, f.runId, luaScript, observer);
        const guard = new ReportAdmissionGuardService(
          db.pool,
          db.resources!,
          db.independent!,
          observer,
        );
        const runForeground = async <T>(work: () => Promise<T>) => {
          const tracked = db.resources!.track('foreground', work);
          try {
            return await tracked.result;
          } finally {
            await tracked.cleanup;
          }
        };
        try {
          const [hra] = await f.client
            .query<{ id: string }>('SELECT id FROM hra_establishment WHERE singleton_key=1')
            .then((r) => r.rows);
          expect(hra?.id).toBeTruthy();

          // 1. Known transaction oracle: BEGIN + 2 statements + COMMIT, then BEGIN + 1 + ROLLBACK
          await runForeground(async () => {
            const client = await db.pool.connect();
            try {
              await client.query('BEGIN');
              await withSqlAccountingStage('AUTH_INITIAL', () =>
                client.query('SELECT id FROM hra_establishment WHERE singleton_key=1'),
              );
              await withSqlAccountingStage('HRA_LOCK', () =>
                client.query('SELECT id FROM hra_establishment WHERE singleton_key=1 FOR UPDATE'),
              );
              await client.query('COMMIT');
            } finally {
              client.release();
            }

            const rollbackClient = await db.pool.connect();
            try {
              await rollbackClient.query('BEGIN');
              await withSqlAccountingStage('AUTH_FINAL', () =>
                rollbackClient.query('SELECT 1 AS ok'),
              );
              await rollbackClient.query('ROLLBACK');
            } finally {
              rollbackClient.release();
            }
          });

          // 2. Cache-aside cold read -> warm hit across specialties (closed DTO projection)
          const readSpec = () =>
            runForeground(() =>
              cache.read({
                family: 'specialties',
                query: { limit: 10 },
                authorize: async (tx) => {
                  await tx.$queryRaw`SELECT 1 AS authorized`;
                },
                scope: async () => hra!.id,
                load: async (tx) => {
                  const rows = await tx.specialty.findMany({
                    where: { isActive: true, deactivatedAt: null },
                    take: 10,
                  });
                  return {
                    items: rows.map((row) => ({
                      id: row.id,
                      establishmentId: row.establishmentId,
                      code: row.code,
                      name: row.name,
                      description: row.description,
                      isActive: true as const,
                      deactivatedAt: null,
                      createdAt: row.createdAt.toISOString(),
                      updatedAt: row.updatedAt.toISOString(),
                    })),
                    nextCursor: null,
                  };
                },
              }),
            );
          await readSpec();
          await cache.drainPublications();
          const beforeWarm = observer.snapshot();
          await readSpec();
          const afterWarm = observer.snapshot();
          // Warm hit must NOT execute CACHE_PAYLOAD SQL
          expect(afterWarm.statements.byCategory.CACHE_PAYLOAD).toBe(
            beforeWarm.statements.byCategory.CACHE_PAYLOAD,
          );
          expect(afterWarm.statements.byCategory.AUTH_INITIAL).toBeGreaterThan(
            beforeWarm.statements.byCategory.AUTH_INITIAL,
          );
          expect(afterWarm.statements.byCategory.AUTH_FINAL).toBeGreaterThan(
            beforeWarm.statements.byCategory.AUTH_FINAL,
          );

          // 3. Guard control operations C + R + A + repair
          await runForeground(async () => {
            const ac = new AbortController();
            const held = await guard.acquire(
              '11111111-1111-4111-8111-111111111111',
              performance.now() + 2000,
              ac.signal,
            );
            await guard.finish(held, Promise.resolve(), performance.now() + 2000);
            await db.independent!.run('A', 'audit-oracle-1', async () => {
              const client = await db.pool.connect();
              try {
                await client.query('SELECT 1 AS audit_probe');
              } finally {
                client.release();
              }
            });
            await guard.repairNow();
          });

          // 4. Trigger invalidation DML + explicit discarded publication / retry / deadlock accounting
          await runForeground(async () => {
            await db.prisma.specialty.create({
              data: {
                establishmentId: hra!.id,
                code: 'SQLOBS01',
                codeNormalized: 'sqlobs01',
                name: 'SQL Observer Specialty',
                nameNormalized: 'sql observer specialty',
                description: 'Synthetic specialty for I3 accounting',
              },
            });
          });
          observer.recordPublishDiscarded();
          observer.recordRetry();
          observer.recordDeadlock();

          const snap = observer.snapshot();

          // Exact separation between transactions and data statements
          expect(snap.transactions.begin).toBeGreaterThanOrEqual(4);
          expect(snap.transactions.commit).toBeGreaterThanOrEqual(3);
          expect(snap.transactions.rollback).toBeGreaterThanOrEqual(1);
          expect(snap.transactions.total).toBe(
            snap.transactions.commit + snap.transactions.rollback,
          );
          expect(snap.statements.total).toBeGreaterThan(0);

          // All I3 categories accounted explicitly
          expect(snap.statements.byCategory.AUTH_INITIAL).toBeGreaterThanOrEqual(2);
          expect(snap.statements.byCategory.AUTH_FINAL).toBeGreaterThanOrEqual(2);
          expect(snap.statements.byCategory.CACHE_GATE).toBeGreaterThanOrEqual(1);
          expect(snap.statements.byCategory.CACHE_VECTOR).toBeGreaterThanOrEqual(2);
          expect(snap.statements.byCategory.CACHE_PAYLOAD).toBeGreaterThanOrEqual(1);
          expect(snap.statements.byCategory.CACHE_RECHECK).toBeGreaterThanOrEqual(1);
          expect(snap.statements.byCategory.GUARD_CONTROL_C).toBeGreaterThanOrEqual(1);
          expect(snap.statements.byCategory.GUARD_CONTROL_R).toBeGreaterThanOrEqual(1);
          expect(snap.statements.byCategory.GUARD_CONTROL_A).toBeGreaterThanOrEqual(1);
          expect(snap.statements.byCategory.HRA_LOCK).toBeGreaterThanOrEqual(1);
          expect(snap.events.triggerInvalidations).toBeGreaterThanOrEqual(1);
          expect(snap.events.guardRepairs).toBeGreaterThanOrEqual(1);
          expect(snap.events.publishDiscarded).toBeGreaterThanOrEqual(1);
          expect(snap.events.retries).toBe(1);
          expect(snap.events.deadlocks).toBe(1);

          // Wait / checkout / SQL duration metrics
          expect(snap.timings.checkoutCount).toBeGreaterThan(0);
          expect(snap.timings.checkoutMaxMs).toBeGreaterThanOrEqual(0);
          expect(snap.timings.sqlTotalMs).toBeGreaterThan(0);
          expect(snap.timings.hraLockCount).toBeGreaterThanOrEqual(1);
          expect(snap.timings.hraWaitMaxMs).toBeGreaterThanOrEqual(0);
          expect(snap.timings.hraHoldMaxMs).toBeGreaterThanOrEqual(0);

          // Strictly static labels — zero raw SQL or secrets
          for (const key of Object.keys(snap.statements.byCategory)) {
            expect(SQL_OPERATION_CATEGORIES).toContain(key);
          }
          const serialized = JSON.stringify(snap);
          expect(serialized).not.toMatch(/SELECT |INSERT |UPDATE |DELETE |WHERE |FROM /i);
          expect(serialized).not.toContain('SQLOBS01');
          expect(serialized).not.toContain(f.connection);
          console.log('SPEC009_I3_ORACLE', JSON.stringify(snap));
        } finally {
          await guard.close();
          await cache.close();
          await db.disconnect();
        }
      },
      { redis: true },
    );
  }, 120000);

  it('external TEST SQL collector observes pg_stat_activity, pg_locks, pg_blocking_pids and pg_stat_statements without raw SQL', async () => {
    await withSpec009GenerationDatabase(async (f) => {
      expect(existsSync(sqlObserverScript)).toBe(true);
      const { stdout } = await execFileAsync(
        pwshBinary(),
        [
          '-NoProfile',
          '-File',
          sqlObserverScript,
          '-DatabaseUrl',
          f.connection,
          '-RunId',
          f.runId,
        ],
        {
          env: {
            ...process.env,
            NODE_ENV: 'test',
            SPEC009_RUN_ID: f.runId,
          },
          timeout: 30000,
        },
      );
      const collected = JSON.parse(stdout.trim()) as {
        runId: string;
        activity: { total: number; active: number; waiting: number };
        locks: { total: number; waiting: number };
        blocking: { blockedCount: number; maxBlockers: number };
        statements: { available: boolean; operations: Array<{ label: string; calls: number }> };
      };
      expect(collected.runId).toBe(f.runId);
      expect(collected.activity.total).toBeGreaterThanOrEqual(1);
      expect(collected.locks.total).toBeGreaterThanOrEqual(0);
      expect(collected.blocking.blockedCount).toBeGreaterThanOrEqual(0);
      expect(typeof collected.statements.available).toBe('boolean');
      expect(stdout).not.toMatch(/SELECT |INSERT |UPDATE |DELETE |postgres:\/\//i);
    });
  }, 60000);

  it('T063 measures off vs cold vs warm net SQL across specialties, rooms and offer plus EXPLAIN (ANALYZE, BUFFERS)', async () => {
    await withSpec009GenerationDatabase(
      async (f) => {
        let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
        const apis = await startSpec009TwoApis(f, {
          cacheMode: 'shared',
          prepare: async () => {
            actors = await seedSpec009Actors(f, 4);
          },
        });
        try {
          const offer = await publishSpec009Offer(f, apis, actors);
          // Warm both specialties, rooms and offer across two real APIs
          for (const path of [
            '/catalogs/specialties?limit=20',
            '/catalogs/consultation-rooms?limit=20',
            offer.path,
          ]) {
            const cold = await spec009Exchange(apis.instances[0]!, actors.patient.cookie, path);
            expect(cold.status).toBe(200);
          }
          await waitSpec009Envelope(f, 'specialties');
          await waitSpec009Envelope(f, 'rooms');
          await waitSpec009Envelope(f, 'offer');

          const warmSpec = await spec009Exchange(
            apis.instances[1]!,
            actors.patient2.cookie,
            '/catalogs/specialties?limit=20',
          );
          const warmRoom = await spec009Exchange(
            apis.instances[1]!,
            actors.patient2.cookie,
            '/catalogs/consultation-rooms?limit=20',
          );
          const warmOffer = await spec009Exchange(
            apis.instances[1]!,
            actors.patient2.cookie,
            offer.path,
          );
          expect(warmSpec.status).toBe(200);
          expect(warmRoom.status).toBe(200);
          expect(warmOffer.status).toBe(200);

          // Measure net SQL off vs cold vs warm on direct observer for specialties, rooms, offer
          const observer = new SqlQueryObserver();
          const db = createDatabaseContext(f.connection, {
            resources: { runId: f.runId, instanceId: f.runId },
            observer,
          });
          const cache = new CacheAside(db, f.redis!, f.runId, luaScript, observer);
          try {
            const [hra] = await f.client
              .query<{ id: string }>('SELECT id FROM hra_establishment WHERE singleton_key=1')
              .then((r) => r.rows);
            const runFg = async <T>(work: () => Promise<T>) => {
              const tracked = db.resources!.track('foreground', work);
              try {
                return await tracked.result;
              } finally {
                await tracked.cleanup;
              }
            };
            const summary: Record<string, unknown> = {};
            const loadFamily = async (
              tx: Parameters<Parameters<typeof db.prisma.$transaction>[0]>[0],
              family: 'specialties' | 'rooms' | 'offer',
            ) => {
              if (family === 'specialties') {
                const rows = await tx.specialty.findMany({
                  where: { isActive: true, deactivatedAt: null },
                  take: 20,
                });
                return {
                  items: rows.map((row) => ({
                    id: row.id,
                    establishmentId: row.establishmentId,
                    code: row.code,
                    name: row.name,
                    description: row.description,
                    isActive: true as const,
                    deactivatedAt: null,
                    createdAt: row.createdAt.toISOString(),
                    updatedAt: row.updatedAt.toISOString(),
                  })),
                  nextCursor: null,
                };
              }
              if (family === 'rooms') {
                const rows = await tx.consultationRoom.findMany({
                  where: { isActive: true, deactivatedAt: null },
                  include: { specialty: { select: { code: true, name: true } } },
                  take: 20,
                });
                return {
                  items: rows.map((row) => ({
                    id: row.id,
                    establishmentId: row.establishmentId,
                    code: row.code,
                    name: row.name,
                    specialtyId: row.specialtyId,
                    specialtyCode: row.specialty.code,
                    specialtyName: row.specialty.name,
                    internalLocation: row.internalLocation,
                    isActive: true as const,
                    deactivatedAt: null,
                    createdAt: row.createdAt.toISOString(),
                    updatedAt: row.updatedAt.toISOString(),
                  })),
                  nextCursor: null,
                };
              }
              const slots = await tx.availabilitySlot.findMany({ take: 20 });
              return {
                items: [] as Array<Record<string, unknown>>,
                total: slots.length,
                nextCursor: null,
                zone: 'America/Lima' as const,
              };
            };

            for (const family of ['specialties', 'rooms', 'offer'] as const) {
              const runOff = async () =>
                runFg(() =>
                  db.prisma.$transaction(async (tx) => {
                    await withSqlAccountingStage('AUTH_INITIAL', () =>
                      tx.$queryRaw`SELECT 1 AS auth_ok`,
                    );
                    return withSqlAccountingStage('CACHE_PAYLOAD', () => loadFamily(tx, family));
                  }),
                );
              observer.reset();
              await runOff();
              const offSnap = observer.snapshot();

              const runCached = () =>
                runFg(() =>
                  cache.read({
                    family,
                    query: { limit: 20 },
                    authorize: async (tx) => {
                      await tx.$queryRaw`SELECT 1 AS auth_ok`;
                    },
                    scope: async () => hra!.id,
                    load: async (tx) => loadFamily(tx, family),
                  }),
                );
              observer.reset();
              await runCached();
              await cache.drainPublications();
              const coldSnap = observer.snapshot();

              observer.reset();
              await runCached();
              const warmSnap = observer.snapshot();

              expect(warmSnap.statements.byCategory.CACHE_PAYLOAD).toBe(0);
              summary[family] = {
                off: {
                  stmts: offSnap.statements.total,
                  txs: offSnap.transactions.total,
                  sqlMs: offSnap.timings.sqlTotalMs,
                },
                cold: {
                  stmts: coldSnap.statements.total,
                  txs: coldSnap.transactions.total,
                  sqlMs: coldSnap.timings.sqlTotalMs,
                },
                warm: {
                  stmts: warmSnap.statements.total,
                  txs: warmSnap.transactions.total,
                  sqlMs: warmSnap.timings.sqlTotalMs,
                },
              };
            }

            // TEST-only EXPLAIN (ANALYZE, BUFFERS) on 64-shard vector + availability slot scan
            const explainVector = await f.client.query<{ 'QUERY PLAN': string }>(
              `EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
               SELECT family, shard, generation::text FROM cache_generations
               WHERE establishment_id = (SELECT id FROM hra_establishment WHERE singleton_key=1)
                 AND family IN ('offer_control', 'offer_shard')
               ORDER BY family, shard`,
            );
            const vectorPlan = explainVector.rows.map((r) => r['QUERY PLAN']).join('\n');
            expect(vectorPlan).toMatch(/Execution Time:/i);
            expect(vectorPlan).toMatch(/Buffers:/i);
            const execMatch = vectorPlan.match(/Execution Time:\s*([0-9.]+)\s*ms/i);
            console.log(
              'SPEC009_T063_MEASUREMENTS',
              JSON.stringify({
                families: summary,
                vector64ExecMs: execMatch ? Number(execMatch[1]) : null,
              }),
            );
          } finally {
            await cache.close();
            await db.disconnect();
          }
        } finally {
          await apis.close();
        }
      },
      { redis: true, twoApis: true },
    );
  }, 120000);
});
