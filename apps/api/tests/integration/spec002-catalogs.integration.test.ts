import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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

  it('US3: manages consultation rooms with normalized uniqueness, active-specialty integrity, anti-DELETE, audit, and deterministic PostgreSQL lock-barrier concurrency races', async () => {
    const admin1 = await createActorSession({
      prefix: 'us3-adm1',
      roleCode: RoleCode.ADMIN_SEGURIDAD,
      authLevel: AuthLevel.MFA_VERIFIED,
    });
    const admin2 = await createActorSession({
      prefix: 'us3-adm2',
      roleCode: RoleCode.ADMIN_SEGURIDAD,
      authLevel: AuthLevel.MFA_VERIFIED,
    });

    const assertZeroOrphanActiveRooms = async () => {
      const { rows } = await db.pool.query<{ count: number }>(
        `SELECT COUNT(*)::int AS count
         FROM consultation_rooms r
         JOIN specialties s ON s.id = r.specialty_id
         WHERE r.is_active = true AND s.is_active = false`,
      );
      expect(rows[0]?.count).toBe(0);
    };

    // Create two synthetic specialties for US3 testing
    const specARes = await request(app)
      .post('/api/v1/admin/specialties')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin1.cookieHeader)
      .set('X-CSRF-Token', admin1.csrfToken)
      .send({ code: 'DERM-SYN', name: 'Dermatología Sintética' });
    expect(specARes.status).toBe(201);
    const specAId = specARes.body.id as string;

    const specBRes = await request(app)
      .post('/api/v1/admin/specialties')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin1.cookieHeader)
      .set('X-CSRF-Token', admin1.csrfToken)
      .send({ code: 'OFT-SYN', name: 'Oftalmología Sintética' });
    expect(specBRes.status).toBe(201);
    const specBId = specBRes.body.id as string;

    // 1. Create consultation room under active specialty A -> 201
    const createRoomRes = await request(app)
      .post('/api/v1/admin/consultation-rooms')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin1.cookieHeader)
      .set('X-CSRF-Token', admin1.csrfToken)
      .send({
        specialtyId: specAId,
        code: '  cons-301  ',
        name: 'Consultorio 301 Dermatología',
        internalLocation: 'Pabellón Sintético C, Piso 3',
      });
    expect(createRoomRes.status).toBe(201);
    expect(createRoomRes.headers['cache-control']).toBe('no-store');
    expect(createRoomRes.body.code).toBe('CONS-301');
    expect(createRoomRes.body.specialtyId).toBe(specAId);
    expect(createRoomRes.body.specialtyCode).toBe('DERM-SYN');
    expect(createRoomRes.body.specialtyName).toBe('Dermatología Sintética');
    expect(createRoomRes.body.isActive).toBe(true);
    const roomId = createRoomRes.body.id as string;

    // 2. Normalized uniqueness (case/accent/space) on code and name -> 409
    const dupCodeRes = await request(app)
      .post('/api/v1/admin/consultation-rooms')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin1.cookieHeader)
      .set('X-CSRF-Token', admin1.csrfToken)
      .send({
        specialtyId: specAId,
        code: 'cons-301',
        name: 'Consultorio 301 Alterno',
        internalLocation: 'Pabellón Sintético C, Piso 3',
      });
    expect(dupCodeRes.status).toBe(409);
    expect(dupCodeRes.body.code).toBe('DUPLICATE_CATALOG_CODE');

    const dupNameRes = await request(app)
      .post('/api/v1/admin/consultation-rooms')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin1.cookieHeader)
      .set('X-CSRF-Token', admin1.csrfToken)
      .send({
        specialtyId: specAId,
        code: 'CONS-302',
        name: '  consultorio   301  dermatología  ',
        internalLocation: 'Pabellón Sintético C, Piso 3',
      });
    expect(dupNameRes.status).toBe(409);
    expect(dupNameRes.body.code).toBe('DUPLICATE_CATALOG_NAME');

    // Concurrent create with same code -> exactly one 201 and one 409
    const [concRoom1, concRoom2] = await Promise.all([
      request(app)
        .post('/api/v1/admin/consultation-rooms')
        .set('Origin', ALLOWED_WEB_ORIGIN)
        .set('Cookie', admin1.cookieHeader)
        .set('X-CSRF-Token', admin1.csrfToken)
        .send({
          specialtyId: specAId,
          code: 'CONS-CONC-303',
          name: 'Consultorio Concurrente 303',
          internalLocation: 'Pabellón Sintético C, Piso 3',
        }),
      request(app)
        .post('/api/v1/admin/consultation-rooms')
        .set('Origin', ALLOWED_WEB_ORIGIN)
        .set('Cookie', admin2.cookieHeader)
        .set('X-CSRF-Token', admin2.csrfToken)
        .send({
          specialtyId: specAId,
          code: 'cons-conc-303',
          name: 'Consultorio Concurrente 303 Alt',
          internalLocation: 'Pabellón Sintético C, Piso 3',
        }),
    ]);
    expect([concRoom1.status, concRoom2.status].sort()).toEqual([201, 409]);

    // Nonexistent specialty -> 404
    const missingSpecRes = await request(app)
      .post('/api/v1/admin/consultation-rooms')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin1.cookieHeader)
      .set('X-CSRF-Token', admin1.csrfToken)
      .send({
        specialtyId: randomUUID(),
        code: 'CONS-MISS-404',
        name: 'Consultorio Sin Especialidad',
        internalLocation: 'Pabellón Sintético C',
      });
    expect(missingSpecRes.status).toBe(404);

    // 3. Reassign room to specialty B & update location -> 200
    const patchRoomRes = await request(app)
      .patch(`/api/v1/admin/consultation-rooms/${roomId}`)
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin1.cookieHeader)
      .set('X-CSRF-Token', admin1.csrfToken)
      .send({
        specialtyId: specBId,
        internalLocation: 'Pabellón Sintético D, Piso 2',
      });
    expect(patchRoomRes.status).toBe(200);
    expect(patchRoomRes.body.specialtyId).toBe(specBId);
    expect(patchRoomRes.body.specialtyCode).toBe('OFT-SYN');
    expect(patchRoomRes.body.internalLocation).toBe('Pabellón Sintético D, Piso 2');

    // 4. Admin list filtering + cursor pagination + invalid cursor 400
    const adminRoomsPage1 = await request(app)
      .get('/api/v1/admin/consultation-rooms?status=ALL&limit=2')
      .set('Cookie', admin1.cookieHeader);
    expect(adminRoomsPage1.status).toBe(200);
    expect(adminRoomsPage1.body.items).toHaveLength(2);
    expect(adminRoomsPage1.body.nextCursor).toBeTruthy();

    const adminRoomsPage2 = await request(app)
      .get(
        `/api/v1/admin/consultation-rooms?status=ALL&limit=2&cursor=${adminRoomsPage1.body.nextCursor}`,
      )
      .set('Cookie', admin1.cookieHeader);
    expect(adminRoomsPage2.status).toBe(200);
    expect(adminRoomsPage2.body.items.length).toBeGreaterThanOrEqual(1);
    expect(adminRoomsPage2.body.items[0].id).not.toBe(adminRoomsPage1.body.items[0].id);

    const badRoomCursor = await request(app)
      .get(`/api/v1/admin/consultation-rooms?cursor=${randomUUID()}`)
      .set('Cookie', admin1.cookieHeader);
    expect(badRoomCursor.status).toBe(400);
    expect(badRoomCursor.body.code).toBe('INVALID_CURSOR');

    // 5. Deactivate room, then deactivate specialty B -> both succeed
    const deactRoomRes = await request(app)
      .post(`/api/v1/admin/consultation-rooms/${roomId}/deactivate`)
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin1.cookieHeader)
      .set('X-CSRF-Token', admin1.csrfToken);
    expect(deactRoomRes.status).toBe(200);
    expect(deactRoomRes.body.isActive).toBe(false);
    expect(deactRoomRes.body.deactivatedAt).not.toBeNull();

    // Uniqueness still holds against deactivated room
    const dupInactiveRoom = await request(app)
      .post('/api/v1/admin/consultation-rooms')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin1.cookieHeader)
      .set('X-CSRF-Token', admin1.csrfToken)
      .send({
        specialtyId: specBId,
        code: 'CONS-301',
        name: 'Consultorio 301 Nuevo',
        internalLocation: 'Pabellón Sintético D',
      });
    expect(dupInactiveRoom.status).toBe(409);

    // Deactivate specialty B (now 0 active rooms) -> 200
    const deactSpecB = await request(app)
      .post(`/api/v1/admin/specialties/${specBId}/deactivate`)
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin1.cookieHeader)
      .set('X-CSRF-Token', admin1.csrfToken);
    expect(deactSpecB.status).toBe(200);

    // Create room under inactive specialty B -> 409 SPECIALTY_INACTIVE
    const createUnderInactive = await request(app)
      .post('/api/v1/admin/consultation-rooms')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin1.cookieHeader)
      .set('X-CSRF-Token', admin1.csrfToken)
      .send({
        specialtyId: specBId,
        code: 'CONS-INACT-1',
        name: 'Consultorio Sobre Inactiva',
        internalLocation: 'Pabellón Sintético D',
      });
    expect(createUnderInactive.status).toBe(409);
    expect(createUnderInactive.body.code).toBe('SPECIALTY_INACTIVE');

    // Reactivate room while specialty B is inactive -> 409 SPECIALTY_INACTIVE
    const reactivateBlocked = await request(app)
      .post(`/api/v1/admin/consultation-rooms/${roomId}/reactivate`)
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin1.cookieHeader)
      .set('X-CSRF-Token', admin1.csrfToken);
    expect(reactivateBlocked.status).toBe(409);
    expect(reactivateBlocked.body.code).toBe('SPECIALTY_INACTIVE');

    // Reactivate specialty B, then reactivate room -> 200
    await request(app)
      .post(`/api/v1/admin/specialties/${specBId}/reactivate`)
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin1.cookieHeader)
      .set('X-CSRF-Token', admin1.csrfToken)
      .expect(200);

    const reactRoomRes = await request(app)
      .post(`/api/v1/admin/consultation-rooms/${roomId}/reactivate`)
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin1.cookieHeader)
      .set('X-CSRF-Token', admin1.csrfToken);
    expect(reactRoomRes.status).toBe(200);
    expect(reactRoomRes.body.isActive).toBe(true);
    expect(reactRoomRes.body.deactivatedAt).toBeNull();

    // Physical DELETE via HTTP and SQL blocked
    const delRoomHttp = await request(app)
      .delete(`/api/v1/admin/consultation-rooms/${roomId}`)
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin1.cookieHeader)
      .set('X-CSRF-Token', admin1.csrfToken);
    expect(delRoomHttp.status).toBe(403);

    await expect(
      db.pool.query('DELETE FROM consultation_rooms WHERE id = $1::uuid', [roomId]),
    ).rejects.toThrow(/consultation_rooms uses logical deactivation only/);

    // Verify all 4 CONSULTATION_ROOM_* audit actions recorded
    const roomAudits = await db.prisma.securityAuditLog.findMany({
      where: {
        targetId: roomId,
        action: {
          in: [
            AuditAction.CONSULTATION_ROOM_CREATED,
            AuditAction.CONSULTATION_ROOM_UPDATED,
            AuditAction.CONSULTATION_ROOM_DEACTIVATED,
            AuditAction.CONSULTATION_ROOM_REACTIVATED,
          ],
        },
        outcome: AuditOutcome.SUCCESS,
      },
    });
    expect(new Set(roomAudits.map((a) => a.action)).size).toBe(4);

    // 6. Deterministic PostgreSQL lock-barrier concurrency races (pg_stat_activity)
    // Create a fresh specialty S_RACE with zero rooms
    const raceSpec1Res = await request(app)
      .post('/api/v1/admin/specialties')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin1.cookieHeader)
      .set('X-CSRF-Token', admin1.csrfToken)
      .send({ code: 'RACE-S1', name: 'Especialidad Carrera Uno' })
      .expect(201);
    const raceSpec1Id = raceSpec1Res.body.id as string;

    const raceSpec2Res = await request(app)
      .post('/api/v1/admin/specialties')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin1.cookieHeader)
      .set('X-CSRF-Token', admin1.csrfToken)
      .send({ code: 'RACE-S2', name: 'Especialidad Carrera Dos' })
      .expect(201);
    const raceSpec2Id = raceSpec2Res.body.id as string;

    // Helper: hold FOR UPDATE on specialty row, launch two competing requests, wait for both
    // to reach the PostgreSQL lock chain before releasing the barrier.
    async function runSpecialtyLockBarrierRace(
      lockSpecialtyId: string,
      reqA: () => PromiseLike<request.Response>,
      reqB: () => PromiseLike<request.Response>,
    ): Promise<[request.Response, request.Response]> {
      const locker = await db.pool.connect();
      let promiseA: Promise<request.Response> | undefined;
      let promiseB: Promise<request.Response> | undefined;
      try {
        await locker.query('BEGIN');
        await locker.query('SELECT id FROM specialties WHERE id = $1::uuid FOR UPDATE', [
          lockSpecialtyId,
        ]);
        const { rows: holders } = await locker.query<{ pid: number }>(
          'SELECT pg_backend_pid() AS pid',
        );
        // Supertest Test objects are lazy thenables; attach .then() immediately to dispatch HTTP requests.
        promiseA = Promise.resolve(reqA());
        promiseB = Promise.resolve(reqB());

        await vi.waitFor(
          async () => {
            const { rows } = await db.pool.query<{ waiting: number }>(
              `WITH RECURSIVE waiters(pid) AS (
                SELECT $1::int
                UNION
                SELECT activity.pid
                FROM pg_stat_activity activity, waiters
                WHERE activity.datname = current_database()
                  AND waiters.pid = ANY(pg_blocking_pids(activity.pid))
              )
              SELECT COUNT(*)::int AS waiting FROM waiters WHERE pid <> $1`,
              [holders[0]!.pid],
            );
            expect(rows[0]?.waiting).toBeGreaterThanOrEqual(2);
          },
          { timeout: 5000 },
        );

        await locker.query('ROLLBACK');
        const [resA, resB] = await Promise.all([promiseA, promiseB]);
        return [resA, resB];
      } finally {
        try {
          await locker.query('ROLLBACK');
        } finally {
          locker.release();
          if (promiseA || promiseB) {
            await Promise.allSettled([promiseA, promiseB].filter(Boolean));
          }
        }
      }
    }

    // Race 1: deactivateSpecialty(S1) vs createConsultationRoom(S1)
    const [race1Deact, race1Create] = await runSpecialtyLockBarrierRace(
      raceSpec1Id,
      () =>
        request(app)
          .post(`/api/v1/admin/specialties/${raceSpec1Id}/deactivate`)
          .set('Origin', ALLOWED_WEB_ORIGIN)
          .set('Cookie', admin1.cookieHeader)
          .set('X-CSRF-Token', admin1.csrfToken),
      () =>
        request(app)
          .post('/api/v1/admin/consultation-rooms')
          .set('Origin', ALLOWED_WEB_ORIGIN)
          .set('Cookie', admin2.cookieHeader)
          .set('X-CSRF-Token', admin2.csrfToken)
          .send({
            specialtyId: raceSpec1Id,
            code: 'CONS-RACE-1',
            name: 'Consultorio Carrera Uno',
            internalLocation: 'Pabellón Carrera 1',
          }),
    );
    expect(
      (race1Deact.status === 200 &&
        race1Create.status === 409 &&
        race1Create.body.code === 'SPECIALTY_INACTIVE') ||
        (race1Create.status === 201 &&
          race1Deact.status === 409 &&
          race1Deact.body.code === 'SPECIALTY_HAS_ACTIVE_ROOMS'),
    ).toBe(true);
    await assertZeroOrphanActiveRooms();

    // Ensure raceSpec1 is active and has one inactive room for Race 2
    if (race1Deact.status === 200) {
      await request(app)
        .post(`/api/v1/admin/specialties/${raceSpec1Id}/reactivate`)
        .set('Origin', ALLOWED_WEB_ORIGIN)
        .set('Cookie', admin1.cookieHeader)
        .set('X-CSRF-Token', admin1.csrfToken)
        .expect(200);
    }
    const raceRoomId =
      race1Create.status === 201
        ? (race1Create.body.id as string)
        : (
            await request(app)
              .post('/api/v1/admin/consultation-rooms')
              .set('Origin', ALLOWED_WEB_ORIGIN)
              .set('Cookie', admin1.cookieHeader)
              .set('X-CSRF-Token', admin1.csrfToken)
              .send({
                specialtyId: raceSpec1Id,
                code: 'CONS-RACE-1B',
                name: 'Consultorio Carrera Uno B',
                internalLocation: 'Pabellón Carrera 1',
              })
              .expect(201)
          ).body.id;

    await request(app)
      .post(`/api/v1/admin/consultation-rooms/${raceRoomId}/deactivate`)
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin1.cookieHeader)
      .set('X-CSRF-Token', admin1.csrfToken)
      .expect(200);

    // Race 2: deactivateSpecialty(S1) vs reactivateConsultationRoom(raceRoomId)
    const [race2Deact, race2React] = await runSpecialtyLockBarrierRace(
      raceSpec1Id,
      () =>
        request(app)
          .post(`/api/v1/admin/specialties/${raceSpec1Id}/deactivate`)
          .set('Origin', ALLOWED_WEB_ORIGIN)
          .set('Cookie', admin1.cookieHeader)
          .set('X-CSRF-Token', admin1.csrfToken),
      () =>
        request(app)
          .post(`/api/v1/admin/consultation-rooms/${raceRoomId}/reactivate`)
          .set('Origin', ALLOWED_WEB_ORIGIN)
          .set('Cookie', admin2.cookieHeader)
          .set('X-CSRF-Token', admin2.csrfToken),
    );
    expect(
      (race2Deact.status === 200 &&
        race2React.status === 409 &&
        race2React.body.code === 'SPECIALTY_INACTIVE') ||
        (race2React.status === 200 &&
          race2Deact.status === 409 &&
          race2Deact.body.code === 'SPECIALTY_HAS_ACTIVE_ROOMS'),
    ).toBe(true);
    await assertZeroOrphanActiveRooms();

    // Prepare active room under active S1, and active S2 with 0 rooms, for Race 3
    if (race2Deact.status === 200) {
      await request(app)
        .post(`/api/v1/admin/specialties/${raceSpec1Id}/reactivate`)
        .set('Origin', ALLOWED_WEB_ORIGIN)
        .set('Cookie', admin1.cookieHeader)
        .set('X-CSRF-Token', admin1.csrfToken)
        .expect(200);
      await request(app)
        .post(`/api/v1/admin/consultation-rooms/${raceRoomId}/reactivate`)
        .set('Origin', ALLOWED_WEB_ORIGIN)
        .set('Cookie', admin1.cookieHeader)
        .set('X-CSRF-Token', admin1.csrfToken)
        .expect(200);
    }

    // Race 3: deactivateSpecialty(S2) vs updateConsultationRoom(raceRoomId -> S2)
    const [race3Deact, race3Move] = await runSpecialtyLockBarrierRace(
      raceSpec2Id,
      () =>
        request(app)
          .post(`/api/v1/admin/specialties/${raceSpec2Id}/deactivate`)
          .set('Origin', ALLOWED_WEB_ORIGIN)
          .set('Cookie', admin1.cookieHeader)
          .set('X-CSRF-Token', admin1.csrfToken),
      () =>
        request(app)
          .patch(`/api/v1/admin/consultation-rooms/${raceRoomId}`)
          .set('Origin', ALLOWED_WEB_ORIGIN)
          .set('Cookie', admin2.cookieHeader)
          .set('X-CSRF-Token', admin2.csrfToken)
          .send({ specialtyId: raceSpec2Id }),
    );
    expect(
      (race3Deact.status === 200 &&
        race3Move.status === 409 &&
        race3Move.body.code === 'SPECIALTY_INACTIVE') ||
        (race3Move.status === 200 &&
          race3Deact.status === 409 &&
          race3Deact.body.code === 'SPECIALTY_HAS_ACTIVE_ROOMS'),
    ).toBe(true);
    await assertZeroOrphanActiveRooms();

    // Race 4: Concurrent opposite-direction reassignments of raceRoomId (zero deadlocks via sorted UUID locks)
    if (race3Deact.status === 200) {
      await request(app)
        .post(`/api/v1/admin/specialties/${raceSpec2Id}/reactivate`)
        .set('Origin', ALLOWED_WEB_ORIGIN)
        .set('Cookie', admin1.cookieHeader)
        .set('X-CSRF-Token', admin1.csrfToken)
        .expect(200);
    }
    const [move1, move2] = await Promise.all([
      request(app)
        .patch(`/api/v1/admin/consultation-rooms/${raceRoomId}`)
        .set('Origin', ALLOWED_WEB_ORIGIN)
        .set('Cookie', admin1.cookieHeader)
        .set('X-CSRF-Token', admin1.csrfToken)
        .send({ specialtyId: raceSpec1Id }),
      request(app)
        .patch(`/api/v1/admin/consultation-rooms/${raceRoomId}`)
        .set('Origin', ALLOWED_WEB_ORIGIN)
        .set('Cookie', admin2.cookieHeader)
        .set('X-CSRF-Token', admin2.csrfToken)
        .send({ specialtyId: raceSpec2Id }),
    ]);
    expect(move1.status).toBe(200);
    expect(move2.status).toBe(200);
    await assertZeroOrphanActiveRooms();
  }, 20_000);

  it('US4: serves active HRA specialties and consultation rooms with immediate deactivation exclusion, safe inactive specialty filter, cursor pagination, and MFA_PENDING rejection', async () => {
    const admin = await createActorSession({
      prefix: 'us4-adm',
      roleCode: RoleCode.ADMIN_SEGURIDAD,
      authLevel: AuthLevel.MFA_VERIFIED,
    });
    const patient = await createActorSession({
      prefix: 'us4-pat',
      roleCode: RoleCode.PACIENTE,
      authLevel: AuthLevel.STANDARD,
    });
    const admissionVerified = await createActorSession({
      prefix: 'us4-admision',
      roleCode: RoleCode.ADMISION_HRA,
      authLevel: AuthLevel.MFA_VERIFIED,
    });
    const admissionPending = await createActorSession({
      prefix: 'us4-admision-pend',
      roleCode: RoleCode.ADMISION_HRA,
      authLevel: AuthLevel.MFA_PENDING,
    });

    // Create dedicated active specialty & room, plus an inactive specialty
    const activeSpecRes = await request(app)
      .post('/api/v1/admin/specialties')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin.cookieHeader)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ code: 'US4-ACT', name: 'Especialidad Activa US4' })
      .expect(201);
    const activeSpecId = activeSpecRes.body.id as string;

    const inactiveSpecRes = await request(app)
      .post('/api/v1/admin/specialties')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin.cookieHeader)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ code: 'US4-INACT', name: 'Especialidad Inactiva US4' })
      .expect(201);
    const inactiveSpecId = inactiveSpecRes.body.id as string;
    await request(app)
      .post(`/api/v1/admin/specialties/${inactiveSpecId}/deactivate`)
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin.cookieHeader)
      .set('X-CSRF-Token', admin.csrfToken)
      .expect(200);

    const activeRoomRes = await request(app)
      .post('/api/v1/admin/consultation-rooms')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin.cookieHeader)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({
        specialtyId: activeSpecId,
        code: 'US4-RM-1',
        name: 'Consultorio Activo US4',
        internalLocation: 'Pabellón Sintético US4',
      })
      .expect(201);
    const activeRoomId = activeRoomRes.body.id as string;

    // Unauthenticated and MFA_PENDING are rejected with 401
    await request(app).get('/api/v1/catalogs/specialties').expect(401);
    await request(app).get('/api/v1/catalogs/consultation-rooms').expect(401);

    const pendingSpec = await request(app)
      .get('/api/v1/catalogs/specialties')
      .set('Cookie', admissionPending.cookieHeader);
    expect(pendingSpec.status).toBe(401);

    const pendingRoom = await request(app)
      .get('/api/v1/catalogs/consultation-rooms')
      .set('Cookie', admissionPending.cookieHeader);
    expect(pendingRoom.status).toBe(401);

    // PACIENTE and MFA-verified ADMISION_HRA can query active specialties (excluding inactive)
    const patSpecs = await request(app)
      .get('/api/v1/catalogs/specialties?limit=50')
      .set('Cookie', patient.cookieHeader);
    expect(patSpecs.status).toBe(200);
    expect(patSpecs.headers['cache-control']).toBe('no-store');
    expect(patSpecs.body.items.every((item: { isActive: boolean }) => item.isActive)).toBe(true);
    expect(patSpecs.body.items.some((item: { id: string }) => item.id === activeSpecId)).toBe(true);
    expect(patSpecs.body.items.some((item: { id: string }) => item.id === inactiveSpecId)).toBe(
      false,
    );

    const admSpecsPage1 = await request(app)
      .get('/api/v1/catalogs/specialties?limit=2')
      .set('Cookie', admissionVerified.cookieHeader);
    expect(admSpecsPage1.status).toBe(200);
    expect(admSpecsPage1.body.items).toHaveLength(2);
    expect(admSpecsPage1.body.nextCursor).toBeTruthy();

    const admSpecsPage2 = await request(app)
      .get(`/api/v1/catalogs/specialties?limit=2&cursor=${admSpecsPage1.body.nextCursor}`)
      .set('Cookie', admissionVerified.cookieHeader);
    expect(admSpecsPage2.status).toBe(200);
    expect(admSpecsPage2.body.items.length).toBeGreaterThanOrEqual(1);

    // Filter active consultation rooms by active specialtyId
    const patRoomsFiltered = await request(app)
      .get(`/api/v1/catalogs/consultation-rooms?specialtyId=${activeSpecId}`)
      .set('Cookie', patient.cookieHeader);
    expect(patRoomsFiltered.status).toBe(200);
    expect(patRoomsFiltered.headers['cache-control']).toBe('no-store');
    expect(patRoomsFiltered.body.items).toHaveLength(1);
    expect(patRoomsFiltered.body.items[0].id).toBe(activeRoomId);

    // Filtering by inactive or nonexistent specialtyId returns empty 200 page cleanly
    const inactiveFilter = await request(app)
      .get(`/api/v1/catalogs/consultation-rooms?specialtyId=${inactiveSpecId}`)
      .set('Cookie', patient.cookieHeader);
    expect(inactiveFilter.status).toBe(200);
    expect(inactiveFilter.body).toEqual({ items: [], nextCursor: null });

    const missingFilter = await request(app)
      .get(`/api/v1/catalogs/consultation-rooms?specialtyId=${randomUUID()}`)
      .set('Cookie', admissionVerified.cookieHeader);
    expect(missingFilter.status).toBe(200);
    expect(missingFilter.body).toEqual({ items: [], nextCursor: null });

    // Immediate disappearance when room and specialty are deactivated
    await request(app)
      .post(`/api/v1/admin/consultation-rooms/${activeRoomId}/deactivate`)
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin.cookieHeader)
      .set('X-CSRF-Token', admin.csrfToken)
      .expect(200);

    const afterRoomDeact = await request(app)
      .get(`/api/v1/catalogs/consultation-rooms?specialtyId=${activeSpecId}`)
      .set('Cookie', patient.cookieHeader);
    expect(afterRoomDeact.status).toBe(200);
    expect(afterRoomDeact.body).toEqual({ items: [], nextCursor: null });

    await request(app)
      .post(`/api/v1/admin/specialties/${activeSpecId}/deactivate`)
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin.cookieHeader)
      .set('X-CSRF-Token', admin.csrfToken)
      .expect(200);

    const afterSpecDeact = await request(app)
      .get('/api/v1/catalogs/specialties?search=US4-ACT')
      .set('Cookie', patient.cookieHeader);
    expect(afterSpecDeact.status).toBe(200);
    expect(afterSpecDeact.body).toEqual({ items: [], nextCursor: null });
  });

  it('US5: enforces RBAC/MFA/CSRF matrix, concurrent idempotency + permission withdrawal before replay, rollback with independent DENIED audit, and queries all 9 catalog audit actions', async () => {
    const admin = await createActorSession({
      prefix: 'us5-adm',
      roleCode: RoleCode.ADMIN_SEGURIDAD,
      authLevel: AuthLevel.MFA_VERIFIED,
    });
    const adminPending = await createActorSession({
      prefix: 'us5-adm-pend',
      roleCode: RoleCode.ADMIN_SEGURIDAD,
      authLevel: AuthLevel.MFA_PENDING,
    });
    const patient = await createActorSession({
      prefix: 'us5-pat',
      roleCode: RoleCode.PACIENTE,
      authLevel: AuthLevel.STANDARD,
    });
    const admission = await createActorSession({
      prefix: 'us5-admision',
      roleCode: RoleCode.ADMISION_HRA,
      authLevel: AuthLevel.MFA_VERIFIED,
    });

    // 1. Unauthenticated -> 401
    await request(app).get('/api/v1/establishment').expect(401);
    await request(app).get('/api/v1/admin/specialties').expect(401);
    await request(app).get('/api/v1/admin/consultation-rooms').expect(401);

    // 2. MFA_PENDING -> 401 on admin read and write
    await request(app)
      .get('/api/v1/admin/specialties')
      .set('Cookie', adminPending.cookieHeader)
      .expect(401);
    await request(app)
      .post('/api/v1/admin/specialties')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', adminPending.cookieHeader)
      .set('X-CSRF-Token', adminPending.csrfToken)
      .send({ code: 'US5-PEND', name: 'Especialidad Pendiente' })
      .expect(401);

    // 3. PACIENTE and ADMISION_HRA -> 403 on all admin reads/writes
    for (const nonAdmin of [patient, admission]) {
      await request(app)
        .get('/api/v1/admin/specialties')
        .set('Cookie', nonAdmin.cookieHeader)
        .expect(403);
      await request(app)
        .get('/api/v1/admin/consultation-rooms')
        .set('Cookie', nonAdmin.cookieHeader)
        .expect(403);
      await request(app)
        .post('/api/v1/admin/specialties')
        .set('Origin', ALLOWED_WEB_ORIGIN)
        .set('Cookie', nonAdmin.cookieHeader)
        .set('X-CSRF-Token', nonAdmin.csrfToken)
        .send({ code: 'US5-FORB', name: 'Especialidad Prohibida' })
        .expect(403);
      await request(app)
        .post('/api/v1/admin/consultation-rooms')
        .set('Origin', ALLOWED_WEB_ORIGIN)
        .set('Cookie', nonAdmin.cookieHeader)
        .set('X-CSRF-Token', nonAdmin.csrfToken)
        .send({
          specialtyId: randomUUID(),
          code: 'US5-RM-FORB',
          name: 'Consultorio Prohibido',
          internalLocation: 'Pabellón Prohibido',
        })
        .expect(403);
    }

    // 4. Invalid CSRF token -> 403 on catalog mutation
    const badCsrf = await request(app)
      .post('/api/v1/admin/specialties')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin.cookieHeader)
      .set('X-CSRF-Token', 'invalid-csrf-token-value')
      .send({ code: 'US5-CSRF', name: 'Especialidad CSRF' });
    expect(badCsrf.status).toBe(403);

    // 5. L1: Concurrent burst with same Idempotency-Key -> 1 row persisted, replay header, 409 on diff payload
    const idemKey = `us5-idem-burst-${randomUUID()}`;
    const burstPayload = {
      code: 'US5-IDEM-01',
      name: 'Especialidad Idempotente US5',
      description: 'Creada en ráfaga concurrente',
    };
    const burstResults = await Promise.all([
      request(app)
        .post('/api/v1/admin/specialties')
        .set('Origin', ALLOWED_WEB_ORIGIN)
        .set('Cookie', admin.cookieHeader)
        .set('X-CSRF-Token', admin.csrfToken)
        .set('Idempotency-Key', idemKey)
        .send(burstPayload),
      request(app)
        .post('/api/v1/admin/specialties')
        .set('Origin', ALLOWED_WEB_ORIGIN)
        .set('Cookie', admin.cookieHeader)
        .set('X-CSRF-Token', admin.csrfToken)
        .set('Idempotency-Key', idemKey)
        .send(burstPayload),
      request(app)
        .post('/api/v1/admin/specialties')
        .set('Origin', ALLOWED_WEB_ORIGIN)
        .set('Cookie', admin.cookieHeader)
        .set('X-CSRF-Token', admin.csrfToken)
        .set('Idempotency-Key', idemKey)
        .send(burstPayload),
    ]);
    expect(burstResults.every((r) => r.status === 201)).toBe(true);
    const createdIds = new Set(burstResults.map((r) => r.body.id as string));
    expect(createdIds.size).toBe(1);
    const createdId = burstResults[0]!.body.id as string;

    const replayRes = await request(app)
      .post('/api/v1/admin/specialties')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin.cookieHeader)
      .set('X-CSRF-Token', admin.csrfToken)
      .set('Idempotency-Key', idemKey)
      .send(burstPayload);
    expect(replayRes.status).toBe(201);
    expect(replayRes.headers['idempotency-replayed']).toBe('true');
    expect(replayRes.body.id).toBe(createdId);

    const conflictPayloadRes = await request(app)
      .post('/api/v1/admin/specialties')
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin.cookieHeader)
      .set('X-CSRF-Token', admin.csrfToken)
      .set('Idempotency-Key', idemKey)
      .send({ ...burstPayload, name: 'Especialidad Payload Distinto' });
    expect(conflictPayloadRes.status).toBe(409);
    expect(conflictPayloadRes.body.code).toBe('IDEMPOTENCY_CONFLICT');

    // 6. Permission withdrawal BEFORE idempotent replay: authorize(tx) runs before replay!
    const adminRole = await db.prisma.role.findUniqueOrThrow({
      where: { code: RoleCode.ADMIN_SEGURIDAD },
    });
    const managePerm = await db.prisma.permission.findFirstOrThrow({
      where: { resource: 'hra_catalog', action: 'manage' },
    });
    const locker = await db.pool.connect();
    let pendingReplay: Promise<request.Response> | undefined;
    try {
      await locker.query('BEGIN');
      await locker.query('SELECT id FROM digital_accounts WHERE id = $1::uuid FOR UPDATE', [
        admin.account.id,
      ]);
      pendingReplay = Promise.resolve(
        request(app)
          .post('/api/v1/admin/specialties')
          .set('Origin', ALLOWED_WEB_ORIGIN)
          .set('Cookie', admin.cookieHeader)
          .set('X-CSRF-Token', admin.csrfToken)
          .set('Idempotency-Key', idemKey)
          .send(burstPayload),
      );
      await vi.waitFor(
        async () => {
          const { rows } = await db.pool.query<{ waiting: boolean }>(
            "SELECT EXISTS (SELECT FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%ORDER BY id FOR UPDATE%') AS waiting",
          );
          expect(rows[0]?.waiting).toBe(true);
        },
        { timeout: 4000 },
      );
      await locker.query(
        'DELETE FROM role_permissions WHERE role_id = $1::uuid AND permission_id = $2::uuid',
        [adminRole.id, managePerm.id],
      );
      await locker.query('COMMIT');
      const refusedReplay = await pendingReplay;
      expect(refusedReplay.status).toBe(403);
      expect(refusedReplay.headers['idempotency-replayed']).toBeUndefined();
    } finally {
      try {
        await locker.query('ROLLBACK');
      } finally {
        locker.release();
        if (pendingReplay) {
          await Promise.allSettled([pendingReplay]);
        }
        await db.prisma.rolePermission.upsert({
          where: { roleId_permissionId: { roleId: adminRole.id, permissionId: managePerm.id } },
          create: { roleId: adminRole.id, permissionId: managePerm.id },
          update: {},
        });
      }
    }

    // 7. Business + audit rollback with independent DENIED audit on conflict
    const medGen = await db.prisma.specialty.findFirstOrThrow({
      where: { codeNormalized: 'MED-GEN' },
    });
    const conflictCorrelationId = randomUUID();
    const deniedDeact = await request(app)
      .post(`/api/v1/admin/specialties/${medGen.id}/deactivate`)
      .set('Origin', ALLOWED_WEB_ORIGIN)
      .set('Cookie', admin.cookieHeader)
      .set('X-CSRF-Token', admin.csrfToken)
      .set('X-Correlation-Id', conflictCorrelationId);
    expect(deniedDeact.status).toBe(409);
    expect(deniedDeact.body.code).toBe('SPECIALTY_HAS_ACTIVE_ROOMS');

    const medGenAfter = await db.prisma.specialty.findUniqueOrThrow({ where: { id: medGen.id } });
    expect(medGenAfter.isActive).toBe(true);
    const conflictAudits = await db.prisma.securityAuditLog.findMany({
      where: { correlationId: conflictCorrelationId },
    });
    expect(conflictAudits.some((a) => a.outcome === AuditOutcome.SUCCESS)).toBe(false);
    expect(
      conflictAudits.some(
        (a) =>
          a.action === AuditAction.SPECIALTY_DEACTIVATED &&
          a.outcome === AuditOutcome.DENIED &&
          a.reasonCode === 'SPECIALTY_HAS_ACTIVE_ROOMS',
      ),
    ).toBe(true);

    // 8. Query all 9 new SPEC-002 AuditAction values through GET /api/v1/admin/audit-logs
    const catalogAuditActions: AuditAction[] = [
      AuditAction.ESTABLISHMENT_UPDATED,
      AuditAction.SPECIALTY_CREATED,
      AuditAction.SPECIALTY_UPDATED,
      AuditAction.SPECIALTY_DEACTIVATED,
      AuditAction.SPECIALTY_REACTIVATED,
      AuditAction.CONSULTATION_ROOM_CREATED,
      AuditAction.CONSULTATION_ROOM_UPDATED,
      AuditAction.CONSULTATION_ROOM_DEACTIVATED,
      AuditAction.CONSULTATION_ROOM_REACTIVATED,
    ];
    for (const action of catalogAuditActions) {
      const auditRes = await request(app)
        .get(`/api/v1/admin/audit-logs?action=${action}&limit=5`)
        .set('Cookie', admin.cookieHeader);
      expect(auditRes.status, `audit query for ${action}`).toBe(200);
      expect(auditRes.body.items.length, `events for ${action}`).toBeGreaterThanOrEqual(1);
      expect(auditRes.body.items.every((item: { action: string }) => item.action === action)).toBe(
        true,
      );
    }
  }, 20_000);

  it('H01: preserves seed IDs and edits after renaming codes and names and deactivating a specialty', async () => {
    const specialty = await db.prisma.specialty.findFirstOrThrow({ where: { code: 'MED-GEN' } });
    const room = await db.prisma.consultationRoom.findFirstOrThrow({ where: { code: 'CONS-101' } });
    const before = [await db.prisma.specialty.count(), await db.prisma.consultationRoom.count()];
    const deactivatedAt = new Date(currentTimeMs);
    await db.prisma.consultationRoom.updateMany({
      where: { specialtyId: specialty.id },
      data: { isActive: false, deactivatedAt },
    });
    const editedRoom = await db.prisma.consultationRoom.update({
      where: { id: room.id },
      data: {
        code: 'REV-101',
        codeNormalized: 'REV-101',
        name: 'Consultorio editado',
        nameNormalized: 'consultorio editado',
        internalLocation: 'Pabellón sintético actualizado',
      },
    });
    const editedSpecialty = await db.prisma.specialty.update({
      where: { id: specialty.id },
      data: {
        code: 'REV-MED',
        codeNormalized: 'REV-MED',
        name: 'Especialidad editada',
        nameNormalized: 'especialidad editada',
        isActive: false,
        deactivatedAt,
      },
    });

    await seedSyntheticData(db.prisma);
    await seedSyntheticData(db.prisma);

    expect([await db.prisma.specialty.count(), await db.prisma.consultationRoom.count()]).toEqual(
      before,
    );
    expect(await db.prisma.specialty.findUnique({ where: { id: specialty.id } })).toEqual(
      editedSpecialty,
    );
    expect(await db.prisma.consultationRoom.findUnique({ where: { id: room.id } })).toEqual(
      editedRoom,
    );
    expect(
      await db.prisma.consultationRoom.count({
        where: { isActive: true, specialty: { isActive: false } },
      }),
    ).toBe(0);
  });

  it('H02: audits prohibited deletes with canonical UUIDs or a null target only', async () => {
    const actor = await createActorSession({
      prefix: 'deny-delete-id',
      roleCode: RoleCode.ADMIN_SEGURIDAD,
      authLevel: AuthLevel.MFA_VERIFIED,
    });
    const uuid = randomUUID();
    for (const resource of ['specialties', 'consultation-rooms']) {
      for (const entry of [
        { input: uuid.toUpperCase(), target: uuid },
        { input: 'invalid-id', target: null },
        { input: 'x'.repeat(256), target: null },
        { input: 'synthetic-confidential-fixture-' + randomUUID(), target: null },
      ]) {
        const correlationId = randomUUID();
        await request(app)
          .delete('/api/v1/admin/' + resource + '/' + entry.input)
          .set('Origin', ALLOWED_WEB_ORIGIN)
          .set('Cookie', actor.cookieHeader)
          .set('X-CSRF-Token', actor.csrfToken)
          .set('X-Correlation-Id', correlationId)
          .expect(403);
        const rows = await db.prisma.securityAuditLog.findMany({ where: { correlationId } });
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          actorAccountId: actor.account.id,
          action: AuditAction.AUTHORIZATION_DENIED,
          outcome: AuditOutcome.DENIED,
          targetId: entry.target,
        });
      }
    }
  });

  it('H03: restricts institutional contacts to synthetic email and reserved fictional telephone numbers', async () => {
    const actor = await createActorSession({
      prefix: 'contact-policy',
      roleCode: RoleCode.ADMIN_SEGURIDAD,
      authLevel: AuthLevel.MFA_VERIFIED,
    });
    const original = await db.prisma.hraEstablishment.findUniqueOrThrow({
      where: { singletonKey: 1 },
    });
    function put(contactChannel: string) {
      return request(app)
        .put('/api/v1/admin/establishment')
        .set('Origin', ALLOWED_WEB_ORIGIN)
        .set('Cookie', actor.cookieHeader)
        .set('X-CSRF-Token', actor.csrfToken)
        .send({
          name: original.name,
          address: original.address,
          generalHours: original.generalHours,
          operationalStatus: original.operationalStatus,
          contactChannel,
        });
    }
    for (const contact of [
      'institution@outside.invalid',
      'mesa@synthetic.hra.local.outside.invalid',
      'mesa..ayuda@synthetic.hra.local',
      'no es un contacto',
      '+1 212-555-0200',
      '+1--212-555-0100',
    ]) {
      await put(contact).expect(400);
    }
    expect(await db.prisma.hraEstablishment.findUnique({ where: { singletonKey: 1 } })).toEqual(
      original,
    );
    await put('+1 212-555-0100').expect(200);
    await put('mesa@qa.synthetic.hra.local').expect(200);
    await put(original.contactChannel).expect(200);
  });
});
