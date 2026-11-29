import { isIP } from 'node:net';
import { z } from 'zod';
import type { AppEnv } from '../../config/env.js';
import type { AuditAction, Prisma, PrismaClient, RoleCode } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import { resolveCorrelationId } from '../../shared/observability/correlation.js';
import type { AbuseProtectionStore } from '../../shared/security/abuse-protection.js';
import { hashOpaqueToken } from '../../shared/security/tokens.js';
import {
  decryptTotpSecret,
  encryptTotpSecret,
  generateTotpSecret,
  verifyTotpCode,
} from '../../shared/security/totp.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import type { SessionService } from './session.service.js';

export interface MfaSession {
  accountId: string;
  sessionId: string;
  rawToken: string;
  ip?: string;
}

export const resetReasonSchema = z.string().trim().min(10).max(255);
const forbidden = (code = 'MFA_STATE_REJECTED') =>
  new HttpError(403, code, 'La operación MFA no está permitida en este contexto.');
const unauthenticated = () =>
  new HttpError(401, 'UNAUTHENTICATED', 'La sesión MFA no está vigente.');
const rejectedCode = () =>
  new HttpError(401, 'MFA_CODE_REJECTED', 'El código no es válido o ya no está disponible.');
const blocked = (seconds: number) =>
  new HttpError(429, 'ABUSE_LIMIT_TRIGGERED', 'Demasiados intentos. Intenta más tarde.', seconds);
const safeIp = (address?: string) => (address && isIP(address) ? address : null);

export function acceptsMfaStep(
  secretBase32: string,
  code: string,
  timestampMs: number,
  lastVerifiedStep: bigint | null,
) {
  const result = verifyTotpCode({ secretBase32, code, timestampMs, lastVerifiedStep });
  return result.valid ? (result.matchedStep ?? null) : null;
}

export async function lockMfaAccounts(tx: Prisma.TransactionClient, first: string, second = first) {
  await tx.$queryRaw`SELECT id FROM digital_accounts WHERE id IN (${first}::uuid, ${second}::uuid) ORDER BY id FOR UPDATE`;
}

async function rolesFor(tx: Prisma.TransactionClient, accountId: string) {
  return tx.$queryRaw<{ code: RoleCode; is_privileged: boolean }[]>`
    SELECT r.code, r.is_privileged FROM account_roles ar JOIN roles r ON ar.role_id = r.id
    WHERE ar.account_id = ${accountId}::uuid ORDER BY r.id FOR SHARE OF ar, r
  `;
}

// data-model.md §2.5 and §3 establish factor ownership, encrypted fields, and locked transitions.
export class MfaService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly sessions: SessionService,
    private readonly audit: AuditRepository,
    private readonly env: AppEnv,
    private readonly abuse: AbuseProtectionStore,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  private async subject(
    tx: Prisma.TransactionClient,
    actor: MfaSession,
    level: 'MFA_PENDING' | 'MFA_VERIFIED',
  ) {
    const account = await tx.digitalAccount.findUnique({
      where: { id: actor.accountId },
      select: {
        id: true,
        email: true,
        status: true,
        contactVerifiedAt: true,
        mfaStatus: true,
        hospitalLink: { select: { id: true } },
      },
    });
    if (account?.status !== 'ACTIVE' || !account.contactVerifiedAt) throw unauthenticated();
    const roles = await rolesFor(tx, actor.accountId);
    if (!roles.some((role) => role.is_privileged)) throw forbidden();
    await tx.$queryRaw`SELECT id FROM sessions WHERE id = ${actor.sessionId}::uuid AND account_id = ${actor.accountId}::uuid FOR UPDATE`;
    const session = await tx.session.findUnique({ where: { id: actor.sessionId } });
    const now = this.clock();
    if (
      !session ||
      session.accountId !== actor.accountId ||
      session.status !== 'ACTIVE' ||
      session.tokenHash !== hashOpaqueToken(actor.rawToken) ||
      session.idleExpiresAt <= now ||
      session.absoluteExpiresAt <= now
    )
      throw unauthenticated();
    if (session.authLevel !== level) throw forbidden();
    return { account, roles };
  }

  async recordFailure(
    action: AuditAction,
    actor?: Pick<MfaSession, 'accountId' | 'ip'>,
    error?: unknown,
    targetId = actor?.accountId,
  ) {
    await this.audit.recordNonSuccessIndependent({
      action,
      actorAccountId: actor?.accountId ?? null,
      targetResource: 'mfa',
      targetId,
      outcome:
        error instanceof HttpError ? (error.statusCode === 429 ? 'BLOCKED' : 'DENIED') : 'FAILED',
      reasonCode: error instanceof HttpError ? error.code : 'MFA_TRANSACTION_FAILED',
      ipAddress: safeIp(actor?.ip),
      correlationId: resolveCorrelationId(),
      metadata: { scope: 'mfa' },
    });
  }

  private async failAfterRollback(
    action: AuditAction,
    actor: MfaSession,
    error: unknown,
  ): Promise<never> {
    await this.recordFailure(action, actor, error);
    throw error instanceof HttpError
      ? error
      : new HttpError(500, 'INTERNAL_SERVER_ERROR', 'No fue posible completar la operación MFA.');
  }

  async start(actor: MfaSession) {
    return this.prisma
      .$transaction(async (tx) => {
        await lockMfaAccounts(tx, actor.accountId);
        const { account } = await this.subject(tx, actor, 'MFA_PENDING');
        await this.checkBudget(tx, actor.accountId);
        if (account.mfaStatus !== 'REQUIRED_UNCONFIGURED') throw forbidden();
        const generated = generateTotpSecret(account.email);
        const encrypted = encryptTotpSecret(generated.secretBase32, this.env.MFA_ENCRYPTION_KEY);
        await tx.mfaFactor.create({
          data: {
            ...encrypted,
            accountId: account.id,
            secretCiphertext: Uint8Array.from(encrypted.secretCiphertext),
            secretIv: Uint8Array.from(encrypted.secretIv),
            secretAuthTag: Uint8Array.from(encrypted.secretAuthTag),
          },
        });
        await tx.digitalAccount.update({
          where: { id: account.id },
          data: { mfaStatus: 'ENROLLMENT_PENDING' },
        });
        await this.audit.recordSuccessInTransaction(tx, {
          action: 'MFA_ENROLLMENT_STARTED',
          targetResource: 'mfa',
          targetId: account.id,
          actorAccountId: account.id,
          ipAddress: safeIp(actor.ip),
          correlationId: resolveCorrelationId(),
          metadata: {
            scope: 'mfa',
            mfaStatusFrom: account.mfaStatus,
            mfaStatusTo: 'ENROLLMENT_PENDING',
          },
        });
        return {
          otpauthUri: generated.otpauthUri,
          manualKey: generated.secretBase32,
          periodSeconds: generated.periodSeconds,
          digits: generated.digits,
        };
      })
      .catch((error: unknown) => this.failAfterRollback('MFA_VERIFICATION_FAILED', actor, error));
  }

  private async checkBudget(tx: Prisma.TransactionClient, accountId: string) {
    const budget = await this.abuse.isBlocked('mfa', accountId, tx);
    if (budget.blocked) throw blocked(budget.retryAfterSeconds ?? 1);
  }

  async verify(actor: MfaSession, code: string, enrolling: boolean) {
    const result = await this.prisma
      .$transaction(async (tx) => {
        await lockMfaAccounts(tx, actor.accountId);
        const { account, roles } = await this.subject(tx, actor, 'MFA_PENDING');
        if (account.mfaStatus !== (enrolling ? 'ENROLLMENT_PENDING' : 'ENABLED')) throw forbidden();
        await tx.$queryRaw`SELECT id FROM mfa_factors WHERE account_id = ${account.id}::uuid FOR UPDATE`;
        const factor = await tx.mfaFactor.findUniqueOrThrow({ where: { accountId: account.id } });
        if (factor.keyVersion !== 1 || (factor.enrolledAt === null) !== enrolling)
          throw forbidden();
        const now = this.clock();
        await this.checkBudget(tx, account.id);
        const secret = decryptTotpSecret(
          {
            secretCiphertext: Buffer.from(factor.secretCiphertext),
            secretIv: Buffer.from(factor.secretIv),
            secretAuthTag: Buffer.from(factor.secretAuthTag),
            keyVersion: factor.keyVersion,
          },
          this.env.MFA_ENCRYPTION_KEY,
        );
        const step = acceptsMfaStep(secret, code, now.getTime(), factor.lastVerifiedStep);
        if (step === null) {
          // The account lock serializes this existing PostgreSQL budget and session invalidation.
          const attempt = await this.abuse.consumeAttempt(
            { policy: 'mfa', subjectKey: account.id },
            tx,
          );
          if (!attempt.allowed)
            await this.sessions.revokeSessionById(
              {
                sessionId: actor.sessionId,
                actorAccountId: account.id,
                reason: 'ABUSE_LOCKOUT',
                ipAddress: safeIp(actor.ip),
              },
              tx,
            );
          return {
            error: attempt.allowed ? rejectedCode() : blocked(attempt.retryAfterSeconds ?? 1),
          };
        }

        await tx.mfaFactor.update({
          where: { id: factor.id },
          data: {
            lastVerifiedStep: step,
            ...(enrolling ? { enrolledAt: now } : {}),
          },
        });
        if (enrolling)
          await tx.digitalAccount.update({
            where: { id: account.id },
            data: { mfaStatus: 'ENABLED' },
          });
        const rotation = await this.sessions.rotateSession(
          {
            currentRawToken: actor.rawToken,
            nextAuthLevel: 'MFA_VERIFIED',
            ipAddress: safeIp(actor.ip),
          },
          tx,
        );
        await this.audit.recordSuccessInTransaction(tx, {
          action: enrolling ? 'MFA_ENROLLED' : 'MFA_VERIFICATION_SUCCEEDED',
          actorAccountId: account.id,
          targetResource: 'mfa',
          targetId: account.id,
          ipAddress: safeIp(actor.ip),
          correlationId: resolveCorrelationId(),
          metadata: {
            scope: 'mfa',
            authLevel: 'MFA_VERIFIED',
            mfaStatusFrom: account.mfaStatus,
            mfaStatusTo: 'ENABLED',
          },
        });
        return {
          rotation,
          identity: {
            authLevel: 'MFA_VERIFIED',
            mfaStatus: 'ENABLED',
            account: {
              id: account.id,
              email: account.email,
              roles: roles.map(({ code }) => code),
              hasLinkedHospitalRecord: account.hospitalLink !== null,
            },
          },
        };
      })
      .catch((error: unknown) =>
        this.failAfterRollback(
          error instanceof HttpError && error.statusCode === 429
            ? 'ABUSE_LIMIT_TRIGGERED'
            : 'MFA_VERIFICATION_FAILED',
          actor,
          error,
        ),
      );
    if (result.error) {
      await this.recordFailure('MFA_VERIFICATION_FAILED', actor, rejectedCode());
      if (result.error.statusCode === 429)
        await this.recordFailure('ABUSE_LIMIT_TRIGGERED', actor, result.error);
      throw result.error;
    }
    return result;
  }

  async authorizeReset(tx: Prisma.TransactionClient, actor: MfaSession, targetId: string) {
    await lockMfaAccounts(tx, actor.accountId, targetId);
    const { account } = await this.subject(tx, actor, 'MFA_VERIFIED');
    if (account.mfaStatus !== 'ENABLED') throw forbidden();
    if (account.id === targetId) throw forbidden('SELF_MFA_RESET_DENIED');
    const grants = await tx.$queryRaw<{ id: string }[]>`
      SELECT r.id FROM account_roles ar
      JOIN roles r ON r.id = ar.role_id
      JOIN role_permissions rp ON rp.role_id = r.id
      JOIN permissions p ON p.id = rp.permission_id
      WHERE ar.account_id = ${account.id}::uuid AND r.code = 'ADMIN_SEGURIDAD' AND r.is_privileged
        AND p.resource = 'mfa' AND p.action = 'reset_other'
      FOR SHARE OF ar, r, rp, p
    `;
    if (!grants.length) throw forbidden('PERMISSION_DENIED');
  }

  // Caller holds the account row in both web and local contingency paths.
  async resetLocked(
    tx: Prisma.TransactionClient,
    targetId: string,
    reason: string,
    actor?: MfaSession,
  ) {
    resetReasonSchema.parse(reason);
    const target = await tx.digitalAccount.findUnique({
      where: { id: targetId },
      select: { mfaStatus: true, status: true },
    });
    if (!target) throw new HttpError(404, 'NOT_FOUND', 'Cuenta no encontrada.');
    const roles = await rolesFor(tx, targetId);
    if (
      target.status !== 'ACTIVE' ||
      !roles.some((role) => role.is_privileged && (actor || role.code === 'ADMIN_SEGURIDAD')) ||
      target.mfaStatus === 'NOT_REQUIRED'
    )
      throw forbidden();
    const removed = await tx.mfaFactor.deleteMany({ where: { accountId: targetId } });
    if (
      !actor &&
      target.mfaStatus === 'REQUIRED_UNCONFIGURED' &&
      removed.count === 0 &&
      (await tx.session.count({ where: { accountId: targetId, status: 'ACTIVE' } })) === 0
    )
      return;
    await tx.digitalAccount.update({
      where: { id: targetId },
      data: { mfaStatus: 'REQUIRED_UNCONFIGURED' },
    });
    const revoked = await this.sessions.revokeAllAccountSessions(
      {
        accountId: targetId,
        reason: 'MFA_RESET',
        actorAccountId: actor?.accountId ?? null,
        ipAddress: safeIp(actor?.ip),
        auditWhenZero: false,
      },
      tx,
    );
    await this.audit.recordSuccessInTransaction(tx, {
      action: 'MFA_RESET_BY_ADMIN',
      targetResource: 'mfa',
      targetId,
      actorAccountId: actor?.accountId ?? null,
      reasonCode: actor ? 'ADMIN_MFA_RESET_REQUESTED' : 'LOCAL_MFA_CONTINGENCY_RESET',
      ipAddress: safeIp(actor?.ip),
      correlationId: resolveCorrelationId(),
      metadata: {
        scope: 'mfa',
        channel: actor ? 'web' : 'cli',
        revokedCount: revoked.revokedCount,
        mfaStatusFrom: target.mfaStatus,
        mfaStatusTo: 'REQUIRED_UNCONFIGURED',
      },
    });
  }
}
