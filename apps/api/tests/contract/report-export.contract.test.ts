import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { expect, it } from 'vitest';
import { createReportHttpFixture } from '../integration/report-http-fixture.js';
import { schedulingOrigin } from '../integration/scheduling-http-fixture.js';

it('downloads the reviewed appointment projection and verifies headers, evidence and failures', async () => {
  const f = await createReportHttpFixture();
  try {
    const actor = await f.createActor('ADMISION_HRA');
    const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    await f.db.prisma.reportScope.createMany({
      data: (['appointments_read', 'appointments_export'] as const).map((action) => ({
        accountId: actor.id,
        establishmentId: hra.id,
        action,
        generation: randomUUID(),
        updatedAt: new Date(),
      })),
    });
    const web = request.agent(f.app.app);
    const cookie = 'hra_sid=' + actor.session;
    const root = '/api/v1/admin/reports/';
    const { report, exportSeal } = (
      await web
        .get(root + 'appointments')
        .set('Cookie', cookie)
        .expect(200)
    ).body;
    const { csrfToken } = (
      await web.get('/api/v1/auth/csrf-token').set('Cookie', cookie).expect(200)
    ).body;
    const correlationId = randomUUID();
    const download = (seal: string, family = 'appointments') =>
      web
        .post(root + family + '/export')
        .set('Cookie', cookie)
        .set('Origin', schedulingOrigin)
        .set('X-CSRF-Token', csrfToken)
        .send({ seal });
    await web
      .post(root + 'appointments/export')
      .set('Cookie', cookie)
      .send({ seal: exportSeal })
      .expect(403);
    const ok = await download(exportSeal)
      .set('X-Correlation-Id', correlationId)
      .expect(200)
      .expect('Cache-Control', 'no-store, no-transform')
      .expect('Content-Disposition', 'attachment; filename="hra-demo-appointments.csv"');
    const bytes = Buffer.from(ok.text, 'utf8');
    expect(bytes.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    expect(bytes.length).toBe(Number(ok.headers['content-length']));
    expect(ok.headers['content-digest']).toBe(
      'sha-256=:' + createHash('sha256').update(bytes).digest('base64') + ':',
    );
    expect(ok.headers['access-control-expose-headers']?.toLowerCase()).toContain('content-digest');
    expect(ok.text).toContain(report.cut);
    expect(ok.text.split('\r\n')[0]).toContain('"filtros_efectivos"');
    expect(ok.text).not.toContain(exportSeal);
    const evidence = await f.db.prisma.securityAuditLog.findFirst({ where: { correlationId } });
    expect(evidence).toMatchObject({
      action: 'REPORT_EXPORTED',
      outcome: 'SUCCESS',
      actorAccountId: actor.id,
      ipAddress: null,
      metadata: { scope: 'reports', reportFamily: 'appointments' },
    });
    await download(exportSeal).expect(200);
    await download((exportSeal.startsWith('A') ? 'B' : 'A') + exportSeal.slice(1)).expect(409);
    await download(exportSeal, 'referrals').expect(403);
    await download('A'.repeat(42_000)).expect(413);
    await f.db.pool.query(`ALTER TABLE security_audit_logs ADD CONSTRAINT spec008_test_no_export
      CHECK (action <> 'REPORT_EXPORTED' OR outcome <> 'SUCCESS') NOT VALID`);
    const failed = await download(exportSeal).expect(500);
    expect(failed.headers['content-digest']).toBeUndefined();
    await f.db.prisma.reportScope.updateMany({
      where: { accountId: actor.id, action: 'appointments_export' },
      data: { revokedAt: new Date(), generation: randomUUID() },
    });
    await download(exportSeal).expect(403);
    await f.db.prisma.reportScope.updateMany({
      where: { accountId: actor.id, action: 'appointments_export' },
      data: { revokedAt: null, generation: randomUUID() },
    });
    await download(exportSeal).expect(409);
  } finally {
    await f.dispose();
  }
}, 60_000);
