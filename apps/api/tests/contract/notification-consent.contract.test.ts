import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPatientPortalHttpFixture } from '../integration/patient-portal-fixture.js';
import { schedulingOrigin } from '../integration/scheduling-http-fixture.js';
import { expectPatientPortalResponse } from './patient-portal-openapi-contract.js';

type Fixture = Awaited<ReturnType<typeof createPatientPortalHttpFixture>>;

describe('Notification Consent OpenAPI 3.1.1 live contract (T022)', () => {
  let f: Fixture;

  beforeAll(async () => {
    f = await createPatientPortalHttpFixture();
  }, 60_000);

  afterAll(async () => {
    await f?.dispose();
  });

  function callConsent(
    actor: Fixture['pacienteA'],
    method: 'get' | 'put',
    body?: object,
    idemKey?: string,
  ) {
    const cid = randomUUID();
    const creds = actor.syntheticHttpCredentials();
    const req = request(f.app.app)
      [method]('/api/v1/patient-portal/notification-consent')
      .set('Cookie', creds.cookies)
      .set('Origin', schedulingOrigin)
      .set('X-Correlation-Id', cid);
    if (method === 'put') req.set('X-CSRF-Token', creds.csrf);
    if (idemKey !== undefined) req.set('Idempotency-Key', idemKey);
    return { cid, req: body ? req.send(body) : req };
  }

  it('validates GET/PUT notification-consent schemas, server-controlled optin-v1 and required Idempotency-Key', async () => {
    const g1 = callConsent(f.pacienteA, 'get');
    const initial = await g1.req;
    expectPatientPortalResponse('getOwnNotificationConsent', initial, 200, g1.cid);
    expect(initial.body.consent.granted).toBe(false);
    expect(initial.body.consent.deliveryActive).toBe(false);
    expect(initial.body.consent.version).toBe(0);
    expect(initial.body.consent.consentVersion).toBe('optin-v1');
    expect(initial.body.consent.channel).toBe('VERIFIED_ACCOUNT_EMAIL');
    expect(initial.body.history).toEqual([]);

    // Missing Idempotency-Key -> 400 INVALID_IDEMPOTENCY_KEY
    const missing = callConsent(f.pacienteA, 'put', {
      granted: true,
      expectedVersion: 0,
      consentVersion: 'optin-v1',
    });
    const missingRes = await missing.req;
    expectPatientPortalResponse('updateOwnNotificationConsent', missingRes, 400, missing.cid);
    expect(missingRes.body.code).toBe('INVALID_IDEMPOTENCY_KEY');

    // Arbitrary consentVersion -> 400
    const badVer = callConsent(
      f.pacienteA,
      'put',
      { granted: true, expectedVersion: 0, consentVersion: 'optin-v99' },
      'optin-badver-' + randomUUID(),
    );
    const badVerRes = await badVer.req;
    expectPatientPortalResponse('updateOwnNotificationConsent', badVerRes, 400, badVer.cid);

    // Grant -> 200 and replay -> 200 + Idempotency-Replayed: true
    const key = 'optin-grant-' + randomUUID();
    const p1 = callConsent(
      f.pacienteA,
      'put',
      { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
      key,
    );
    const granted = await p1.req;
    expectPatientPortalResponse('updateOwnNotificationConsent', granted, 200, p1.cid);
    expect(granted.body.consent.granted).toBe(true);
    expect(granted.body.consent.version).toBe(1);
    expect(granted.body.history).toHaveLength(1);

    const p2 = callConsent(
      f.pacienteA,
      'put',
      { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
      key,
    );
    const replayed = await p2.req;
    expectPatientPortalResponse('updateOwnNotificationConsent', replayed, 200, p2.cid);
    expect(replayed.headers['idempotency-replayed']).toBe('true');

    // ADMISION_HRA -> 403
    const adm = callConsent(f.admission, 'get');
    const admRes = await adm.req;
    expectPatientPortalResponse('getOwnNotificationConsent', admRes, 403, adm.cid);
  });
});
