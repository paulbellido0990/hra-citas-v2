import { isIP } from 'node:net';
import type { AppEnv } from '../../config/env.js';
import type { AccountStatus, Prisma, PrismaClient } from '../../generated/prisma/client.js';
import {
  assertDeliveryRecipient,
  type ContactDeliveryPort,
} from '../../shared/delivery/contact-delivery.js';
import type { DeferredContactWork } from '../../shared/delivery/deferred-contact-work.js';
import { HttpError } from '../../shared/http/errors.js';
import { resolveCorrelationId } from '../../shared/observability/correlation.js';
import type { AbuseProtectionStore } from '../../shared/security/abuse-protection.js';
import { hashPassword, validatePasswordPolicy } from '../../shared/security/password.js';
import { generateOpaqueToken, hashOpaqueToken } from '../../shared/security/tokens.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import type { SessionService } from './session.service.js';

type Policy = 'recovery_request' | 'recovery_confirm';
const purpose = 'PASSWORD_RECOVERY';
const invalid = () =>
  new HttpError(400, 'VALIDATION_ERROR', 'El código o la nueva contraseña no son válidos.');
const blocked = (seconds?: number) =>
  new HttpError(429, 'ABUSE_LIMIT_TRIGGERED', 'Demasiados intentos. Intenta más tarde.', seconds);
const unavailable = () =>
  new HttpError(500, 'INTERNAL_SERVER_ERROR', 'No fue posible completar la recuperación.');

function auditContext(ip: string) {
  return {
    correlationId: resolveCorrelationId(),
    ipAddress: isIP(ip) ? ip : null,
    targetResource: 'digital_account',
    metadata: { scope: 'recovery', channel: 'api' },
  };
}

function eligible<T extends { status: AccountStatus; contactVerifiedAt: Date | null }>(
  account: T | null,
): account is T {
  return account?.status === 'ACTIVE' && account.contactVerifiedAt !== null;
}

async function lockAccount(tx: Prisma.TransactionClient, accountId: string) {
  await tx.$queryRaw`SELECT id FROM digital_accounts WHERE id = ${accountId}::uuid FOR UPDATE`;
}

async function databaseTime(tx: Prisma.TransactionClient) {
  const [row] = await tx.$queryRaw<{ instant: Date }[]>`SELECT clock_timestamp() AS instant`;
  return row!.instant;
}

export class RecoveryService {
  constructor(
    private readonly env: AppEnv,
    private readonly prisma: PrismaClient,
    private readonly audit: AuditRepository,
    private readonly sessions: SessionService,
    private readonly abuse: AbuseProtectionStore,
    private readonly delivery: ContactDeliveryPort,
    private readonly contactWork: DeferredContactWork,
  ) {}

  private async consume(
    policy: Policy,
    subjectKey: string,
    context: ReturnType<typeof auditContext>,
  ) {
    const decision = await this.abuse.consumeAttempt({
      policy,
      subjectKey,
      ipAddress: context.ipAddress,
      correlationId: context.correlationId,
    });
    if (!decision.allowed) throw blocked(decision.retryAfterSeconds);
  }

  private async failure(
    context: ReturnType<typeof auditContext>,
    reasonCode: string,
    outcome: 'DENIED' | 'FAILED' | 'BLOCKED',
  ) {
    await this.audit.recordNonSuccessIndependent({
      ...context,
      action: 'RECOVERY_FAILED',
      outcome,
      reasonCode,
    });
  }

  async recordInvalidInput(policy: Policy, ip: string) {
    const context = auditContext(ip);
    await this.failure(context, 'INVALID_RECOVERY_INPUT', 'DENIED');
    await this.consume(policy, 'ip:' + ip, context);
  }

  async request(email: string, ip: string) {
    const context = auditContext(ip);
    await this.consume('recovery_request', 'ip:' + ip, context);
    await this.consume('recovery_request', 'email:' + email, context);
    // Every admissible HTTP request enqueues the same work, before any account lookup.
    this.contactWork.schedule(context.correlationId, () => this.deliverRequest(email, context));
  }

  private async deliverRequest(email: string, context: ReturnType<typeof auditContext>) {
    try {
      assertDeliveryRecipient(
        email,
        this.env.MAIL_DELIVERY_MODE === 'smtp' ? null : this.env.SYNTHETIC_EMAIL_DOMAIN,
      );
    } catch {
      await this.failure(context, 'CONTACT_NOT_ELIGIBLE', 'DENIED');
      return;
    }

    let issued;
    try {
      issued = await this.prisma.$transaction(async (tx) => {
        const candidate = await tx.digitalAccount.findUnique({
          where: { email },
          select: { id: true },
        });
        if (!candidate) return;
        await lockAccount(tx, candidate.id);
        const account = await tx.digitalAccount.findUnique({
          where: { id: candidate.id },
          select: { id: true, email: true, status: true, contactVerifiedAt: true },
        });
        if (!eligible(account) || account.email !== email) return;
        const createdAt = await databaseTime(tx);
        const expiresAt = new Date(
          createdAt.getTime() + this.env.RECOVERY_TOKEN_TTL_MINUTES * 60_000,
        );
        const { rawToken, tokenHash } = generateOpaqueToken();
        await tx.oneTimeToken.create({
          data: { accountId: account.id, purpose, tokenHash, expiresAt, createdAt },
        });
        await this.audit.recordSuccessInTransaction(tx, {
          ...context,
          action: 'RECOVERY_REQUESTED',
          targetId: account.id,
        });
        return { rawToken, expiresAt };
      });
    } catch {
      await this.failure(context, 'RECOVERY_REQUEST_TRANSACTION_FAILED', 'FAILED');
      return;
    }
    if (!issued) {
      await this.failure(context, 'CONTACT_NOT_ELIGIBLE', 'DENIED');
      return;
    }
    try {
      await this.delivery.send({
        recipientEmail: email,
        purpose,
        subject: 'Recuperación de acceso HRA',
        verificationToken: issued.rawToken,
        expiresAt: issued.expiresAt,
        correlationId: context.correlationId,
      });
    } catch {
      await this.failure(context, 'RECOVERY_DELIVERY_FAILED', 'FAILED');
    }
  }

  async confirm(rawToken: string, newPassword: string, ip: string) {
    const context = auditContext(ip);
    const subjectKey = 'ip:' + ip;
    try {
      const restriction = await this.abuse.isBlocked('recovery_confirm', subjectKey);
      if (restriction.blocked) throw blocked(restriction.retryAfterSeconds);
      if (!validatePasswordPolicy(newPassword).valid) throw invalid();

      const tokenHash = hashOpaqueToken(rawToken);
      const candidate = await this.prisma.oneTimeToken.findUnique({
        where: { tokenHash },
        select: { id: true, accountId: true, purpose: true, consumedAt: true, invalidatedAt: true },
      });
      if (candidate?.purpose !== purpose || candidate.consumedAt || candidate.invalidatedAt)
        throw invalid();
      const passwordHash = await hashPassword(newPassword);

      // data-model.md §2.1, §2.6, §2.7 and §4: account before token and session writes.
      await this.prisma.$transaction(async (tx) => {
        await lockAccount(tx, candidate.accountId);
        const account = await tx.digitalAccount.findUnique({
          where: { id: candidate.accountId },
          select: {
            id: true,
            email: true,
            status: true,
            contactVerifiedAt: true,
            hospitalLink: { select: { hospitalRecord: { select: { syntheticDni: true } } } },
          },
        });
        if (
          !eligible(account) ||
          !validatePasswordPolicy(newPassword, {
            email: account.email,
            dni: account.hospitalLink?.hospitalRecord.syntheticDni,
          }).valid
        )
          throw invalid();

        await tx.$queryRaw`SELECT id FROM one_time_tokens WHERE id = ${candidate.id}::uuid FOR UPDATE`;
        const now = await databaseTime(tx);
        const currentRestriction = await this.abuse.isBlocked('recovery_confirm', subjectKey, tx);
        if (currentRestriction.blocked) throw blocked(currentRestriction.retryAfterSeconds);
        const consumed = await tx.oneTimeToken.updateMany({
          where: {
            id: candidate.id,
            accountId: account.id,
            tokenHash,
            purpose,
            expiresAt: { gt: now },
            consumedAt: null,
            invalidatedAt: null,
          },
          data: { consumedAt: now },
        });
        if (consumed.count !== 1) throw invalid();

        await tx.digitalAccount.update({ where: { id: account.id }, data: { passwordHash } });
        await tx.oneTimeToken.updateMany({
          where: { accountId: account.id, purpose, consumedAt: null, invalidatedAt: null },
          data: { invalidatedAt: now },
        });
        const revoked = await this.sessions.revokeAllAccountSessions(
          {
            accountId: account.id,
            reason: 'PASSWORD_RECOVERY',
            ipAddress: context.ipAddress,
            correlationId: context.correlationId,
          },
          tx,
        );
        await this.audit.recordSuccessInTransaction(tx, {
          ...context,
          actorAccountId: account.id,
          targetId: account.id,
          action: 'RECOVERY_COMPLETED',
          metadata: { ...context.metadata, revokedCount: revoked.revokedCount },
        });
      });
    } catch (error) {
      if (error instanceof HttpError && error.statusCode === 400) {
        await this.failure(context, 'INVALID_RECOVERY_CONFIRMATION', 'DENIED');
        await this.consume('recovery_confirm', subjectKey, context);
        throw error;
      }
      if (error instanceof HttpError && error.statusCode === 429) {
        await this.failure(context, 'ABUSE_THRESHOLD_REACHED', 'BLOCKED');
        throw error;
      }
      await this.failure(context, 'RECOVERY_CONFIRM_TRANSACTION_FAILED', 'FAILED');
      throw unavailable();
    }
  }
}
