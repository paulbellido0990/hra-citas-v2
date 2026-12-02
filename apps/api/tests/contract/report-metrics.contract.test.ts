import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { expect, it } from 'vitest';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
} from '../integration/appointments-fixture.js';

it('authorizes diagnostics by live grant, commits minimal evidence, and withholds metrics on rollback', async () => {
  const fixture = await createAppointmentsTestDatabase();
  try {
    const { app, admission } = await publishedAppointmentFixture(fixture);
    const web = request(app.app);
    const route = '/api/v1/admin/observability/metrics';
    const correlationId = randomUUID();
    await web.get(route).expect(401).expect('Cache-Control', 'no-store');
    await web.get(route).set('Cookie', admission.cookie).expect(403);
    const hra = await fixture.db.prisma.hraEstablishment.findFirstOrThrow();
    await fixture.db.prisma.reportScope.create({
      data: {
        accountId: admission.account.id,
        establishmentId: hra.id,
        action: 'diagnostics_read',
        generation: randomUUID(),
        updatedAt: new Date(),
      },
    });
    await web.get('/health').expect(200);
    const result = await web
      .get(route)
      .set('Cookie', admission.cookie)
      .set('X-Correlation-Id', correlationId)
      .expect(200)
      .expect('X-Correlation-Id', correlationId)
      .expect('Cache-Control', 'no-store');
    expect(Object.keys(result.body).sort()).toEqual(
      ['instance', 'startedAt', 'windowStart', 'windowEnd', 'cut', 'series'].sort(),
    );
    const health = result.body.series.find(
      (series: { operation: string }) => series.operation === 'HEALTH',
    );
    expect(Object.keys(health).sort()).toEqual(
      [
        'operation',
        'method',
        'completed',
        'success',
        'expected',
        'technicalFailures',
        'technicalFailureRate',
        'p50Ms',
        'p95Ms',
        'latencyCensored',
        'saturated',
      ].sort(),
    );
    expect(health).toMatchObject({ completed: 1, success: 1, method: 'GET' });
    expect(
      await fixture.db.prisma.securityAuditLog.findFirst({ where: { correlationId } }),
    ).toMatchObject({
      action: 'OBSERVABILITY_QUERIED',
      actorAccountId: admission.account.id,
      outcome: 'SUCCESS',
      ipAddress: null,
      metadata: { scope: 'reports', reportCount: result.body.series.length },
    });
    const client = await fixture.connect();
    await client.query(`ALTER TABLE security_audit_logs ADD CONSTRAINT spec008_test_no_observability
      CHECK (action <> 'OBSERVABILITY_QUERIED' OR outcome <> 'SUCCESS') NOT VALID`);
    const failed = await web.get(route).set('Cookie', admission.cookie).expect(500);
    expect(failed.body.series).toBeUndefined();
  } finally {
    await fixture.dispose();
  }
}, 60_000);
