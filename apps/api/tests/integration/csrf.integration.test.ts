import cookieParser from 'cookie-parser';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createCsrfRouter } from '../../src/modules/auth/csrf.routes.js';
import {
  correlationMiddleware,
  isValidUuidV4,
} from '../../src/shared/observability/correlation.js';
import { createCsrfProtection } from '../../src/shared/security/csrf.js';

function createTestCsrfApp(cookieSecure = false) {
  const csrf = createCsrfProtection({
    csrfSecret: 'c'.repeat(64),
    cookieSecure,
    allowedOrigins: ['http://127.0.0.1:5173'],
  });

  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use(correlationMiddleware);
  app.use('/api/v1', createCsrfRouter(csrf));

  // Controlled mutation route protected by CSRF (no auth/session service logic)
  app.post('/api/v1/test/mutate', csrf.csrfProtectionMiddleware, (_req, res) => {
    res.status(200).json({ ok: true });
  });

  // Controlled session cookie rotation route to test renewal after session context change
  app.post('/api/v1/test/rotate-session', csrf.csrfProtectionMiddleware, (req, res) => {
    const nextSessionId = String((req.body as { sessionId?: string }).sessionId ?? '');
    res.cookie(csrf.cookieNames.sessionCookieName, nextSessionId, {
      httpOnly: true,
      sameSite: 'lax',
      secure: cookieSecure,
      path: '/',
    });
    res.status(200).json({ rotated: true });
  });

  app.use(csrf.csrfErrorHandler);
  return { app, csrf };
}

describe('CSRF protection bound to pre-auth/session context & Fetch Metadata (T011)', () => {
  it('issues CSRF token with Cache-Control: no-store and HttpOnly cookies, and sets __Host- prefix when secure', async () => {
    const { app } = createTestCsrfApp(false);
    const res = await request(app).get('/api/v1/auth/csrf-token');

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(isValidUuidV4(res.headers['x-correlation-id'])).toBe(true);
    expect(typeof res.body.csrfToken).toBe('string');

    const cookies = res.headers['set-cookie'] as unknown as string[];
    expect(cookies.some((c) => c.startsWith('hra_pre=') && c.includes('HttpOnly'))).toBe(true);
    expect(cookies.some((c) => c.startsWith('hra_csrf=') && c.includes('HttpOnly'))).toBe(true);

    // Production TLS mode uses __Host- prefix and Secure attribute
    const { app: secureApp } = createTestCsrfApp(true);
    const secureRes = await request(secureApp).get('/api/v1/auth/csrf-token');
    const secureCookies = secureRes.headers['set-cookie'] as unknown as string[];
    expect(
      secureCookies.some(
        (c) => c.startsWith('__Host-hra_pre=') && c.includes('HttpOnly') && c.includes('Secure'),
      ),
    ).toBe(true);
    expect(
      secureCookies.some(
        (c) => c.startsWith('__Host-hra_csrf=') && c.includes('HttpOnly') && c.includes('Secure'),
      ),
    ).toBe(true);
  });

  it('rejects missing, tampered, cross-context, cross-origin, and cross-site tokens', async () => {
    const { app } = createTestCsrfApp(false);
    const agentA = request.agent(app);
    const agentB = request.agent(app);

    const tokenResA = await agentA.get('/api/v1/auth/csrf-token');
    const tokenA = tokenResA.body.csrfToken as string;
    await agentB.get('/api/v1/auth/csrf-token');

    // Valid pre-auth mutation succeeds
    const validRes = await agentA
      .post('/api/v1/test/mutate')
      .set('Origin', 'http://127.0.0.1:5173')
      .set('Sec-Fetch-Site', 'same-origin')
      .set('X-CSRF-Token', tokenA)
      .send({ action: 'ping' });
    expect(validRes.status).toBe(200);

    // Missing token -> 403
    const missingRes = await agentA.post('/api/v1/test/mutate').send({});
    expect(missingRes.status).toBe(403);
    expect(missingRes.body.code).toBe('CSRF_FORBIDDEN');
    expect(isValidUuidV4(missingRes.body.correlationId)).toBe(true);

    // Tampered token -> 403
    const tamperedRes = await agentA
      .post('/api/v1/test/mutate')
      .set('X-CSRF-Token', `${tokenA}tampered`)
      .send({});
    expect(tamperedRes.status).toBe(403);

    // Token from context A used with context B cookies -> 403
    const crossContextRes = await agentB
      .post('/api/v1/test/mutate')
      .set('X-CSRF-Token', tokenA)
      .send({});
    expect(crossContextRes.status).toBe(403);

    // Disallowed Origin -> 403
    const badOriginRes = await agentA
      .post('/api/v1/test/mutate')
      .set('Origin', 'https://attacker.example')
      .set('X-CSRF-Token', tokenA)
      .send({});
    expect(badOriginRes.status).toBe(403);

    // Disallowed Referer without Origin -> 403
    const badRefererRes = await agentA
      .post('/api/v1/test/mutate')
      .set('Referer', 'https://attacker.example/phish')
      .set('X-CSRF-Token', tokenA)
      .send({});
    expect(badRefererRes.status).toBe(403);

    // Sec-Fetch-Site: cross-site -> 403
    const crossSiteRes = await agentA
      .post('/api/v1/test/mutate')
      .set('Sec-Fetch-Site', 'cross-site')
      .set('X-CSRF-Token', tokenA)
      .send({});
    expect(crossSiteRes.status).toBe(403);

    // No cookies at all -> 403
    const noContextRes = await request(app)
      .post('/api/v1/test/mutate')
      .set('X-CSRF-Token', tokenA)
      .send({});
    expect(noContextRes.status).toBe(403);
  });

  it('invalidates prior CSRF token after controlled session rotation and succeeds after renewal', async () => {
    const { app } = createTestCsrfApp(false);
    const agent = request.agent(app);

    // 1. Pre-auth token
    const preRes = await agent.get('/api/v1/auth/csrf-token');
    const preAuthToken = preRes.body.csrfToken as string;

    // 2. Rotate into controlled session #1 (simulates login)
    const rotate1 = await agent
      .post('/api/v1/test/rotate-session')
      .set('X-CSRF-Token', preAuthToken)
      .send({ sessionId: 'controlled-session-token-1' });
    expect(rotate1.status).toBe(200);

    // 3. Reusing pre-auth CSRF token after session rotation MUST fail with 403
    const staleAfterLogin = await agent
      .post('/api/v1/test/mutate')
      .set('X-CSRF-Token', preAuthToken)
      .send({});
    expect(staleAfterLogin.status).toBe(403);

    // 4. Renew CSRF token for session #1 -> succeeds
    const renewed1Res = await agent.get('/api/v1/auth/csrf-token');
    const session1Token = renewed1Res.body.csrfToken as string;
    const mutateSession1 = await agent
      .post('/api/v1/test/mutate')
      .set('X-CSRF-Token', session1Token)
      .send({});
    expect(mutateSession1.status).toBe(200);

    // 5. Rotate into controlled session #2 (simulates MFA promotion)
    const rotate2 = await agent
      .post('/api/v1/test/rotate-session')
      .set('X-CSRF-Token', session1Token)
      .send({ sessionId: 'controlled-session-token-2' });
    expect(rotate2.status).toBe(200);

    // 6. Prior session #1 CSRF token is now invalid -> 403 until renewed
    const staleAfterMfa = await agent
      .post('/api/v1/test/mutate')
      .set('X-CSRF-Token', session1Token)
      .send({});
    expect(staleAfterMfa.status).toBe(403);

    const renewed2Res = await agent.get('/api/v1/auth/csrf-token');
    const session2Token = renewed2Res.body.csrfToken as string;
    const mutateSession2 = await agent
      .post('/api/v1/test/mutate')
      .set('X-CSRF-Token', session2Token)
      .send({});
    expect(mutateSession2.status).toBe(200);
  });
});
