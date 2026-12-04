import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createCachePerformanceTracker } from '../../src/shared/observability/cache-performance.js';
import { createReportHttpFixture } from '../integration/report-http-fixture.js';
import { schedulingOrigin } from './scheduling-http-fixture.js';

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

      // 6. CORS Origin + Vendor Accept accumulates Vary: Origin, Accept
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

      // 7. Revoking grant immediately rejects before delivering snapshot or 406
      await f.db.prisma.reportScope.updateMany({
        where: {
          accountId: scope.accountId,
          establishmentId: scope.establishmentId,
          action: scope.action,
        },
        data: { revokedAt: new Date() },
      });
      await web
        .get(ROUTE)
        .set('Cookie', readerCookie)
        .set('Accept', VENDOR)
        .expect(403);
      await web
        .get(ROUTE)
        .set('Cookie', readerCookie)
        .set('Accept', 'text/html')
        .expect(403);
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
});
