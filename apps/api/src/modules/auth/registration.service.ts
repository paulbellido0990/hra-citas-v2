import { randomInt, randomUUID } from 'node:crypto';
import { acquireEligibilityBarrier } from '../../shared/notifications/eligibility-barrier.js';
import { isIP } from 'node:net';
import type { DeferredContactWork } from '../../shared/delivery/deferred-contact-work.js';
import { resolveCorrelationId } from '../../shared/observability/correlation.js';
import type { AppEnv } from '../../config/env.js';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import type {
  ContactDeliveryMessage,
  ContactDeliveryPort,
} from '../../shared/delivery/contact-delivery.js';
import { HttpError } from '../../shared/http/errors.js';
import type {
  AbusePolicyName,
  AbuseProtectionStore,
} from '../../shared/security/abuse-protection.js';
import { hashPassword } from '../../shared/security/password.js';
import { generateOpaqueToken, hashOpaqueToken } from '../../shared/security/tokens.js';
import type { AuditRepository } from '../audit/audit.repository.js';

// SPEC-001 data-model.md sections 2.1, 2.4 and 2.7 govern account state,
// role assignment and the one-time token lifecycle.
const purpose = 'CONTACT_VERIFICATION';
const invalidToken = () =>
  new HttpError(400, 'VALIDATION_ERROR', 'El código no es válido o ya no está disponible.');
const rateError = (seconds?: number) =>
  new HttpError(429, 'ABUSE_LIMIT_TRIGGERED', 'Demasiados intentos. Intenta más tarde.', seconds);
const internalError = () =>
  new HttpError(500, 'INTERNAL_SERVER_ERROR', 'No fue posible completar la solicitud.');

type ContactScope = 'register' | 'verify_contact';
const contactAction = (scope: ContactScope) =>
  scope === 'register' ? 'ACCOUNT_REGISTERED' : 'CONTACT_VERIFICATION_FAILED';

const auditContext = (scope: ContactScope, ip: string) => ({
  correlationId: resolveCorrelationId(),
  actorAccountId: null,
  ipAddress: isIP(ip) ? ip : null,
  metadata: { scope, channel: 'api' },
});

async function lockAccount(tx: Prisma.TransactionClient, id: string) {
  await tx.$queryRaw`SELECT id FROM digital_accounts WHERE id = ${id}::uuid FOR UPDATE`;
  return tx.digitalAccount.findUnique({ where: { id }, select: { status: true } });
}

async function databaseTime(tx: Prisma.TransactionClient): Promise<Date> {
  const [row] = await tx.$queryRaw<{ instant: Date }[]>`SELECT clock_timestamp() AS instant`;
  return row!.instant;
}

export class RegistrationService {
  constructor(
    private readonly env: AppEnv,
    private readonly prisma: PrismaClient,
    private readonly audit: AuditRepository,
    private readonly abuse: AbuseProtectionStore,
    private readonly delivery: ContactDeliveryPort,
    private readonly contactWork: DeferredContactWork,
  ) {}

  private async consume(policy: AbusePolicyName, ip: string) {
    const decision = await this.abuse.consumeAttempt({
      policy,
      subjectKey: ip,
      ipAddress: isIP(ip) ? ip : null,
    });
    if (!decision.allowed) throw rateError(decision.retryAfterSeconds);
  }

  async recordInvalidInput(scope: ContactScope, ip: string): Promise<void> {
    await this.audit.recordNonSuccessIndependent({
      ...auditContext(scope, ip),
      action: contactAction(scope),
      targetResource: 'digital_account',
      outcome: 'DENIED',
      reasonCode: scope === 'register' ? 'INVALID_REGISTRATION_INPUT' : 'INVALID_CONTACT_INPUT',
    });
    await this.consume(scope, ip);
  }

  async request(email: string, ip: string, password?: string): Promise<void> {
    const scope = password === undefined ? 'verify_contact' : 'register';
    const context = auditContext(scope, ip);
    await this.consume(scope, ip);
    let issued: { accountId: string; message: ContactDeliveryMessage } | undefined;
    try {
      const passwordHash = password === undefined ? undefined : await hashPassword(password);
      issued = await this.prisma.$transaction(async (tx) => {
        let accountId: string;
        if (passwordHash !== undefined) {
          const [account] = await tx.digitalAccount.createManyAndReturn({
            data: {
              email,
              passwordHash,
              status: 'PENDING_VERIFICATION',
              mfaStatus: 'NOT_REQUIRED',
            },
            skipDuplicates: true,
            select: { id: true },
          });
          if (!account) return;
          accountId = account.id;
          await this.audit.recordSuccessInTransaction(tx, {
            ...context,
            action: 'ACCOUNT_REGISTERED',
            targetResource: 'digital_account',
            targetId: accountId,
          });
        } else {
          const account = await tx.digitalAccount.findUnique({
            where: { email },
            select: { id: true },
          });
          if (!account || (await lockAccount(tx, account.id))?.status !== 'PENDING_VERIFICATION')
            return;
          accountId = account.id;
        }
        const now = await databaseTime(tx);
        await tx.oneTimeToken.updateMany({
          where: { accountId, purpose, consumedAt: null, invalidatedAt: null },
          data: { invalidatedAt: now },
        });
        const { rawToken, tokenHash } = generateOpaqueToken();
        const expiresAt = new Date(
          now.getTime() + this.env.CONTACT_VERIFICATION_TTL_MINUTES * 60_000,
        );
        await tx.oneTimeToken.create({ data: { accountId, purpose, tokenHash, expiresAt } });
        return {
          accountId,
          message: {
            recipientEmail: email,
            purpose,
            subject: 'Verificación de contacto HRA',
            verificationToken: rawToken,
            expiresAt,
          },
        };
      });
    } catch {
      await this.audit.recordNonSuccessIndependent({
        ...context,
        action: contactAction(scope),
        targetResource: 'digital_account',
        outcome: 'FAILED',
        reasonCode: 'REGISTRATION_TRANSACTION_FAILED',
      });
      throw internalError();
    }

    if (!issued) {
      await this.audit.recordNonSuccessIndependent({
        ...context,
        action: contactAction(scope),
        targetResource: 'digital_account',
        outcome: 'DENIED',
        reasonCode: scope === 'register' ? 'DUPLICATE_REGISTRATION' : 'CONTACT_NOT_ELIGIBLE',
      });
      return;
    }

    const { accountId, message } = issued;
    this.contactWork.schedule(context.correlationId, () =>
      this.deliver(accountId, message, context),
    );
  }

  private async deliver(
    accountId: string,
    message: ContactDeliveryMessage,
    context: ReturnType<typeof auditContext>,
  ): Promise<void> {
    let delivered = false;
    try {
      await this.delivery.send({ ...message, correlationId: context.correlationId });
      delivered = true;
      await this.prisma.$transaction((tx) =>
        this.audit.recordSuccessInTransaction(tx, {
          ...context,
          action: 'CONTACT_VERIFICATION_SENT',
          targetResource: 'digital_account',
          targetId: accountId,
          metadata: {
            ...context.metadata,
            channel: this.env.MAIL_DELIVERY_MODE === 'smtp' ? 'smtp_email' : 'synthetic_email',
          },
        }),
      );
    } catch {
      await this.audit.recordNonSuccessIndependent({
        ...context,
        action: 'CONTACT_VERIFICATION_FAILED',
        targetResource: 'digital_account',
        outcome: 'FAILED',
        targetId: accountId,
        reasonCode: delivered ? 'CONTACT_DELIVERY_AUDIT_FAILED' : 'CONTACT_DELIVERY_FAILED',
      });
    }
  }

  async verify(rawToken: string, ip: string): Promise<void> {
    const context = auditContext('verify_contact', ip);
    const blocked = await this.abuse.isBlocked('verify_contact', ip);
    if (blocked.blocked) throw rateError(blocked.retryAfterSeconds);
    const tokenHash = hashOpaqueToken(rawToken);
    try {
      await this.prisma.$transaction(async (tx) => {
        await acquireEligibilityBarrier(tx, 'EXCLUSIVE');
        const token = await tx.oneTimeToken.findUnique({
          where: { tokenHash },
          select: { id: true, purpose: true, accountId: true },
        });
        if (!token || token.purpose !== purpose) throw invalidToken();
        if ((await lockAccount(tx, token.accountId))?.status !== 'PENDING_VERIFICATION')
          throw invalidToken();
        const now = await databaseTime(tx);
        const consumed = await tx.oneTimeToken.updateMany({
          where: { id: token.id, consumedAt: null, invalidatedAt: null, expiresAt: { gt: now } },
          data: { consumedAt: now },
        });
        if (consumed.count !== 1) throw invalidToken();
        const role = await tx.role.findUniqueOrThrow({
          where: { code: 'PACIENTE' },
          select: { id: true },
        });
        const verifiedAccount = await tx.digitalAccount.update({
          where: { id: token.accountId },
          data: { status: 'ACTIVE', contactVerifiedAt: now },
          select: { id: true, email: true },
        });
        await tx.accountRole.create({ data: { accountId: token.accountId, roleId: role.id } });
        if (this.env.MAIL_DELIVERY_MODE === 'smtp') {
          const existingLink = await tx.accountHospitalLink.findUnique({
            where: { accountId: token.accountId },
            select: { id: true },
          });
          if (!existingLink) {
            const localLabel = (verifiedAccount.email.split('@')[0] ?? '')
              .replace(/[._+-]+/g, ' ')
              .trim()
              .slice(0, 120);
            const displayName =
              localLabel.length >= 3
                ? localLabel.replace(/\b\w/g, (ch) => ch.toUpperCase())
                : 'Paciente HRA';
            const suffix = String(randomInt(100000, 999999));
            const record = await tx.hospitalRecord.create({
              data: {
                id: randomUUID(),
                syntheticDni: `80${suffix}`,
                hraHistoryCode: `HRA-2026-${suffix}`,
                fullName: displayName,
                isSynthetic: true,
                dataSource: 'MANUAL_HRA',
                dataRecordedAt: now,
                createdByAccountId: token.accountId,
              },
              select: { id: true },
            });
            await tx.accountHospitalLink.create({
              data: {
                accountId: token.accountId,
                hospitalRecordId: record.id,
                linkedByAccountId: token.accountId,
                reason: 'Vinculación administrativa automática al verificar correo electrónico.',
                linkedAt: now,
              },
            });
            await tx.demoEligibility.createMany({
              data: [
                {
                  id: randomUUID(),
                  patientId: record.id,
                  modality: 'SIS',
                  decision: 'ELIGIBLE',
                  validFrom: now,
                  validUntil: null,
                  fixtureRef: 'live-self-service-v1',
                },
                {
                  id: randomUUID(),
                  patientId: record.id,
                  modality: 'PARTICULAR',
                  decision: 'ELIGIBLE',
                  validFrom: now,
                  validUntil: null,
                  fixtureRef: 'live-self-service-v1',
                },
              ],
            });
          }
        }
        await tx.oneTimeToken.updateMany({
          where: { accountId: token.accountId, purpose, consumedAt: null, invalidatedAt: null },
          data: { invalidatedAt: now },
        });
        await this.audit.recordSuccessInTransaction(tx, {
          ...context,
          action: 'CONTACT_VERIFIED',
          targetResource: 'digital_account',
          targetId: token.accountId,
        });
      });
    } catch (error) {
      const invalid = error instanceof HttpError && error.statusCode === 400;
      await this.audit.recordNonSuccessIndependent({
        ...context,
        action: 'CONTACT_VERIFICATION_FAILED',
        targetResource: 'digital_account',
        outcome: invalid ? 'DENIED' : 'FAILED',
        reasonCode: invalid ? 'INVALID_CONTACT_TOKEN' : 'VERIFICATION_TRANSACTION_FAILED',
      });
      if (invalid) {
        await this.consume('verify_contact', ip);
        throw error;
      }
      throw internalError();
    }
  }
}
