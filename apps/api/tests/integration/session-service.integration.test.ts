import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseEnv } from '../../src/config/env.js';
import {
  AccountStatus,
  AuditAction,
  AuditOutcome,
  AuthLevel,
  MfaStatus,
  RoleCode,
  SessionStatus,
} from '../../src/generated/prisma/client.js';
import { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import {
  SessionError,
  createSessionService,
  type SessionService,
} from '../../src/modules/auth/session.service.js';
import { createDatabaseContext, type DatabaseContext } from '../../src/shared/db/prisma.js';
import { runWithCorrelationId } from '../../src/shared/observability/correlation.js';
import { hashOpaqueToken } from '../../src/shared/security/tokens.js';

dotenv.config({ path: path.resolve(import.meta.dirname, '../../../../.env') });

const API_DIR = path.resolve(import.meta.dirname, '../..');
const ISOLATED_DB_PREFIX = 'hra_test_sessions_';
const VALID_HEX_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

function buildDatabaseUrl(baseUrl: string, databaseName: string): string {
  const parsed = new URL(baseUrl);
  parsed.pathname = `/${databaseName}`;
  parsed.searchParams.delete('schema');
  return parsed.toString();
}

describe('SessionService revocable sessions on PostgreSQL (T013)', () => {
  const baseDatabaseUrl = process.env.DATABASE_URL;
  if (!baseDatabaseUrl) {
    throw new Error('DATABASE_URL es obligatorio para ejecutar las pruebas reales de PostgreSQL.');
  }

  const isolatedDbName = `${ISOLATED_DB_PREFIX}${Date.now()}_${randomBytes(3).toString('hex')}`;
  const adminUrl = buildDatabaseUrl(baseDatabaseUrl, 'postgres');
  const isolatedUrl = buildDatabaseUrl(baseDatabaseUrl, isolatedDbName);

  let db: DatabaseContext;
  let auditRepo: AuditRepository;
  let parsedTestEnv: ReturnType<typeof parseEnv>;
  let currentTimeMs = Date.parse('2026-11-28T12:00:00.000Z');
  let sessionService: SessionService;

  const setClock = (isoOrMs: string | number) => {
    currentTimeMs = typeof isoOrMs === 'string' ? Date.parse(isoOrMs) : isoOrMs;
  };
  const advanceClock = (deltaMs: number) => {
    currentTimeMs += deltaMs;
  };

  async function waitForLockWaiter(timeoutMs = 5_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const res = await db.pool.query<{ waiting: string }>(
        `SELECT COUNT(*)::text AS waiting
         FROM pg_stat_activity
         WHERE datname = current_database()
           AND pid <> pg_backend_pid()
           AND wait_event_type = 'Lock'`,
      );
      if (Number(res.rows[0]?.waiting ?? '0') > 0) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    throw new Error('No se observó el bloqueo esperado en PostgreSQL dentro del límite de tiempo.');
  }

  async function createSyntheticAccount(options: {
    prefix: string;
    status?: AccountStatus;
    mfaStatus?: MfaStatus;
    roleCode?: RoleCode;
  }) {
    const email = `${options.prefix}.${randomBytes(4).toString('hex')}@synthetic.hra.local`;
    const account = await db.prisma.digitalAccount.create({
      data: {
        email,
        passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$syntheticSaltValue$syntheticHashValue',
        status: options.status ?? AccountStatus.ACTIVE,
        contactVerifiedAt:
          (options.status ?? AccountStatus.ACTIVE) === AccountStatus.PENDING_VERIFICATION
            ? null
            : new Date(currentTimeMs),
        mfaStatus: options.mfaStatus ?? MfaStatus.NOT_REQUIRED,
      },
    });

    if (options.roleCode) {
      const role = await db.prisma.role.upsert({
        where: { code: options.roleCode },
        update: {},
        create: {
          code: options.roleCode,
          description: `Rol sintético ${options.roleCode}`,
          isPrivileged: options.roleCode !== RoleCode.PACIENTE,
        },
      });
      await db.prisma.accountRole.create({
        data: {
          accountId: account.id,
          roleId: role.id,
        },
      });
    }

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

    db = createDatabaseContext(isolatedUrl);
    auditRepo = new AuditRepository(db.prisma);
    parsedTestEnv = parseEnv({
      NODE_ENV: 'test',
      DATABASE_URL: isolatedUrl,
      CSRF_SECRET: 's'.repeat(32),
      MFA_ENCRYPTION_KEY: VALID_HEX_KEY,
    });

    sessionService = createSessionService(
      parsedTestEnv,
      db.prisma,
      auditRepo,
      () => new Date(currentTimeMs),
    );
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

  it('creates STANDARD, MFA_PENDING, and MFA_VERIFIED sessions storing only SHA-256 token_hash and rejecting inactive accounts', async () => {
    setClock('2026-11-28T12:00:00.000Z');
    const activePatient = await createSyntheticAccount({
      prefix: 'std',
      roleCode: RoleCode.PACIENTE,
    });
    const activeAdmin = await createSyntheticAccount({
      prefix: 'adm',
      mfaStatus: MfaStatus.ENABLED,
      roleCode: RoleCode.ADMIN_SEGURIDAD,
    });
    const pendingAccount = await createSyntheticAccount({
      prefix: 'pending',
      status: AccountStatus.PENDING_VERIFICATION,
    });
    const suspendedAccount = await createSyntheticAccount({
      prefix: 'suspended',
      status: AccountStatus.SUSPENDED,
    });

    const std = await sessionService.createSession({
      accountId: activePatient.id,
      authLevel: AuthLevel.STANDARD,
      ipAddress: '127.0.0.1',
      userAgent: 'Vitest-Standard-Client/1.0',
    });
    const mfaPending = await sessionService.createSession({
      accountId: activeAdmin.id,
      authLevel: AuthLevel.MFA_PENDING,
      ipAddress: '127.0.0.1',
    });
    const mfaVerified = await sessionService.createSession({
      accountId: activeAdmin.id,
      authLevel: AuthLevel.MFA_VERIFIED,
      ipAddress: '127.0.0.1',
    });

    // DB persists ONLY SHA-256 hash, never rawToken
    for (const item of [std, mfaPending, mfaVerified]) {
      expect(item.session.tokenHash).toBe(hashOpaqueToken(item.rawToken));
      expect(item.session.tokenHash).not.toBe(item.rawToken);
      expect(item.session.tokenHash).toMatch(/^[0-9a-f]{64}$/);
      expect(item.session.status).toBe(SessionStatus.ACTIVE);
    }

    const rawRows = await db.pool.query<{ row_text: string }>(
      'SELECT row_to_json(sessions)::text AS row_text FROM sessions WHERE id = ANY($1::uuid[])',
      [[std.session.id, mfaPending.session.id, mfaVerified.session.id]],
    );
    const combinedDbDump = rawRows.rows.map((r) => r.row_text).join('\n');
    expect(combinedDbDump).not.toContain(std.rawToken);
    expect(combinedDbDump).not.toContain(mfaPending.rawToken);
    expect(combinedDbDump).not.toContain(mfaVerified.rawToken);

    // Exact canonical TTLs from research.md §2
    expect(std.session.idleExpiresAt.getTime() - std.session.createdAt.getTime()).toBe(
      30 * MINUTE_MS,
    );
    expect(std.session.absoluteExpiresAt.getTime() - std.session.createdAt.getTime()).toBe(
      8 * HOUR_MS,
    );
    expect(
      mfaPending.session.idleExpiresAt.getTime() - mfaPending.session.createdAt.getTime(),
    ).toBe(5 * MINUTE_MS);
    expect(
      mfaPending.session.absoluteExpiresAt.getTime() - mfaPending.session.createdAt.getTime(),
    ).toBe(5 * MINUTE_MS);
    expect(
      mfaVerified.session.idleExpiresAt.getTime() - mfaVerified.session.createdAt.getTime(),
    ).toBe(15 * MINUTE_MS);
    expect(
      mfaVerified.session.absoluteExpiresAt.getTime() - mfaVerified.session.createdAt.getTime(),
    ).toBe(4 * HOUR_MS);

    // Rejects inactive accounts
    await expect(
      sessionService.createSession({
        accountId: pendingAccount.id,
        authLevel: AuthLevel.STANDARD,
      }),
    ).rejects.toMatchObject({ code: 'ACCOUNT_INACTIVE' });

    await expect(
      sessionService.createSession({
        accountId: suspendedAccount.id,
        authLevel: AuthLevel.STANDARD,
      }),
    ).rejects.toMatchObject({ code: 'ACCOUNT_INACTIVE' });
  });

  it('renews sliding idle activity without extending absolute expiry and enforces idle/absolute expiration with controlled clock', async () => {
    setClock('2026-11-28T13:00:00.000Z');
    const account = await createSyntheticAccount({
      prefix: 'ttl',
      roleCode: RoleCode.PACIENTE,
    });

    const created = await sessionService.createSession({
      accountId: account.id,
      authLevel: AuthLevel.STANDARD,
      ipAddress: '127.0.0.1',
    });
    const originalAbsoluteMs = created.session.absoluteExpiresAt.getTime();

    // Advance 20m -> still valid, idle slides to t+50m, absolute stays fixed at t+8h
    advanceClock(20 * MINUTE_MS);
    const check1 = await sessionService.validateSession({ rawToken: created.rawToken });
    expect(check1.valid).toBe(true);
    if (check1.valid) {
      expect(check1.session.lastActivityAt.getTime()).toBe(currentTimeMs);
      expect(check1.session.idleExpiresAt.getTime()).toBe(currentTimeMs + 30 * MINUTE_MS);
      expect(check1.session.absoluteExpiresAt.getTime()).toBe(originalAbsoluteMs);
    }

    // Keep renewing in 25m hops until 7h45m -> idle MUST cap at absoluteExpiresAt (never extend it)
    for (let step = 0; step < 18; step++) {
      advanceClock(25 * MINUTE_MS);
      if (currentTimeMs >= originalAbsoluteMs) {
        break;
      }
      const res = await sessionService.validateSession({ rawToken: created.rawToken });
      expect(res.valid).toBe(true);
      if (res.valid) {
        expect(res.session.absoluteExpiresAt.getTime()).toBe(originalAbsoluteMs);
        expect(res.session.idleExpiresAt.getTime()).toBeLessThanOrEqual(originalAbsoluteMs);
      }
    }

    // Move to exact absolute boundary (t+8h) -> transitions irreversibly to EXPIRED and audits SESSION_EXPIRED
    setClock(originalAbsoluteMs);
    const absCorr = randomUUID();
    const absCheck = await runWithCorrelationId(absCorr, () =>
      sessionService.validateSession({ rawToken: created.rawToken, ipAddress: '127.0.0.1' }),
    );
    expect(absCheck).toEqual({ valid: false, reason: 'SESSION_ABSOLUTE_EXPIRED' });

    const persistedAbs = await db.prisma.session.findUniqueOrThrow({
      where: { id: created.session.id },
    });
    expect(persistedAbs.status).toBe(SessionStatus.EXPIRED);

    const absAudit = await db.prisma.securityAuditLog.findMany({
      where: { correlationId: absCorr, action: AuditAction.SESSION_EXPIRED },
    });
    expect(absAudit).toHaveLength(1);
    expect(absAudit[0]?.outcome).toBe(AuditOutcome.DENIED);
    expect(absAudit[0]?.reasonCode).toBe('SESSION_ABSOLUTE_EXPIRED');

    // Even if clock rewinds, an EXPIRED session can NEVER be reactivated
    setClock(originalAbsoluteMs - 10 * MINUTE_MS);
    const reactivateAttempt = await sessionService.validateSession({ rawToken: created.rawToken });
    expect(reactivateAttempt).toEqual({ valid: false, reason: 'SESSION_EXPIRED' });

    // Idle expiration check on MFA_VERIFIED (15 min idle)
    setClock('2026-11-28T14:00:00.000Z');
    const privSession = await sessionService.createSession({
      accountId: account.id,
      authLevel: AuthLevel.MFA_VERIFIED,
    });
    advanceClock(15 * MINUTE_MS);
    const idleCorr = randomUUID();
    const idleCheck = await sessionService.validateSession({
      rawToken: privSession.rawToken,
      correlationId: idleCorr,
    });
    expect(idleCheck).toEqual({ valid: false, reason: 'SESSION_IDLE_EXPIRED' });

    const idleAudit = await db.prisma.securityAuditLog.findMany({
      where: { correlationId: idleCorr, action: AuditAction.SESSION_EXPIRED },
    });
    expect(idleAudit).toHaveLength(1);
    expect(idleAudit[0]?.reasonCode).toBe('SESSION_IDLE_EXPIRED');
  });

  it('rejects active session immediately if account becomes SUSPENDED and revokes it with audit', async () => {
    setClock('2026-11-28T15:00:00.000Z');
    const account = await createSyntheticAccount({
      prefix: 'acct-status',
      roleCode: RoleCode.PACIENTE,
    });
    const session = await sessionService.createSession({
      accountId: account.id,
      authLevel: AuthLevel.STANDARD,
    });

    await db.prisma.digitalAccount.update({
      where: { id: account.id },
      data: { status: AccountStatus.SUSPENDED },
    });

    const corrId = randomUUID();
    const result = await sessionService.validateSession({
      rawToken: session.rawToken,
      correlationId: corrId,
    });
    expect(result).toEqual({ valid: false, reason: 'ACCOUNT_INACTIVE' });

    const persisted = await db.prisma.session.findUniqueOrThrow({
      where: { id: session.session.id },
    });
    expect(persisted.status).toBe(SessionStatus.REVOKED);
    expect(persisted.revokedReason).toBe('ACCOUNT_SUSPENDED');

    const audits = await db.prisma.securityAuditLog.findMany({
      where: { correlationId: corrId, action: AuditAction.SESSIONS_REVOKED },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]?.outcome).toBe(AuditOutcome.DENIED);
  });

  it('performs atomic rotation invalidating previous token immediately and prevents duplicate sessions under concurrent rotation', async () => {
    setClock('2026-11-28T16:00:00.000Z');
    const admin = await createSyntheticAccount({
      prefix: 'rotate-race',
      mfaStatus: MfaStatus.ENABLED,
      roleCode: RoleCode.ADMIN_SEGURIDAD,
    });

    const pending = await sessionService.createSession({
      accountId: admin.id,
      authLevel: AuthLevel.MFA_PENDING,
      ipAddress: '127.0.0.1',
    });

    // Launch 6 concurrent rotation attempts against the exact same MFA_PENDING token
    const attempts = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        sessionService.rotateSession({
          currentRawToken: pending.rawToken,
          nextAuthLevel: AuthLevel.MFA_VERIFIED,
          reason: 'MFA_UPGRADE_ROTATION',
          ipAddress: '127.0.0.1',
          correlationId: randomUUID(),
        }),
      ),
    );

    const fulfilled = attempts.filter((a) => a.status === 'fulfilled');
    const rejected = attempts.filter((a) => a.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(5);
    for (const rej of rejected) {
      expect(rej.reason).toBeInstanceOf(SessionError);
      expect((rej.reason as SessionError).code).toBe('SESSION_ROTATION_REJECTED');
    }

    const winner = fulfilled[0]!.value;
    expect(winner.previousSessionId).toBe(pending.session.id);
    expect(winner.rawToken).not.toBe(pending.rawToken);
    expect(winner.session.authLevel).toBe(AuthLevel.MFA_VERIFIED);

    // Prior token is immediately rejected; new token validates cleanly
    const priorCheck = await sessionService.validateSession({ rawToken: pending.rawToken });
    expect(priorCheck).toEqual({ valid: false, reason: 'SESSION_REVOKED' });

    const newCheck = await sessionService.validateSession({ rawToken: winner.rawToken });
    expect(newCheck.valid).toBe(true);
    if (newCheck.valid) {
      expect(newCheck.session.authLevel).toBe(AuthLevel.MFA_VERIFIED);
      expect(newCheck.session.isPrivileged).toBe(true);
    }

    // Total sessions for this admin MUST be exactly 2 (1 REVOKED + 1 ACTIVE)
    const allSessions = await db.prisma.session.findMany({ where: { accountId: admin.id } });
    expect(allSessions).toHaveLength(2);
    expect(allSessions.filter((s) => s.status === SessionStatus.ACTIVE)).toHaveLength(1);
    expect(allSessions.filter((s) => s.status === SessionStatus.REVOKED)).toHaveLength(1);

    // Rejected concurrent rotations persisted independent DENIED audit logs
    const deniedRotationAudits = await db.prisma.securityAuditLog.findMany({
      where: {
        actorAccountId: admin.id,
        action: AuditAction.SESSIONS_REVOKED,
        outcome: AuditOutcome.DENIED,
        reasonCode: 'SESSION_ROTATION_REJECTED',
      },
    });
    expect(deniedRotationAudits).toHaveLength(5);
  });

  it('supports individual logout/revocation and mass revocation with canonical reasons without affecting other accounts or terminal sessions', async () => {
    setClock('2026-11-28T17:00:00.000Z');
    const targetAccount = await createSyntheticAccount({
      prefix: 'revoke-target',
      roleCode: RoleCode.PACIENTE,
    });
    const untouchedAccount = await createSyntheticAccount({
      prefix: 'revoke-other',
      roleCode: RoleCode.PACIENTE,
    });

    const s1 = await sessionService.createSession({
      accountId: targetAccount.id,
      authLevel: AuthLevel.STANDARD,
    });
    const s2 = await sessionService.createSession({
      accountId: targetAccount.id,
      authLevel: AuthLevel.STANDARD,
    });
    const s3 = await sessionService.createSession({
      accountId: targetAccount.id,
      authLevel: AuthLevel.STANDARD,
    });
    const otherSession = await sessionService.createSession({
      accountId: untouchedAccount.id,
      authLevel: AuthLevel.STANDARD,
    });

    // Individual explicit logout on s1
    const logoutCorr = randomUUID();
    const logoutRes = await sessionService.revokeSessionByToken({
      rawToken: s1.rawToken,
      reason: 'USER_LOGOUT',
      correlationId: logoutCorr,
    });
    expect(logoutRes).toEqual({
      revoked: true,
      sessionId: s1.session.id,
      accountId: targetAccount.id,
    });

    // Repeating logout on s1 is an idempotent no-op and s1 remains LOGGED_OUT
    const repeatLogout = await sessionService.revokeSessionByToken({
      rawToken: s1.rawToken,
      reason: 'USER_LOGOUT',
      correlationId: randomUUID(),
    });
    expect(repeatLogout.revoked).toBe(false);
    expect(await sessionService.validateSession({ rawToken: s1.rawToken })).toEqual({
      valid: false,
      reason: 'SESSION_LOGGED_OUT',
    });

    const logoutAudit = await db.prisma.securityAuditLog.findMany({
      where: { correlationId: logoutCorr, action: AuditAction.SESSION_LOGGED_OUT },
    });
    expect(logoutAudit).toHaveLength(1);
    expect(logoutAudit[0]?.outcome).toBe(AuditOutcome.SUCCESS);

    // Mass revocation (e.g. PASSWORD_RECOVERY) revokes remaining active sessions s2 & s3 only
    const massCorr = randomUUID();
    const massRes = await sessionService.revokeAllAccountSessions({
      accountId: targetAccount.id,
      reason: 'PASSWORD_RECOVERY',
      correlationId: massCorr,
    });
    expect(massRes.revokedCount).toBe(2);

    // s1 keeps LOGGED_OUT (not overwritten to REVOKED); s2 & s3 are REVOKED; untouchedAccount stays ACTIVE
    const persistedS1 = await db.prisma.session.findUniqueOrThrow({ where: { id: s1.session.id } });
    const persistedS2 = await db.prisma.session.findUniqueOrThrow({ where: { id: s2.session.id } });
    const persistedS3 = await db.prisma.session.findUniqueOrThrow({ where: { id: s3.session.id } });
    expect(persistedS1.status).toBe(SessionStatus.LOGGED_OUT);
    expect(persistedS2.status).toBe(SessionStatus.REVOKED);
    expect(persistedS2.revokedReason).toBe('PASSWORD_RECOVERY');
    expect(persistedS3.status).toBe(SessionStatus.REVOKED);
    expect(persistedS3.revokedReason).toBe('PASSWORD_RECOVERY');

    const otherCheck = await sessionService.validateSession({ rawToken: otherSession.rawToken });
    expect(otherCheck.valid).toBe(true);

    const massAudit = await db.prisma.securityAuditLog.findMany({
      where: { correlationId: massCorr, action: AuditAction.SESSIONS_REVOKED },
    });
    expect(massAudit).toHaveLength(1);
    expect(massAudit[0]?.reasonCode).toBe('PASSWORD_RECOVERY');
    expect(massAudit[0]?.metadata).toEqual({ scope: 'session', revokedCount: 2 });
  });

  it('composes cleanly inside caller transactions and rolls back both session mutations and SUCCESS audit on failure', async () => {
    setClock('2026-11-28T18:00:00.000Z');
    const account = await createSyntheticAccount({
      prefix: 'tx-rollback',
      roleCode: RoleCode.PACIENTE,
    });

    const active = await sessionService.createSession({
      accountId: account.id,
      authLevel: AuthLevel.STANDARD,
    });

    const rollbackCorr = randomUUID();
    await expect(
      db.prisma.$transaction(async (tx) => {
        const res = await sessionService.revokeAllAccountSessions(
          {
            accountId: account.id,
            reason: 'ROLE_CHANGED',
            correlationId: rollbackCorr,
          },
          tx,
        );
        expect(res.revokedCount).toBe(1);
        throw new Error('SIMULATED_CALLER_TX_ROLLBACK');
      }),
    ).rejects.toThrow('SIMULATED_CALLER_TX_ROLLBACK');

    // After rollback: session is STILL ACTIVE and NO false SUCCESS audit persisted
    const stillValid = await sessionService.validateSession({ rawToken: active.rawToken });
    expect(stillValid.valid).toBe(true);

    const successAudits = await db.prisma.securityAuditLog.findMany({
      where: { correlationId: rollbackCorr, outcome: AuditOutcome.SUCCESS },
    });
    expect(successAudits).toHaveLength(0);

    // Caller records independent FAILED audit after rollback -> persists durably
    await auditRepo.recordNonSuccessIndependent({
      action: AuditAction.ROLE_ASSIGNMENT_UPDATED,
      targetResource: 'role_assignment',
      targetId: account.id,
      actorAccountId: account.id,
      outcome: AuditOutcome.FAILED,
      reasonCode: 'SIMULATED_CALLER_TX_ROLLBACK',
      correlationId: rollbackCorr,
      metadata: { scope: 'rbac' },
    });

    const failedAudits = await db.prisma.securityAuditLog.findMany({
      where: { correlationId: rollbackCorr, outcome: AuditOutcome.FAILED },
    });
    expect(failedAudits).toHaveLength(1);

    // Rolled-back rotateSession inside caller tx leaves original session ACTIVE and creates 0 leaked sessions
    const rotateRollbackCorr = randomUUID();
    await expect(
      db.prisma.$transaction(async (tx) => {
        await sessionService.rotateSession(
          {
            currentRawToken: active.rawToken,
            nextAuthLevel: AuthLevel.MFA_VERIFIED,
            reason: 'MFA_UPGRADE_ROTATION',
            correlationId: rotateRollbackCorr,
          },
          tx,
        );
        throw new Error('SIMULATED_ROTATE_TX_ROLLBACK');
      }),
    ).rejects.toThrow('SIMULATED_ROTATE_TX_ROLLBACK');

    const sessionsAfterRotateRollback = await db.prisma.session.findMany({
      where: { accountId: account.id },
    });
    expect(sessionsAfterRotateRollback).toHaveLength(1);
    expect(sessionsAfterRotateRollback[0]?.id).toBe(active.session.id);
    expect(sessionsAfterRotateRollback[0]?.status).toBe(SessionStatus.ACTIVE);

    const rotateSuccessAudits = await db.prisma.securityAuditLog.findMany({
      where: { correlationId: rotateRollbackCorr, outcome: AuditOutcome.SUCCESS },
    });
    expect(rotateSuccessAudits).toHaveLength(0);
  });

  it('serializes concurrent rotation against mass revocation via digital_accounts FOR UPDATE so no rotated session escapes', async () => {
    setClock('2026-11-28T19:00:00.000Z');
    const admin = await createSyntheticAccount({
      prefix: 'lock-order',
      mfaStatus: MfaStatus.ENABLED,
      roleCode: RoleCode.ADMIN_SEGURIDAD,
    });

    // Order A: mass revocation acquires digital_accounts lock first -> concurrent rotation waits and is rejected
    const pendingA = await sessionService.createSession({
      accountId: admin.id,
      authLevel: AuthLevel.MFA_PENDING,
      ipAddress: '127.0.0.1',
    });

    let signalRevokeLocked!: () => void;
    const revokeLocked = new Promise<void>((resolve) => {
      signalRevokeLocked = resolve;
    });
    let releaseRevokeTx!: () => void;
    const holdRevokeTx = new Promise<void>((resolve) => {
      releaseRevokeTx = resolve;
    });

    const revokeTxPromise = db.prisma.$transaction(async (tx) => {
      const res = await sessionService.revokeAllAccountSessions(
        {
          accountId: admin.id,
          reason: 'PASSWORD_RECOVERY',
          correlationId: randomUUID(),
        },
        tx,
      );
      signalRevokeLocked();
      await holdRevokeTx;
      return res;
    });

    await revokeLocked;

    let rotateASettled = false;
    const rotateAPromise = sessionService
      .rotateSession({
        currentRawToken: pendingA.rawToken,
        nextAuthLevel: AuthLevel.MFA_VERIFIED,
        reason: 'MFA_UPGRADE_ROTATION',
        correlationId: randomUUID(),
      })
      .finally(() => {
        rotateASettled = true;
      });

    await waitForLockWaiter();
    expect(rotateASettled).toBe(false);

    releaseRevokeTx();
    const revokeARes = await revokeTxPromise;
    expect(revokeARes.revokedCount).toBe(1);

    await expect(rotateAPromise).rejects.toMatchObject({ code: 'SESSION_ROTATION_REJECTED' });
    expect(
      await db.prisma.session.count({
        where: { accountId: admin.id, status: SessionStatus.ACTIVE },
      }),
    ).toBe(0);

    // Order B: rotation acquires digital_accounts lock first -> concurrent mass revocation waits and revokes the new rotated session too
    const pendingB = await sessionService.createSession({
      accountId: admin.id,
      authLevel: AuthLevel.MFA_PENDING,
      ipAddress: '127.0.0.1',
    });

    let signalRotateLocked!: () => void;
    const rotateLocked = new Promise<void>((resolve) => {
      signalRotateLocked = resolve;
    });
    let releaseRotateTx!: () => void;
    const holdRotateTx = new Promise<void>((resolve) => {
      releaseRotateTx = resolve;
    });

    const rotateTxPromise = db.prisma.$transaction(async (tx) => {
      const rotated = await sessionService.rotateSession(
        {
          currentRawToken: pendingB.rawToken,
          nextAuthLevel: AuthLevel.MFA_VERIFIED,
          reason: 'MFA_UPGRADE_ROTATION',
          correlationId: randomUUID(),
        },
        tx,
      );
      signalRotateLocked();
      await holdRotateTx;
      return rotated;
    });

    await rotateLocked;

    let revokeBSettled = false;
    const revokeBPromise = sessionService
      .revokeAllAccountSessions({
        accountId: admin.id,
        reason: 'ACCOUNT_SUSPENDED',
        correlationId: randomUUID(),
      })
      .finally(() => {
        revokeBSettled = true;
      });

    await waitForLockWaiter();
    expect(revokeBSettled).toBe(false);

    releaseRotateTx();
    const rotatedB = await rotateTxPromise;
    const revokeBRes = await revokeBPromise;

    expect(revokeBRes.revokedCount).toBe(1);
    expect(await sessionService.validateSession({ rawToken: pendingB.rawToken })).toEqual({
      valid: false,
      reason: 'SESSION_REVOKED',
    });
    expect(await sessionService.validateSession({ rawToken: rotatedB.rawToken })).toEqual({
      valid: false,
      reason: 'SESSION_REVOKED',
    });

    const persistedRotated = await db.prisma.session.findUniqueOrThrow({
      where: { id: rotatedB.session.id },
    });
    expect(persistedRotated.status).toBe(SessionStatus.REVOKED);
    expect(persistedRotated.revokedReason).toBe('ACCOUNT_SUSPENDED');
    expect(
      await db.prisma.session.count({
        where: { accountId: admin.id, status: SessionStatus.ACTIVE },
      }),
    ).toBe(0);
  });

  it('keeps lastActivityAt and idleExpiresAt strictly monotonic without extending absoluteExpiresAt under concurrent renewals', async () => {
    const baseMs = Date.parse('2026-11-28T20:00:00.000Z');
    setClock(baseMs);
    const account = await createSyntheticAccount({
      prefix: 'monotonic',
      roleCode: RoleCode.PACIENTE,
    });

    const created = await sessionService.createSession({
      accountId: account.id,
      authLevel: AuthLevel.STANDARD,
      ipAddress: '127.0.0.1',
    });
    const originalAbsoluteMs = created.session.absoluteExpiresAt.getTime();

    const makeServiceAt = (timestampMs: number) =>
      createSessionService(parsedTestEnv, db.prisma, auditRepo, () => new Date(timestampMs));

    // Newer timestamp updates first (t0 + 20m -> idle t0 + 50m)
    const newerRes = await makeServiceAt(baseMs + 20 * MINUTE_MS).validateSession({
      rawToken: created.rawToken,
    });
    expect(newerRes.valid).toBe(true);
    if (newerRes.valid) {
      expect(newerRes.session.lastActivityAt.getTime()).toBe(baseMs + 20 * MINUTE_MS);
      expect(newerRes.session.idleExpiresAt.getTime()).toBe(baseMs + 50 * MINUTE_MS);
    }

    // Delayed older request arrives afterwards (t0 + 5m) -> MUST NOT move timestamps backwards
    const olderRes = await makeServiceAt(baseMs + 5 * MINUTE_MS).validateSession({
      rawToken: created.rawToken,
    });
    expect(olderRes.valid).toBe(true);
    if (olderRes.valid) {
      expect(olderRes.session.lastActivityAt.getTime()).toBe(baseMs + 20 * MINUTE_MS);
      expect(olderRes.session.idleExpiresAt.getTime()).toBe(baseMs + 50 * MINUTE_MS);
      expect(olderRes.session.absoluteExpiresAt.getTime()).toBe(originalAbsoluteMs);
    }

    // Concurrent out-of-order renewal burst -> final persisted values equal exact max timestamp (t0 + 25m)
    const concurrentOffsets = [8, 25, 12, 5, 22, 17];
    const burstResults = await Promise.all(
      concurrentOffsets.map((minutes) =>
        makeServiceAt(baseMs + minutes * MINUTE_MS).validateSession({
          rawToken: created.rawToken,
        }),
      ),
    );
    for (const res of burstResults) {
      expect(res.valid).toBe(true);
      if (res.valid) {
        expect(res.session.lastActivityAt.getTime()).toBeGreaterThanOrEqual(
          baseMs + 20 * MINUTE_MS,
        );
        expect(res.session.absoluteExpiresAt.getTime()).toBe(originalAbsoluteMs);
      }
    }

    const persistedAfterBurst = await db.prisma.session.findUniqueOrThrow({
      where: { id: created.session.id },
    });
    expect(persistedAfterBurst.lastActivityAt.getTime()).toBe(baseMs + 25 * MINUTE_MS);
    expect(persistedAfterBurst.idleExpiresAt.getTime()).toBe(baseMs + 55 * MINUTE_MS);
    expect(persistedAfterBurst.absoluteExpiresAt.getTime()).toBe(originalAbsoluteMs);

    // Advance legitimately near absolute cap (7h35m), then fire concurrent renewals at 7h40m and 7h50m
    let cursorMs = baseMs + 50 * MINUTE_MS;
    while (cursorMs < baseMs + 7 * HOUR_MS + 35 * MINUTE_MS) {
      const stepRes = await makeServiceAt(cursorMs).validateSession({ rawToken: created.rawToken });
      expect(stepRes.valid).toBe(true);
      cursorMs += 25 * MINUTE_MS;
    }

    const capBurst = await Promise.all([
      makeServiceAt(baseMs + 7 * HOUR_MS + 40 * MINUTE_MS).validateSession({
        rawToken: created.rawToken,
      }),
      makeServiceAt(baseMs + 7 * HOUR_MS + 50 * MINUTE_MS).validateSession({
        rawToken: created.rawToken,
      }),
      makeServiceAt(baseMs + 7 * HOUR_MS + 45 * MINUTE_MS).validateSession({
        rawToken: created.rawToken,
      }),
    ]);
    for (const res of capBurst) {
      expect(res.valid).toBe(true);
      if (res.valid) {
        expect(res.session.idleExpiresAt.getTime()).toBeLessThanOrEqual(originalAbsoluteMs);
        expect(res.session.absoluteExpiresAt.getTime()).toBe(originalAbsoluteMs);
      }
    }

    const persistedNearCap = await db.prisma.session.findUniqueOrThrow({
      where: { id: created.session.id },
    });
    expect(persistedNearCap.lastActivityAt.getTime()).toBe(baseMs + 7 * HOUR_MS + 50 * MINUTE_MS);
    expect(persistedNearCap.idleExpiresAt.getTime()).toBe(originalAbsoluteMs);
    expect(persistedNearCap.absoluteExpiresAt.getTime()).toBe(originalAbsoluteMs);
  });
});
