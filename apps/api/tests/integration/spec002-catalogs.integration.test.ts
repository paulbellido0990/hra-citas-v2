import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedSyntheticData } from '../../prisma/seeds/synthetic.seed.js';
import { createApp, type AppServices } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import {
  AuditAction,
  AuditOutcome,
  AuthLevel,
  MfaStatus,
  RoleCode,
} from '../../src/generated/prisma/client.js';
import { createDatabaseContext, type DatabaseContext } from '../../src/shared/db/prisma.js';
import { hashPassword } from '../../src/shared/security/password.js';

dotenv.config({ path: path.resolve(import.meta.dirname, '../../../../.env') });

const API_DIR = path.resolve(import.meta.dirname, '../..');
const ISOLATED_DB_PREFIX = 'hra_test_spec002_';
const VALID_HEX_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const ALLOWED_WEB_ORIGIN = 'http://127.0.0.1:5173';

function buildDatabaseUrl(baseUrl: string, databaseName: string): string {
  const parsed = new URL(baseUrl);
  parsed.pathname = `/${databaseName}`;
  parsed.searchParams.delete('schema');
  return parsed.toString();
}

describe('SPEC-002 HRA Establishment and Catalogs on PostgreSQL', () => {
  const baseDatabaseUrl = process.env.DATABASE_URL;
  if (!baseDatabaseUrl) {
    throw new Error('DATABASE_URL es obligatorio para ejecutar las pruebas reales de PostgreSQL.');
  }

  const isolatedDbName = `${ISOLATED_DB_PREFIX}${Date.now()}_${randomBytes(3).toString('hex')}`;
  const adminUrl = buildDatabaseUrl(baseDatabaseUrl, 'postgres');
  const isolatedUrl = buildDatabaseUrl(baseDatabaseUrl, isolatedDbName);

  let db: DatabaseContext;
  let app: ReturnType<typeof createApp>['app'];
  let services: AppServices;
  let drainBackgroundWork: () => Promise<void>;
  const currentTimeMs = Date.parse('2026-11-29T14:00:00.000Z');

  async function createActorSession(options: {
    prefix: string;
    roleCode: RoleCode;
    authLevel: AuthLevel;
    mfaStatus?: MfaStatus;
  }) {
    const email = `${options.prefix}.${randomBytes(4).toString('hex')}@synthetic.hra.local`;
    const account = await db.prisma.digitalAccount.create({
      data: {
        email,
        passwordHash: await hashPassword('Clave-Sintetica-Spec002-26'),
        status: 'ACTIVE',
        contactVerifiedAt: new Date(currentTimeMs),
        mfaStatus:
          options.mfaStatus ??
          (options.roleCode === RoleCode.PACIENTE ? MfaStatus.NOT_REQUIRED : MfaStatus.ENABLED),
      },
    });
    const role = await db.prisma.role.findUniqueOrThrow({ where: { code: options.roleCode } });
    await db.prisma.accountRole.create({ data: { accountId: account.id, roleId: role.id } });
    const session = await services.sessionService.createSession({
      accountId: account.id,
      authLevel: options.authLevel,
      ipAddress: '127.0.0.1',
    });

    const csrfRes = await request(app)
      .get('/api/v1/auth/csrf-token')
      .set('Cookie', [`hra_sid=${session.rawToken}`]);
    const setCookies = csrfRes.headers['set-cookie'] as unknown as string[];
    const csrfCookie = setCookies.find((c) => c.startsWith('hra_csrf='))!.split(';')[0]!;

    return {
      account,
      session,
      cookieHeader: [`hra_sid=${session.rawToken}`, csrfCookie],
      csrfToken: csrfRes.body.csrfToken as string,
    };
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

    db = createDatabaseContext(isolatedUrl);
    await seedSyntheticData(db.prisma);

    const env = parseEnv({
      NODE_ENV: 'test',
      DATABASE_URL: isolatedUrl,
      WEB_BASE_URL: ALLOWED_WEB_ORIGIN,
      TRUST_PROXY: 'false',
      COOKIE_SECURE: 'false',
      CSRF_SECRET: 'k'.repeat(64),
      MFA_ENCRYPTION_KEY: VALID_HEX_KEY,
    });

    const created = createApp({ env, db, clock: () => new Date(currentTimeMs) });
    app = created.app;
    services = created.services;
    drainBackgroundWork = created.drainBackgroundWork;
  }, 60_000);

  afterAll(async () => {
    if (drainBackgroundWork) {
      await drainBackgroundWork();
    }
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

  it('US1: reads singleton HRA establishment, updates with MFA + idempotency replay/conflict + audit, and blocks multi-site/delete', async () => {
    const patient = await createActorSession({
      prefix: 'us1-pat',
      roleCode: RoleCode.PACIENTE,
      authLevel: AuthLevel.STANDARD,
    });
    const adminPending = await createActorSession({
      prefix: 'us1-adm-pend',
      roleCode: RoleCode.ADMIN_SEGURIDAD,
      authLevel: AuthLevel.MFA_PENDING,
    });
    const adminVerified = await createActorSession({
      prefix: 'us1-adm-mfa',
      roleCode: RoleCode.ADMIN_SEGURIDAD,
      authLevel: AuthLevel.MFA_VERIFIED,
    });

    // Authenticated standard user reads establishment (read-only)
    const readRes = await request(app)
      .get('/api/v1/establishment')
      .set('Cookie', patient.cookieHeader);
    expect(readRes.status).toBe(200);
    expect(readRes.headers['cache-control']).toBe('no-store');
    expect(readRes.body.institutionalCode).toBe('HRA-SYN-EST-01');
    expect(readRes.body.isSynthetic).toBe(true);

    // Patient and MFA_PENDING admin cannot update establishment
    const payload = {
      name: 'Hospital Regional de Ayacucho (Sintético Actualizado)',
      address: 'Av. Independencia Sintética 200, Ayacucho',
      contactChannel: 'mesa.ayuda@synthetic.hra.local',
      generalHours: 'Lunes a Viernes 07:30 - 18:30 (Sintético)',
      operationalStatus: 'SCHEDULED_MAINTENANCE',
    };

    const patientWrite = await request(app)
      .put('/api/v1/admin/establishment')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', patient.cookieHeader)
      .set('X-CSRF-Token', patient.csrfToken)
      .send(payload);
    expect(patientWrite.status).toBe(403);

    const pendingWrite = await request(app)
      .put('/api/v1/admin/establishment')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', adminPending.cookieHeader)
      .set('X-CSRF-Token', adminPending.csrfToken)
      .send(payload);
    expect(pendingWrite.status).toBe(401);
    expect(pendingWrite.body.code).toBe('MFA_REQUIRED');

    // Verified admin updates establishment with Idempotency-Key (L1)
    const idemKey = `est-update-key-${randomBytes(8).toString('hex')}`;
    const corrId = randomUUID();
    const updateRes = await request(app)
      .put('/api/v1/admin/establishment')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('X-Correlation-Id', corrId)
      .set('Cookie', adminVerified.cookieHeader)
      .set('X-CSRF-Token', adminVerified.csrfToken)
      .set('Idempotency-Key', idemKey)
      .send(payload);
    expect(updateRes.status).toBe(200);
    expect(updateRes.headers['idempotency-replayed']).toBeUndefined();
    expect(updateRes.body.name).toBe(payload.name);
    expect(updateRes.body.operationalStatus).toBe('SCHEDULED_MAINTENANCE');
    expect(updateRes.body.institutionalCode).toBe('HRA-SYN-EST-01');

    // Replay returns identical body with Idempotency-Replayed: true
    const replayRes = await request(app)
      .put('/api/v1/admin/establishment')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', adminVerified.cookieHeader)
      .set('X-CSRF-Token', adminVerified.csrfToken)
      .set('Idempotency-Key', idemKey)
      .send(payload);
    expect(replayRes.status).toBe(200);
    expect(replayRes.headers['idempotency-replayed']).toBe('true');
    expect(replayRes.body).toEqual(updateRes.body);

    // Same Idempotency-Key with different payload -> 409 IDEMPOTENCY_CONFLICT
    const conflictRes = await request(app)
      .put('/api/v1/admin/establishment')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', adminVerified.cookieHeader)
      .set('X-CSRF-Token', adminVerified.csrfToken)
      .set('Idempotency-Key', idemKey)
      .send({ ...payload, operationalStatus: 'OPERATIONAL' });
    expect(conflictRes.status).toBe(409);
    expect(conflictRes.body.code).toBe('IDEMPOTENCY_CONFLICT');

    // Verify ESTABLISHMENT_UPDATED audit persisted once for the initial write
    const audits = await db.prisma.securityAuditLog.findMany({
      where: { correlationId: corrId, action: AuditAction.ESTABLISHMENT_UPDATED },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]?.outcome).toBe(AuditOutcome.SUCCESS);

    // Multi-site POST and physical DELETE are denied with 403 and audited
    const postDeniedCorr = randomUUID();
    const postDenied = await request(app)
      .post('/api/v1/admin/establishment')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('X-Correlation-Id', postDeniedCorr)
      .set('Cookie', adminVerified.cookieHeader)
      .set('X-CSRF-Token', adminVerified.csrfToken)
      .send(payload);
    expect(postDenied.status).toBe(403);

    const deleteDenied = await request(app)
      .delete('/api/v1/admin/establishment')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', adminVerified.cookieHeader)
      .set('X-CSRF-Token', adminVerified.csrfToken);
    expect(deleteDenied.status).toBe(403);

    const postDeniedAudits = await db.prisma.securityAuditLog.findMany({
      where: { correlationId: postDeniedCorr, action: AuditAction.AUTHORIZATION_DENIED },
    });
    expect(postDeniedAudits).toHaveLength(1);

    // PostgreSQL-level singleton CHECK and BEFORE DELETE trigger guardrails
    await expect(
      db.pool.query(
        `INSERT INTO hra_establishment (id, singleton_key, institutional_code, name, address, contact_channel, general_hours, updated_at)
         VALUES ($1::uuid, 2, 'HRA-SYN-EST-02', 'Otra Sede', 'Dir 2', 'c2@synthetic.hra.local', '08-16', NOW())`,
        [randomUUID()],
      ),
    ).rejects.toThrow();

    await expect(db.pool.query('DELETE FROM hra_establishment')).rejects.toThrow(
      /hra_establishment cannot be deleted/,
    );
  });

  it('US2: manages specialties with normalized uniqueness (including concurrent & inactive), cursor pagination, active-room deactivation block (U1), and anti-DELETE', async () => {
    const admin = await createActorSession({
      prefix: 'us2-adm',
      roleCode: RoleCode.ADMIN_SEGURIDAD,
      authLevel: AuthLevel.MFA_VERIFIED,
    });

    // Create specialty with lowercase + extra spaces (C1 normalization)
    const createCorr = randomUUID();
    const createRes = await request(app)
      .post('/api/v1/admin/specialties')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('X-Correlation-Id', createCorr)
      .set('Cookie', admin.cookieHeader)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({
        code: '  card-syn  ',
        name: '  Cardiología   Sintética  ',
        description: '  Evaluación administrativa cardiovascular sintética  ',
      });
    expect(createRes.status).toBe(201);
    expect(createRes.body.code).toBe('CARD-SYN');
    expect(createRes.body.name).toBe('Cardiología Sintética');
    expect(createRes.body.isActive).toBe(true);
    expect(createRes.body.deactivatedAt).toBeNull();
    const specialtyId = createRes.body.id as string;

    // Duplicate code/name with case & whitespace variations -> 409
    const dupCode = await request(app)
      .post('/api/v1/admin/specialties')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin.cookieHeader)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ code: 'card-syn', name: 'Nombre Distinto Sintético' });
    expect(dupCode.status).toBe(409);
    expect(dupCode.body.code).toBe('DUPLICATE_CATALOG_CODE');

    const dupName = await request(app)
      .post('/api/v1/admin/specialties')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin.cookieHeader)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ code: 'OTRO-SYN', name: '  cardiología  sintética ' });
    expect(dupName.status).toBe(409);
    expect(dupName.body.code).toBe('DUPLICATE_CATALOG_NAME');

    // Concurrent duplicate inserts -> exactly 1 succeeds (201), 1 conflicts (409)
    const raceCode = `RACE-${randomBytes(3).toString('hex').toUpperCase()}`;
    const raceRes = await Promise.all([
      request(app)
        .post('/api/v1/admin/specialties')
        .set('Origin', ALLOWED_WEB_ORIGIN)
        .set('Cookie', admin.cookieHeader)
        .set('X-CSRF-Token', admin.csrfToken)
        .send({ code: raceCode, name: `Especialidad Carrera ${raceCode}` }),
      request(app)
        .post('/api/v1/admin/specialties')
        .set('Origin', ALLOWED_WEB_ORIGIN)
        .set('Cookie', admin.cookieHeader)
        .set('X-CSRF-Token', admin.csrfToken)
        .send({ code: raceCode.toLowerCase(), name: `especialidad   carrera  ${raceCode}` }),
    ]);
    expect(raceRes.map((r) => r.status).sort()).toEqual([201, 409]);

    // Update specialty
    const patchRes = await request(app)
      .patch(`/api/v1/admin/specialties/${specialtyId}`)
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin.cookieHeader)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ description: 'Descripción actualizada sintética' });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.description).toBe('Descripción actualizada sintética');

    // U1: Seeded MED-GEN has active seeded consultation rooms -> deactivation MUST be blocked (409)
    const medGen = await db.prisma.specialty.findFirstOrThrow({
      where: { codeNormalized: 'MED-GEN' },
    });
    const blockedDeact = await request(app)
      .post(`/api/v1/admin/specialties/${medGen.id}/deactivate`)
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin.cookieHeader)
      .set('X-CSRF-Token', admin.csrfToken);
    expect(blockedDeact.status).toBe(409);
    expect(blockedDeact.body.code).toBe('SPECIALTY_HAS_ACTIVE_ROOMS');

    // Deactivate specialty without active rooms -> 200, isActive=false, deactivatedAt!=null
    const deactRes = await request(app)
      .post(`/api/v1/admin/specialties/${specialtyId}/deactivate`)
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin.cookieHeader)
      .set('X-CSRF-Token', admin.csrfToken);
    expect(deactRes.status).toBe(200);
    expect(deactRes.body.isActive).toBe(false);
    expect(deactRes.body.deactivatedAt).not.toBeNull();

    // Uniqueness still holds against deactivated specialties
    const dupInactive = await request(app)
      .post('/api/v1/admin/specialties')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin.cookieHeader)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ code: 'CARD-SYN', name: 'Cardiología Alterna' });
    expect(dupInactive.status).toBe(409);

    // Cursor pagination & status filter on /admin/specialties
    const page1 = await request(app)
      .get('/api/v1/admin/specialties?status=ALL&limit=2')
      .set('Cookie', admin.cookieHeader);
    expect(page1.status).toBe(200);
    expect(page1.body.items).toHaveLength(2);
    expect(page1.body.nextCursor).toBeTruthy();

    const page2 = await request(app)
      .get(`/api/v1/admin/specialties?status=ALL&limit=2&cursor=${page1.body.nextCursor}`)
      .set('Cookie', admin.cookieHeader);
    expect(page2.status).toBe(200);
    expect(page2.body.items.length).toBeGreaterThanOrEqual(1);
    expect(page2.body.items[0].id).not.toBe(page1.body.items[0].id);

    const badCursor = await request(app)
      .get(`/api/v1/admin/specialties?cursor=${randomUUID()}`)
      .set('Cookie', admin.cookieHeader);
    expect(badCursor.status).toBe(400);
    expect(badCursor.body.code).toBe('INVALID_CURSOR');

    // Reactivate specialty -> 200, isActive=true, deactivatedAt=null
    const reactRes = await request(app)
      .post(`/api/v1/admin/specialties/${specialtyId}/reactivate`)
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin.cookieHeader)
      .set('X-CSRF-Token', admin.csrfToken);
    expect(reactRes.status).toBe(200);
    expect(reactRes.body.isActive).toBe(true);
    expect(reactRes.body.deactivatedAt).toBeNull();

    // Physical DELETE via HTTP and SQL blocked
    const deleteDenied = await request(app)
      .delete(`/api/v1/admin/specialties/${specialtyId}`)
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin.cookieHeader)
      .set('X-CSRF-Token', admin.csrfToken);
    expect(deleteDenied.status).toBe(403);

    await expect(
      db.pool.query('DELETE FROM specialties WHERE id = $1::uuid', [specialtyId]),
    ).rejects.toThrow(/specialties uses logical deactivation only/);

    // Verify all 4 SPECIALTY_* audit actions recorded
    const specAudits = await db.prisma.securityAuditLog.findMany({
      where: {
        targetId: specialtyId,
        action: {
          in: [
            AuditAction.SPECIALTY_CREATED,
            AuditAction.SPECIALTY_UPDATED,
            AuditAction.SPECIALTY_DEACTIVATED,
            AuditAction.SPECIALTY_REACTIVATED,
          ],
        },
        outcome: AuditOutcome.SUCCESS,
      },
    });
    expect(new Set(specAudits.map((a) => a.action)).size).toBe(4);
  });
});
