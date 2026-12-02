import { createHmac, randomUUID } from 'node:crypto';
import request from 'supertest';
import { expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { createReportHttpFixture } from './report-http-fixture.js';
import { schedulingOrigin } from './scheduling-http-fixture.js';

it('rejects different actors, sessions, versions, purpose, expiration and rotated keys', async () => {
  const f = await createReportHttpFixture();
  try {
    const actor = await f.createActor('ADMISION_HRA');
    const stranger = await f.createActor('ADMISION_HRA');
    const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    await f.db.prisma.reportScope.createMany({
      data: [actor, stranger].flatMap((user) =>
        (['appointments_read', 'appointments_export'] as const).map((action) => ({
          accountId: user.id,
          establishmentId: hra.id,
          action,
          generation: randomUUID(),
          updatedAt: new Date(),
        })),
      ),
    });
    const root = '/api/v1/admin/reports/appointments';
    const cookie = (session: string) => 'hra_sid=' + session;
    const web = request(f.app.app);
    const { exportSeal } = (await web.get(root).set('Cookie', cookie(actor.session)).expect(200))
      .body;
    const message = JSON.parse(Buffer.from(exportSeal.split('.')[0], 'base64url').toString('utf8'));
    const key = Buffer.from(f.app.services.env.REPORT_SEAL_KEY!, 'hex');
    function signed(patch: object) {
      const data = Buffer.from(JSON.stringify({ ...message, ...patch }));
      return (
        data.toString('base64url') +
        '.' +
        createHmac('sha256', key).update(data).digest('base64url')
      );
    }
    async function send(app: typeof f.app.app, session: string, value: string) {
      const client = request.agent(app);
      const { csrfToken } = (
        await client.get('/api/v1/auth/csrf-token').set('Cookie', cookie(session)).expect(200)
      ).body;
      return client
        .post(root + '/export')
        .set('Cookie', cookie(session))
        .set('Origin', schedulingOrigin)
        .set('X-CSRF-Token', csrfToken)
        .send({ seal: value });
    }
    const replacement = await f.app.services.sessionService.createSession({
      accountId: actor.id,
      authLevel: 'MFA_VERIFIED',
    });
    for (const session of [stranger.session, replacement.rawToken]) {
      expect((await send(f.app.app, session, exportSeal)).status).toBe(409);
    }
    for (const patch of [
      { version: 2 },
      { purpose: 'PRIVATE_TEST_PURPOSE' },
      { issuedAt: message.issuedAt - 300_001, expiresAt: message.expiresAt - 300_001 },
    ]) {
      const result = await send(f.app.app, actor.session, signed(patch));
      expect(result.status).toBe(409);
      expect(result.headers['content-digest']).toBeUndefined();
    }
    const rotated = createApp({
      db: f.db,
      env: { ...f.app.services.env, REPORT_SEAL_KEY: '1'.repeat(64) },
      logger: f.app.services.logger,
    });
    try {
      expect((await send(rotated.app, actor.session, exportSeal)).status).toBe(409);
    } finally {
      await rotated.drainBackgroundWork();
    }
    expect(
      await f.db.prisma.securityAuditLog.count({
        where: { action: 'REPORT_EXPORTED', outcome: 'SUCCESS' },
      }),
    ).toBe(0);
  } finally {
    await f.dispose();
  }
}, 60_000);
