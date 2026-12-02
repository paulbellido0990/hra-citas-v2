import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import request from 'supertest';
import { expect, it } from 'vitest';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
} from '../integration/appointments-fixture.js';
import { schedulingActor, schedulingOrigin } from '../integration/scheduling-http-fixture.js';

const contract = JSON.parse(
  readFileSync(
    new URL('../../../../specs/008-reports-audit/contracts/reports-openapi.json', import.meta.url),
    'utf8',
  ),
);
const ajv = new Ajv2020({ strict: false, validateFormats: false });

it('honors the report scope HTTP contract, including privacy and idempotent confirmation', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const { app, admission } = await publishedAppointmentFixture(f);
    const admin = await schedulingActor(app, 'ADMIN_SEGURIDAD');
    const pending = await schedulingActor(app, 'ADMIN_SEGURIDAD', 'MFA_PENDING');
    const path = '/admin/accounts/' + admission.account.id + '/report-scopes';
    const correlation = randomUUID();
    const web = request(app.app);
    const { cookies, csrf } = admin.syntheticHttpCredentials();
    await web.get('/api/v1' + path).expect(401);
    await pending.get(path).expect(401);
    await admission.get(path).expect(403);
    await admin.get('/admin/accounts/' + randomUUID() + '/report-scopes').expect(404);
    const current = await web
      .get('/api/v1' + path)
      .set('Cookie', cookies)
      .set('Origin', schedulingOrigin)
      .set('X-Correlation-Id', correlation)
      .expect(200)
      .expect('Cache-Control', 'no-store')
      .expect('X-Correlation-Id', correlation)
      .expect('Access-Control-Allow-Origin', schedulingOrigin);
    const getSchema =
      contract.paths['/api/v1/admin/accounts/{accountId}/report-scopes'].get.responses['200']
        .content['application/json'].schema;
    expect(ajv.validate(getSchema, current.body)).toBe(true);
    const scope = current.body.actions.find(
      (row: { action: string }) => row.action === 'appointments_read',
    );
    const body = { enabled: true, revision: scope.revision };
    const key = randomUUID();
    await web
      .put('/api/v1' + path + '/appointments_read')
      .set('Cookie', cookies)
      .set('Origin', schedulingOrigin)
      .set('Idempotency-Key', key)
      .send(body)
      .expect(403);
    await admin.send('put', path + '/appointments_read', body).expect(400);
    const put = await admin.send('put', path + '/appointments_read', body, key).expect(200);
    const putSchema =
      contract.paths['/api/v1/admin/accounts/{accountId}/report-scopes/{action}'].put.responses[
        '200'
      ].content['application/json'].schema;
    expect(ajv.validate(putSchema, put.body)).toBe(true);
    expect(put.body).toEqual({ action: 'appointments_read', enabled: true });
    await admin
      .send('put', path + '/appointments_read', body, key)
      .expect(200)
      .expect('Idempotency-Replayed', 'true');
    await admin
      .send('put', path + '/appointments_read', { ...body, enabled: false }, key)
      .expect(409);
    const evidence = await f.db.prisma.securityAuditLog.findFirstOrThrow({
      where: { correlationId: correlation },
    });
    expect(evidence).toMatchObject({
      actorAccountId: admin.account.id,
      action: 'REPORT_QUERIED',
      outcome: 'SUCCESS',
      ipAddress: null,
    });
    expect(evidence.metadata).toEqual({ scope: 'reports', reportVariant: 'SCOPE_VIEW' });
  } finally {
    await f.dispose();
  }
}, 60_000);
