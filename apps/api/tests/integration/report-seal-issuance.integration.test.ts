import { createHmac, randomUUID } from 'node:crypto';
import request from 'supertest';
import { expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { createReportHttpFixture } from './report-http-fixture.js';

it('emits a short-lived HMAC seal for the exact reviewed result only with both live scopes', async () => {
  const f = await createReportHttpFixture();
  try {
    const actor = await f.createActor('ADMISION_HRA');
    const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    async function grant(action: 'appointments_read' | 'appointments_export') {
      await f.db.prisma.reportScope.create({
        data: {
          accountId: actor.id,
          establishmentId: hra.id,
          action,
          generation: randomUUID(),
          updatedAt: new Date(),
        },
      });
    }
    const web = () =>
      request(f.app.app)
        .get('/api/v1/admin/reports/appointments')
        .set('Cookie', 'hra_sid=' + actor.session)
        .expect(200);
    await grant('appointments_read');
    expect((await web()).body.exportSeal).toBeNull();
    await grant('appointments_export');
    const { report, exportSeal } = (await web()).body;
    expect(exportSeal).toMatch(/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+$/);
    expect(exportSeal.length).toBeLessThanOrEqual(32_768);
    const [proof, statedMac] = (exportSeal as string).split('.') as [string, string];
    const bytes = Buffer.from(proof, 'base64url');
    const key = Buffer.from(f.app.services.env.REPORT_SEAL_KEY!, 'hex');
    expect(createHmac('sha256', key).update(bytes).digest('base64url')).toBe(statedMac);
    const message = JSON.parse(bytes.toString('utf8'));
    expect(Object.keys(message).sort()).toEqual([
      'binding',
      'expiresAt',
      'family',
      'issuedAt',
      'projection',
      'purpose',
      'version',
    ]);
    expect(message).toMatchObject({
      version: 1,
      purpose: 'HRA_REPORT_EXPORT',
      family: 'appointments',
      projection: report,
      binding: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
    });
    expect(message.expiresAt - message.issuedAt).toBe(300_000);
    expect(bytes.toString('utf8')).not.toContain(actor.id);
    expect(bytes.toString('utf8')).not.toContain(hra.id);
    expect(bytes.toString('utf8')).not.toContain(actor.session);
    const legacy = createApp({
      db: f.db,
      env: { ...f.app.services.env, REPORT_SEAL_KEY: undefined },
      logger: f.app.services.logger,
    });
    try {
      const result = await request(legacy.app)
        .get('/api/v1/admin/reports/appointments')
        .set('Cookie', 'hra_sid=' + actor.session)
        .expect(200);
      expect(result.body.exportSeal).toBeNull();
    } finally {
      await legacy.drainBackgroundWork();
    }
  } finally {
    await f.dispose();
  }
}, 60_000);
