import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { AuditAction, Prisma } from '../../src/generated/prisma/client.js';
import {
  SqlQueryObserver,
  SQL_OPERATION_CATEGORIES,
  withSqlAccountingStage,
} from '../../src/shared/db/query-observer.js';
import { createDatabaseContext } from '../../src/shared/db/prisma.js';
import { CacheAside } from '../../src/shared/cache/cache-aside.js';
import { ReportAdmissionGuardService } from '../../src/modules/reports/report-admission-guard.service.js';
import { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import {
  availabilityScope,
  bookableOffer,
  listAvailabilitySnapshot,
  schedulingEligibility,
} from '../../src/modules/medical-schedules/availability.service.js';
import { appointmentPermission } from '../../src/modules/appointments/appointment-authz.js';
import { runAppointmentTransaction } from '../../src/modules/appointments/appointment-transaction.js';
import {
  confirmAppointment,
  linkedPatientAndReceipt,
} from '../../src/modules/appointments/booking.service.js';
import {
  PostgresAbuseProtectionStore,
  type AbusePolicyConfig,
  type AbusePolicyName,
} from '../../src/shared/security/abuse-protection.js';
import { HttpError } from '../../src/shared/http/errors.js';
import { runWithCorrelationId } from '../../src/shared/observability/correlation.js';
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

function syntheticAbusePolicies(): Record<AbusePolicyName, AbusePolicyConfig> {
  const base = (
    auditScope: AbusePolicyConfig['auditScope'],
    targetResource: string,
  ): AbusePolicyConfig => ({
    threshold: 5,
    windowMinutes: 15,
    blockMinutes: 15,
    auditScope,
    targetResource,
  });
  return {
    login: base('login', 'session'),
    register: base('register', 'digital_account'),
    verify_contact: base('verify_contact', 'digital_account'),
    mfa: base('mfa', 'mfa'),
    recovery_request: base('recovery', 'digital_account'),
    recovery_confirm: base('recovery', 'digital_account'),
    referral: base('referrals', 'referral'),
    hospital_record_lookup: base('patient_portal', 'hospital_record'),
    dni_adapter_lookup: { ...base('patient_portal', 'dni_adapter_lookup'), threshold: 11 },
    chatbot_turn: {
      ...base('patient_portal', 'chatbot_turn'),
      threshold: 6,
      windowMinutes: 5,
      blockMinutes: 5,
    },
    notifications: base('notifications', 'administrative_notification'),
  };
}

function parseExplainMetrics(plan: string) {
  const planning = plan.match(/Planning Time:\s*([0-9.]+)\s*ms/i);
  const execution = plan.match(/Execution Time:\s*([0-9.]+)\s*ms/i);
  const buffers = plan.match(/Buffers:\s*shared([^\n]+)/i);
  const hit = buffers?.[1]?.match(/hit=(\d+)/i);
  const read = buffers?.[1]?.match(/read=(\d+)/i);
  return {
    planningMs: planning ? Number(planning[1]) : null,
    executionMs: execution ? Number(execution[1]) : null,
    sharedHitBuffers: hit ? Number(hit[1]) : 0,
    sharedReadBuffers: read ? Number(read[1]) : 0,
    hasSeqScan: /\bSeq Scan\b/.test(plan),
    hasIndexScan: /\bIndex(?: Only)? Scan\b|\bBitmap Index Scan\b/.test(plan),
  };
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

          // 4. Trigger invalidation DML + RateLimiterPostgres + explicit discarded publication / retry / deadlock accounting
          const abuseStore = new PostgresAbuseProtectionStore({
            pool: db.pool,
            auditRepository: new AuditRepository(db.prisma),
            hmacSecret: 'synthetic-spec009-i3-observer-hmac-secret-0123456789abcdef',
            policies: syntheticAbusePolicies(),
          });
          await runForeground(async () => {
            await abuseStore.isBlocked('login', 'synthetic-i3-actor');
            await abuseStore.consumeAttempt({
              policy: 'login',
              subjectKey: 'synthetic-i3-actor',
            });
            await abuseStore.reset('login', 'synthetic-i3-actor');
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
          expect(snap.statements.byCategory.RATE_LIMITER).toBeGreaterThanOrEqual(2);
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
        ['-NoProfile', '-File', sqlObserverScript, '-DatabaseUrl', f.connection, '-RunId', f.runId],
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

  it('T063 measures off vs cold vs warm net SQL, duplicate cold reloads, D/E with HRA, RateLimiterPostgres and full availability EXPLAIN (ANALYZE, BUFFERS)', async () => {
    await withSpec009GenerationDatabase(
      async (f) => {
        let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
        const apis = await startSpec009TwoApis(f, {
          cacheMode: 'shared',
          prepare: async () => {
            actors = await seedSpec009Actors(f, 12);
          },
        });
        try {
          const offer = await publishSpec009Offer(f, apis, actors, 3);
          // Publish a second AM schedule (09:00-11:00, 6 slots) so we have >=9 bookable slots for D, E and availability EXPLAIN
          const roomRow = (
            await f.client.query<{ id: string; specialty_id: string }>(
              "SELECT id,specialty_id FROM consultation_rooms WHERE code='CONS-101' AND is_active",
            )
          ).rows[0]!;
          const secondDraft = await spec009Exchange(
            apis.instances[0]!,
            actors.admission.cookie,
            '/admin/scheduling/schedules',
            'POST',
            {
              date: offer.day,
              shiftCode: 'AM',
              physicianId: offer.physicianId,
              specialtyId: roomRow.specialty_id,
              roomId: roomRow.id,
              startLocal: '09:00',
              endLocal: '11:00',
              capacity: 6,
            },
          );
          expect(secondDraft.status).toBe(201);
          const secondPub = await spec009Exchange(
            apis.instances[0]!,
            actors.admission.cookie,
            `/admin/scheduling/schedules/${String(secondDraft.body.id)}/publish`,
            'POST',
            {
              expectedVersion: Number(secondDraft.body.version),
              reasonCode: 'SCHEDULE_CORRECTION',
            },
          );
          expect(secondPub.status).toBe(200);
          const allSlotIds = (
            await f.client.query<{ id: string }>(
              'SELECT id FROM availability_slots ORDER BY starts_at, id',
            )
          ).rows.map((r) => r.id);
          expect(allSlotIds.length).toBeGreaterThanOrEqual(9);

          // Warm specialties, rooms and offer across two real APIs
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

          // Measure net SQL off vs cold vs warm on direct observer for specialties, rooms and canonical offer
          const observer = new SqlQueryObserver();
          const db = createDatabaseContext(f.connection, {
            resources: { runId: f.runId, instanceId: f.runId },
            observer,
          });
          const cache = new CacheAside(db, f.redis!, f.runId, luaScript, observer);
          const audit = new AuditRepository(db.prisma);
          const abuseStore = new PostgresAbuseProtectionStore({
            pool: db.pool,
            auditRepository: audit,
            hmacSecret: 'synthetic-spec009-t063-hmac-secret-0123456789abcdef',
            policies: syntheticAbusePolicies(),
          });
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
              limit = 20,
            ) => {
              if (family === 'specialties') {
                const rows = await tx.specialty.findMany({
                  where: { isActive: true, deactivatedAt: null },
                  take: limit,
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
                  take: limit,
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
              const [{ now }] = await tx.$queryRaw<
                [{ now: Date }]
              >`SELECT clock_timestamp() AS now`;
              const snapshot = await listAvailabilitySnapshot(tx, now, { limit });
              return {
                items: snapshot.page.items,
                nextCursor: snapshot.page.nextCursor,
                total: snapshot.page.total,
                zone: snapshot.page.zone,
              };
            };

            for (const family of ['specialties', 'rooms', 'offer'] as const) {
              const runOff = async () =>
                runFg(() =>
                  db.prisma.$transaction(async (tx) => {
                    await withSqlAccountingStage(
                      'AUTH_INITIAL',
                      () => tx.$queryRaw`SELECT 1 AS auth_ok`,
                    );
                    if (family === 'offer') {
                      await availabilityScope(tx, { limit: 19 });
                    }
                    return withSqlAccountingStage('CACHE_PAYLOAD', () =>
                      loadFamily(tx, family, 19),
                    );
                  }),
                );
              observer.reset();
              await runOff();
              const offSnap = observer.snapshot();

              const runCached = (limit = 19) =>
                runFg(() =>
                  cache.read({
                    family,
                    query: { limit },
                    authorize: async (tx) => {
                      await tx.$queryRaw`SELECT 1 AS auth_ok`;
                    },
                    scope: async (tx) =>
                      family === 'offer' ? availabilityScope(tx, { limit }) : hra!.id,
                    load: async (tx) => loadFamily(tx, family, limit),
                  }),
                );
              observer.reset();
              await runCached(19);
              await cache.drainPublications();
              const coldSnap = observer.snapshot();

              observer.reset();
              await runCached(19);
              const warmSnap = observer.snapshot();

              expect(coldSnap.statements.byCategory.CACHE_PAYLOAD).toBeGreaterThanOrEqual(1);
              expect(warmSnap.statements.byCategory.CACHE_PAYLOAD).toBe(0);
              summary[family] = {
                off: {
                  stmts: offSnap.statements.total,
                  txs: offSnap.transactions.total,
                  sqlMs: offSnap.timings.sqlTotalMs,
                  payloadStmts: offSnap.statements.byCategory.CACHE_PAYLOAD,
                },
                cold: {
                  stmts: coldSnap.statements.total,
                  txs: coldSnap.transactions.total,
                  sqlMs: coldSnap.timings.sqlTotalMs,
                  payloadStmts: coldSnap.statements.byCategory.CACHE_PAYLOAD,
                  vectorStmts: coldSnap.statements.byCategory.CACHE_VECTOR,
                  recheckStmts: coldSnap.statements.byCategory.CACHE_RECHECK,
                },
                warm: {
                  stmts: warmSnap.statements.total,
                  txs: warmSnap.transactions.total,
                  sqlMs: warmSnap.timings.sqlTotalMs,
                  payloadStmts: warmSnap.statements.byCategory.CACHE_PAYLOAD,
                  vectorStmts: warmSnap.statements.byCategory.CACHE_VECTOR,
                },
              };
            }

            // Concurrent duplicate cold reload measurement on an uncached offer query (no cross-instance singleflight)
            observer.reset();
            await Promise.all([
              runFg(() =>
                cache.read({
                  family: 'offer',
                  query: { limit: 15 },
                  authorize: async (tx) => {
                    await tx.$queryRaw`SELECT 1 AS auth_ok`;
                  },
                  scope: async (tx) => availabilityScope(tx, { limit: 15 }),
                  load: async (tx) => loadFamily(tx, 'offer', 15),
                }),
              ),
              runFg(() =>
                cache.read({
                  family: 'offer',
                  query: { limit: 15 },
                  authorize: async (tx) => {
                    await tx.$queryRaw`SELECT 1 AS auth_ok`;
                  },
                  scope: async (tx) => availabilityScope(tx, { limit: 15 }),
                  load: async (tx) => loadFamily(tx, 'offer', 15),
                }),
              ),
            ]);
            await cache.drainPublications();
            const dupColdSnap = observer.snapshot();

            // TEST-only EXPLAIN (ANALYZE, BUFFERS) on canonical availability query + 64-shard vector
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
            const vectorExplain = parseExplainMetrics(vectorPlan);

            const [{ now: explainNow }] = await db.prisma.$queryRaw<
              [{ now: Date }]
            >`SELECT clock_timestamp() AS now`;
            const explainAvailabilityRows = await runFg(
              () =>
                db.prisma.$queryRaw<Array<{ 'QUERY PLAN': string }>>`
                EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
                ${schedulingEligibility(explainNow)},
                matches AS (
                  SELECT c.* FROM candidates c
                  WHERE ${Prisma.join([bookableOffer], ' AND ')}
                ), page AS (
                  SELECT * FROM matches ORDER BY starts_at,id LIMIT 21
                )
                SELECT LEAST(
                  (SELECT min(starts_at) FROM matches),
                  (((${explainNow}::timestamptz AT TIME ZONE 'America/Lima')::date+1)::timestamp AT TIME ZONE 'America/Lima'),
                  (SELECT min(boundary) FROM (
                    SELECT effective_from AS boundary FROM scheduling_policy_revisions WHERE effective_from>${explainNow}
                    UNION ALL SELECT effective_until FROM scheduling_policy_revisions WHERE effective_until>${explainNow}
                  ) AS boundaries)
                ) AS "nextBoundary",
                  (SELECT count(*)::int FROM matches) AS total,
                  true AS "anchorExists",
                  (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                    'id',id,'physicianId',physician_id,'specialtyId',specialty_id,'physicianName',display_name,
                    'specialtyName',specialty_name,'establishment','HRA','date',local_date,
                    'startsAt',to_char(starts_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                    'endsAt',to_char(ends_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                  ) ORDER BY starts_at,id),'[]'::jsonb) FROM page) AS items
              `,
            );
            const availabilityPlan = explainAvailabilityRows.map((r) => r['QUERY PLAN']).join('\n');
            expect(availabilityPlan).toMatch(/Execution Time:/i);
            expect(availabilityPlan).toMatch(/Buffers:/i);
            const availabilityExplain = parseExplainMetrics(availabilityPlan);

            // Real D (8 concurrent patients contending on 1 slot) and E (4 concurrent patients on 4 disjoint slots) with HRA lock
            const bookSlot = async (
              patient: (typeof actors.patients)[number],
              slotId: string,
            ): Promise<{ status: number; code?: string }> =>
              runWithCorrelationId(randomUUID(), () =>
                runFg(async () => {
                  try {
                    const res = await runAppointmentTransaction({
                      prisma: db.prisma,
                      audit,
                      actor: {
                        session: {
                          sessionId: patient.sessionId,
                          accountId: patient.accountId,
                          email: patient.email,
                          accountStatus: 'ACTIVE',
                          mfaStatus: 'NOT_REQUIRED',
                          authLevel: 'STANDARD',
                          roles: ['PACIENTE'],
                          isPrivileged: false,
                          createdAt: new Date(),
                          lastActivityAt: new Date(),
                          idleExpiresAt: new Date(Date.now() + 1_800_000),
                          absoluteExpiresAt: new Date(Date.now() + 14_400_000),
                        },
                        ipAddress: '127.0.0.1',
                      },
                      permission: appointmentPermission.bookOwn,
                      requireMfa: false,
                      operation: 'APPOINTMENT_CONFIRM_OWN',
                      action: AuditAction.APPOINTMENT_CONFIRMED,
                      suppliedKey: randomUUID(),
                      intent: { slotId, modality: 'SIS' },
                      authorizeObject: async () => '',
                      authorizeObjectAndReceipt: ({ tx }, selector) =>
                        linkedPatientAndReceipt(tx, patient.accountId, selector),
                      mutate: async (context, patientId) => {
                        const created = await confirmAppointment(context, {
                          patientId,
                          actorAccountId: patient.accountId,
                          slotId,
                          modality: 'SIS',
                          channel: 'OWN',
                        });
                        return { status: 201, body: created, targetId: created.appointmentId };
                      },
                    });
                    return { status: res.status };
                  } catch (err) {
                    if (err instanceof HttpError) {
                      return { status: err.statusCode, code: err.code };
                    }
                    throw err;
                  }
                }),
              );

            // Scenario D: 8 contenders on single slot
            observer.reset();
            const dResults = await Promise.all(
              actors.patients.slice(0, 8).map((p) => bookSlot(p, allSlotIds[0]!)),
            );
            const dSnap = observer.snapshot();
            const dConfirmed = dResults.filter((r) => r.status === 201).length;
            const dConflicts = dResults.filter(
              (r) => r.status === 409 && r.code === 'SLOT_UNAVAILABLE',
            ).length;
            expect(dConfirmed).toBe(1);
            expect(dConflicts).toBe(7);
            expect(dSnap.timings.hraLockCount).toBe(8);
            expect(dSnap.events.triggerInvalidations).toBeGreaterThanOrEqual(1);

            // Scenario E: 4 concurrent patients on 4 disjoint slots
            observer.reset();
            const eResults = await Promise.all(
              actors.patients.slice(8, 12).map((p, idx) => bookSlot(p, allSlotIds[idx + 1]!)),
            );
            const eSnap = observer.snapshot();
            const eConfirmed = eResults.filter((r) => r.status === 201).length;
            expect(eConfirmed).toBe(4);
            expect(eSnap.timings.hraLockCount).toBe(4);
            expect(eSnap.events.triggerInvalidations).toBeGreaterThanOrEqual(4);

            // Scenario RateLimiterPostgres: 8 login attempts + block checks under SQL observer
            observer.reset();
            await runFg(async () => {
              for (let i = 0; i < 4; i++) {
                await abuseStore.isBlocked('login', `synthetic-rl-${i}`);
                await abuseStore.consumeAttempt({
                  policy: 'login',
                  subjectKey: `synthetic-rl-${i}`,
                });
              }
            });
            const rlSnap = observer.snapshot();
            expect(rlSnap.statements.byCategory.RATE_LIMITER).toBeGreaterThanOrEqual(8);

            console.log(
              'SPEC009_T063_MEASUREMENTS',
              JSON.stringify({
                families: summary,
                duplicateColdReload: {
                  stmts: dupColdSnap.statements.total,
                  payloadStmts: dupColdSnap.statements.byCategory.CACHE_PAYLOAD,
                  vectorStmts: dupColdSnap.statements.byCategory.CACHE_VECTOR,
                  sqlMs: dupColdSnap.timings.sqlTotalMs,
                },
                explainVector64: vectorExplain,
                explainAvailability: availabilityExplain,
                scenarioD_8contenders: {
                  confirmed: dConfirmed,
                  conflicts: dConflicts,
                  stmts: dSnap.statements.total,
                  txs: dSnap.transactions.total,
                  hraLockCount: dSnap.timings.hraLockCount,
                  hraWaitTotalMs: dSnap.timings.hraWaitTotalMs,
                  hraWaitMaxMs: dSnap.timings.hraWaitMaxMs,
                  hraHoldTotalMs: dSnap.timings.hraHoldTotalMs,
                  hraHoldMaxMs: dSnap.timings.hraHoldMaxMs,
                  checkoutMaxMs: dSnap.timings.checkoutMaxMs,
                  sqlTotalMs: dSnap.timings.sqlTotalMs,
                  triggerInvalidations: dSnap.events.triggerInvalidations,
                },
                scenarioE_4disjoint: {
                  confirmed: eConfirmed,
                  stmts: eSnap.statements.total,
                  txs: eSnap.transactions.total,
                  hraLockCount: eSnap.timings.hraLockCount,
                  hraWaitTotalMs: eSnap.timings.hraWaitTotalMs,
                  hraWaitMaxMs: eSnap.timings.hraWaitMaxMs,
                  hraHoldTotalMs: eSnap.timings.hraHoldTotalMs,
                  hraHoldMaxMs: eSnap.timings.hraHoldMaxMs,
                  checkoutMaxMs: eSnap.timings.checkoutMaxMs,
                  sqlTotalMs: eSnap.timings.sqlTotalMs,
                  triggerInvalidations: eSnap.events.triggerInvalidations,
                },
                rateLimiterPostgres: {
                  rateLimiterStmts: rlSnap.statements.byCategory.RATE_LIMITER,
                  totalStmts: rlSnap.statements.total,
                  checkoutCount: rlSnap.timings.checkoutCount,
                  checkoutMaxMs: rlSnap.timings.checkoutMaxMs,
                  sqlTotalMs: rlSnap.timings.sqlTotalMs,
                },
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
