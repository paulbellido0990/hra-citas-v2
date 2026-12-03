import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { expect, it } from 'vitest';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
} from '../integration/appointments-fixture.js';
import { schedulingActor } from '../integration/scheduling-http-fixture.js';

it('returns only effective authorized actions and audits even an empty list before delivery', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const { app, admission } = await publishedAppointmentFixture(f);
    const web = request(app.app);
    const route = '/api/v1/admin/reports/capabilities';
    const correlationId = randomUUID();
    await web.get(route).expect(401);
    const pending = await schedulingActor(app, 'ADMISION_HRA', 'MFA_PENDING');
    await web.get(route).set('Cookie', pending.cookie).expect(401);
    const empty = await web
      .get(route)
      .set('Cookie', admission.cookie)
      .set('X-Correlation-Id', correlationId)
      .expect(200)
      .expect('Cache-Control', 'no-store');
    expect(empty.body).toEqual({ actions: [] });
    expect(
      await f.db.prisma.securityAuditLog.findFirst({ where: { correlationId } }),
    ).toMatchObject({
      action: 'REPORT_QUERIED',
      actorAccountId: admission.account.id,
      outcome: 'SUCCESS',
      ipAddress: null,
      metadata: { scope: 'reports', reportVariant: 'CAPABILITIES' },
    });
    const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    await f.db.prisma.reportScope.create({
      data: {
        accountId: admission.account.id,
        establishmentId: hra.id,
        action: 'diagnostics_read',
        generation: randomUUID(),
        updatedAt: new Date(),
      },
    });
    expect((await web.get(route).set('Cookie', admission.cookie).expect(200)).body).toEqual({
      actions: ['diagnostics_read'],
    });
    const client = await f.connect();
    await client.query(`ALTER TABLE security_audit_logs ADD CONSTRAINT spec008_test_no_capabilities
      CHECK (action <> 'REPORT_QUERIED' OR outcome <> 'SUCCESS') NOT VALID`);
    const failed = await web.get(route).set('Cookie', admission.cookie).expect(500);
    expect(failed.body.actions).toBeUndefined();
  } finally {
    await f.dispose();
  }
}, 60_000);
