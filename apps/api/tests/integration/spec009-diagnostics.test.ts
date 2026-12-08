import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createCachePerformanceTracker } from '../../src/shared/observability/cache-performance.js';
import { createReportHttpFixture } from '../integration/report-http-fixture.js';
import { schedulingOrigin } from './scheduling-http-fixture.js';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import {
  seedSpec009Actors,
  spec009Exchange,
  startSpec009TwoApis,
  waitSpec009Envelope,
} from '../support/spec009-two-api-fixture.js';

const repoRoot = resolve(import.meta.dirname, '../../../..');
const performanceSchema = JSON.parse(
  readFileSync(
    resolve(repoRoot, 'specs/009-cache-and-scaling/contracts/performance.schema.json'),
    'utf8',
  ),
) as Record<string, unknown>;
const ajv = new Ajv2020({ strict: true, strictRequired: false });
ajv.addFormat('uuid', (v) => z.uuid().safeParse(v).success);
ajv.addFormat('date-time', (v) => z.iso.datetime({ offset: true }).safeParse(v).success);
const validatePerformance = ajv.compile(performanceSchema);

const VENDOR = 'application/vnd.hra.performance.v1+json';
const ROUTE = '/api/v1/admin/observability/metrics';

describe('T072/T073/T074 diagnostics negotiation integration & bounds', () => {
  it('enforces auth/MFA/grant/revocation before 400/406, accumulates Vary with CORS, rejects query, and preserves audit rules', async () => {
    const f = await createReportHttpFixture();
    try {
      const reader = await f.createActor('ADMISION_HRA');
      const outsider = await f.createActor('ADMISION_HRA');
      const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
      const scope = await f.db.prisma.reportScope.create({
        data: {
          accountId: reader.id,
          establishmentId: hra.id,
          action: 'diagnostics_read',
          generation: randomUUID(),
          updatedAt: new Date(),
        },
      });
      const web = request(f.app.app);
      const readerCookie = 'hra_sid=' + reader.session;
      const outsiderCookie = 'hra_sid=' + outsider.session;

      // 1. Unauthenticated with bad Accept -> 401 BEFORE 400/406
      await web
        .get(ROUTE)
        .set('Accept', 'application/json;q=1.001')
        .expect(401)
        .expect('Cache-Control', 'no-store');
      await web
        .get(ROUTE)
        .set('Accept', 'text/html')
        .expect(401)
        .expect('Cache-Control', 'no-store');

      // 2. Missing diagnostics_read grant with bad Accept -> 403 BEFORE 400/406
      await web
        .get(ROUTE)
        .set('Cookie', outsiderCookie)
        .set('Accept', 'application/json;q=1.001')
        .expect(403)
        .expect('Cache-Control', 'no-store');
      await web
        .get(ROUTE)
        .set('Cookie', outsiderCookie)
        .set('Accept', 'text/html')
        .expect(403)
        .expect('Cache-Control', 'no-store');

      // 3. Authorized invalid Accept -> 400 VALIDATION_ERROR with no-store & Vary: Accept (not OBSERVABILITY_QUERIED SUCCESS)
      const corr400 = randomUUID();
      const badQ = await web
        .get(ROUTE)
        .set('Cookie', readerCookie)
        .set('Origin', schedulingOrigin)
        .set('X-Correlation-Id', corr400)
        .set('Accept', 'application/json;q=1.001')
        .expect(400)
        .expect('Cache-Control', 'no-store');
      expect(badQ.body.code).toBe('VALIDATION_ERROR');
      expect(badQ.headers['vary']).toMatch(/\bOrigin\b/i);
      expect(badQ.headers['vary']).toMatch(/\bAccept\b/i);
      const audit400 = await f.db.prisma.securityAuditLog.findFirst({
        where: { correlationId: corr400, outcome: 'SUCCESS' },
      });
      expect(audit400).toBeNull();

      // 4. Authorized unacceptable Accept -> 406 NOT_ACCEPTABLE with no-store & Vary: Origin, Accept
      const corr406 = randomUUID();
      const notAcc = await web
        .get(ROUTE)
        .set('Cookie', readerCookie)
        .set('Origin', schedulingOrigin)
        .set('X-Correlation-Id', corr406)
        .set('Accept', 'application/*+json')
        .expect(406)
        .expect('Cache-Control', 'no-store');
      expect(notAcc.body.code).toBe('NOT_ACCEPTABLE');
      expect(notAcc.headers['vary']).toMatch(/\bOrigin\b/i);
      expect(notAcc.headers['vary']).toMatch(/\bAccept\b/i);
      const audit406 = await f.db.prisma.securityAuditLog.findFirst({
        where: { correlationId: corr406, outcome: 'SUCCESS' },
      });
      expect(audit406).toBeNull();

      // 5. Non-empty query preserves 400 VALIDATION_ERROR even with valid vendor Accept
      await web
        .get(`${ROUTE}?extra=1`)
        .set('Cookie', readerCookie)
        .set('Accept', VENDOR)
        .expect(400)
        .expect('Cache-Control', 'no-store');

      // 5b. Exercise real HTTP traffic (/health and /catalogs/specialties) before fetching vendor supplement
      await web.get('/health').expect(200);
      await web.get('/api/v1/catalogs/specialties').set('Cookie', readerCookie).expect(200);

      // 6. CORS Origin + Vendor Accept accumulates Vary: Origin, Accept and exposes live non-empty HTTP operations
      const okVendor = await web
        .get(ROUTE)
        .set('Cookie', readerCookie)
        .set('Origin', schedulingOrigin)
        .set('Accept', `${VENDOR};q=0.9, application/json;q=0.8`)
        .expect(200)
        .expect('Cache-Control', 'no-store');
      expect(okVendor.headers['vary']).toMatch(/\bOrigin\b/i);
      expect(okVendor.headers['vary']).toMatch(/\bAccept\b/i);
      expect(okVendor.body.schemaVersion).toBe(1);
      expect(validatePerformance(okVendor.body), ajv.errorsText(validatePerformance.errors)).toBe(
        true,
      );
      expect(okVendor.body.counterSaturated).toBe(false);
      expect(okVendor.body.operations.length).toBeGreaterThan(0);
      expect(okVendor.body.operations.length).toBeLessThanOrEqual(32);
      const opsByName = new Map(
        (
          okVendor.body.operations as Array<{
            operation: string;
            completed: number;
            success: number;
            conflict: number;
            securityDenied: number;
            abuse: number;
            overloadRejected: number;
          }>
        ).map((op) => [op.operation, op]),
      );
      expect(opsByName.get('HEALTH')?.success).toBeGreaterThanOrEqual(1);
      expect(opsByName.get('CATALOG_SPECIALTIES')?.success).toBeGreaterThanOrEqual(1);
      expect(opsByName.get('OBSERVABILITY_METRICS')?.securityDenied).toBeGreaterThanOrEqual(4);
      expect(opsByName.get('OBSERVABILITY_METRICS')?.conflict).toBeGreaterThanOrEqual(3);

      // 7. Revoking grant immediately rejects before delivering snapshot or 406
      await f.db.prisma.reportScope.updateMany({
        where: {
          accountId: scope.accountId,
          establishmentId: scope.establishmentId,
          action: scope.action,
        },
        data: { revokedAt: new Date() },
      });
      await web.get(ROUTE).set('Cookie', readerCookie).set('Accept', VENDOR).expect(403);
      await web.get(ROUTE).set('Cookie', readerCookie).set('Accept', 'text/html').expect(403);
    } finally {
      await f.dispose();
    }
  }, 60_000);

  it('tracks fixed 5-minute window reset, <=32 operations, <=4 MiB budget, and separates overloadRejected from counterSaturated', () => {
    let now = Date.parse('2026-12-04T12:04:59.000Z');
    const tracker = createCachePerformanceTracker({
      instance: randomUUID(),
      clock: () => now,
      counterMax: 2,
    });
    expect(tracker.budgetBytes).toBeLessThanOrEqual(4 * 1024 * 1024);

    // Record overloadRejected distinctly from counterSaturated
    tracker.recordOperation('LIST_SPECIALTIES', 'overloadRejected');
    tracker.recordOperation('LIST_SPECIALTIES', 'success');
    const beforeSat = tracker.snapshot();
    expect(beforeSat.counterSaturated).toBe(false);
    expect(beforeSat.operations[0]).toMatchObject({
      operation: 'LIST_SPECIALTIES',
      completed: 2,
      overloadRejected: 1,
      success: 1,
    });

    // Exceed counterMax -> counterSaturated=true without incrementing overloadRejected
    tracker.recordOperation('LIST_SPECIALTIES', 'success');
    const afterSat = tracker.snapshot();
    expect(afterSat.counterSaturated).toBe(true);
    expect(afterSat.operations[0]!.overloadRejected).toBe(1);

    // Record cache family metrics
    tracker.recordCache('specialties', 'eligible');
    tracker.recordCache('specialties', 'validHit');
    tracker.recordRedisLatency('specialties', 1.25);
    const withCache = tracker.snapshot();
    expect(withCache.cache).toHaveLength(3);
    expect(withCache.cache.find((c) => c.family === 'specialties')).toMatchObject({
      eligible: 1,
      validHit: 1,
      redisLatency: { count: 1, totalMs: 1.25, maxMs: 1.25 },
    });

    // Enforce <= 32 distinct operations
    for (let i = 0; i < 40; i++) {
      tracker.recordOperation(`OP_${i}`, 'success');
    }
    expect(tracker.snapshot().operations.length).toBeLessThanOrEqual(32);

    // 5-minute window rotation resets counters cleanly
    now += 2_000; // crosses 12:05:00Z
    const rotated = tracker.snapshot();
    expect(rotated.windowStart).toBe('2026-12-04T12:05:00.000Z');
    expect(rotated.windowEnd).toBe('2026-12-04T12:10:00.000Z');
    expect(rotated.counterSaturated).toBe(false);
    expect(rotated.cache.every((c) => c.eligible === 0 && c.validHit === 0)).toBe(true);
  });

  it('populates non-empty live cache and HTTP operation metrics via real shared-cache HTTP traffic with zero PII', async () => {
    await withSpec009GenerationDatabase(
      async (f) => {
        let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
        const apis = await startSpec009TwoApis(f, {
          cacheMode: 'shared',
          prepare: async () => {
            actors = await seedSpec009Actors(f, 2);
            await f.client.query(
              `INSERT INTO report_scopes(account_id,establishment_id,action,generation,updated_at)
               VALUES($1,$2,'diagnostics_read',$3,clock_timestamp())`,
              [actors.admission.accountId, f.hraId, randomUUID()],
            );
          },
        });
        try {
          const api0 = apis.instances[0]!;
          // 1. Real /health
          const healthRes = await fetch(`${api0.url}/health`, {
            signal: AbortSignal.timeout(5000),
          });
          expect(healthRes.status).toBe(200);

          // 2. Real unauthenticated security denial on metrics
          const unauthRes = await fetch(`${api0.url}${ROUTE}`, {
            headers: { accept: VENDOR },
            signal: AbortSignal.timeout(5000),
          });
          expect(unauthRes.status).toBe(401);

          // 3. Real cold miss -> publish -> warm hit for specialties and rooms on api0
          const coldSpec = await spec009Exchange(
            api0,
            actors.patient.cookie,
            '/catalogs/specialties?limit=20',
          );
          expect(coldSpec.status).toBe(200);
          await waitSpec009Envelope(f, 'specialties');
          const warmSpec = await spec009Exchange(
            api0,
            actors.patient2.cookie,
            '/catalogs/specialties?limit=20',
          );
          expect(warmSpec.status).toBe(200);

          const coldRooms = await spec009Exchange(
            api0,
            actors.patient.cookie,
            '/catalogs/consultation-rooms?limit=20',
          );
          expect(coldRooms.status).toBe(200);
          await waitSpec009Envelope(f, 'rooms');
          const warmRooms = await spec009Exchange(
            api0,
            actors.patient2.cookie,
            '/catalogs/consultation-rooms?limit=20',
          );
          expect(warmRooms.status).toBe(200);

          // 4. Query authorized vendor performance supplement from api0
          const perfReply = await fetch(`${api0.url}${ROUTE}`, {
            headers: {
              cookie: actors.admission.cookie,
              accept: VENDOR,
            },
            signal: AbortSignal.timeout(5000),
          });
          expect(perfReply.status).toBe(200);
          expect(perfReply.headers.get('cache-control')).toBe('no-store');
          expect(perfReply.headers.get('vary')).toMatch(/\bAccept\b/i);
          expect(perfReply.headers.get('content-type')).toMatch(
            /^application\/vnd\.hra\.performance\.v1\+json; charset=utf-8/i,
          );
          const rawBody = await perfReply.text();
          expect(Buffer.byteLength(rawBody, 'utf8')).toBeLessThanOrEqual(256 * 1024);
          const body = JSON.parse(rawBody) as {
            state: string;
            counterSaturated: boolean;
            cache: Array<{
              family: string;
              eligible: number;
              validHit: number;
              miss: number;
              redisLatency: { count: number; totalMs: number; maxMs: number };
            }>;
            operations: Array<{
              operation: string;
              completed: number;
              success: number;
              securityDenied: number;
            }>;
            resources: { redisClients: number };
          };
          expect(validatePerformance(body), ajv.errorsText(validatePerformance.errors)).toBe(true);
          expect(body.state).toBe('NORMAL');
          expect(body.counterSaturated).toBe(false);
          expect(body.resources.redisClients).toBe(5);

          const specCache = body.cache.find((c) => c.family === 'specialties')!;
          expect(specCache.eligible).toBeGreaterThanOrEqual(2);
          expect(specCache.miss).toBeGreaterThanOrEqual(1);
          expect(specCache.validHit).toBeGreaterThanOrEqual(1);
          expect(specCache.redisLatency.count).toBeGreaterThanOrEqual(2);

          const roomsCache = body.cache.find((c) => c.family === 'rooms')!;
          expect(roomsCache.eligible).toBeGreaterThanOrEqual(2);
          expect(roomsCache.miss).toBeGreaterThanOrEqual(1);
          expect(roomsCache.validHit).toBeGreaterThanOrEqual(1);
          expect(roomsCache.redisLatency.count).toBeGreaterThanOrEqual(2);

          expect(body.operations.length).toBeGreaterThan(0);
          expect(body.operations.length).toBeLessThanOrEqual(32);
          const ops = new Map(body.operations.map((o) => [o.operation, o]));
          expect(ops.get('HEALTH')?.success).toBeGreaterThanOrEqual(1);
          expect(ops.get('CATALOG_SPECIALTIES')?.success).toBeGreaterThanOrEqual(2);
          expect(ops.get('CATALOG_ROOMS')?.success).toBeGreaterThanOrEqual(2);
          expect(ops.get('OBSERVABILITY_METRICS')?.securityDenied).toBeGreaterThanOrEqual(1);

          // Zero PII, secrets, raw keys or runId leakage
          expect(rawBody).not.toContain(actors.patient.email);
          expect(rawBody).not.toContain(actors.admission.accountId);
          expect(rawBody).not.toContain('hra:spec009:');
        } finally {
          await apis.close();
        }
      },
      { redis: true, twoApis: true },
    );
  }, 120_000);
});
