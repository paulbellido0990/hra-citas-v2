import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseEnv } from '../../src/config/env.js';
import { AuditAction, AuditOutcome } from '../../src/generated/prisma/client.js';
import { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import { createDatabaseContext, type DatabaseContext } from '../../src/shared/db/prisma.js';
import { runWithCorrelationId } from '../../src/shared/observability/correlation.js';
import {
  createPostgresAbuseProtectionStore,
  type PostgresAbuseProtectionStore,
} from '../../src/shared/security/abuse-protection.js';

dotenv.config({ path: path.resolve(import.meta.dirname, '../../../../.env') });

const API_DIR = path.resolve(import.meta.dirname, '../..');
const ISOLATED_DB_PREFIX = 'hra_test_abuse_';
const VALID_HEX_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function buildDatabaseUrl(baseUrl: string, databaseName: string): string {
  const parsed = new URL(baseUrl);
  parsed.pathname = `/${databaseName}`;
  parsed.searchParams.delete('schema');
  return parsed.toString();
}

describe('PostgresAbuseProtectionStore thresholds, concurrency & privacy (T010)', () => {
  const baseDatabaseUrl = process.env.DATABASE_URL;
  if (!baseDatabaseUrl) {
    throw new Error('DATABASE_URL es obligatorio para ejecutar las pruebas reales de PostgreSQL.');
  }

  const isolatedDbName = `${ISOLATED_DB_PREFIX}${Date.now()}_${randomBytes(3).toString('hex')}`;
  const adminUrl = buildDatabaseUrl(baseDatabaseUrl, 'postgres');
  const isolatedUrl = buildDatabaseUrl(baseDatabaseUrl, isolatedDbName);

  let db: DatabaseContext;
  let storeInstanceA: PostgresAbuseProtectionStore;
  let storeInstanceB: PostgresAbuseProtectionStore;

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
    const auditRepo = new AuditRepository(db.prisma);
    const env = parseEnv({
      NODE_ENV: 'test',
      DATABASE_URL: isolatedUrl,
      CSRF_SECRET: 's'.repeat(32),
      MFA_ENCRYPTION_KEY: VALID_HEX_KEY,
    });

    // Dos instancias independientes compartiendo únicamente PostgreSQL (simula réplicas sin estado)
    storeInstanceA = createPostgresAbuseProtectionStore(env, db.pool, auditRepo);
    storeInstanceB = createPostgresAbuseProtectionStore(env, db.pool, auditRepo);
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

  it('shares the MFA budget across pool and transaction and discards a rolled-back block', async () => {
    const subjectKey = randomUUID();
    for (let attempt = 1; attempt <= 4; attempt++) {
      expect(await storeInstanceA.consumeAttempt({ policy: 'mfa', subjectKey })).toMatchObject({
        allowed: true,
        attempts: attempt,
      });
    }
    const abort = new Error('Synthetic revocation rollback');
    const input = { policy: 'mfa' as const, subjectKey };
    await expect(
      db.prisma.$transaction(async (tx) => {
        expect(await storeInstanceB.consumeAttempt(input, tx)).toMatchObject({
          allowed: false,
          attempts: 5,
          threshold: 5,
        });
        expect(await storeInstanceB.isBlocked('mfa', subjectKey, tx)).toMatchObject({
          blocked: true,
        });
        expect(await storeInstanceA.isBlocked('mfa', subjectKey)).toEqual({ blocked: false });
        throw abort;
      }),
    ).rejects.toBe(abort);

    expect(await storeInstanceA.isBlocked('mfa', subjectKey)).toEqual({ blocked: false });
    const committed = await db.prisma.$transaction((tx) =>
      storeInstanceB.consumeAttempt(input, tx),
    );
    expect(committed).toMatchObject({ allowed: false, attempts: 5, threshold: 5 });
    expect(committed.retryAfterSeconds).toBeGreaterThan(0);
    expect(await storeInstanceA.isBlocked('mfa', subjectKey)).toMatchObject({ blocked: true });
  });
  it('blocks immediately upon reaching threshold (login=5, recovery_request=3, mfa=5) and audits ABUSE_LIMIT_TRIGGERED', async () => {
    const loginCorrelation = randomUUID();
    const subjectEmail = 'paciente.abuse@synthetic.hra.local';
    const subjectIp = '198.51.100.42';

    // Attempts 1..4 allowed across alternating instances A & B
    for (let i = 1; i <= 4; i++) {
      const store = i % 2 === 1 ? storeInstanceA : storeInstanceB;
      const res = await store.consumeAttempt({
        policy: 'login',
        subjectKey: `${subjectEmail}|${subjectIp}`,
        ipAddress: subjectIp,
        correlationId: loginCorrelation,
      });
      expect(res.allowed).toBe(true);
      expect(res.attempts).toBe(i);
    }

    // Still NOT blocked before reaching threshold=5
    expect((await storeInstanceA.isBlocked('login', `${subjectEmail}|${subjectIp}`)).blocked).toBe(
      false,
    );

    // Attempt 5 reaches threshold=5 -> MUST block immediately and write audit log
    const fifth = await runWithCorrelationId(loginCorrelation, () =>
      storeInstanceB.consumeAttempt({
        policy: 'login',
        subjectKey: `${subjectEmail}|${subjectIp}`,
        ipAddress: subjectIp,
      }),
    );
    expect(fifth.allowed).toBe(false);
    expect(fifth.attempts).toBe(5);
    expect(fifth.threshold).toBe(5);
    expect(fifth.retryAfterSeconds).toBeGreaterThan(0);

    // Instance A immediately observes the shared block in PostgreSQL and clears it on reset()
    const blockedStatus = await storeInstanceA.isBlocked('login', `${subjectEmail}|${subjectIp}`);
    expect(blockedStatus.blocked).toBe(true);
    expect(blockedStatus.retryAfterSeconds).toBeGreaterThan(0);

    await storeInstanceB.reset('login', `${subjectEmail}|${subjectIp}`);
    expect((await storeInstanceA.isBlocked('login', `${subjectEmail}|${subjectIp}`)).blocked).toBe(
      false,
    );

    const loginAudit = await db.prisma.securityAuditLog.findMany({
      where: { correlationId: loginCorrelation, action: AuditAction.ABUSE_LIMIT_TRIGGERED },
    });
    expect(loginAudit).toHaveLength(1);
    expect(loginAudit[0]?.outcome).toBe(AuditOutcome.BLOCKED);
    expect(loginAudit[0]?.reasonCode).toBe('ABUSE_THRESHOLD_REACHED');
    expect(loginAudit[0]?.metadata).toEqual({
      scope: 'login',
      attempt: 5,
      threshold: 5,
      windowMinutes: 15,
      blockMinutes: 15,
    });

    // recovery_request threshold=3: 1 & 2 allowed, 3rd blocked immediately
    const recCorrelation = randomUUID();
    expect(
      (
        await storeInstanceA.consumeAttempt({
          policy: 'recovery_request',
          subjectKey: 'recovery.target@synthetic.hra.local',
          correlationId: recCorrelation,
        })
      ).allowed,
    ).toBe(true);
    expect(
      (
        await storeInstanceB.consumeAttempt({
          policy: 'recovery_request',
          subjectKey: 'recovery.target@synthetic.hra.local',
          correlationId: recCorrelation,
        })
      ).allowed,
    ).toBe(true);
    const recThird = await storeInstanceA.consumeAttempt({
      policy: 'recovery_request',
      subjectKey: 'recovery.target@synthetic.hra.local',
      correlationId: recCorrelation,
    });
    expect(recThird.allowed).toBe(false);
    expect(recThird.threshold).toBe(3);

    // Ensure rate_limits keys never contain raw PII, emails, IPs, or DNI
    const rows = await db.pool.query<{ key: string }>('SELECT key FROM rate_limits');
    expect(rows.rows.length).toBeGreaterThan(0);
    for (const row of rows.rows) {
      expect(row.key).not.toContain('paciente.abuse');
      expect(row.key).not.toContain('synthetic.hra.local');
      expect(row.key).not.toContain('198.51.100.42');
      expect(row.key).toMatch(/^[a-z_]+:[0-9a-f]{64}$/);
    }
  });

  it('enforces exact atomic threshold under concurrent burst across multiple store instances', async () => {
    const burstSubject = `burst-${randomUUID()}@synthetic.hra.local`;
    const burstResults = await Promise.all(
      Array.from({ length: 10 }, (_, idx) => {
        const store = idx % 2 === 0 ? storeInstanceA : storeInstanceB;
        return store.consumeAttempt({
          policy: 'mfa',
          subjectKey: burstSubject,
          ipAddress: '127.0.0.1',
          correlationId: randomUUID(),
        });
      }),
    );

    const allowedCount = burstResults.filter((r) => r.allowed).length;
    const blockedCount = burstResults.filter((r) => !r.allowed).length;

    // mfa threshold=5 -> exactly 4 allowed, attempt #5..#10 (6 total) blocked
    expect(allowedCount).toBe(4);
    expect(blockedCount).toBe(6);
  });
});
