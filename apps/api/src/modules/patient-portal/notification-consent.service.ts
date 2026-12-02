import { acquireEligibilityBarrier } from '../../shared/notifications/eligibility-barrier.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AuditOutcome, Prisma, type PrismaClient } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import {
  assertNoSecretsInIdempotentResponse,
  computeIdempotencyRequestHash,
  DEFAULT_IDEMPOTENCY_TTL_MS,
  deriveAdvisoryLockKey,
  parseRequiredIdempotencyKey,
} from '../../shared/http/idempotency.middleware.js';
import { resolveCorrelationId } from '../../shared/observability/correlation.js';
import { secureCompareHexHashes } from '../../shared/security/tokens.js';
import {
  forbiddenAccess,
  NOTIFICATION_CONSENT_MANAGE_OWN,
  NOTIFICATION_CONSENT_READ_OWN,
  type PermissionPair,
} from '../access-control/rbac-policy.js';
import { authorizeInTransaction, type AccessActor } from '../access-control/transactional-authz.js';
import type { AuditRepository } from '../audit/audit.repository.js';

type Tx = Prisma.TransactionClient;

export const CURRENT_NOTIFICATION_CONSENT_VERSION = 'optin-v1' as const;
export const NOTIFICATION_CONSENT_CHANNEL = 'VERIFIED_ACCOUNT_EMAIL' as const;
export const NOTIFICATION_DELIVERY_NOTICE =
  'Captura DEMO administrativa deshabilitada en este entorno; no realiza entrega SMTP ni acredita recepción o lectura.';
export const NOTIFICATION_DELIVERY_ACTIVE_NOTICE =
  'Captura DEMO administrativa habilitada en entorno de prueba; no realiza entrega SMTP ni acredita recepción o lectura.';

const UpdateConsentSchema = z
  .object({
    granted: z.boolean(),
    expectedVersion: z.number().int().min(0),
    consentVersion: z.literal(CURRENT_NOTIFICATION_CONSENT_VERSION),
  })
  .strict();

export interface NotificationConsentSummary {
  granted: boolean;
  channel: typeof NOTIFICATION_CONSENT_CHANNEL;
  verifiedEmail: string;
  consentVersion: typeof CURRENT_NOTIFICATION_CONSENT_VERSION;
  version: number;
  grantedAt: string | null;
  revokedAt: string | null;
  updatedAt: string | null;
  deliveryActive: boolean;
  deliveryNotice: string;
}

export interface NotificationConsentEventItem {
  sequence: number;
  granted: boolean;
  consentVersion: typeof CURRENT_NOTIFICATION_CONSENT_VERSION;
  channel: typeof NOTIFICATION_CONSENT_CHANNEL;
  occurredAt: string;
  correlationId: string;
}

export interface NotificationConsentResponse {
  consent: NotificationConsentSummary;
  history: NotificationConsentEventItem[];
}

async function resolveAuthoritativeNow(tx: Tx, clock?: () => Date): Promise<Date> {
  if (clock) return clock();
  const [row] = await tx.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS now`;
  return row.now;
}

export async function assertPatientRole(
  tx: Tx,
  actor: AccessActor,
  permission: PermissionPair,
  clock: () => Date,
): Promise<{ email: string }> {
  await authorizeInTransaction(tx, actor, permission, clock, { requireMfa: false });
  const roles = await tx.$queryRaw<{ code: string }[]>`
    SELECT r.code::text AS code
    FROM account_roles ar
    JOIN roles r ON r.id = ar.role_id
    WHERE ar.account_id = ${actor.session.accountId}::uuid
      AND r.code = 'PACIENTE'::"RoleCode"
    FOR SHARE OF ar, r
  `;
  if (roles.length === 0) {
    throw forbiddenAccess();
  }
  const account = await tx.digitalAccount.findUnique({
    where: { id: actor.session.accountId },
    select: { email: true, status: true, contactVerifiedAt: true },
  });
  if (!account || account.status !== 'ACTIVE' || !account.contactVerifiedAt) {
    throw forbiddenAccess();
  }
  return { email: account.email };
}

/**
 * Constrained fields governed by data-model.md §5.3:
 * - PatientNotificationConsent.account_id, granted, consent_version ('optin-v1'), version,
 *   granted_at, revoked_at, updated_at
 * - PatientNotificationConsentEvent.id, account_id, sequence, granted, consent_version ('optin-v1'),
 *   channel ('VERIFIED_ACCOUNT_EMAIL'), occurred_at, correlation_id
 */
async function readDemoDeliveryCapabilityInTx(
  tx: Tx,
): Promise<{ deliveryActive: boolean; deliveryNotice: string }> {
  const [schema] = await tx.$queryRaw<
    { available: boolean }[]
  >`SELECT to_regclass('public.notification_mechanism_states') IS NOT NULL AS available`;
  if (!schema?.available) {
    return { deliveryActive: false, deliveryNotice: NOTIFICATION_DELIVERY_NOTICE };
  }
  const [state] = await tx.$queryRaw<
    { enabled: boolean; activated_from: Date | null; code_contract_version: string }[]
  >`SELECT enabled, activated_from, code_contract_version FROM notification_mechanism_states WHERE id = 1`;
  const active = Boolean(
    state?.enabled && state.activated_from && state.code_contract_version === 'spec007/v1',
  );
  return {
    deliveryActive: active,
    deliveryNotice: active ? NOTIFICATION_DELIVERY_ACTIVE_NOTICE : NOTIFICATION_DELIVERY_NOTICE,
  };
}

export async function readNotificationConsentSummaryInTx(
  tx: Tx,
  accountId: string,
  verifiedEmail: string,
): Promise<NotificationConsentSummary> {
  const capability = await readDemoDeliveryCapabilityInTx(tx);
  const row = await tx.patientNotificationConsent.findUnique({
    where: { accountId },
    select: {
      granted: true,
      consentVersion: true,
      version: true,
      grantedAt: true,
      revokedAt: true,
      updatedAt: true,
    },
  });
  if (!row) {
    return {
      granted: false,
      channel: NOTIFICATION_CONSENT_CHANNEL,
      verifiedEmail,
      consentVersion: CURRENT_NOTIFICATION_CONSENT_VERSION,
      version: 0,
      grantedAt: null,
      revokedAt: null,
      updatedAt: null,
      ...capability,
    };
  }
  return {
    granted: row.granted,
    channel: NOTIFICATION_CONSENT_CHANNEL,
    verifiedEmail,
    consentVersion: CURRENT_NOTIFICATION_CONSENT_VERSION,
    version: row.version,
    grantedAt: row.grantedAt ? row.grantedAt.toISOString() : null,
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    updatedAt: row.updatedAt.toISOString(),
    ...capability,
  };
}

async function readConsentResponseInTx(
  tx: Tx,
  accountId: string,
  verifiedEmail: string,
): Promise<NotificationConsentResponse> {
  const consent = await readNotificationConsentSummaryInTx(tx, accountId, verifiedEmail);
  const events = await tx.patientNotificationConsentEvent.findMany({
    where: { accountId },
    orderBy: { sequence: 'desc' },
    take: 20,
    select: {
      sequence: true,
      granted: true,
      consentVersion: true,
      channel: true,
      occurredAt: true,
      correlationId: true,
    },
  });
  return {
    consent,
    history: events.map((evt) => ({
      sequence: evt.sequence,
      granted: evt.granted,
      consentVersion: CURRENT_NOTIFICATION_CONSENT_VERSION,
      channel: NOTIFICATION_CONSENT_CHANNEL,
      occurredAt: evt.occurredAt.toISOString(),
      correlationId: evt.correlationId,
    })),
  };
}

/**
 * Documented pre-delivery revalidation boundary for SPEC-007:
 * Before dispatching any future administrative notification, SPEC-007 MUST verify in PostgreSQL
 * that patient_notification_consents.granted = true, digital_accounts.status = 'ACTIVE' and
 * digital_accounts.contact_verified_at IS NOT NULL. SPEC-006 performs zero deliveries.
 */
export async function isAccountEligibleForFutureNotificationDelivery(
  tx: Tx,
  accountId: string,
): Promise<boolean> {
  const [row] = await tx.$queryRaw<{ eligible: boolean }[]>`
    SELECT (
      c.granted = true
      AND a.status = 'ACTIVE'::"AccountStatus"
      AND a.contact_verified_at IS NOT NULL
    ) AS eligible
    FROM patient_notification_consents c
    JOIN digital_accounts a ON a.id = c.account_id
    WHERE c.account_id = ${accountId}::uuid
  `;
  return Boolean(row?.eligible);
}

export class NotificationConsentService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly audit: AuditRepository,
    private readonly clock?: () => Date,
  ) {}

  async getOwn(actor: AccessActor): Promise<NotificationConsentResponse> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const now = await resolveAuthoritativeNow(tx, this.clock);
        const { email } = await assertPatientRole(
          tx,
          actor,
          NOTIFICATION_CONSENT_READ_OWN,
          () => now,
        );
        return readConsentResponseInTx(tx, actor.session.accountId, email);
      });
    } catch (error) {
      const known = error instanceof HttpError;
      if (known && (error.statusCode === 401 || error.statusCode === 403)) {
        await this.audit.recordNonSuccessIndependent({
          action: 'AUTHORIZATION_DENIED',
          targetResource: 'notification_consent',
          targetId: null,
          actorAccountId: actor.session.accountId,
          ipAddress: actor.ipAddress ?? null,
          outcome: AuditOutcome.DENIED,
          reasonCode: error.code,
          metadata: { scope: 'patient_portal' },
        });
      }
      throw known
        ? error
        : new HttpError(
            500,
            'INTERNAL_SERVER_ERROR',
            'No fue posible consultar el consentimiento.',
          );
    }
  }

  async updateOwn(
    actor: AccessActor,
    rawBody: unknown,
    suppliedKey: string | undefined,
  ): Promise<{ status: 200; body: NotificationConsentResponse; replayed: boolean }> {
    const operation = 'updateOwnNotificationConsent';
    try {
      const idempotencyKey = parseRequiredIdempotencyKey(suppliedKey);
      const parsed = UpdateConsentSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw new HttpError(
          400,
          'VALIDATION_ERROR',
          'Los datos de consentimiento de notificaciones son inválidos o la versión no está vigente.',
        );
      }
      const input = parsed.data;
      const requestHash = computeIdempotencyRequestHash({ operation, body: input });
      const lockKey = deriveAdvisoryLockKey(actor.session.accountId, operation, idempotencyKey);
      const fallbackClock = this.clock ?? (() => new Date());

      return await this.prisma.$transaction(
        async (tx) => {
          await acquireEligibilityBarrier(tx, 'EXCLUSIVE');
          // Eligibility gate -> operation advisory -> accounts -> sessions/RBAC -> consent.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lockKey}::bigint)`;
          await assertPatientRole(tx, actor, NOTIFICATION_CONSENT_MANAGE_OWN, fallbackClock);
          const now = await resolveAuthoritativeNow(tx, this.clock);
          const { email } = await assertPatientRole(
            tx,
            actor,
            NOTIFICATION_CONSENT_MANAGE_OWN,
            () => now,
          );

          const prior = await tx.idempotencyRecord.findUnique({
            where: {
              actorAccountId_operation_idempotencyKey: {
                actorAccountId: actor.session.accountId,
                operation,
                idempotencyKey,
              },
            },
          });
          if (prior) {
            if (prior.expiresAt.getTime() > now.getTime()) {
              if (!secureCompareHexHashes(prior.requestHash, requestHash)) {
                throw new HttpError(
                  409,
                  'IDEMPOTENCY_CONFLICT',
                  'La clave Idempotency-Key ya fue utilizada con una solicitud diferente.',
                );
              }
              return {
                status: 200 as const,
                body: prior.responseBody as unknown as NotificationConsentResponse,
                replayed: true,
              };
            }
            await tx.idempotencyRecord.delete({
              where: {
                actorAccountId_operation_idempotencyKey: {
                  actorAccountId: actor.session.accountId,
                  operation,
                  idempotencyKey,
                },
              },
            });
          }

          const existingRows = await tx.$queryRaw<
            {
              granted: boolean;
              version: number;
              granted_at: Date | null;
              revoked_at: Date | null;
            }[]
          >`
            SELECT granted, version, granted_at, revoked_at
            FROM patient_notification_consents
            WHERE account_id = ${actor.session.accountId}::uuid
            FOR UPDATE
          `;
          const existing = existingRows[0];
          const currentVersion = existing?.version ?? 0;
          const currentGranted = existing?.granted ?? false;

          if (input.expectedVersion !== currentVersion) {
            throw new HttpError(
              409,
              'VERSION_CONFLICT',
              'La preferencia de notificaciones cambió previamente; actualice la vista antes de reintentar.',
            );
          }

          const stateChanged = input.granted !== currentGranted;

          if (stateChanged) {
            if (!existing) {
              await tx.patientNotificationConsent.create({
                data: {
                  accountId: actor.session.accountId,
                  granted: input.granted,
                  consentVersion: CURRENT_NOTIFICATION_CONSENT_VERSION,
                  version: 1,
                  grantedAt: input.granted ? now : null,
                  revokedAt: input.granted ? null : now,
                  updatedAt: now,
                },
              });
            } else {
              await tx.patientNotificationConsent.update({
                where: { accountId: actor.session.accountId },
                data: {
                  granted: input.granted,
                  consentVersion: CURRENT_NOTIFICATION_CONSENT_VERSION,
                  version: currentVersion + 1,
                  grantedAt: input.granted ? now : existing.granted_at,
                  revokedAt: input.granted ? existing.revoked_at : now,
                  updatedAt: now,
                },
              });
            }

            const [seqRow] = await tx.$queryRaw<[{ next_seq: number }]>`
              SELECT COALESCE(MAX(sequence), 0)::int + 1 AS next_seq
              FROM patient_notification_consent_events
              WHERE account_id = ${actor.session.accountId}::uuid
            `;

            await tx.patientNotificationConsentEvent.create({
              data: {
                id: randomUUID(),
                accountId: actor.session.accountId,
                sequence: seqRow.next_seq,
                granted: input.granted,
                consentVersion: CURRENT_NOTIFICATION_CONSENT_VERSION,
                channel: NOTIFICATION_CONSENT_CHANNEL,
                occurredAt: now,
                correlationId: resolveCorrelationId(),
              },
            });

            await this.audit.recordSuccessInTransaction(tx, {
              action: 'NOTIFICATION_CONSENT_UPDATED',
              targetResource: 'notification_consent',
              targetId: actor.session.accountId,
              actorAccountId: actor.session.accountId,
              ipAddress: actor.ipAddress ?? null,
              reasonCode: input.granted ? 'CONSENT_GRANTED' : 'CONSENT_REVOKED',
              metadata: {
                scope: 'patient_portal',
                consentGranted: input.granted,
              },
            });
          }

          const body = await readConsentResponseInTx(tx, actor.session.accountId, email);
          assertNoSecretsInIdempotentResponse(body);

          await tx.idempotencyRecord.create({
            data: {
              idempotencyKey,
              actorAccountId: actor.session.accountId,
              operation,
              requestHash,
              responseStatus: 200,
              responseBody: body as unknown as Prisma.InputJsonObject,
              expiresAt: new Date(now.getTime() + DEFAULT_IDEMPOTENCY_TTL_MS),
            },
          });

          return { status: 200 as const, body, replayed: false };
        },
        { maxWait: 15_000, timeout: 20_000 },
      );
    } catch (error) {
      const known = error instanceof HttpError;
      const isAuth = known && (error.statusCode === 401 || error.statusCode === 403);
      await this.audit.recordNonSuccessIndependent({
        action: isAuth ? 'AUTHORIZATION_DENIED' : 'NOTIFICATION_CONSENT_UPDATED',
        targetResource: 'notification_consent',
        targetId: isAuth ? null : actor.session.accountId,
        actorAccountId: actor.session.accountId,
        ipAddress: actor.ipAddress ?? null,
        outcome: known ? AuditOutcome.DENIED : AuditOutcome.FAILED,
        reasonCode: known ? error.code : 'NOTIFICATION_CONSENT_TRANSACTION_FAILED',
        metadata: { scope: 'patient_portal' },
      });
      throw known
        ? error
        : new HttpError(
            500,
            'INTERNAL_SERVER_ERROR',
            'No fue posible actualizar el consentimiento.',
          );
    }
  }
}
