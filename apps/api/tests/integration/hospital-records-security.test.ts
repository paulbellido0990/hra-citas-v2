import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLogger } from '../../src/shared/observability/logger.js';
import { createPatientPortalHttpFixture } from './patient-portal-fixture.js';
import { schedulingActor, schedulingOrigin } from './scheduling-http-fixture.js';

type Fixture = Awaited<ReturnType<typeof createPatientPortalHttpFixture>>;

function sendAs(
  app: Fixture['app']['app'],
  actor: Fixture['admission'],
  method: 'get' | 'post' | 'patch',
  route: string,
  body?: object,
  idemKey?: string,
) {
  const cid = randomUUID();
  const creds = actor.syntheticHttpCredentials();
  const req = request(app)
    [method]('/api/v1' + route)
    .set('Cookie', creds.cookies)
    .set('Origin', schedulingOrigin)
    .set('X-Correlation-Id', cid);
  if (method !== 'get') req.set('X-CSRF-Token', creds.csrf);
  if (idemKey) req.set('Idempotency-Key', idemKey);
  return { cid, req: body ? req.send(body) : req };
}

describe('Admin Hospital Records security, shared anti-abuse, non-synthetic 404 and privacy (T015)', () => {
  const logLines: string[] = [];
  let f: Fixture;

  beforeAll(async () => {
    f = await createPatientPortalHttpFixture({
      abuseRegisterThreshold: 4,
      logger: createLogger({
        level: 'info',
        destination: {
          write(line: string) {
            logLines.push(line);
          },
        },
      }),
    });
  }, 60_000);

  afterAll(async () => {
    await f?.dispose();
  });

  it('denies PACIENTE, ADMIN_SEGURIDAD, un-MFA and unscoped/revoked ADMISION_HRA before revealing existence', async () => {
    const noMfa = await schedulingActor(f.app, 'ADMISION_HRA', 'MFA_PENDING');
    await f.grantHospitalRecordScope(noMfa.account.id, ['lookup', 'create_manual', 'correct']);

    // Unscoped admission -> 403
    await sendAs(f.app.app, f.admissionUnscoped, 'post', '/admin/hospital-records/lookup', {
      kind: 'SYNTHETIC_DNI',
      value: '90000001',
    }).req.expect(403);

    // PACIENTE -> 403
    await sendAs(f.app.app, f.pacienteA, 'post', '/admin/hospital-records/lookup', {
      kind: 'SYNTHETIC_DNI',
      value: '90000001',
    }).req.expect(403);

    // ADMIN_SEGURIDAD -> 403
    await sendAs(
      f.app.app,
      f.securityAdmin,
      'get',
      `/admin/hospital-records/${f.recordA.id}`,
    ).req.expect(403);

    // MFA_PENDING -> 401/403
    const mfaRes = await sendAs(f.app.app, noMfa, 'post', '/admin/hospital-records/lookup', {
      kind: 'SYNTHETIC_DNI',
      value: '90000001',
    }).req;
    expect([401, 403]).toContain(mfaRes.status);

    // No open directory endpoint exists
    await sendAs(f.app.app, f.admission, 'get', '/admin/hospital-records').req.expect(404);
  });

  it('hides non-synthetic legacy rows as 404 after authz and binds HMAC correction cursors', async () => {
    const client = await f.connect();
    const nonSynId = randomUUID();
    await client.query(
      `INSERT INTO hospital_records (id, synthetic_dni, hra_history_code, full_name, is_synthetic, data_source)
       VALUES ($1, '90000998', 'HRA-SYN-0998', 'Legacy Non Synthetic', false, 'LEGACY_PRE_SPEC006')`,
      [nonSynId],
    );

    // Fresh scoped clerk to isolate quota
    const clerk1 = await schedulingActor(f.app, 'ADMISION_HRA');
    const clerk2 = await schedulingActor(f.app, 'ADMISION_HRA');
    await f.grantHospitalRecordScope(clerk1.account.id, ['lookup', 'correct']);
    await f.grantHospitalRecordScope(clerk2.account.id, ['lookup']);

    // Non-synthetic row -> 404 on lookup, detail and corrections
    const missLookup = sendAs(f.app.app, clerk1, 'post', '/admin/hospital-records/lookup', {
      kind: 'SYNTHETIC_DNI',
      value: '90000998',
    });
    await missLookup.req.expect(404);
    await sendAs(f.app.app, clerk1, 'get', `/admin/hospital-records/${nonSynId}`).req.expect(404);
    await sendAs(
      f.app.app,
      clerk1,
      'get',
      `/admin/hospital-records/${nonSynId}/corrections`,
    ).req.expect(404);

    // Create 2 corrections on recordA to test HMAC cursor binding
    f.clock.set('2026-12-01T12:02:00Z');
    await sendAs(
      f.app.app,
      clerk1,
      'patch',
      `/admin/hospital-records/${f.recordA.id}`,
      { expectedVersion: 1, reasonCode: 'NAME_TYPO_CORRECTION', fullName: 'Cursor Check Uno' },
      'cur-1-' + randomUUID(),
    ).req.expect(200);
    f.clock.set('2026-12-01T12:03:00Z');
    await sendAs(
      f.app.app,
      clerk1,
      'patch',
      `/admin/hospital-records/${f.recordA.id}`,
      { expectedVersion: 2, reasonCode: 'NAME_TYPO_CORRECTION', fullName: 'Cursor Check Dos' },
      'cur-2-' + randomUUID(),
    ).req.expect(200);

    // clerk2 gets page 1 with limit=1 -> nextCursor
    const page1 = await sendAs(
      f.app.app,
      clerk2,
      'get',
      `/admin/hospital-records/${f.recordA.id}/corrections?limit=1`,
    ).req.expect(200);
    expect(page1.body.nextCursor).toBeTruthy();

    // Cross-record cursor rejected -> 400
    await sendAs(
      f.app.app,
      clerk2,
      'get',
      `/admin/hospital-records/${f.recordB.id}/corrections?cursor=${encodeURIComponent(page1.body.nextCursor)}`,
    ).req.expect(400);

    // Cross-actor cursor rejected -> 400
    const clerk3 = await schedulingActor(f.app, 'ADMISION_HRA');
    await f.grantHospitalRecordScope(clerk3.account.id, ['lookup']);
    await sendAs(
      f.app.app,
      clerk3,
      'get',
      `/admin/hospital-records/${f.recordA.id}/corrections?cursor=${encodeURIComponent(page1.body.nextCursor)}`,
    ).req.expect(400);
  });

  it('enforces shared out-of-transaction quota across lookup, detail and corrections surviving 404/429 with single abuse event', async () => {
    // threshold = 4 -> 3 allowed attempts (points = threshold - 1), 4th triggers 429
    const clerk = await schedulingActor(f.app, 'ADMISION_HRA');
    await f.grantHospitalRecordScope(clerk.account.id, ['lookup']);

    // Attempt 1: lookup by DNI -> 200
    const a1 = sendAs(f.app.app, clerk, 'post', '/admin/hospital-records/lookup', {
      kind: 'SYNTHETIC_DNI',
      value: f.recordA.syntheticDni,
    });
    await a1.req.expect(200);

    // Attempt 2: lookup miss -> 404 (must NOT roll back quota)
    const a2 = sendAs(f.app.app, clerk, 'post', '/admin/hospital-records/lookup', {
      kind: 'HRA_HISTORY_CODE',
      value: 'HRA-SYN-9999',
    });
    await a2.req.expect(404);

    // Attempt 3: GET detail -> 200 (shares actor quota!)
    const a3 = sendAs(f.app.app, clerk, 'get', `/admin/hospital-records/${f.recordA.id}`);
    await a3.req.expect(200);

    // Attempt 4: GET corrections -> 429 + Retry-After!
    const a4 = sendAs(
      f.app.app,
      clerk,
      'get',
      `/admin/hospital-records/${f.recordA.id}/corrections`,
    );
    const blocked = await a4.req.expect(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThanOrEqual(1);

    // Verify exact audit semantics and single ABUSE_LIMIT_TRIGGERED per blocked call
    const auditA1 = await f.db.prisma.securityAuditLog.findMany({
      where: { correlationId: a1.cid },
    });
    expect(auditA1).toHaveLength(1);
    expect(auditA1[0]).toMatchObject({
      action: 'HOSPITAL_RECORD_LOOKUP',
      outcome: 'SUCCESS',
      reasonCode: 'LOOKUP_MATCHED',
      targetId: f.recordA.id,
    });

    const auditA2 = await f.db.prisma.securityAuditLog.findMany({
      where: { correlationId: a2.cid },
    });
    expect(auditA2).toHaveLength(1);
    expect(auditA2[0]).toMatchObject({
      action: 'HOSPITAL_RECORD_LOOKUP',
      outcome: 'DENIED',
      reasonCode: 'LOOKUP_NOT_FOUND',
      targetId: null,
    });

    const auditA4 = await f.db.prisma.securityAuditLog.findMany({
      where: { correlationId: a4.cid },
    });
    expect(auditA4.filter((e) => e.action === 'ABUSE_LIMIT_TRIGGERED')).toHaveLength(1);
    expect(auditA4[0]?.outcome).toBe('BLOCKED');
  });

  it('keeps DNI, malformed URL segments, value fields and full names out of Pino logs, errors and audit', async () => {
    const clerk = await schedulingActor(f.app, 'ADMISION_HRA');
    await f.grantHospitalRecordScope(clerk.account.id, ['lookup', 'create_manual', 'correct']);
    logLines.length = 0;

    const secretSegment = '90007766-SECRET-' + randomUUID();
    const secretName = 'Privacidad Absoluta ' + randomUUID().slice(0, 8);
    const secretDni = '90007766';

    const r1 = await sendAs(
      f.app.app,
      clerk,
      'get',
      `/admin/hospital-records/${secretSegment}`,
    ).req.expect(400);
    const r2 = await sendAs(f.app.app, clerk, 'post', '/admin/hospital-records/lookup', {
      kind: 'SYNTHETIC_DNI',
      value: '90007766-BAD',
    }).req.expect(400);
    const r3 = await sendAs(
      f.app.app,
      clerk,
      'post',
      '/admin/hospital-records',
      {
        syntheticDni: secretDni,
        hraHistoryCode: 'HRA-SYN-7766',
        fullName: secretName,
      },
      'priv-' + randomUUID(),
    ).req.expect(201);

    const audits = await f.db.prisma.securityAuditLog.findMany({
      where: { actorAccountId: clerk.account.id },
    });
    const combinedAuditAndLogs = JSON.stringify([r1.body, r2.body, audits, logLines]);
    expect(logLines.length).toBeGreaterThan(0);
    expect(combinedAuditAndLogs).not.toContain(secretSegment);
    expect(combinedAuditAndLogs).not.toContain(secretDni);
    expect(combinedAuditAndLogs).not.toContain(secretName);
    expect(combinedAuditAndLogs).not.toContain('90007766-BAD');
    expect(r3.body.maskedSyntheticDni).toBe('****7766');
  });
});
