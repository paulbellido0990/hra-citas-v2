import type { AppEnv } from '../../config/env.js';
import {
  AccountStatus,
  AuditAction,
  AuditOutcome,
  AuthLevel,
  SessionStatus,
  type MfaStatus,
  type Prisma,
  type PrismaClient,
  type RoleCode,
  type Session,
} from '../../generated/prisma/client.js';
import { resolveCorrelationId } from '../../shared/observability/correlation.js';
import {
  generateOpaqueToken,
  hashOpaqueToken,
  verifyOpaqueTokenHash,
} from '../../shared/security/tokens.js';
import type { AuditRepository } from '../audit/audit.repository.js';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const MAX_USER_AGENT_LENGTH = 255;

export const SESSION_REVOCATION_REASONS = [
  'USER_LOGOUT',
  'PASSWORD_RECOVERY',
  'ROLE_CHANGED',
  'ACCOUNT_SUSPENDED',
  'ACCOUNT_DEACTIVATED',
  'MFA_RESET',
  'MFA_UPGRADE_ROTATION',
  'ABUSE_LOCKOUT',
] as const;

export type SessionRevocationReason = (typeof SESSION_REVOCATION_REASONS)[number];

export type SessionClock = () => Date;

export interface SessionTtlConfig {
  standardIdleMinutes: number;
  standardAbsoluteHours: number;
  privilegedIdleMinutes: number;
  privilegedAbsoluteHours: number;
  mfaPendingMinutes: number;
}

export interface SessionExpirations {
  idleExpiresAt: Date;
  absoluteExpiresAt: Date;
}

export type SessionErrorCode =
  | 'ACCOUNT_NOT_FOUND'
  | 'ACCOUNT_INACTIVE'
  | 'SESSION_INVALID_TOKEN'
  | 'SESSION_NOT_FOUND'
  | 'SESSION_ROTATION_REJECTED';

export class SessionError extends Error {
  constructor(
    public readonly code: SessionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SessionError';
  }
}

export interface CreateSessionInput {
  accountId: string;
  authLevel: AuthLevel;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface CreatedSessionResult {
  session: Session;
  rawToken: string;
}

export interface ValidateSessionInput {
  rawToken: string;
  touchActivity?: boolean;
  ipAddress?: string | null;
  correlationId?: string;
}

export interface ValidatedSessionContext {
  sessionId: string;
  accountId: string;
  email: string;
  accountStatus: AccountStatus;
  mfaStatus: MfaStatus;
  authLevel: AuthLevel;
  roles: RoleCode[];
  isPrivileged: boolean;
  createdAt: Date;
  lastActivityAt: Date;
  idleExpiresAt: Date;
  absoluteExpiresAt: Date;
}

export type SessionInvalidReason =
  | 'INVALID_TOKEN'
  | 'SESSION_NOT_FOUND'
  | 'SESSION_LOGGED_OUT'
  | 'SESSION_REVOKED'
  | 'SESSION_EXPIRED'
  | 'SESSION_IDLE_EXPIRED'
  | 'SESSION_ABSOLUTE_EXPIRED'
  | 'ACCOUNT_INACTIVE';

export type ValidateSessionResult =
  | { valid: true; session: ValidatedSessionContext }
  | { valid: false; reason: SessionInvalidReason };

export interface RotateSessionInput {
  currentRawToken: string;
  nextAuthLevel: AuthLevel;
  reason?: Exclude<SessionRevocationReason, 'USER_LOGOUT'>;
  ipAddress?: string | null;
  userAgent?: string | null;
  correlationId?: string;
  auditRotation?: boolean;
}

export interface RotatedSessionResult {
  previousSessionId: string;
  session: Session;
  rawToken: string;
}

export interface RevokeSessionByTokenInput {
  rawToken: string;
  reason: SessionRevocationReason;
  actorAccountId?: string | null;
  ipAddress?: string | null;
  correlationId?: string;
}

export interface RevokeSessionByIdInput {
  sessionId: string;
  reason: SessionRevocationReason;
  actorAccountId?: string | null;
  ipAddress?: string | null;
  correlationId?: string;
}

export interface RevokeSingleSessionResult {
  revoked: boolean;
  sessionId: string | null;
  accountId: string | null;
}

export interface RevokeAllAccountSessionsInput {
  accountId: string;
  reason: SessionRevocationReason;
  actorAccountId?: string | null;
  excludeSessionId?: string;
  ipAddress?: string | null;
  correlationId?: string;
  auditWhenZero?: boolean;
}

export interface RevokeAllAccountSessionsResult {
  revokedCount: number;
}

export interface SessionServiceOptions {
  prisma: PrismaClient;
  auditRepository: AuditRepository;
  ttlConfig: SessionTtlConfig;
  clock?: SessionClock;
}

interface LockedAccountRow {
  id: string;
  status: AccountStatus;
}

interface RenewedSessionTimestampsRow {
  last_activity_at: Date;
  idle_expires_at: Date;
  absolute_expires_at: Date;
}

function normalizeIpAddress(ipAddress?: string | null): string | null {
  const trimmed = ipAddress?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

function normalizeUserAgent(userAgent?: string | null): string | null {
  const trimmed = userAgent?.trim();
  return trimmed && trimmed.length > 0 ? trimmed.slice(0, MAX_USER_AGENT_LENGTH) : null;
}

function getIdleWindowMs(authLevel: AuthLevel, ttlConfig: SessionTtlConfig): number {
  switch (authLevel) {
    case AuthLevel.STANDARD:
      return ttlConfig.standardIdleMinutes * MINUTE_MS;
    case AuthLevel.MFA_VERIFIED:
      return ttlConfig.privilegedIdleMinutes * MINUTE_MS;
    case AuthLevel.MFA_PENDING:
      return ttlConfig.mfaPendingMinutes * MINUTE_MS;
  }
}

function getAbsoluteWindowMs(authLevel: AuthLevel, ttlConfig: SessionTtlConfig): number {
  switch (authLevel) {
    case AuthLevel.STANDARD:
      return ttlConfig.standardAbsoluteHours * HOUR_MS;
    case AuthLevel.MFA_VERIFIED:
      return ttlConfig.privilegedAbsoluteHours * HOUR_MS;
    case AuthLevel.MFA_PENDING:
      return ttlConfig.mfaPendingMinutes * MINUTE_MS;
  }
}

export function buildSessionTtlConfigFromEnv(env: AppEnv): SessionTtlConfig {
  return {
    standardIdleMinutes: env.SESSION_STANDARD_IDLE_MINUTES,
    standardAbsoluteHours: env.SESSION_STANDARD_ABSOLUTE_HOURS,
    privilegedIdleMinutes: env.SESSION_PRIVILEGED_IDLE_MINUTES,
    privilegedAbsoluteHours: env.SESSION_PRIVILEGED_ABSOLUTE_HOURS,
    mfaPendingMinutes: env.SESSION_MFA_PENDING_MINUTES,
  };
}

export function calculateSessionExpirations(
  authLevel: AuthLevel,
  now: Date,
  ttlConfig: SessionTtlConfig,
): SessionExpirations {
  const nowMs = now.getTime();
  const absoluteMs = nowMs + getAbsoluteWindowMs(authLevel, ttlConfig);
  const idleMs = Math.min(nowMs + getIdleWindowMs(authLevel, ttlConfig), absoluteMs);

  return {
    idleExpiresAt: new Date(idleMs),
    absoluteExpiresAt: new Date(absoluteMs),
  };
}

export function calculateRenewedIdleExpiry(
  authLevel: AuthLevel,
  now: Date,
  absoluteExpiresAt: Date,
  ttlConfig: SessionTtlConfig,
): Date {
  const candidateIdleMs = now.getTime() + getIdleWindowMs(authLevel, ttlConfig);
  const cappedMs = Math.min(candidateIdleMs, absoluteExpiresAt.getTime());
  return new Date(cappedMs);
}

export class SessionService {
  private readonly prisma: PrismaClient;
  private readonly auditRepository: AuditRepository;
  private readonly ttlConfig: SessionTtlConfig;
  private readonly clock: SessionClock;

  constructor(options: SessionServiceOptions) {
    this.prisma = options.prisma;
    this.auditRepository = options.auditRepository;
    this.ttlConfig = options.ttlConfig;
    this.clock = options.clock ?? (() => new Date());
  }

  private async runInTransaction<T>(
    tx: Prisma.TransactionClient | undefined,
    fn: (db: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    if (tx) {
      return fn(tx);
    }
    return this.prisma.$transaction((innerTx) => fn(innerTx));
  }

  private async lockAccountForSessionMutation(
    db: Prisma.TransactionClient,
    accountId: string,
  ): Promise<LockedAccountRow | null> {
    const rows = await db.$queryRaw<LockedAccountRow[]>`
      SELECT id, status
      FROM digital_accounts
      WHERE id = ${accountId}::uuid
      FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  private async insertSessionWithLockedAccount(
    db: Prisma.TransactionClient,
    input: CreateSessionInput,
    now: Date,
  ): Promise<CreatedSessionResult> {
    const { rawToken, tokenHash } = generateOpaqueToken();
    const { idleExpiresAt, absoluteExpiresAt } = calculateSessionExpirations(
      input.authLevel,
      now,
      this.ttlConfig,
    );

    const session = await db.session.create({
      data: {
        accountId: input.accountId,
        tokenHash,
        authLevel: input.authLevel,
        status: SessionStatus.ACTIVE,
        createdAt: now,
        lastActivityAt: now,
        idleExpiresAt,
        absoluteExpiresAt,
        ipAddress: normalizeIpAddress(input.ipAddress),
        userAgent: normalizeUserAgent(input.userAgent),
      },
    });

    return { session, rawToken };
  }

  private async createSessionWithClient(
    db: Prisma.TransactionClient,
    input: CreateSessionInput,
    now: Date,
  ): Promise<CreatedSessionResult> {
    // Orden consistente de bloqueos: siempre digital_accounts (padre) antes de sessions (hija).
    const account = await this.lockAccountForSessionMutation(db, input.accountId);

    if (!account) {
      throw new SessionError('ACCOUNT_NOT_FOUND', 'La cuenta digital indicada no existe.');
    }

    if (account.status !== AccountStatus.ACTIVE) {
      throw new SessionError(
        'ACCOUNT_INACTIVE',
        'No se puede emitir una sesión para una cuenta que no está activa.',
      );
    }

    return this.insertSessionWithLockedAccount(db, input, now);
  }

  async createSession(
    input: CreateSessionInput,
    tx?: Prisma.TransactionClient,
  ): Promise<CreatedSessionResult> {
    const now = this.clock();
    return this.runInTransaction(tx, (db) => this.createSessionWithClient(db, input, now));
  }

  async validateSession(input: ValidateSessionInput): Promise<ValidateSessionResult> {
    const rawToken = input.rawToken.trim();
    if (!rawToken) {
      return { valid: false, reason: 'INVALID_TOKEN' };
    }

    const tokenHash = hashOpaqueToken(rawToken);
    const now = this.clock();
    const [record] = await this.prisma.$queryRaw<
      (Session & {
        account: {
          id: string;
          email: string;
          status: AccountStatus;
          mfaStatus: MfaStatus;
          accountRoles: { role: { code: RoleCode; isPrivileged: boolean } }[];
        };
      })[]
    >`
      SELECT s.id,s.account_id AS "accountId",s.token_hash AS "tokenHash",
        s.auth_level AS "authLevel",s.status,s.created_at AS "createdAt",
        s.last_activity_at AS "lastActivityAt",s.idle_expires_at AS "idleExpiresAt",
        s.absolute_expires_at AS "absoluteExpiresAt",s.revoked_at AS "revokedAt",
        s.revoked_reason AS "revokedReason",s.ip_address AS "ipAddress",s.user_agent AS "userAgent",
        jsonb_build_object(
          'id',a.id,'email',a.email,'status',a.status,'mfaStatus',a.mfa_status,
          'accountRoles',COALESCE((
            SELECT jsonb_agg(jsonb_build_object('role',jsonb_build_object(
              'code',r.code,'isPrivileged',r.is_privileged)))
            FROM account_roles ar JOIN roles r ON r.id=ar.role_id WHERE ar.account_id=a.id
          ),'[]'::jsonb)
        ) AS account
      FROM sessions s JOIN digital_accounts a ON a.id=s.account_id
      WHERE s.token_hash=${tokenHash}
    `;

    if (!record || !verifyOpaqueTokenHash(rawToken, record.tokenHash)) {
      return { valid: false, reason: 'SESSION_NOT_FOUND' };
    }

    if (record.status !== SessionStatus.ACTIVE) {
      if (record.status === SessionStatus.LOGGED_OUT) {
        return { valid: false, reason: 'SESSION_LOGGED_OUT' };
      }
      if (record.status === SessionStatus.EXPIRED) {
        return { valid: false, reason: 'SESSION_EXPIRED' };
      }
      return { valid: false, reason: 'SESSION_REVOKED' };
    }

    if (record.account.status !== AccountStatus.ACTIVE) {
      const revokedReason: SessionRevocationReason =
        record.account.status === AccountStatus.SUSPENDED
          ? 'ACCOUNT_SUSPENDED'
          : 'ACCOUNT_DEACTIVATED';

      const revoked = await this.prisma.session.updateMany({
        where: {
          id: record.id,
          status: SessionStatus.ACTIVE,
        },
        data: {
          status: SessionStatus.REVOKED,
          revokedAt: now,
          revokedReason,
        },
      });

      if (revoked.count === 1) {
        await this.auditRepository.recordNonSuccessIndependent({
          action: AuditAction.SESSIONS_REVOKED,
          targetResource: 'session',
          targetId: record.id,
          actorAccountId: record.accountId,
          outcome: AuditOutcome.DENIED,
          reasonCode: revokedReason,
          ipAddress: normalizeIpAddress(input.ipAddress ?? record.ipAddress),
          correlationId: resolveCorrelationId(input.correlationId),
          metadata: {
            scope: 'session',
            authLevel: record.authLevel,
            revokedCount: 1,
            statusTo: record.account.status,
          },
        });
      }

      return { valid: false, reason: 'ACCOUNT_INACTIVE' };
    }

    const isAbsoluteExpired = now.getTime() >= record.absoluteExpiresAt.getTime();
    const isIdleExpired = now.getTime() >= record.idleExpiresAt.getTime();

    if (isAbsoluteExpired || isIdleExpired) {
      const reasonCode = isAbsoluteExpired ? 'SESSION_ABSOLUTE_EXPIRED' : 'SESSION_IDLE_EXPIRED';
      const expired = await this.prisma.session.updateMany({
        where: {
          id: record.id,
          status: SessionStatus.ACTIVE,
        },
        data: {
          status: SessionStatus.EXPIRED,
          revokedAt: now,
        },
      });

      if (expired.count === 1) {
        await this.auditRepository.recordNonSuccessIndependent({
          action: AuditAction.SESSION_EXPIRED,
          targetResource: 'session',
          targetId: record.id,
          actorAccountId: record.accountId,
          outcome: AuditOutcome.DENIED,
          reasonCode,
          ipAddress: normalizeIpAddress(input.ipAddress ?? record.ipAddress),
          correlationId: resolveCorrelationId(input.correlationId),
          metadata: {
            scope: 'session',
            authLevel: record.authLevel,
          },
        });
      }

      return {
        valid: false,
        reason: isAbsoluteExpired ? 'SESSION_ABSOLUTE_EXPIRED' : 'SESSION_IDLE_EXPIRED',
      };
    }

    let lastActivityAt = record.lastActivityAt;
    let idleExpiresAt = record.idleExpiresAt;

    if (input.touchActivity !== false) {
      const nextIdleExpiresAt = calculateRenewedIdleExpiry(
        record.authLevel,
        now,
        record.absoluteExpiresAt,
        this.ttlConfig,
      );

      // Actualización atómica y monotónica: impide reactivar sesiones cerradas/revocadas/expiradas,
      // impide retroceder last_activity_at o idle_expires_at ante renovaciones concurrentes
      // y garantiza que idle_expires_at nunca supere absolute_expires_at.
      const renewedRows = await this.prisma.$queryRaw<RenewedSessionTimestampsRow[]>`
        UPDATE sessions AS s
        SET
          last_activity_at = GREATEST(s.last_activity_at, ${now}::timestamptz),
          idle_expires_at = LEAST(
            s.absolute_expires_at,
            GREATEST(s.idle_expires_at, ${nextIdleExpiresAt}::timestamptz)
          )
        FROM digital_accounts AS a
        WHERE s.id = ${record.id}::uuid
          AND a.id = s.account_id
          AND s.status = 'ACTIVE'::"SessionStatus"
          AND a.status = 'ACTIVE'::"AccountStatus"
          AND s.absolute_expires_at > ${now}::timestamptz
          AND s.idle_expires_at > ${now}::timestamptz
        RETURNING s.last_activity_at, s.idle_expires_at, s.absolute_expires_at
      `;

      const renewed = renewedRows[0];
      if (!renewed) {
        return { valid: false, reason: 'SESSION_REVOKED' };
      }

      lastActivityAt = new Date(renewed.last_activity_at);
      idleExpiresAt = new Date(renewed.idle_expires_at);
    }

    const roles = record.account.accountRoles.map((entry) => entry.role.code);
    const isPrivileged = record.account.accountRoles.some((entry) => entry.role.isPrivileged);

    return {
      valid: true,
      session: {
        sessionId: record.id,
        accountId: record.account.id,
        email: record.account.email,
        accountStatus: record.account.status,
        mfaStatus: record.account.mfaStatus,
        authLevel: record.authLevel,
        roles,
        isPrivileged,
        createdAt: record.createdAt,
        lastActivityAt,
        idleExpiresAt,
        absoluteExpiresAt: record.absoluteExpiresAt,
      },
    };
  }

  async rotateSession(
    input: RotateSessionInput,
    tx?: Prisma.TransactionClient,
  ): Promise<RotatedSessionResult> {
    const rawToken = input.currentRawToken.trim();
    if (!rawToken) {
      throw new SessionError('SESSION_INVALID_TOKEN', 'El token de sesión actual es inválido.');
    }

    const now = this.clock();
    const currentTokenHash = hashOpaqueToken(rawToken);
    const reason = input.reason ?? 'MFA_UPGRADE_ROTATION';
    const correlationId = resolveCorrelationId(input.correlationId);

    const executeRotation = async (db: Prisma.TransactionClient): Promise<RotatedSessionResult> => {
      // 1. Lectura sin bloqueo para resolver accountId sin invertir el orden de bloqueos.
      const target = await db.session.findUnique({
        where: { tokenHash: currentTokenHash },
        select: {
          id: true,
          accountId: true,
          ipAddress: true,
          userAgent: true,
        },
      });

      if (!target) {
        throw new SessionError(
          'SESSION_ROTATION_REJECTED',
          'La sesión no es elegible para rotación (revocada, expirada o cuenta inactiva).',
        );
      }

      // 2. Bloqueo transaccional de la fila digital_accounts (padre) ANTES de mutar sessions (hija).
      // Serializa rotación contra creación y revocación masiva de la misma cuenta sin deadlocks.
      const lockedAccount = await this.lockAccountForSessionMutation(db, target.accountId);
      if (!lockedAccount || lockedAccount.status !== AccountStatus.ACTIVE) {
        throw new SessionError(
          'SESSION_ROTATION_REJECTED',
          'La sesión no es elegible para rotación (revocada, expirada o cuenta inactiva).',
        );
      }

      // 3. Revocación condicional atómica de la sesión actual bajo el bloqueo de cuenta.
      const revoked = await db.session.updateMany({
        where: {
          id: target.id,
          tokenHash: currentTokenHash,
          status: SessionStatus.ACTIVE,
          absoluteExpiresAt: { gt: now },
          idleExpiresAt: { gt: now },
        },
        data: {
          status: SessionStatus.REVOKED,
          revokedAt: now,
          revokedReason: reason,
        },
      });

      if (revoked.count !== 1) {
        throw new SessionError(
          'SESSION_ROTATION_REJECTED',
          'La sesión no es elegible para rotación (revocada, expirada o cuenta inactiva).',
        );
      }

      const created = await this.insertSessionWithLockedAccount(
        db,
        {
          accountId: target.accountId,
          authLevel: input.nextAuthLevel,
          ipAddress: input.ipAddress ?? target.ipAddress,
          userAgent: input.userAgent ?? target.userAgent,
        },
        now,
      );

      if (input.auditRotation !== false) {
        await this.auditRepository.recordSuccessInTransaction(db, {
          action: AuditAction.SESSIONS_REVOKED,
          targetResource: 'session',
          targetId: target.id,
          actorAccountId: target.accountId,
          reasonCode: reason,
          ipAddress: normalizeIpAddress(input.ipAddress ?? target.ipAddress),
          correlationId,
          metadata: {
            scope: 'session',
            revokedCount: 1,
            authLevel: input.nextAuthLevel,
          },
        });
      }

      return {
        previousSessionId: target.id,
        session: created.session,
        rawToken: created.rawToken,
      };
    };

    if (tx) {
      return executeRotation(tx);
    }

    try {
      return await this.prisma.$transaction((innerTx) => executeRotation(innerTx));
    } catch (error) {
      if (error instanceof SessionError && error.code === 'SESSION_ROTATION_REJECTED') {
        const snapshot = await this.prisma.session.findUnique({
          where: { tokenHash: currentTokenHash },
          select: { id: true, accountId: true, ipAddress: true },
        });
        await this.auditRepository.recordNonSuccessIndependent({
          action: AuditAction.SESSIONS_REVOKED,
          targetResource: 'session',
          targetId: snapshot?.id ?? null,
          actorAccountId: snapshot?.accountId ?? null,
          outcome: AuditOutcome.DENIED,
          reasonCode: 'SESSION_ROTATION_REJECTED',
          ipAddress: normalizeIpAddress(input.ipAddress ?? snapshot?.ipAddress),
          correlationId,
          metadata: {
            scope: 'session',
            authLevel: input.nextAuthLevel,
          },
        });
      }
      throw error;
    }
  }

  private async revokeSingleWithClient(
    db: Prisma.TransactionClient,
    whereUnique: { id: string } | { tokenHash: string },
    reason: SessionRevocationReason,
    actorAccountId: string | null | undefined,
    ipAddress: string | null | undefined,
    correlationId: string,
    now: Date,
  ): Promise<RevokeSingleSessionResult> {
    const targetStatus =
      reason === 'USER_LOGOUT' ? SessionStatus.LOGGED_OUT : SessionStatus.REVOKED;

    const record = await db.session.findUnique({
      where: whereUnique,
      select: { id: true, accountId: true, authLevel: true, ipAddress: true },
    });
    if (!record) return { revoked: false, sessionId: null, accountId: null };

    // Standalone logout follows the same parent-before-session order as login.
    const actor = actorAccountId ?? record.accountId;
    await db.$queryRaw`SELECT id FROM digital_accounts
      WHERE id IN (${record.accountId}::uuid, ${actor}::uuid)
      ORDER BY id FOR UPDATE`;
    const updated = await db.session.updateMany({
      where: {
        ...whereUnique,
        accountId: record.accountId,
        status: SessionStatus.ACTIVE,
      },
      data: {
        status: targetStatus,
        revokedAt: now,
        revokedReason: reason,
      },
    });

    if (updated.count !== 1) {
      return { revoked: false, sessionId: record.id, accountId: record.accountId };
    }
    // AUD-011-03: Invalidate open PENDING/ACTIVE DNI lookup attestations on logout/revocation
    await db.$executeRaw`
      UPDATE dni_lookup_attestations
      SET status = 'INVALIDATED',
          invalidated_at = clock_timestamp()
      WHERE actor_account_id = ${record.accountId}::uuid
        AND status IN ('PENDING', 'ACTIVE')
    `;
    // SPEC-012 T014: Increment chatbot session epoch & invalidate PENDING drafts/handles
    await db.$executeRaw`
      INSERT INTO chatbot_session_epochs (session_id, epoch, updated_at)
      VALUES (${record.id}::uuid, 2, now())
      ON CONFLICT (session_id) DO UPDATE
        SET epoch = chatbot_session_epochs.epoch + 1, updated_at = now()
    `;
    await db.$executeRaw`
      UPDATE chatbot_action_drafts
      SET status = 'INVALIDATED'::"ChatbotDraftStatus",
          params_json = NULL,
          invalidated_at = now()
      WHERE session_id = ${record.id}::uuid
        AND status = 'PENDING'::"ChatbotDraftStatus"
    `;
    await db.$executeRaw`
      DELETE FROM chatbot_opaque_handles
      WHERE session_id = ${record.id}::uuid
    `;
    await this.auditRepository.recordSuccessInTransaction(db, {
      action:
        reason === 'USER_LOGOUT' ? AuditAction.SESSION_LOGGED_OUT : AuditAction.SESSIONS_REVOKED,
      targetResource: 'session',
      targetId: record.id,
      actorAccountId: actor,
      reasonCode: reason,
      ipAddress: normalizeIpAddress(ipAddress ?? record.ipAddress),
      correlationId,
      metadata: {
        scope: 'session',
        authLevel: record.authLevel,
        revokedCount: 1,
      },
    });

    return {
      revoked: true,
      sessionId: record.id,
      accountId: record.accountId,
    };
  }

  async revokeSessionByToken(
    input: RevokeSessionByTokenInput,
    tx?: Prisma.TransactionClient,
  ): Promise<RevokeSingleSessionResult> {
    const rawToken = input.rawToken.trim();
    if (!rawToken) {
      return { revoked: false, sessionId: null, accountId: null };
    }

    const now = this.clock();
    const tokenHash = hashOpaqueToken(rawToken);
    const correlationId = resolveCorrelationId(input.correlationId);

    return this.runInTransaction(tx, (db) =>
      this.revokeSingleWithClient(
        db,
        { tokenHash },
        input.reason,
        input.actorAccountId,
        input.ipAddress,
        correlationId,
        now,
      ),
    );
  }

  async revokeSessionById(
    input: RevokeSessionByIdInput,
    tx?: Prisma.TransactionClient,
  ): Promise<RevokeSingleSessionResult> {
    const now = this.clock();
    const correlationId = resolveCorrelationId(input.correlationId);

    return this.runInTransaction(tx, (db) =>
      this.revokeSingleWithClient(
        db,
        { id: input.sessionId },
        input.reason,
        input.actorAccountId,
        input.ipAddress,
        correlationId,
        now,
      ),
    );
  }

  async revokeAllAccountSessions(
    input: RevokeAllAccountSessionsInput,
    tx?: Prisma.TransactionClient,
  ): Promise<RevokeAllAccountSessionsResult> {
    const now = this.clock();
    const correlationId = resolveCorrelationId(input.correlationId);

    return this.runInTransaction(tx, async (db) => {
      // Bloqueo transaccional de digital_accounts (padre) antes de revocar sessions (hija).
      // Impide que una creación o rotación concurrente escape a la revocación masiva.
      await this.lockAccountForSessionMutation(db, input.accountId);

      const updated = await db.session.updateMany({
        where: {
          accountId: input.accountId,
          status: SessionStatus.ACTIVE,
          ...(input.excludeSessionId ? { id: { not: input.excludeSessionId } } : {}),
        },
        data: {
          status: SessionStatus.REVOKED,
          revokedAt: now,
          revokedReason: input.reason,
        },
      });

      if (updated.count > 0) {
        await db.$executeRaw`
          UPDATE dni_lookup_attestations
          SET status = 'INVALIDATED',
              invalidated_at = clock_timestamp()
          WHERE actor_account_id = ${input.accountId}::uuid
            AND status IN ('PENDING', 'ACTIVE')
        `;
        await db.$executeRaw`
          UPDATE chatbot_session_epochs e
          SET epoch = e.epoch + 1, updated_at = now()
          FROM sessions s
          WHERE s.id = e.session_id AND s.account_id = ${input.accountId}::uuid
        `;
        await db.$executeRaw`
          UPDATE chatbot_action_drafts
          SET status = 'INVALIDATED'::"ChatbotDraftStatus",
              params_json = NULL,
              invalidated_at = now()
          WHERE actor_account_id = ${input.accountId}::uuid
            AND status = 'PENDING'::"ChatbotDraftStatus"
        `;
        await db.$executeRaw`
          DELETE FROM chatbot_opaque_handles
          WHERE actor_account_id = ${input.accountId}::uuid
        `;
      }

      if (updated.count > 0 || input.auditWhenZero !== false) {
        await this.auditRepository.recordSuccessInTransaction(db, {
          action: AuditAction.SESSIONS_REVOKED,
          targetResource: 'session',
          targetId: input.accountId,
          actorAccountId:
            input.actorAccountId === undefined ? input.accountId : input.actorAccountId,
          reasonCode: input.reason,
          ipAddress: normalizeIpAddress(input.ipAddress),
          correlationId,
          metadata: {
            scope: 'session',
            revokedCount: updated.count,
          },
        });
      }

      return { revokedCount: updated.count };
    });
  }
}

export function createSessionService(
  env: AppEnv,
  prisma: PrismaClient,
  auditRepository: AuditRepository,
  clock?: SessionClock,
): SessionService {
  return new SessionService({
    prisma,
    auditRepository,
    ttlConfig: buildSessionTtlConfigFromEnv(env),
    clock,
  });
}
