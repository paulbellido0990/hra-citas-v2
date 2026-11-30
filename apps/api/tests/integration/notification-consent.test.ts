import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createPatientPortalHttpFixture,
  readMailpitMessageCount,
} from './patient-portal-fixture.js';
import { schedulingOrigin } from './scheduling-http-fixture.js';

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
});
