import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPatientPortalHttpFixture } from '../integration/patient-portal-fixture.js';
import { activateNotificationFixture } from '../integration/notification-fixture.js';
import { schedulingOrigin } from '../integration/scheduling-http-fixture.js';
import {
  assertNotificationSchema,
  expectNotificationResponse,
} from './notifications-openapi-contract.js';

type Fixture = Awaited<ReturnType<typeof createPatientPortalHttpFixture>>;

describe('SPEC-007 consent DEMO capability contract (T029/T030)', () => {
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
    body?: object | string,
    options?: { idempotencyKey?: string; omitCsrf?: boolean; rawJson?: boolean },
  ) {
    const cid = randomUUID();
    const creds = actor.syntheticHttpCredentials();
    const req = request(f.app.app)
      [method]('/api/v1/patient-portal/notification-consent')
      .set('Cookie', creds.cookies)
      .set('Origin', schedulingOrigin)
      .set('X-Correlation-Id', cid);
    if (method === 'put' && !options?.omitCsrf) req.set('X-CSRF-Token', creds.csrf);
    if (options?.idempotencyKey !== undefined) req.set('Idempotency-Key', options.idempotencyKey);
    if (options?.rawJson && typeof body === 'string') {
      req.set('Content-Type', 'application/json').send(body);
    } else if (body !== undefined) {
      req.send(body);
    }
    return { cid, req };
  }

  it('validates positive and negative Consent/SafeError schemas in OpenAPI 3.1 contract', () => {
    assertNotificationSchema('UpdateConsentRequest', {
      granted: true,
      expectedVersion: 0,
      consentVersion: 'optin-v1',
    });
    assertNotificationSchema(
      'UpdateConsentRequest',
      { granted: true, expectedVersion: 0, consentVersion: 'optin-v2' },
      false,
    );
    assertNotificationSchema(
      'UpdateConsentRequest',
      { granted: true, expectedVersion: -1, consentVersion: 'optin-v1' },
      false,
    );
    assertNotificationSchema(
      'UpdateConsentRequest',
      { granted: true, expectedVersion: 0, consentVersion: 'optin-v1', extra: true },
      false,
    );
    assertNotificationSchema('ConsentSummary', {
      granted: false,
      channel: 'VERIFIED_ACCOUNT_EMAIL',
      verifiedEmail: 'titular@synthetic.hra.local',
      consentVersion: 'optin-v1',
      version: 0,
      grantedAt: null,
      revokedAt: null,
      updatedAt: null,
      deliveryActive: false,
      deliveryNotice: 'Captura DEMO administrativa deshabilitada; sin SMTP ni lectura.',
    });
    assertNotificationSchema(
      'ConsentEvent',
      {
        sequence: 0,
        granted: true,
        consentVersion: 'optin-v1',
        channel: 'VERIFIED_ACCOUNT_EMAIL',
        occurredAt: '2026-12-01T12:00:00.000Z',
        correlationId: randomUUID(),
      },
      false,
    );
    assertNotificationSchema('SafeError', {
      code: 'INVALID_JSON',
      message: 'El cuerpo JSON de la solicitud es inválido.',
      correlationId: randomUUID(),
    });
    assertNotificationSchema(
      'SafeError',
      { code: 'UNKNOWN_CODE', message: 'bad', correlationId: randomUUID() },
      false,
    );
  });

  it('enforces DEMO capability notice, idempotency, CSRF, INVALID_JSON and third-party denial', async () => {
    // Inactive default preserves deliveryActive=false and states DEMO capture honesty
    const inactive = callConsent(f.pacienteA, 'get');
    const inactiveRes = await inactive.req;
    expectNotificationResponse('getOwnNotificationConsent', inactiveRes, inactive.cid);
    expect(inactiveRes.body.consent.deliveryActive).toBe(false);
    expect(inactiveRes.body.consent.deliveryNotice).toMatch(/DEMO/i);
    expect(inactiveRes.body.consent.deliveryNotice).toMatch(/SMTP/i);
    expect(inactiveRes.body.consent.deliveryNotice).not.toMatch(/SPEC-007/);
    expect(inactiveRes.body.consent.grantedAt).toBeNull();
    expect(inactiveRes.body.consent.revokedAt).toBeNull();
    expect(inactiveRes.body.consent.updatedAt).toBeNull();
    expect(inactiveRes.body.history).toEqual([]);

    // Malformed JSON -> 400 INVALID_JSON
    const badJson = callConsent(f.pacienteA, 'put', '{"granted":', {
      idempotencyKey: 'optin-badjson-' + randomUUID(),
      rawJson: true,
    });
    const badJsonRes = await badJson.req;
    expect(badJsonRes.status).toBe(400);
    expectNotificationResponse('updateOwnNotificationConsent', badJsonRes, badJson.cid);
    expect(badJsonRes.body.code).toBe('INVALID_JSON');

    // Missing CSRF -> 403 CSRF_FORBIDDEN
    const noCsrf = callConsent(
      f.pacienteA,
      'put',
      { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
      { idempotencyKey: 'optin-nocsrf-' + randomUUID(), omitCsrf: true },
    );
    const noCsrfRes = await noCsrf.req;
    expect(noCsrfRes.status).toBe(403);
    expectNotificationResponse('updateOwnNotificationConsent', noCsrfRes, noCsrf.cid);
    expect(noCsrfRes.body.code).toBe('CSRF_FORBIDDEN');

    // Missing Idempotency-Key -> 400 INVALID_IDEMPOTENCY_KEY
    const noKey = callConsent(f.pacienteA, 'put', {
      granted: true,
      expectedVersion: 0,
      consentVersion: 'optin-v1',
    });
    const noKeyRes = await noKey.req;
    expect(noKeyRes.status).toBe(400);
    expectNotificationResponse('updateOwnNotificationConsent', noKeyRes, noKey.cid);
    expect(noKeyRes.body.code).toBe('INVALID_IDEMPOTENCY_KEY');

    // Third parties (ADMISION_HRA & ADMIN_SEGURIDAD) denied -> 403
    for (const actor of [f.admission, f.securityAdmin]) {
      const g = callConsent(actor, 'get');
      const gRes = await g.req;
      expect(gRes.status).toBe(403);
      expectNotificationResponse('getOwnNotificationConsent', gRes, g.cid);

      const p = callConsent(
        actor,
        'put',
        { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
        { idempotencyKey: 'optin-3p-' + randomUUID() },
      );
      const pRes = await p.req;
      expect(pRes.status).toBe(403);
      expectNotificationResponse('updateOwnNotificationConsent', pRes, p.cid);
    }

    // Activate isolated TEST fixture -> deliveryActive=true with honest DEMO notice in both consent and portal summary
    await activateNotificationFixture(f);
    const activeGet = callConsent(f.pacienteA, 'get');
    const activeGetRes = await activeGet.req;
    expectNotificationResponse('getOwnNotificationConsent', activeGetRes, activeGet.cid);
    expect(activeGetRes.body.consent.deliveryActive).toBe(true);
    expect(activeGetRes.body.consent.granted).toBe(false);
    expect(activeGetRes.body.consent.deliveryNotice).toMatch(/Captura DEMO/i);
    expect(activeGetRes.body.consent.deliveryNotice).toMatch(/SMTP/i);

    const grantKey = 'optin-demo-grant-' + randomUUID();
    const grantCall = callConsent(
      f.pacienteA,
      'put',
      { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
      { idempotencyKey: grantKey },
    );
    const grantRes = await grantCall.req;
    expectNotificationResponse('updateOwnNotificationConsent', grantRes, grantCall.cid);
    expect(grantRes.body.consent.deliveryActive).toBe(true);
    expect(grantRes.body.consent.granted).toBe(true);
    expect(grantRes.body.consent.version).toBe(1);
    expect(grantRes.body.history).toHaveLength(1);

    // Replay returns Idempotency-Replayed: true
    const replayCall = callConsent(
      f.pacienteA,
      'put',
      { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
      { idempotencyKey: grantKey },
    );
    const replayRes = await replayCall.req;
    expectNotificationResponse('updateOwnNotificationConsent', replayRes, replayCall.cid);
    expect(replayRes.headers['idempotency-replayed']).toBe('true');

    // Stale expectedVersion -> 409 VERSION_CONFLICT
    const staleCall = callConsent(
      f.pacienteA,
      'put',
      { granted: false, expectedVersion: 0, consentVersion: 'optin-v1' },
      { idempotencyKey: 'optin-stale-' + randomUUID() },
    );
    const staleRes = await staleCall.req;
    expect(staleRes.status).toBe(409);
    expectNotificationResponse('updateOwnNotificationConsent', staleRes, staleCall.cid);
    expect(staleRes.body.code).toBe('VERSION_CONFLICT');

    // Summary reflects live DEMO capability without claiming receipt/SMTP
    const creds = f.pacienteA.syntheticHttpCredentials();
    const summaryRes = await request(f.app.app)
      .get('/api/v1/patient-portal/summary')
      .set('Cookie', creds.cookies)
      .set('Origin', schedulingOrigin)
      .expect(200);
    expect(summaryRes.body.notificationConsent.deliveryActive).toBe(true);
    expect(summaryRes.body.notificationConsent.deliveryNotice).toMatch(/Captura DEMO/i);
  });
});
