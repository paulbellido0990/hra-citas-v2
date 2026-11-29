import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type AppServices } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import {
  AccountStatus,
  AuditAction,
  AuditOutcome,
  AuthLevel,
  MfaStatus,
  RoleCode,
  TokenPurpose,
  type Prisma,
} from '../../src/generated/prisma/client.js';
import {
  requireMfa,
  requirePermission,
  requireSession,
  type AuthenticatedRequest,
} from '../../src/modules/access-control/authz.middleware.js';
import { createDatabaseContext, type DatabaseContext } from '../../src/shared/db/prisma.js';
import { HttpError } from '../../src/shared/http/errors.js';
import {
  computeIdempotencyRequestHash,
  idempotencyMiddleware,
  type IdempotentRequest,
} from '../../src/shared/http/idempotency.middleware.js';
import { isValidUuidV4, resolveCorrelationId } from '../../src/shared/observability/correlation.js';

dotenv.config({ path: path.resolve(import.meta.dirname, '../../../../.env') });

const API_DIR = path.resolve(import.meta.dirname, '../..');
const ISOLATED_DB_PREFIX = 'hra_test_assembly_';
const VALID_HEX_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const ALLOWED_WEB_ORIGIN = 'http://127.0.0.1:5173';

function buildDatabaseUrl(baseUrl: string, databaseName: string): string {
  const parsed = new URL(baseUrl);
  parsed.pathname = `/${databaseName}`;
  parsed.searchParams.delete('schema');
  return parsed.toString();
}

describe('Express API Assembly, Guards, Live-Session CSRF & PostgreSQL Idempotency (T014)', () => {
  const baseDatabaseUrl = process.env.DATABASE_URL;
  if (!baseDatabaseUrl) {
    throw new Error('DATABASE_URL es obligatorio para ejecutar las pruebas reales de PostgreSQL.');
  }

  const isolatedDbName = `${ISOLATED_DB_PREFIX}${Date.now()}_${randomBytes(3).toString('hex')}`;
  const adminUrl = buildDatabaseUrl(baseDatabaseUrl, 'postgres');
  const isolatedUrl = buildDatabaseUrl(baseDatabaseUrl, isolatedDbName);

  let db: DatabaseContext;
  let services: AppServices;
  let app: ReturnType<typeof createApp>['app'];
  let currentTimeMs = Date.parse('2026-11-28T20:00:00.000Z');
  let idempotentMutationCounter = 0;

  async function createSyntheticAccount(options: {
    prefix: string;
    roleCode: RoleCode;
    mfaStatus?: MfaStatus;
  }) {
    const email = `${options.prefix}.${randomBytes(4).toString('hex')}@synthetic.hra.local`;
    const account = await db.prisma.digitalAccount.create({
      data: {
        email,
        passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$syntheticSaltValue$syntheticHashValue',
        status: AccountStatus.ACTIVE,
        contactVerifiedAt: new Date(currentTimeMs),
        mfaStatus: options.mfaStatus ?? MfaStatus.NOT_REQUIRED,
      },
    });

    const role = await db.prisma.role.findUniqueOrThrow({ where: { code: options.roleCode } });
    await db.prisma.accountRole.create({
      data: { accountId: account.id, roleId: role.id },
    });

    return account;
  }

  beforeAll(async () => {
    const adminClient = new Client({ connectionString: adminUrl });
    await adminClient.connect();
    try {
      await adminClient.query(`CREATE DATABASE "${isolatedDbName}"`);
    } finally {
      await adminClient.end();
    }

    const prismaCli = path.resolve(API_DIR, '../../node_modules/prisma/build/index.js');
    execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
      cwd: API_DIR,
      env: { ...process.env, DATABASE_URL: isolatedUrl },
      stdio: 'pipe',
    });

    // Ejecuta semilla sintética para cargar catálogo RBAC canónico de roles y permisos HRA
    execFileSync(
      process.execPath,
      [
        path.resolve(API_DIR, '../../node_modules/tsx/dist/cli.mjs'),
        'prisma/seeds/synthetic.seed.ts',
      ],
      {
        cwd: API_DIR,
        env: { ...process.env, DATABASE_URL: isolatedUrl },
        stdio: 'pipe',
      },
    );

    db = createDatabaseContext(isolatedUrl);
    const env = parseEnv({
      NODE_ENV: 'test',
      DATABASE_URL: isolatedUrl,
      WEB_BASE_URL: ALLOWED_WEB_ORIGIN,
      TRUST_PROXY: 'false',
      COOKIE_SECURE: 'false',
      CSRF_SECRET: 'z'.repeat(64),
      MFA_ENCRYPTION_KEY: VALID_HEX_KEY,
    });

    const created = createApp({
      env,
      db,
      clock: () => new Date(currentTimeMs),
      mountApiRoutes: (apiRouter, appServices) => {
        const { authzDeps, auditRepository } = appServices;

        apiRouter.get('/test/ip', (req, res) => {
          res.status(200).json({ ip: req.ip });
        });

        apiRouter.get('/test/boom', () => {
          throw new Error('secret=super-secret-value unexpected crash');
        });

        apiRouter.get('/test/http-error', () => {
          throw new HttpError(429, 'ABUSE_LIMIT_EXCEEDED', 'Demasiados intentos.', 900);
        });

        apiRouter.get('/test/session-only', requireSession(authzDeps), (req, res) => {
          const authReq = req as AuthenticatedRequest;
          res.status(200).json({
            accountId: authReq.authSession?.accountId,
            authLevel: authReq.authSession?.authLevel,
          });
        });

        apiRouter.get(
          '/test/mfa-pending-allowed',
          requireSession(authzDeps, { allowMfaPending: true }),
          (req, res) => {
            const authReq = req as AuthenticatedRequest;
            res.status(200).json({ authLevel: authReq.authSession?.authLevel });
          },
        );

        apiRouter.get(
          '/test/mfa-required',
          requireSession(authzDeps),
          requireMfa(authzDeps),
          (req, res) => {
            const authReq = req as AuthenticatedRequest;
            res.status(200).json({ verifiedAccountId: authReq.authSession?.accountId });
          },
        );

        apiRouter.get(
          '/test/patient-own',
          requireSession(authzDeps),
          requirePermission(authzDeps, 'digital_account', 'read_own'),
          (_req, res) => {
            res.status(200).json({ ok: true });
          },
        );

        apiRouter.get(
          '/test/admin-roles',
          requireSession(authzDeps),
          requireMfa(authzDeps),
          requirePermission(authzDeps, 'role_assignment', 'manage'),
          (_req, res) => {
            res.status(200).json({ ok: true });
          },
        );

        apiRouter.get(
          '/test/outside-hra',
          requireSession(authzDeps),
          requirePermission(authzDeps, 'referring_hospital', 'manage'),
          (_req, res) => {
            res.status(200).json({ ok: true });
          },
        );

        // Sin middleware CSRF individual: protegida automáticamente por el montaje central en /api/v1.
        apiRouter.post('/test/auto-csrf-mutation', (_req, res) => {
          res.status(200).json({ ok: true });
        });

        apiRouter.post('/test/csrf-protected', requireSession(authzDeps), (_req, res) => {
          res.status(200).json({ mutated: true });
        });

        apiRouter.post(
          '/test/idempotent-action',
          requireSession(authzDeps),
          idempotencyMiddleware({
            prisma: appServices.db.prisma,
            operation: 'test_admin_mutation',
            ttlMs: 60_000,
            clock: () => new Date(currentTimeMs),
          }),
          async (req, res) => {
            const idemReq = req as IdempotentRequest;
            const body = req.body as {
              action?: string;
              shouldFail?: boolean;
              returnNonSuccess?: boolean;
              leakSecret?: boolean;
              value?: number;
              mutationTag?: string;
            };

            const outcome = await idemReq.idempotency!.executeAtomic<Prisma.InputJsonObject>(
              async (tx): Promise<{ status: number; body: Prisma.InputJsonObject }> => {
                idempotentMutationCounter += 1;
                const correlationId = resolveCorrelationId();

                // Persistencia real en PostgreSQL dentro de la misma transacción que auditoría e idempotencia.
                await tx.syntheticOutbox.create({
                  data: {
                    recipientEmail: 'idem.mutation@synthetic.hra.local',
                    purpose: TokenPurpose.CONTACT_VERIFICATION,
                    subject: body.mutationTag ?? 'idem-mutation',
                    payload: { value: body.value ?? 1 },
                    correlationId,
                  },
                });

                await auditRepository.recordSuccessInTransaction(tx, {
                  action: AuditAction.ACCOUNT_STATUS_UPDATED,
                  targetResource: 'digital_account',
                  targetId: idemReq.authSession!.accountId,
                  actorAccountId: idemReq.authSession!.accountId,
                  reasonCode: 'TEST_IDEMPOTENT_MUTATION',
                  correlationId,
                  metadata: { scope: 'rbac' },
                });

                if (body.shouldFail) {
                  throw new HttpError(400, 'SIMULATED_DOMAIN_FAILURE', 'Fallo controlado.');
                }

                if (body.returnNonSuccess) {
                  return {
                    status: 422,
                    body: {
                      code: 'BUSINESS_RULE_REJECTED',
                      message: 'Rechazo controlado sin excepción.',
                      correlationId,
                    },
                  };
                }

                if (body.leakSecret) {
                  return {
                    status: 201,
                    body: { message: 'bad', secretBase32: 'JBSWY3DPEHPK3PXP' },
                  };
                }

                return {
                  status: 201,
                  body: {
                    message: 'Mutación aplicada',
                    executionNumber: idempotentMutationCounter,
                    value: body.value ?? 1,
                  },
                };
              },
            );

            res.status(outcome.status).json(outcome.body);
          },
        );
      },
    });

    app = created.app;
    services = created.services;
  }, 60_000);

  afterAll(async () => {
    if (db) {
      await db.disconnect();
    }
    if (!isolatedDbName.startsWith(ISOLATED_DB_PREFIX)) {
      return;
    }
    const adminClient = new Client({ connectionString: adminUrl });
    await adminClient.connect();
    try {
      await adminClient.query(
        'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
        [isolatedDbName],
      );
      await adminClient.query(`DROP DATABASE IF EXISTS "${isolatedDbName}"`);
    } finally {
      await adminClient.end();
    }
  }, 30_000);

  it('enforces Helmet headers, trust proxy=false, restricted CORS, correlation IDs, and OpenAPI ErrorResponse', async () => {
    expect(app.get('trust proxy')).toBe(false);

    const health = await request(app).get('/health');
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ status: 'ok', service: 'hra-citas-v2-api' });
    expect(health.headers['x-powered-by']).toBeUndefined();
    expect(health.headers['x-frame-options']).toBe('DENY');
    expect(health.headers['x-content-type-options']).toBe('nosniff');
    expect(isValidUuidV4(health.headers['x-correlation-id'])).toBe(true);

    // Spoofed X-Forwarded-For MUST be ignored because trust proxy is disabled by default
    const ipRes = await request(app).get('/api/v1/test/ip').set('X-Forwarded-For', '203.0.113.99');
    expect(ipRes.status).toBe(200);
    expect(ipRes.body.ip).not.toBe('203.0.113.99');

    // CORS allows ONLY WEB_BASE_URL with credentials and rejects unauthorized origins
    const allowedCors = await request(app).get('/health').set('Origin', ALLOWED_WEB_ORIGIN);
    expect(allowedCors.headers['access-control-allow-origin']).toBe(ALLOWED_WEB_ORIGIN);
    expect(allowedCors.headers['access-control-allow-credentials']).toBe('true');

    const deniedCors = await request(app).get('/health').set('Origin', 'https://attacker.example');
    expect(deniedCors.headers['access-control-allow-origin']).toBeUndefined();

    // Malformed JSON -> 400 OpenAPI ErrorResponse
    const badJson = await request(app)
      .post('/api/v1/test/csrf-protected')
      .set('Content-Type', 'application/json')
      .send('{invalid-json');
    expect(badJson.status).toBe(400);
    expect(badJson.body.code).toBe('INVALID_JSON');
    expect(isValidUuidV4(badJson.body.correlationId)).toBe(true);

    // 404 Not Found -> OpenAPI ErrorResponse
    const notFound = await request(app).get('/api/v1/does-not-exist');
    expect(notFound.status).toBe(404);
    expect(notFound.body.code).toBe('NOT_FOUND');
    expect(isValidUuidV4(notFound.body.correlationId)).toBe(true);

    // HttpError 429 includes Retry-After header
    const rateErr = await request(app).get('/api/v1/test/http-error');
    expect(rateErr.status).toBe(429);
    expect(rateErr.headers['retry-after']).toBe('900');
    expect(rateErr.body.code).toBe('ABUSE_LIMIT_EXCEEDED');

    // Unhandled 500 never leaks internal error text or secrets
    const boom = await request(app).get('/api/v1/test/boom');
    expect(boom.status).toBe(500);
    expect(boom.body.code).toBe('INTERNAL_SERVER_ERROR');
    expect(JSON.stringify(boom.body)).not.toContain('super-secret-value');
  });

  it('binds CSRF strictly to live PostgreSQL sessions and protects mutating /api/v1 routes centrally without per-route middleware', async () => {
    // Route /test/auto-csrf-mutation has NO individual CSRF middleware -> MUST be rejected centrally
    const autoCsrfBlocked = await request(app)
      .post('/api/v1/test/auto-csrf-mutation')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .send({ ping: true });
    expect(autoCsrfBlocked.status).toBe(403);
    expect(autoCsrfBlocked.body.code).toBe('CSRF_FORBIDDEN');

    // Obtaining pre-auth CSRF token allows calling /test/auto-csrf-mutation
    const preAgent = request.agent(app);
    const preCsrfRes = await preAgent.get('/api/v1/auth/csrf-token');
    expect(preCsrfRes.status).toBe(200);
    const preToken = preCsrfRes.body.csrfToken as string;

    const autoCsrfAllowed = await preAgent
      .post('/api/v1/test/auto-csrf-mutation')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Sec-Fetch-Site', 'same-origin')
      .set('X-CSRF-Token', preToken)
      .send({ ping: true });
    expect(autoCsrfAllowed.status).toBe(200);
    expect(autoCsrfAllowed.body).toEqual({ ok: true });

    const patient = await createSyntheticAccount({
      prefix: 'csrf-live',
      roleCode: RoleCode.PACIENTE,
    });
    const session1 = await services.sessionService.createSession({
      accountId: patient.id,
      authLevel: AuthLevel.STANDARD,
      ipAddress: '127.0.0.1',
    });

    const agent = request.agent(app);

    // Obtain CSRF token bound to active session1
    const csrf1Res = await agent
      .get('/api/v1/auth/csrf-token')
      .set('Cookie', [`hra_sid=${session1.rawToken}`]);
    expect(csrf1Res.status).toBe(200);
    expect(csrf1Res.headers['cache-control']).toBe('no-store');
    const csrfToken1 = csrf1Res.body.csrfToken as string;
    const setCookies1 = csrf1Res.headers['set-cookie'] as unknown as string[];
    const csrfCookie1 = setCookies1.find((c) => c.startsWith('hra_csrf='))!.split(';')[0]!;

    // Valid mutation with active session1 + matching CSRF token -> 200
    const okRes = await request(app)
      .post('/api/v1/test/csrf-protected')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Sec-Fetch-Site', 'same-origin')
      .set('Cookie', [`hra_sid=${session1.rawToken}`, csrfCookie1])
      .set('X-CSRF-Token', csrfToken1)
      .send({});
    expect(okRes.status).toBe(200);

    // Rotate session in PostgreSQL -> old CSRF token MUST fail with 403 even with new session cookie
    const rotated = await services.sessionService.rotateSession({
      currentRawToken: session1.rawToken,
      nextAuthLevel: AuthLevel.STANDARD,
      reason: 'MFA_UPGRADE_ROTATION',
      correlationId: randomUUID(),
    });

    const staleAfterRotation = await request(app)
      .post('/api/v1/test/csrf-protected')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', [`hra_sid=${rotated.rawToken}`, csrfCookie1])
      .set('X-CSRF-Token', csrfToken1)
      .send({});
    expect(staleAfterRotation.status).toBe(403);
    expect(staleAfterRotation.body.code).toBe('CSRF_FORBIDDEN');

    // Renew CSRF token for rotated session -> succeeds
    const csrf2Res = await request(app)
      .get('/api/v1/auth/csrf-token')
      .set('Cookie', [`hra_sid=${rotated.rawToken}`]);
    const csrfToken2 = csrf2Res.body.csrfToken as string;
    const csrfCookie2 = (csrf2Res.headers['set-cookie'] as unknown as string[])
      .find((c) => c.startsWith('hra_csrf='))!
      .split(';')[0]!;

    const okAfterRenew = await request(app)
      .post('/api/v1/test/csrf-protected')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', [`hra_sid=${rotated.rawToken}`, csrfCookie2])
      .set('X-CSRF-Token', csrfToken2)
      .send({});
    expect(okAfterRenew.status).toBe(200);

    // Revoke rotated session in PostgreSQL -> dead session cookie MUST NOT satisfy CSRF context
    await services.sessionService.revokeSessionByToken({
      rawToken: rotated.rawToken,
      reason: 'USER_LOGOUT',
      correlationId: randomUUID(),
    });

    const afterRevoke = await request(app)
      .post('/api/v1/test/csrf-protected')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', [`hra_sid=${rotated.rawToken}`, csrfCookie2])
      .set('X-CSRF-Token', csrfToken2)
      .send({});
    expect(afterRevoke.status).toBe(403);
    expect(afterRevoke.body.code).toBe('CSRF_FORBIDDEN');
  });

  it('enforces requireSession, MFA_PENDING restrictions, requireMfa, and live default-deny requirePermission with audit', async () => {
    const patient = await createSyntheticAccount({
      prefix: 'rbac-patient',
      roleCode: RoleCode.PACIENTE,
    });
    const admin = await createSyntheticAccount({
      prefix: 'rbac-admin',
      roleCode: RoleCode.ADMIN_SEGURIDAD,
      mfaStatus: MfaStatus.ENABLED,
    });

    // Unauthenticated -> 401 + AUTHORIZATION_DENIED audit
    const unauthCorr = randomUUID();
    const unauthRes = await request(app)
      .get('/api/v1/test/session-only')
      .set('X-Correlation-Id', unauthCorr);
    expect(unauthRes.status).toBe(401);
    const unauthAudits = await db.prisma.securityAuditLog.findMany({
      where: { correlationId: unauthCorr, action: AuditAction.AUTHORIZATION_DENIED },
    });
    expect(unauthAudits).toHaveLength(1);
    expect(unauthAudits[0]?.outcome).toBe(AuditOutcome.DENIED);

    // MFA_PENDING pre-session: blocked on regular protected routes, allowed only when allowMfaPending=true
    const mfaPending = await services.sessionService.createSession({
      accountId: admin.id,
      authLevel: AuthLevel.MFA_PENDING,
    });
    const blockedPending = await request(app)
      .get('/api/v1/test/session-only')
      .set('Cookie', [`hra_sid=${mfaPending.rawToken}`]);
    expect(blockedPending.status).toBe(401);
    expect(blockedPending.body.code).toBe('MFA_REQUIRED');

    const allowedPending = await request(app)
      .get('/api/v1/test/mfa-pending-allowed')
      .set('Cookie', [`hra_sid=${mfaPending.rawToken}`]);
    expect(allowedPending.status).toBe(200);
    expect(allowedPending.body.authLevel).toBe(AuthLevel.MFA_PENDING);

    // STANDARD patient: allowed own permission, denied admin/MFA/outside-HRA permissions
    const patientSession = await services.sessionService.createSession({
      accountId: patient.id,
      authLevel: AuthLevel.STANDARD,
    });

    const ownOk = await request(app)
      .get('/api/v1/test/patient-own')
      .set('Cookie', [`hra_sid=${patientSession.rawToken}`]);
    expect(ownOk.status).toBe(200);

    const patientMfaDenied = await request(app)
      .get('/api/v1/test/mfa-required')
      .set('Cookie', [`hra_sid=${patientSession.rawToken}`]);
    expect(patientMfaDenied.status).toBe(401);
    expect(patientMfaDenied.body.code).toBe('MFA_REQUIRED');

    const outsideHraCorr = randomUUID();
    const outsideHra = await request(app)
      .get('/api/v1/test/outside-hra')
      .set('X-Correlation-Id', outsideHraCorr)
      .set('Cookie', [`hra_sid=${patientSession.rawToken}`]);
    expect(outsideHra.status).toBe(403);
    expect(outsideHra.body.code).toBe('FORBIDDEN');
    const outsideAudits = await db.prisma.securityAuditLog.findMany({
      where: { correlationId: outsideHraCorr, action: AuditAction.AUTHORIZATION_DENIED },
    });
    expect(outsideAudits).toHaveLength(1);

    // ADMIN_SEGURIDAD with MFA_VERIFIED -> allowed, then immediately denied if role is revoked in DB
    const adminSession = await services.sessionService.createSession({
      accountId: admin.id,
      authLevel: AuthLevel.MFA_VERIFIED,
    });
    const adminOk = await request(app)
      .get('/api/v1/test/admin-roles')
      .set('Cookie', [`hra_sid=${adminSession.rawToken}`]);
    expect(adminOk.status).toBe(200);

    await db.prisma.accountRole.deleteMany({ where: { accountId: admin.id } });
    const adminAfterRoleRevoke = await request(app)
      .get('/api/v1/test/admin-roles')
      .set('Cookie', [`hra_sid=${adminSession.rawToken}`]);
    expect(adminAfterRoleRevoke.status).toBe(403);
    expect(adminAfterRoleRevoke.body.code).toBe('FORBIDDEN');
  });

  it('enforces atomic, concurrent, actor-scoped PostgreSQL idempotency with 409 conflict, expiration, rollback, and secret guard', async () => {
    const actorA = await createSyntheticAccount({
      prefix: 'idem-a',
      roleCode: RoleCode.ADMIN_SEGURIDAD,
      mfaStatus: MfaStatus.ENABLED,
    });
    const actorB = await createSyntheticAccount({
      prefix: 'idem-b',
      roleCode: RoleCode.ADMIN_SEGURIDAD,
      mfaStatus: MfaStatus.ENABLED,
    });

    const sessionA = await services.sessionService.createSession({
      accountId: actorA.id,
      authLevel: AuthLevel.MFA_VERIFIED,
    });
    const sessionB = await services.sessionService.createSession({
      accountId: actorB.id,
      authLevel: AuthLevel.MFA_VERIFIED,
    });

    const getCsrfForSession = async (rawToken: string) => {
      const res = await request(app)
        .get('/api/v1/auth/csrf-token')
        .set('Cookie', [`hra_sid=${rawToken}`]);
      const csrfCookie = (res.headers['set-cookie'] as unknown as string[])
        .find((c) => c.startsWith('hra_csrf='))!
        .split(';')[0]!;
      return { token: res.body.csrfToken as string, cookie: csrfCookie };
    };

    const csrfA = await getCsrfForSession(sessionA.rawToken);
    const csrfB = await getCsrfForSession(sessionB.rawToken);

    // Invalid short key -> 400
    const badKeyRes = await request(app)
      .post('/api/v1/test/idempotent-action')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', [`hra_sid=${sessionA.rawToken}`, csrfA.cookie])
      .set('X-CSRF-Token', csrfA.token)
      .set('Idempotency-Key', 'too-short')
      .send({ action: 'update', value: 1 });
    expect(badKeyRes.status).toBe(400);
    expect(badKeyRes.body.code).toBe('INVALID_IDEMPOTENCY_KEY');

    // Concurrent identical burst (5 parallel requests) -> persisted DB mutation & audit run EXACTLY ONCE
    const startCount = idempotentMutationCounter;
    const burstTag = `burst-db-${randomBytes(6).toString('hex')}`;
    const burstKey = `idem-concurrent-${randomBytes(8).toString('hex')}`;
    const burstResponses = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        request(app)
          .post('/api/v1/test/idempotent-action')
          .set('Origin', ALLOWED_WEB_ORIGIN)
          .set('Cookie', [`hra_sid=${sessionA.rawToken}`, csrfA.cookie])
          .set('X-CSRF-Token', csrfA.token)
          .set('Idempotency-Key', burstKey)
          // Key ordering swapped across requests to verify canonical JSON hashing
          .send(
            idx % 2 === 0
              ? { action: 'update', value: 42, mutationTag: burstTag }
              : { mutationTag: burstTag, value: 42, action: 'update' },
          ),
      ),
    );

    expect(idempotentMutationCounter).toBe(startCount + 1);
    const persistedBurstRows = await db.prisma.syntheticOutbox.findMany({
      where: { subject: burstTag },
    });
    expect(persistedBurstRows).toHaveLength(1);
    const persistedBurstAudit = await db.prisma.securityAuditLog.findMany({
      where: {
        correlationId: persistedBurstRows[0]!.correlationId,
        outcome: AuditOutcome.SUCCESS,
      },
    });
    expect(persistedBurstAudit).toHaveLength(1);

    for (const res of burstResponses) {
      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        message: 'Mutación aplicada',
        executionNumber: startCount + 1,
        value: 42,
      });
    }
    const replayedHeaders = burstResponses.filter(
      (r) => r.headers['idempotency-replayed'] === 'true',
    );
    expect(replayedHeaders).toHaveLength(4);

    // Reusing same key with different payload -> 409 IDEMPOTENCY_CONFLICT
    const conflictRes = await request(app)
      .post('/api/v1/test/idempotent-action')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', [`hra_sid=${sessionA.rawToken}`, csrfA.cookie])
      .set('X-CSRF-Token', csrfA.token)
      .set('Idempotency-Key', burstKey)
      .send({ action: 'update', value: 999, mutationTag: burstTag });
    expect(conflictRes.status).toBe(409);
    expect(conflictRes.body.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(idempotentMutationCounter).toBe(startCount + 1);

    // Same Idempotency-Key for a DIFFERENT actor is isolated and executes normally
    const actorBRes = await request(app)
      .post('/api/v1/test/idempotent-action')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', [`hra_sid=${sessionB.rawToken}`, csrfB.cookie])
      .set('X-CSRF-Token', csrfB.token)
      .set('Idempotency-Key', burstKey)
      .send({ action: 'update', value: 42, mutationTag: burstTag });
    expect(actorBRes.status).toBe(201);
    expect(actorBRes.headers['idempotency-replayed']).toBeUndefined();
    expect(idempotentMutationCounter).toBe(startCount + 2);

    // Non-2xx return WITHOUT throwing MUST roll back DB mutation, SUCCESS audit, AND idempotency record
    const nonSuccessKey = `idem-non-2xx-${randomBytes(8).toString('hex')}`;
    const nonSuccessTag = `rollback-non2xx-${randomBytes(6).toString('hex')}`;
    const nonSuccessCorr = randomUUID();
    const nonSuccessRes = await request(app)
      .post('/api/v1/test/idempotent-action')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('X-Correlation-Id', nonSuccessCorr)
      .set('Cookie', [`hra_sid=${sessionA.rawToken}`, csrfA.cookie])
      .set('X-CSRF-Token', csrfA.token)
      .set('Idempotency-Key', nonSuccessKey)
      .send({ returnNonSuccess: true, value: 11, mutationTag: nonSuccessTag });

    expect(nonSuccessRes.status).toBe(422);
    expect(nonSuccessRes.body.code).toBe('BUSINESS_RULE_REJECTED');
    expect(await db.prisma.syntheticOutbox.count({ where: { subject: nonSuccessTag } })).toBe(0);
    expect(
      await db.prisma.securityAuditLog.count({
        where: { correlationId: nonSuccessCorr, outcome: AuditOutcome.SUCCESS },
      }),
    ).toBe(0);
    expect(
      await db.prisma.idempotencyRecord.findUnique({
        where: {
          actorAccountId_operation_idempotencyKey: {
            actorAccountId: actorA.id,
            operation: 'test_admin_mutation',
            idempotencyKey: nonSuccessKey,
          },
        },
      }),
    ).toBeNull();

    // Also rolls back DB mutation & SUCCESS audit on non-2xx return when NO Idempotency-Key is present
    const noKeyNonSuccessTag = `rollback-nokey-${randomBytes(6).toString('hex')}`;
    const noKeyCorr = randomUUID();
    const noKeyNonSuccessRes = await request(app)
      .post('/api/v1/test/idempotent-action')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('X-Correlation-Id', noKeyCorr)
      .set('Cookie', [`hra_sid=${sessionA.rawToken}`, csrfA.cookie])
      .set('X-CSRF-Token', csrfA.token)
      .send({ returnNonSuccess: true, value: 12, mutationTag: noKeyNonSuccessTag });
    expect(noKeyNonSuccessRes.status).toBe(422);
    expect(await db.prisma.syntheticOutbox.count({ where: { subject: noKeyNonSuccessTag } })).toBe(
      0,
    );
    expect(
      await db.prisma.securityAuditLog.count({
        where: { correlationId: noKeyCorr, outcome: AuditOutcome.SUCCESS },
      }),
    ).toBe(0);

    // Special own properties (__proto__, constructor, toString) produce distinct hashes without mutating prototypes
    const protoV1 = JSON.parse('{"__proto__":{"role":"admin"},"value":10}') as Record<
      string,
      unknown
    >;
    const protoV1Reordered = JSON.parse('{"value":10,"__proto__":{"role":"admin"}}') as Record<
      string,
      unknown
    >;
    const protoV2 = JSON.parse('{"__proto__":{"role":"user"},"value":10}') as Record<
      string,
      unknown
    >;
    const noProto = JSON.parse('{"value":10}') as Record<string, unknown>;

    const hashProtoV1 = computeIdempotencyRequestHash({
      operation: 'test_admin_mutation',
      body: protoV1,
    });
    const hashProtoV1Reordered = computeIdempotencyRequestHash({
      operation: 'test_admin_mutation',
      body: protoV1Reordered,
    });
    const hashProtoV2 = computeIdempotencyRequestHash({
      operation: 'test_admin_mutation',
      body: protoV2,
    });
    const hashNoProto = computeIdempotencyRequestHash({
      operation: 'test_admin_mutation',
      body: noProto,
    });

    expect(hashProtoV1).toBe(hashProtoV1Reordered);
    expect(hashProtoV1).not.toBe(hashProtoV2);
    expect(hashProtoV1).not.toBe(hashNoProto);
    expect(hashProtoV2).not.toBe(hashNoProto);
    expect(({} as Record<string, unknown>).role).toBeUndefined();

    // End-to-end PostgreSQL idempotency conflict check for distinct __proto__ payloads
    const protoKey = `idem-proto-key-${randomBytes(8).toString('hex')}`;
    const protoFirst = await request(app)
      .post('/api/v1/test/idempotent-action')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Content-Type', 'application/json')
      .set('Cookie', [`hra_sid=${sessionA.rawToken}`, csrfA.cookie])
      .set('X-CSRF-Token', csrfA.token)
      .set('Idempotency-Key', protoKey)
      .send('{"__proto__":{"tag":"v1"},"value":10}');
    expect(protoFirst.status).toBe(201);

    const protoReplay = await request(app)
      .post('/api/v1/test/idempotent-action')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Content-Type', 'application/json')
      .set('Cookie', [`hra_sid=${sessionA.rawToken}`, csrfA.cookie])
      .set('X-CSRF-Token', csrfA.token)
      .set('Idempotency-Key', protoKey)
      .send('{"value":10,"__proto__":{"tag":"v1"}}');
    expect(protoReplay.status).toBe(201);
    expect(protoReplay.headers['idempotency-replayed']).toBe('true');

    const protoConflict = await request(app)
      .post('/api/v1/test/idempotent-action')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Content-Type', 'application/json')
      .set('Cookie', [`hra_sid=${sessionA.rawToken}`, csrfA.cookie])
      .set('X-CSRF-Token', csrfA.token)
      .set('Idempotency-Key', protoKey)
      .send('{"__proto__":{"tag":"v2"},"value":10}');
    expect(protoConflict.status).toBe(409);
    expect(protoConflict.body.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(({} as Record<string, unknown>).tag).toBeUndefined();

    // Rollback on thrown exception persists NO IdempotencyRecord -> retry succeeds cleanly
    const retryKey = `idem-rollback-${randomBytes(8).toString('hex')}`;
    const failedRes = await request(app)
      .post('/api/v1/test/idempotent-action')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', [`hra_sid=${sessionA.rawToken}`, csrfA.cookie])
      .set('X-CSRF-Token', csrfA.token)
      .set('Idempotency-Key', retryKey)
      .send({ shouldFail: true, value: 7 });
    expect(failedRes.status).toBe(400);

    const retryOk = await request(app)
      .post('/api/v1/test/idempotent-action')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', [`hra_sid=${sessionA.rawToken}`, csrfA.cookie])
      .set('X-CSRF-Token', csrfA.token)
      .set('Idempotency-Key', retryKey)
      .send({ shouldFail: false, value: 7 });
    expect(retryOk.status).toBe(201);

    // Secret guard refuses persisting responses containing secret fields and rolls back transaction
    const secretKey = `idem-secret-${randomBytes(8).toString('hex')}`;
    const secretTag = `secret-rollback-${randomBytes(6).toString('hex')}`;
    const secretGuardRes = await request(app)
      .post('/api/v1/test/idempotent-action')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', [`hra_sid=${sessionA.rawToken}`, csrfA.cookie])
      .set('X-CSRF-Token', csrfA.token)
      .set('Idempotency-Key', secretKey)
      .send({ leakSecret: true, mutationTag: secretTag });
    expect(secretGuardRes.status).toBe(500);
    expect(secretGuardRes.body.code).toBe('IDEMPOTENCY_SECRET_GUARD');
    expect(await db.prisma.syntheticOutbox.count({ where: { subject: secretTag } })).toBe(0);
    const leakedRow = await db.prisma.idempotencyRecord.findUnique({
      where: {
        actorAccountId_operation_idempotencyKey: {
          actorAccountId: actorA.id,
          operation: 'test_admin_mutation',
          idempotencyKey: secretKey,
        },
      },
    });
    expect(leakedRow).toBeNull();

    // Expired IdempotencyRecord allows clean fresh execution after TTL elapses
    currentTimeMs += 65_000;
    const afterExpiry = await request(app)
      .post('/api/v1/test/idempotent-action')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', [`hra_sid=${sessionA.rawToken}`, csrfA.cookie])
      .set('X-CSRF-Token', csrfA.token)
      .set('Idempotency-Key', burstKey)
      .send({ action: 'update', value: 42, mutationTag: burstTag });
    expect(afterExpiry.status).toBe(201);
    expect(afterExpiry.headers['idempotency-replayed']).toBeUndefined();
  });
});
