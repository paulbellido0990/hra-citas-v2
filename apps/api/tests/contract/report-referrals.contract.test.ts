import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { expect, it } from 'vitest';
import { createReportHttpFixture } from '../integration/report-http-fixture.js';

it('protects referral report and origin catalog with the same individual scope and evidence', async () => {
  const f = await createReportHttpFixture();
  try {
    const web = request(f.app.app);
    const root = '/api/v1/admin/reports/referrals';
    const actor = await f.createActor('ADMISION_HRA');
    const cookie = 'hra_sid=' + actor.session;
    await web.get(root).expect(401);
    for (const endpoint of [root, root + '/filters/origin']) {
      await web.get(endpoint).set('Cookie', cookie).expect(403);
    }
    const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    await f.db.prisma.reportScope.create({
      data: {
        accountId: actor.id,
        establishmentId: hra.id,
        action: 'referrals_read',
        generation: randomUUID(),
        updatedAt: new Date(),
      },
    });
    await web.get(root).set('Cookie', cookie).query({ modality: 'REFERRED' }).expect(400);
    const origins = await f.db.prisma.referralOrigin.findMany({
      orderBy: { code: 'asc' },
      select: { code: true, label: true },
    });
    for (const [endpoint, variant] of [
      [root, 'REPORT'],
      [root + '/filters/origin', 'FILTER_OPTIONS'],
    ] as const) {
      const correlationId = randomUUID();
      const result = await web
        .get(endpoint)
        .set('Cookie', cookie)
        .set('X-Correlation-Id', correlationId)
        .expect(200)
        .expect('Cache-Control', 'no-store');
      if (variant === 'FILTER_OPTIONS')
        expect(result.body).toEqual({ items: origins, nextOffset: null });
      else
        expect(result.body.report.referrals.values).toMatchObject({
          total: 0,
          pendingReferrals: 0,
          inconsistentReferrals: 0,
        });
      expect(
        await f.db.prisma.securityAuditLog.findFirst({ where: { correlationId } }),
      ).toMatchObject({
        action: 'REPORT_QUERIED',
        outcome: 'SUCCESS',
        ipAddress: null,
        actorAccountId: actor.id,
        metadata: { reportFamily: 'referrals', reportVariant: variant },
      });
    }
    await f.db.pool
      .query(`ALTER TABLE security_audit_logs ADD CONSTRAINT spec008_test_no_referral_read
      CHECK (action <> 'REPORT_QUERIED' OR outcome <> 'SUCCESS') NOT VALID`);
    for (const endpoint of [root, root + '/filters/origin']) {
      const failed = await web.get(endpoint).set('Cookie', cookie).expect(500);
      expect(failed.body.report).toBeUndefined();
      expect(failed.body.items).toBeUndefined();
    }
  } finally {
    await f.dispose();
  }
}, 60_000);
