import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { expect, it } from 'vitest';
import { AuditAction } from '../../src/generated/prisma/client.js';
import { createReportHttpFixture } from '../integration/report-http-fixture.js';

it('serves every live action under MFA, commits minimum evidence and withholds the catalog on failure', async () => {
  const fixture = await createReportHttpFixture();
  try {
    const web = request(fixture.app.app);
    const path = '/api/v1/admin/audit-logs/actions';
    const admin = await fixture.createActor('ADMIN_SEGURIDAD');
    const pending = await fixture.createActor('ADMIN_SEGURIDAD', false);
    const admission = await fixture.createActor('ADMISION_HRA');
    await web.get(path).expect(401).expect('Cache-Control', 'no-store');
    await web
      .get(path)
      .set('Cookie', 'hra_sid=' + pending.session)
      .expect(401);
    await web
      .get(path)
      .set('Cookie', 'hra_sid=' + admission.session)
      .expect(403);
    const correlationId = randomUUID();
    const allowed = await web
      .get(path)
      .set('Cookie', 'hra_sid=' + admin.session)
      .set('X-Correlation-Id', correlationId)
      .expect(200)
      .expect('Cache-Control', 'no-store');
    const actions = Object.values(AuditAction).sort();
    expect(allowed.body).toEqual({ actions });
    expect(allowed.headers['x-correlation-id']).toBe(correlationId);
    expect(
      await fixture.db.prisma.securityAuditLog.findFirst({ where: { correlationId } }),
    ).toMatchObject({
      action: 'AUDIT_LOG_QUERIED',
      actorAccountId: admin.id,
      outcome: 'SUCCESS',
      ipAddress: null,
      metadata: { scope: 'audit', reportVariant: 'ACTION_CATALOG', resultCount: actions.length },
    });
    await fixture.db.pool
      .query(`ALTER TABLE security_audit_logs ADD CONSTRAINT spec008_test_no_action_catalog
      CHECK (metadata->>'reportVariant' IS DISTINCT FROM 'ACTION_CATALOG') NOT VALID`);
    const failed = await web
      .get(path)
      .set('Cookie', 'hra_sid=' + admin.session)
      .expect(500);
    expect(failed.body.actions).toBeUndefined();
  } finally {
    await fixture.dispose();
  }
}, 60_000);
