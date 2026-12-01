import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deriveAdvisoryLockKey } from '../../src/shared/http/idempotency.middleware.js';
import { waitForBlockedTransactions } from './appointments-fixture.js';
import {
  createPatientPortalHttpFixture,
  queryOne,
  readMailpitMessageCount,
} from './patient-portal-fixture.js';
import { schedulingActor, schedulingOrigin } from './scheduling-http-fixture.js';

type Fixture = Awaited<ReturnType<typeof createPatientPortalHttpFixture>>;

function consentCall(
  app: Fixture['app']['app'],
  actor: Fixture['pacienteA'],
  method: 'get' | 'put',
  body?: object,
  idemKey?: string,
) {
  const cid = randomUUID();
  const creds = actor.syntheticHttpCredentials();
  const req = request(app)
    [method]('/api/v1/patient-portal/notification-consent')
    .set('Cookie', creds.cookies)
    .set('Origin', schedulingOrigin)
    .set('X-Correlation-Id', cid);
  if (method === 'put') req.set('X-CSRF-Token', creds.csrf);
  if (idemKey) req.set('Idempotency-Key', idemKey);
  return { cid, req: body ? req.send(body) : req };
}

describe('Notification opt-in consent rules, concurrency, independence and zero delivery (T023)', () => {
  let f: Fixture;

  beforeAll(async () => {
    f = await createPatientPortalHttpFixture();
  }, 60_000);

  afterAll(async () => {
    await f?.dispose();
  });

  it('handles grant, no-op repeat, revoke, no-op revoke, version conflict and zero emails in Mailpit', async () => {
    const mailBefore = await readMailpitMessageCount();

    // Grant from initial logical version 0 -> version 1
    const g1 = consentCall(
      f.app.app,
      f.pacienteA,
      'put',
      { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
      'grant-1-' + randomUUID(),
    );
    const granted = await g1.req.expect(200);
    expect(granted.body.consent.granted).toBe(true);
    expect(granted.body.consent.version).toBe(1);
    expect(granted.body.consent.grantedAt).toBeTruthy();
    expect(granted.body.consent.deliveryActive).toBe(false);
    expect(granted.body.history).toHaveLength(1);

    // Repeated grant with NEW key and matching expectedVersion=1 -> 200 no-op without bumping version or duplicating events/audit
    const gRepeat = consentCall(
      f.app.app,
      f.pacienteA,
      'put',
      { granted: true, expectedVersion: 1, consentVersion: 'optin-v1' },
      'grant-repeat-' + randomUUID(),
    );
    const repeated = await gRepeat.req.expect(200);
    expect(repeated.body.consent.version).toBe(1);
    expect(repeated.body.history).toHaveLength(1);
    const repeatAudits = await f.db.prisma.securityAuditLog.findMany({
      where: { correlationId: gRepeat.cid, action: 'NOTIFICATION_CONSENT_UPDATED' },
    });
    expect(repeatAudits).toHaveLength(0);

    // Revoke from version 1 -> version 2
    f.clock.set('2026-12-01T12:02:00Z');
    const r1 = consentCall(
      f.app.app,
      f.pacienteA,
      'put',
      { granted: false, expectedVersion: 1, consentVersion: 'optin-v1' },
      'revoke-1-' + randomUUID(),
    );
    const revoked = await r1.req.expect(200);
    expect(revoked.body.consent.granted).toBe(false);
    expect(revoked.body.consent.version).toBe(2);
    expect(revoked.body.consent.revokedAt).toBeTruthy();
    expect(revoked.body.history).toHaveLength(2);

    // Repeated revoke with NEW key -> 200 no-op without bumping version or duplicating events
    const rRepeat = consentCall(
      f.app.app,
      f.pacienteA,
      'put',
      { granted: false, expectedVersion: 2, consentVersion: 'optin-v1' },
      'revoke-repeat-' + randomUUID(),
    );
    const revokedAgain = await rRepeat.req.expect(200);
    expect(revokedAgain.body.consent.version).toBe(2);
    expect(revokedAgain.body.history).toHaveLength(2);

    // Stale expectedVersion -> 409 VERSION_CONFLICT
    const stale = await consentCall(
      f.app.app,
      f.pacienteA,
      'put',
      { granted: true, expectedVersion: 1, consentVersion: 'optin-v1' },
      'stale-' + randomUUID(),
    ).req.expect(409);
    expect(stale.body.code).toBe('VERSION_CONFLICT');

    // Same key with different payload -> 409 IDEMPOTENCY_CONFLICT
    const dupKey = 'idem-diff-' + randomUUID();
    await consentCall(
      f.app.app,
      f.pacienteA,
      'put',
      { granted: true, expectedVersion: 2, consentVersion: 'optin-v1' },
      dupKey,
    ).req.expect(200);
    const diffPayload = await consentCall(
      f.app.app,
      f.pacienteA,
      'put',
      { granted: false, expectedVersion: 2, consentVersion: 'optin-v1' },
      dupKey,
    ).req.expect(409);
    expect(diffPayload.body.code).toBe('IDEMPOTENCY_CONFLICT');

    // Zero administrative emails sent (delivery deferred to SPEC-007)
    expect(await readMailpitMessageCount()).toBe(mailBefore);
  });

  it('serializes concurrent consent updates and remains strictly independent from sessions and AssistanceGrant', async () => {
    // Issue a real SPEC-004 AssistanceGrant via publishedAppointmentFixture
    const { createAppointmentsTestDatabase, publishedAppointmentFixture } =
      await import('./appointments-fixture.js');
    const apptDb = await createAppointmentsTestDatabase();
    try {
      const setup = await publishedAppointmentFixture(apptDb, 2);
      const slots = (await setup.patient.get(setup.path).expect(200)).body.items as {
        id: string;
      }[];
      const grantRes = await setup.patient
        .send(
          'post',
          '/appointments/assistance-grants',
          {
            purpose: 'BOOK',
            employeeAccountId: setup.admission.account.id,
            targetSlotId: slots[0]!.id,
            modality: 'SIS',
            confirmed: true,
          },
          'grant-indep-' + randomUUID(),
        )
        .expect(201);
      const grantId = grantRes.body.id as string;

      // Concurrent updates against expectedVersion=0: exactly one wins 200, the other hits 409 VERSION_CONFLICT
      const [c1, c2] = await Promise.all([
        consentCall(
          setup.app.app,
          setup.patient,
          'put',
          { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
          'race-1-' + randomUUID(),
        ).req,
        consentCall(
          setup.app.app,
          setup.patient,
          'put',
          { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
          'race-2-' + randomUUID(),
        ).req,
      ]);
      expect([c1.status, c2.status].sort()).toEqual([200, 409]);

      // Revoking notification consent does NOT revoke AssistanceGrant or active session
      await consentCall(
        setup.app.app,
        setup.patient,
        'put',
        { granted: false, expectedVersion: 1, consentVersion: 'optin-v1' },
        'revoke-b-' + randomUUID(),
      ).req.expect(200);

      const activeGrant = await apptDb.db.prisma.assistanceGrant.findUniqueOrThrow({
        where: { id: grantId },
      });
      expect(activeGrant.revokedAt).toBeNull();

      // Session remains active
      await consentCall(setup.app.app, setup.patient, 'get').req.expect(200);
    } finally {
      await apptDb.dispose();
    }

    // ADMISION_HRA and ADMIN_SEGURIDAD cannot read or alter holder's notification consent
    await consentCall(
      f.app.app,
      f.admission,
      'put',
      { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
      'adm-forbid-' + randomUUID(),
    ).req.expect(403);
    await consentCall(
      f.app.app,
      f.securityAdmin,
      'put',
      { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
      'sec-forbid-' + randomUUID(),
    ).req.expect(403);
  }, 45_000);

  it('proves audit-failure rollback on grant and revoke, authorized replay, and post-lock replay denial after losing session or permission (OBS-006-15)', async () => {
    const holder = await schedulingActor(f.app, 'PACIENTE');
    const client = await f.connect();

    // 1. Audit failure during GRANT rolls back consent row, event row and idempotency record
    await client.query(`
      CREATE OR REPLACE FUNCTION reject_consent_audit_test() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action::text = 'NOTIFICATION_CONSENT_UPDATED' AND NEW.outcome::text = 'SUCCESS' THEN
          RAISE EXCEPTION 'synthetic consent audit failure';
        END IF;
        RETURN NEW;
      END $$;
      DROP TRIGGER IF EXISTS reject_consent_audit_trigger ON security_audit_logs;
      CREATE TRIGGER reject_consent_audit_trigger
        BEFORE INSERT ON security_audit_logs
        FOR EACH ROW EXECUTE FUNCTION reject_consent_audit_test();
    `);

    const rbGrantKey = 'rb-consent-grant-' + randomUUID();
    try {
      await consentCall(
        f.app.app,
        holder,
        'put',
        { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
        rbGrantKey,
      ).req.expect(500);

      expect(
        await f.db.prisma.patientNotificationConsent.count({
          where: { accountId: holder.account.id },
        }),
      ).toBe(0);
      expect(
        await f.db.prisma.patientNotificationConsentEvent.count({
          where: { accountId: holder.account.id },
        }),
      ).toBe(0);
      expect(
        await f.db.prisma.idempotencyRecord.count({ where: { idempotencyKey: rbGrantKey } }),
      ).toBe(0);
    } finally {
      await client.query(`
        DROP TRIGGER IF EXISTS reject_consent_audit_trigger ON security_audit_logs;
        DROP FUNCTION IF EXISTS reject_consent_audit_test();
      `);
    }

    // Grant cleanly + verify authorized replay (Idempotency-Replayed: true)
    const grantKey = 'replay-consent-grant-' + randomUUID();
    const grantPayload = { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' as const };
    await consentCall(f.app.app, holder, 'put', grantPayload, grantKey).req.expect(200);
    const replayGrant = await consentCall(
      f.app.app,
      holder,
      'put',
      grantPayload,
      grantKey,
    ).req.expect(200);
    expect(replayGrant.headers['idempotency-replayed']).toBe('true');
    expect(replayGrant.body.consent.version).toBe(1);
    expect(
      await f.db.prisma.patientNotificationConsentEvent.count({
        where: { accountId: holder.account.id },
      }),
    ).toBe(1);

    // 2. Audit failure during REVOKE rolls back consent row, event row and idempotency record
    await client.query(`
      CREATE OR REPLACE FUNCTION reject_consent_revoke_audit_test() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action::text = 'NOTIFICATION_CONSENT_UPDATED' AND NEW.outcome::text = 'SUCCESS' THEN
          RAISE EXCEPTION 'synthetic consent revoke audit failure';
        END IF;
        RETURN NEW;
      END $$;
      DROP TRIGGER IF EXISTS reject_consent_revoke_audit_trigger ON security_audit_logs;
      CREATE TRIGGER reject_consent_revoke_audit_trigger
        BEFORE INSERT ON security_audit_logs
        FOR EACH ROW EXECUTE FUNCTION reject_consent_revoke_audit_test();
    `);

    const rbRevokeKey = 'rb-consent-revoke-' + randomUUID();
    try {
      await consentCall(
        f.app.app,
        holder,
        'put',
        { granted: false, expectedVersion: 1, consentVersion: 'optin-v1' },
        rbRevokeKey,
      ).req.expect(500);

      const persisted = await f.db.prisma.patientNotificationConsent.findUniqueOrThrow({
        where: { accountId: holder.account.id },
      });
      expect(persisted.granted).toBe(true);
      expect(persisted.version).toBe(1);
      expect(
        await f.db.prisma.patientNotificationConsentEvent.count({
          where: { accountId: holder.account.id },
        }),
      ).toBe(1);
      expect(
        await f.db.prisma.idempotencyRecord.count({ where: { idempotencyKey: rbRevokeKey } }),
      ).toBe(0);
    } finally {
      await client.query(`
        DROP TRIGGER IF EXISTS reject_consent_revoke_audit_trigger ON security_audit_logs;
        DROP FUNCTION IF EXISTS reject_consent_revoke_audit_test();
      `);
    }

    // 3. Post-lock revalidation after waiting on advisory lock: revoke permission while replay waits -> 403
    const pacienteRole = await f.db.prisma.role.findUniqueOrThrow({ where: { code: 'PACIENTE' } });
    const managePerm = await f.db.prisma.permission.findUniqueOrThrow({
      where: { resource_action: { resource: 'notification_consent', action: 'manage_own' } },
    });
    const coordinator = await f.connect();
    const observer = await f.connect();
    const { pid } = await queryOne<{ pid: number }>(coordinator, 'SELECT pg_backend_pid() AS pid');
    const lockKey = deriveAdvisoryLockKey(
      holder.account.id,
      'updateOwnNotificationConsent',
      grantKey,
    );

    await coordinator.query('BEGIN');
    await coordinator.query('SELECT pg_advisory_xact_lock($1::bigint)', [lockKey.toString()]);
    let blockedReplay: Promise<request.Response>;
    try {
      blockedReplay = consentCall(f.app.app, holder, 'put', grantPayload, grantKey).req.then(
        (r) => r,
      );
      await waitForBlockedTransactions(observer, pid, 1);
      await observer.query(
        `DELETE FROM role_permissions WHERE role_id = $1 AND permission_id = $2`,
        [pacienteRole.id, managePerm.id],
      );
    } finally {
      await coordinator.query('ROLLBACK');
    }

    try {
      const deniedReplay = await blockedReplay;
      expect(deniedReplay.status).toBe(403);
    } finally {
      await f.db.prisma.rolePermission.upsert({
        where: { roleId_permissionId: { roleId: pacienteRole.id, permissionId: managePerm.id } },
        update: {},
        create: { roleId: pacienteRole.id, permissionId: managePerm.id },
      });
    }

    // 4. Revoked session while waiting on advisory lock denies replay post-lock -> 401
    await coordinator.query('BEGIN');
    await coordinator.query('SELECT pg_advisory_xact_lock($1::bigint)', [lockKey.toString()]);
    let blockedSessionReplay: Promise<request.Response>;
    try {
      blockedSessionReplay = consentCall(f.app.app, holder, 'put', grantPayload, grantKey).req.then(
        (r) => r,
      );
      await waitForBlockedTransactions(observer, pid, 1);
      await observer.query(
        `UPDATE sessions SET status = 'REVOKED', revoked_at = NOW() WHERE account_id = $1`,
        [holder.account.id],
      );
    } finally {
      await coordinator.query('ROLLBACK');
    }
    expect((await blockedSessionReplay).status).toBe(401);
  }, 30_000);
});
