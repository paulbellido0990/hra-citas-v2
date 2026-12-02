import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditAction, AuditOutcome } from '../../src/generated/prisma/client.js';
import { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import { createDatabaseContext, type DatabaseContext } from '../../src/shared/db/prisma.js';
import { runWithCorrelationId } from '../../src/shared/observability/correlation.js';

dotenv.config({ path: path.resolve(import.meta.dirname, '../../../../.env') });

const API_DIR = path.resolve(import.meta.dirname, '../..');
const ISOLATED_DB_PREFIX = 'hra_test_audit_';

function buildDatabaseUrl(baseUrl: string, databaseName: string): string {
  const parsed = new URL(baseUrl);
  parsed.pathname = `/${databaseName}`;
  parsed.searchParams.delete('schema');
  return parsed.toString();
}

describe('AuditRepository transactional and post-rollback persistence (T008)', () => {
  const baseDatabaseUrl = process.env.DATABASE_URL;
  if (!baseDatabaseUrl) {
    throw new Error('DATABASE_URL es obligatorio para ejecutar las pruebas reales de PostgreSQL.');
  }

  const isolatedDbName = `${ISOLATED_DB_PREFIX}${Date.now()}_${randomBytes(3).toString('hex')}`;
  const adminUrl = buildDatabaseUrl(baseDatabaseUrl, 'postgres');
  const isolatedUrl = buildDatabaseUrl(baseDatabaseUrl, isolatedDbName);

  let db: DatabaseContext;
  let auditRepo: AuditRepository;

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
    auditRepo = new AuditRepository(db.prisma);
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

  it('commits SUCCESS audit atomically inside business transaction with ALS correlationId and allowlisted metadata', async () => {
    const correlationId = randomUUID();

    const accountId = await runWithCorrelationId(correlationId, async () =>
      db.prisma.$transaction(async (tx) => {
        const account = await tx.digitalAccount.create({
          data: {
            email: 'audit.success@synthetic.hra.local',
            passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$synthetic$hash',
          },
        });

        await auditRepo.recordSuccessInTransaction(tx, {
          action: AuditAction.ACCOUNT_REGISTERED,
          targetResource: 'digital_account',
          targetId: account.id,
          actorAccountId: account.id,
          ipAddress: '127.0.0.1',
          metadata: {
            channel: 'synthetic_email',
            scope: 'register',
            freeText: 'texto libre excluido',
            email: 'audit.success@synthetic.hra.local',
            password: 'LeakMustBeRemoved!123',
            rawToken: 'raw-token-removed',
            secretBase32: 'JBSWY3DPEHPK3PXP',
          },
        });

        return account.id;
      }),
    );

    const logs = await db.prisma.securityAuditLog.findMany({
      where: { correlationId },
    });

    expect(logs).toHaveLength(1);
    expect(logs[0]?.outcome).toBe(AuditOutcome.SUCCESS);
    expect(logs[0]?.targetId).toBe(accountId);
    expect(logs[0]?.metadata).toEqual({ channel: 'synthetic_email', scope: 'register' });
  });

  it('persists only structured SPEC-008 evidence and rolls it back with its pg transaction', async () => {
    const correlationId = randomUUID();
    const caller = await db.prisma.digitalAccount.create({
      data: { email: 'report-audit@synthetic.hra.local', passwordHash: 'synthetic-test-only' },
    });
    const client = await db.pool.connect();
    const metadata = {
      scope: 'reports',
      reportVariant: 'FILTER_OPTIONS',
      reportFamily: 'referrals',
      reportDimension: 'origin',
      reportCount: 1,
      reportFilterFields: ['origin'],
      seal: 'synthetic-audit-seal',
      file: 'synthetic-audit-file',
      origin: 'synthetic-private-filter-value',
    };
    const event = {
      action: AuditAction.REPORT_QUERIED,
      targetResource: 'reports',
      actorAccountId: caller.id,
      correlationId,
      metadata,
    };
    try {
      await client.query('BEGIN');
      await auditRepo.recordPgSuccessInTransaction(client, event);
      await client.query('ROLLBACK');
      expect(await db.prisma.securityAuditLog.count({ where: { correlationId } })).toBe(0);
      await client.query('BEGIN');
      await auditRepo.recordPgSuccessInTransaction(client, event);
      await client.query('COMMIT');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    const records = await db.prisma.securityAuditLog.findMany({ where: { correlationId } });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      actorAccountId: caller.id,
      outcome: AuditOutcome.SUCCESS,
      ipAddress: null,
    });
    expect(records[0]?.metadata).toEqual({
      scope: 'reports',
      reportVariant: 'FILTER_OPTIONS',
      reportFamily: 'referrals',
      reportDimension: 'origin',
      reportCount: 1,
      reportFilterFields: ['origin'],
    });
    await expect(
      db.prisma.$transaction((tx) =>
        auditRepo.recordSuccessInTransaction(tx, {
          ...event,
          metadata: { scope: 'reports', reportVariant: 'synthetic-private-value' },
        }),
      ),
    ).rejects.toThrow();
    expect(await db.prisma.securityAuditLog.count({ where: { correlationId } })).toBe(1);
  });

  it('persists FAILED/DENIED/BLOCKED audit independently after business transaction rollback', async () => {
    const correlationId = randomUUID();

    await runWithCorrelationId(correlationId, async () => {
      try {
        await db.prisma.$transaction(async (tx) => {
          await tx.digitalAccount.create({
            data: {
              email: 'rollback.target@synthetic.hra.local',
              passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$synthetic$hash',
            },
          });

          throw new Error('SIMULATED_BUSINESS_ROLLBACK');
        });
      } catch {
        await auditRepo.recordNonSuccessIndependent({
          action: AuditAction.CONTACT_VERIFICATION_FAILED,
          targetResource: 'digital_account',
          outcome: AuditOutcome.FAILED,
          reasonCode: 'TOKEN_REUSED_OR_EXPIRED',
          ipAddress: '127.0.0.1',
          metadata: {
            scope: 'verify_contact',
            attempt: 2,
            freeTextComment: 'debe excluirse por lista blanca',
            verificationCode: 'should-be-stripped',
          },
        });
      }
    });

    const rolledBackAccount = await db.prisma.digitalAccount.findUnique({
      where: { email: 'rollback.target@synthetic.hra.local' },
    });
    expect(rolledBackAccount).toBeNull();

    const persistedLogs = await db.prisma.securityAuditLog.findMany({
      where: { correlationId },
    });
    expect(persistedLogs).toHaveLength(1);
    expect(persistedLogs[0]?.outcome).toBe(AuditOutcome.FAILED);
    expect(persistedLogs[0]?.reasonCode).toBe('TOKEN_REUSED_OR_EXPIRED');
    expect(persistedLogs[0]?.metadata).toEqual({ scope: 'verify_contact', attempt: 2 });

    await expect(
      db.pool.query('DELETE FROM security_audit_logs WHERE id = $1', [persistedLogs[0]?.id]),
    ).rejects.toThrow(/security_audit_logs is append-only/);
  });
});
