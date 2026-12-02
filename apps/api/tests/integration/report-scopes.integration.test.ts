import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
} from './appointments-fixture.js';
import { schedulingActor } from './scheduling-http-fixture.js';

it('keeps historic replays read only, rotates effective grants and requires a new grant after role loss', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const { app, admission } = await publishedAppointmentFixture(f);
    const admin = await schedulingActor(app, 'ADMIN_SEGURIDAD');
    const target = '/admin/accounts/' + admission.account.id;
    const path = target + '/report-scopes';
    const action = path + '/appointments_read';
    const read = async () =>
      (await admin.get(path).expect(200)).body.actions.find(
        (row: { action: string }) => row.action === 'appointments_read',
      );
    const key = randomUUID();
    const first = { enabled: true, revision: (await read()).revision };
    await admin.send('put', action, first, key).expect(200);
    const enabled = await read();
    expect(enabled.enabled).toBe(true);
    expect(enabled.revision).not.toBe(first.revision);
    const requests = await Promise.all([
      admin.send('put', action, { enabled: false, revision: enabled.revision }, randomUUID()),
      admin.send('put', action, { enabled: false, revision: enabled.revision }, randomUUID()),
    ]);
    expect(requests.map((response) => response.status).sort()).toEqual([200, 409]);
    const revoked = await read();
    expect(revoked.enabled).toBe(false);
    await admin.send('put', action, first, key).expect(200).expect('Idempotency-Replayed', 'true');
    expect(await read()).toEqual(revoked);
    await f.db.prisma.idempotencyRecord.updateMany({
      where: { idempotencyKey: key },
      data: { expiresAt: new Date(0) },
    });
    await admin.send('put', action, first, key).expect(409);
    await admin
      .send('put', action, { enabled: true, revision: revoked.revision }, randomUUID())
      .expect(200);
    await admin
      .send(
        'put',
        target + '/roles',
        { roles: ['PACIENTE'], reason: 'Prueba sintetica de retiro' },
        randomUUID(),
      )
      .expect(200);
    await admin
      .send(
        'put',
        target + '/roles',
        { roles: ['ADMISION_HRA'], reason: 'Prueba sintetica de restitucion' },
        randomUUID(),
      )
      .expect(200);
    expect((await read()).enabled).toBe(false);
    expect(
      await f.db.prisma.reportScope.count({
        where: { accountId: admission.account.id, revokedAt: null },
      }),
    ).toBe(0);
    await admin.get('/admin/accounts/' + admin.account.id + '/report-scopes').expect(403);
  } finally {
    await f.dispose();
  }
}, 60_000);

it('fails closed if report access evidence cannot be recorded', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const { app, admission } = await publishedAppointmentFixture(f);
    const admin = await schedulingActor(app, 'ADMIN_SEGURIDAD');
    const path = '/admin/accounts/' + admission.account.id + '/report-scopes';
    const current = (await admin.get(path).expect(200)).body.actions as Array<{
      action: string;
      enabled: boolean;
      revision: string;
    }>;
    expect(current.map((scope) => scope.action).sort()).toEqual([
      'appointments_export',
      'appointments_read',
      'diagnostics_read',
      'referrals_export',
      'referrals_read',
    ]);
    for (const scope of current) {
      await admin
        .send(
          'put',
          path + '/' + scope.action,
          { enabled: true, revision: scope.revision },
          randomUUID(),
        )
        .expect(200);
    }
    const granted = (await admin.get(path).expect(200)).body.actions as typeof current;
    expect(granted.every(({ enabled }) => enabled)).toBe(true);
    for (const scope of granted) {
      await admin
        .send(
          'put',
          path + '/' + scope.action,
          { enabled: false, revision: scope.revision },
          randomUUID(),
        )
        .expect(200);
    }
    const revoked = (await admin.get(path).expect(200)).body.actions as typeof current;
    const client = await f.connect();
    await client.query(`ALTER TABLE security_audit_logs ADD CONSTRAINT spec008_test_no_report_success
      CHECK (action NOT IN ('REPORT_QUERIED', 'REPORT_SCOPE_CHANGED') OR outcome <> 'SUCCESS') NOT VALID`);
    const read = await admin.get(path).expect(500);
    expect(read.body.actions).toBeUndefined();
    const scope = revoked[0]!;
    const key = randomUUID();
    const write = await admin
      .send('put', path + '/' + scope.action, { enabled: true, revision: scope.revision }, key)
      .expect(500);
    expect(write.body.enabled).toBeUndefined();
    expect(
      await f.db.prisma.reportScope.count({
        where: { accountId: admission.account.id, revokedAt: null },
      }),
    ).toBe(0);
    expect(await f.db.prisma.idempotencyRecord.count({ where: { idempotencyKey: key } })).toBe(0);
  } finally {
    await f.dispose();
  }
}, 60_000);
