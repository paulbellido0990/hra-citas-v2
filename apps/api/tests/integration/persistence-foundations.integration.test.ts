import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  HRA_PERMISSIONS,
  HRA_ROLE_PERMISSIONS,
  HRA_ROLES,
  SYNTHETIC_CONSULTATION_ROOMS,
  SYNTHETIC_HOSPITAL_RECORDS,
  SYNTHETIC_SPECIALTIES,
  seedSyntheticData,
} from '../../prisma/seeds/synthetic.seed.js';
import {
  AuditAction,
  AuditOutcome,
  AuthLevel,
  RoleCode,
  TokenPurpose,
} from '../../src/generated/prisma/client.js';
import { createDatabaseContext, type DatabaseContext } from '../../src/shared/db/prisma.js';

dotenv.config({ path: path.resolve(import.meta.dirname, '../../../../.env') });

const API_DIR = path.resolve(import.meta.dirname, '../..');
const ISOLATED_DB_PREFIX = 'hra_test_isolated_';

function buildDatabaseUrl(baseUrl: string, databaseName: string): string {
  const parsed = new URL(baseUrl);
  parsed.pathname = `/${databaseName}`;
  parsed.searchParams.delete('schema');
  return parsed.toString();
}

describe('PostgreSQL persistence foundations (isolated empty database)', () => {
  const baseDatabaseUrl = process.env.DATABASE_URL;
  if (!baseDatabaseUrl) {
    throw new Error('DATABASE_URL es obligatorio para ejecutar las pruebas reales de PostgreSQL.');
  }

  const isolatedDbName = `${ISOLATED_DB_PREFIX}${Date.now()}_${randomBytes(3).toString('hex')}`;
  const adminUrl = buildDatabaseUrl(baseDatabaseUrl, 'postgres');
  const isolatedUrl = buildDatabaseUrl(baseDatabaseUrl, isolatedDbName);

  let db: DatabaseContext;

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
      env: {
        ...process.env,
        DATABASE_URL: isolatedUrl,
      },
      stdio: 'pipe',
    });

    db = createDatabaseContext(isolatedUrl);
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

  it('applies initial migration cleanly and seeds synthetic HRA data idempotently', async () => {
    await seedSyntheticData(db.prisma);
    await seedSyntheticData(db.prisma);

    const [
      roles,
      permissions,
      rolePermissions,
      hospitalRecords,
      digitalAccounts,
      establishments,
      specialties,
      rooms,
    ] = await Promise.all([
      db.prisma.role.findMany({ orderBy: { code: 'asc' } }),
      db.prisma.permission.findMany(),
      db.prisma.rolePermission.findMany(),
      db.prisma.hospitalRecord.findMany({ orderBy: { syntheticDni: 'asc' } }),
      db.prisma.digitalAccount.findMany(),
      db.prisma.hraEstablishment.findMany(),
      db.prisma.specialty.findMany(),
      db.prisma.consultationRoom.findMany(),
    ]);

    const expectedRolePermissions = Object.values(HRA_ROLE_PERMISSIONS).reduce(
      (sum, list) => sum + list.length,
      0,
    );

    expect(roles).toHaveLength(HRA_ROLES.length);
    expect(permissions).toHaveLength(HRA_PERMISSIONS.length);
    expect(rolePermissions).toHaveLength(expectedRolePermissions);
    expect(hospitalRecords).toHaveLength(SYNTHETIC_HOSPITAL_RECORDS.length);
    expect(hospitalRecords.every((r) => r.isSynthetic)).toBe(true);
    // Separación estricta: las semillas de hospital_records no crean cuentas digitales automáticamente
    expect(digitalAccounts).toHaveLength(0);

    // Semillas SPEC-002 idempotentes y sin sobrescritura de cambios administrativos
    expect(establishments).toHaveLength(1);
    expect(specialties).toHaveLength(SYNTHETIC_SPECIALTIES.length);
    expect(rooms).toHaveLength(SYNTHETIC_CONSULTATION_ROOMS.length);

    const customHours = 'Lunes a Viernes 08:00 - 16:00 (Editado Admin)';
    await db.prisma.hraEstablishment.update({
      where: { singletonKey: 1 },
      data: { generalHours: customHours },
    });
    const inactiveSpecialty = specialties.find((s) => s.codeNormalized === 'GIN-OBS')!;
    const deactivatedAt = new Date();
    await db.prisma.specialty.update({
      where: { id: inactiveSpecialty.id },
      data: { isActive: false, deactivatedAt },
    });

    await seedSyntheticData(db.prisma);

    const refreshedEst = await db.prisma.hraEstablishment.findUniqueOrThrow({
      where: { singletonKey: 1 },
    });
    const refreshedSpec = await db.prisma.specialty.findUniqueOrThrow({
      where: { id: inactiveSpecialty.id },
    });
    expect(refreshedEst.generalHours).toBe(customHours);
    expect(refreshedSpec.isActive).toBe(false);
    expect(refreshedSpec.deactivatedAt).not.toBeNull();
  });

  it('enforces case-insensitive email uniqueness and domain unique constraints', async () => {
    const account = await db.prisma.digitalAccount.create({
      data: {
        email: 'Paciente.Uno@synthetic.hra.local',
        passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$synthetic$hash',
      },
    });

    await expect(
      db.prisma.digitalAccount.create({
        data: {
          email: 'paciente.uno@synthetic.hra.local',
          passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$synthetic$hash2',
        },
      }),
    ).rejects.toThrow();

    await expect(
      db.prisma.hospitalRecord.create({
        data: {
          syntheticDni: '90000001',
          hraHistoryCode: 'HRA-SYN-9999',
          fullName: 'Duplicado DNI',
        },
      }),
    ).rejects.toThrow();

    const tokenHash = 'a'.repeat(64);
    await db.prisma.session.create({
      data: {
        accountId: account.id,
        tokenHash,
        authLevel: AuthLevel.STANDARD,
        idleExpiresAt: new Date(Date.now() + 30 * 60_000),
        absoluteExpiresAt: new Date(Date.now() + 8 * 3600_000),
        ipAddress: '127.0.0.1',
      },
    });

    await expect(
      db.prisma.session.create({
        data: {
          accountId: account.id,
          tokenHash,
          authLevel: AuthLevel.STANDARD,
          idleExpiresAt: new Date(Date.now() + 30 * 60_000),
          absoluteExpiresAt: new Date(Date.now() + 8 * 3600_000),
        },
      }),
    ).rejects.toThrow();
  });

  it('enforces foreign keys, composite keys, and field constraints', async () => {
    const nonexistentUuid = randomUUID();

    await expect(
      db.prisma.oneTimeToken.create({
        data: {
          accountId: nonexistentUuid,
          purpose: TokenPurpose.CONTACT_VERIFICATION,
          tokenHash: 'b'.repeat(64),
          expiresAt: new Date(Date.now() + 30 * 60_000),
        },
      }),
    ).rejects.toThrow();

    const account = await db.prisma.digitalAccount.create({
      data: {
        email: 'fk.test@synthetic.hra.local',
        passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$synthetic$hash',
      },
    });
    const adminRole = await db.prisma.role.findUniqueOrThrow({
      where: { code: RoleCode.ADMIN_SEGURIDAD },
    });
    const hospitalRecord = await db.prisma.hospitalRecord.findFirstOrThrow();

    await db.prisma.accountRole.create({
      data: {
        accountId: account.id,
        roleId: adminRole.id,
      },
    });

    // Composite PK prevents duplicate (account_id, role_id)
    await expect(
      db.prisma.accountRole.create({
        data: {
          accountId: account.id,
          roleId: adminRole.id,
        },
      }),
    ).rejects.toThrow();

    // Explicit link + RESTRICT on referenced account
    await db.prisma.accountHospitalLink.create({
      data: {
        accountId: account.id,
        hospitalRecordId: hospitalRecord.id,
        linkedByAccountId: account.id,
        reason: 'Validación administrativa sintética de integridad referencial',
      },
    });

    await expect(
      db.prisma.digitalAccount.delete({
        where: { id: account.id },
      }),
    ).rejects.toThrow();

    // VARCHAR(16) length constraint on synthetic_dni
    await expect(
      db.prisma.hospitalRecord.create({
        data: {
          syntheticDni: '9'.repeat(20),
          hraHistoryCode: 'HRA-SYN-0099',
          fullName: 'DNI demasiado largo',
        },
      }),
    ).rejects.toThrow();

    // Idempotency composite key uniqueness
    await db.prisma.idempotencyRecord.create({
      data: {
        idempotencyKey: 'idem-key-1234567890',
        actorAccountId: account.id,
        operation: 'UPDATE_ROLES',
        requestHash: 'c'.repeat(64),
        responseStatus: 200,
        responseBody: { ok: true },
        expiresAt: new Date(Date.now() + 3600_000),
      },
    });

    await expect(
      db.prisma.idempotencyRecord.create({
        data: {
          idempotencyKey: 'idem-key-1234567890',
          actorAccountId: account.id,
          operation: 'UPDATE_ROLES',
          requestHash: 'd'.repeat(64),
          responseStatus: 200,
          responseBody: { ok: true },
          expiresAt: new Date(Date.now() + 3600_000),
        },
      }),
    ).rejects.toThrow();
  });

  it('enforces append-only immutability on security_audit_logs via PostgreSQL trigger', async () => {
    const correlationId = randomUUID();
    const entry = await db.prisma.securityAuditLog.create({
      data: {
        correlationId,
        action: AuditAction.ACCOUNT_REGISTERED,
        targetResource: 'digital_account',
        outcome: AuditOutcome.SUCCESS,
        reasonCode: 'SYNTHETIC_TEST',
        ipAddress: '127.0.0.1',
        metadata: { source: 'persistence-test' },
      },
    });

    await expect(
      db.pool.query('UPDATE security_audit_logs SET reason_code = $1 WHERE id = $2', [
        'TAMPERED',
        entry.id,
      ]),
    ).rejects.toThrow(/security_audit_logs is append-only/);

    await expect(
      db.pool.query('DELETE FROM security_audit_logs WHERE id = $1', [entry.id]),
    ).rejects.toThrow(/security_audit_logs is append-only/);

    const persisted = await db.prisma.securityAuditLog.findUnique({
      where: { id: entry.id },
    });
    expect(persisted?.reasonCode).toBe('SYNTHETIC_TEST');
    expect(persisted?.correlationId).toBe(correlationId);
  });
});
