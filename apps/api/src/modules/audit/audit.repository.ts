import { ResourceBusy } from '../../shared/db/resource-admission.js';
import { createLogger } from '../../shared/observability/logger.js';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import {
  AccountStatus,
  AuditOutcome,
  AuthLevel,
  EstablishmentOperationalStatus,
  MfaStatus,
  ReportScopeAction,
  RoleCode,
  type AuditAction,
  type Prisma,
  type PrismaClient,
  type SecurityAuditLog,
} from '../../generated/prisma/client.js';
import { getCorrelationId, isValidUuidV4 } from '../../shared/observability/correlation.js';
import { admissionForPrisma } from '../../shared/db/prisma.js';

export const ALLOWED_AUDIT_METADATA_SCHEMA = z.object({
  channel: z.enum(['synthetic_email', 'cli', 'web', 'api']).optional(),
  scope: z
    .enum([
      'register',
      'verify_contact',
      'login',
      'mfa',
      'recovery',
      'session',
      'rbac',
      'audit',
      'catalog',
      'scheduling',
      'appointments',
      'referrals',
      'patient_portal',
      'notifications',
      'reports',
    ])
    .optional(),
  attempt: z.number().int().min(1).max(1000).optional(),
  threshold: z.number().int().min(1).max(1000).optional(),
  windowMinutes: z.number().int().min(1).max(1440).optional(),
  blockMinutes: z.number().int().min(1).max(1440).optional(),
  revokedCount: z.number().int().min(0).max(10000).optional(),
  roleCodes: z.array(z.nativeEnum(RoleCode)).max(3).optional(),
  statusFrom: z.nativeEnum(AccountStatus).optional(),
  statusTo: z.nativeEnum(AccountStatus).optional(),
  mfaStatusFrom: z.nativeEnum(MfaStatus).optional(),
  mfaStatusTo: z.nativeEnum(MfaStatus).optional(),
  authLevel: z.nativeEnum(AuthLevel).optional(),
  operationalStatus: z.nativeEnum(EstablishmentOperationalStatus).optional(),
  isActive: z.boolean().optional(),
  activeRoomsCount: z.number().int().min(0).max(10000).optional(),
  filterFields: z
    .array(
      z.enum([
        'from',
        'to',
        'actorAccountId',
        'action',
        'outcome',
        'correlationId',
        'cursor',
        'limit',
      ]),
    )
    .max(10)
    .optional(),
  resultCount: z.number().int().min(0).max(1000).optional(),
  capacityBefore: z.number().int().nonnegative().optional(),
  capacityAfter: z.number().int().nonnegative().optional(),
  policyBeforeId: z.uuid().optional(),
  policyAfterId: z.uuid().optional(),
  idempotencyReplayed: z.boolean().optional(),
  reportVariant: z
    .enum([
      'CAPABILITIES',
      'SCOPE_VIEW',
      'FILTER_OPTIONS',
      'REPORT',
      'ACTION_CATALOG',
      'SCOPE_REPLAY',
    ])
    .optional(),
  reportFamily: z.enum(['appointments', 'referrals']).optional(),
  reportDimension: z.enum(['specialty', 'origin']).optional(),
  reportAction: z.enum(ReportScopeAction).optional(),
  reportMutation: z.enum(['CHANGED', 'NO_OP']).optional(),
  reportCount: z.number().int().min(0).max(50_000).optional(),
  reportFilterFields: z
    .array(z.enum(['from', 'to', 'specialty', 'state', 'modality', 'origin']))
    .max(6)
    .optional(),
  lookupKind: z.enum(['SYNTHETIC_DNI', 'HRA_HISTORY_CODE', 'RECORD_ID', 'CORRECTIONS']).optional(),
  consentGranted: z.boolean().optional(),
  sisStatusAfter: z
    .enum(['SIS_SIMULATED_ELIGIBLE', 'SIS_UNVERIFIED', 'SIS_SIMULATED_INELIGIBLE'])
    .optional(),
  purposeCode: z
    .enum(['ADMISSION_NEW_RECORD', 'ADMISSION_RECORD_CORRECTION', 'ADMISSION_IDENTITY_ASSISTANCE'])
    .optional(),
  operationalMode: z.enum(['stub', 'sandbox', 'live']).optional(),
  dataSource: z
    .enum([
      'MANUAL_HRA',
      'DEMO_SEED',
      'LEGACY_PRE_SPEC006',
      'DNI_ADAPTER_STUB',
      'DNI_ADAPTER_SANDBOX',
      'DNI_ADAPTER_API_PERU',
    ])
    .optional(),
  resultStatus: z.enum(['MATCHED', 'NOT_FOUND']).optional(),
  receiptJti: z.uuid().optional(),
  errorCode: z.string().max(64).optional(),
});

const schedulingOnlyMetadata = new Set([
  'capacityBefore',
  'capacityAfter',
  'policyBeforeId',
  'policyAfterId',
]);

export type AllowedAuditMetadata = z.infer<typeof ALLOWED_AUDIT_METADATA_SCHEMA>;

export const ALLOWED_AUDIT_METADATA_KEYS = new Set<string>(
  Object.keys(ALLOWED_AUDIT_METADATA_SCHEMA.shape),
);

export type AuditOutcomeNonSuccess =
  typeof AuditOutcome.FAILED | typeof AuditOutcome.DENIED | typeof AuditOutcome.BLOCKED;

export interface AuditEventInput {
  action: AuditAction;
  targetResource: string;
  outcome: AuditOutcome;
  actorAccountId?: string | null;
  targetId?: string | null;
  reasonCode?: string | null;
  ipAddress?: string | null;
  correlationId?: string;
  metadata?: Record<string, unknown>;
}

export interface AuditSuccessInput extends Omit<AuditEventInput, 'outcome'> {
  outcome?: typeof AuditOutcome.SUCCESS;
}

export interface AuditNonSuccessInput extends Omit<AuditEventInput, 'outcome'> {
  outcome: AuditOutcomeNonSuccess;
}

export function sanitizeAuditMetadata(metadata?: Record<string, unknown>): Prisma.InputJsonObject {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    return {};
  }

  // Lista blanca explícita: descarta cualquier clave fuera del esquema aprobado
  // (texto libre, datos personales, credenciales, tokens, secretos u objetos arbitrarios).
  const candidate: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (schedulingOnlyMetadata.has(key) && metadata.scope !== 'scheduling') continue;
    if (ALLOWED_AUDIT_METADATA_KEYS.has(key) && value !== undefined) {
      candidate[key] = value;
    }
  }

  const parsed = ALLOWED_AUDIT_METADATA_SCHEMA.parse(candidate);
  return parsed as Prisma.InputJsonObject;
}

function resolveRequiredCorrelationId(explicit?: string): string {
  const candidate = explicit ?? getCorrelationId();
  if (!isValidUuidV4(candidate)) {
    throw new Error(
      'AuditRepository requiere un correlationId UUIDv4 válido (explícito o en AsyncLocalStorage).',
    );
  }
  return candidate.trim().toLowerCase();
}

const decisionAuditLogger = createLogger();

export class AuditRepository {
  constructor(private readonly prisma: PrismaClient) {}

  /** The caller owns the pg transaction and its commit or rollback. */
  async recordPgSuccessInTransaction(
    tx: { query: (text: string, params: unknown[]) => Promise<unknown> },
    input: AuditSuccessInput,
  ): Promise<void> {
    await this.recordPgEvent(tx, { ...input, outcome: AuditOutcome.SUCCESS });
  }

  async recordPgNonSuccessInTransaction(
    tx: { query: (text: string, params: unknown[]) => Promise<unknown> },
    input: AuditNonSuccessInput,
  ): Promise<void> {
    await this.recordPgEvent(tx, input);
  }

  private async recordPgEvent(
    tx: { query: (text: string, params: unknown[]) => Promise<unknown> },
    input: AuditEventInput,
  ): Promise<void> {
    const correlationId = resolveRequiredCorrelationId(input.correlationId);
    const metadata = sanitizeAuditMetadata(input.metadata);
    await tx.query(
      `INSERT INTO security_audit_logs
      (id,occurred_at,correlation_id,actor_account_id,action,target_resource,target_id,outcome,reason_code,ip_address,metadata)
      VALUES($1,clock_timestamp(),$2,$3,$4,$5,$6,$10,$7,$8,$9::jsonb)`,
      [
        randomUUID(),
        correlationId,
        input.actorAccountId ?? null,
        input.action,
        input.targetResource,
        input.targetId ?? null,
        input.reasonCode ?? null,
        input.ipAddress ?? null,
        JSON.stringify(metadata),
        input.outcome,
      ],
    );
  }

  async recordSuccessInTransaction(
    tx: Prisma.TransactionClient,
    input: AuditSuccessInput,
  ): Promise<SecurityAuditLog> {
    const correlationId = resolveRequiredCorrelationId(input.correlationId);
    const metadata = sanitizeAuditMetadata(input.metadata);

    return tx.securityAuditLog.create({
      data: {
        correlationId,
        actorAccountId: input.actorAccountId ?? null,
        action: input.action,
        targetResource: input.targetResource,
        targetId: input.targetId ?? null,
        outcome: AuditOutcome.SUCCESS,
        reasonCode: input.reasonCode ?? null,
        ipAddress: input.ipAddress ?? null,
        metadata,
      },
    });
  }

  /** A known denial remains a denial if the bounded audit queue is full.
   * No row or successful persistence is claimed; other audit errors still throw. */
  async recordNonSuccessInTransaction(
    tx: Prisma.TransactionClient,
    input: AuditNonSuccessInput,
  ): Promise<SecurityAuditLog> {
    if (![AuditOutcome.FAILED, AuditOutcome.DENIED, AuditOutcome.BLOCKED].includes(input.outcome))
      throw new Error('Non-success audit outcome required');
    return tx.securityAuditLog.create({
      data: {
        correlationId: resolveRequiredCorrelationId(input.correlationId),
        actorAccountId: input.actorAccountId ?? null,
        action: input.action,
        targetResource: input.targetResource,
        targetId: input.targetId ?? null,
        outcome: input.outcome,
        reasonCode: input.reasonCode ?? null,
        ipAddress: input.ipAddress ?? null,
        metadata: sanitizeAuditMetadata(input.metadata),
      },
    });
  }

  async recordNonSuccessForDecision(input: AuditNonSuccessInput): Promise<void> {
    try {
      await this.recordNonSuccessIndependent(input);
    } catch (error) {
      if (!(error instanceof ResourceBusy)) throw error;
      decisionAuditLogger.warn(
        {
          event: 'decision_audit_capacity_unavailable',
          correlationId: resolveRequiredCorrelationId(input.correlationId),
          persisted: false,
        },
        'No se persistio la auditoria de una decision ya evaluada por falta de capacidad.',
      );
    }
  }

  async recordNonSuccessIndependent(input: AuditNonSuccessInput): Promise<SecurityAuditLog> {
    if (
      input.outcome !== AuditOutcome.FAILED &&
      input.outcome !== AuditOutcome.DENIED &&
      input.outcome !== AuditOutcome.BLOCKED
    ) {
      throw new Error(
        'recordNonSuccessIndependent solo acepta resultados FAILED, DENIED o BLOCKED.',
      );
    }

    const correlationId = resolveRequiredCorrelationId(input.correlationId);
    const metadata = sanitizeAuditMetadata(input.metadata);

    const managed = admissionForPrisma(this.prisma);
    if (managed) {
      const deadline = Math.min(
        performance.now() + 1000,
        managed.resources.current()?.deadline ?? Infinity,
      );
      return managed.independent.run(
        'A',
        randomUUID(),
        () =>
          this.prisma.$transaction(
            async (tx) => {
              const remaining = String(Math.max(1, Math.floor(deadline - performance.now())));
              await tx.$executeRaw`SELECT set_config('statement_timeout', ${remaining}, true),set_config('lock_timeout', ${remaining}, true)`;
              return tx.securityAuditLog.create({
                data: {
                  correlationId,
                  actorAccountId: input.actorAccountId ?? null,
                  action: input.action,
                  targetResource: input.targetResource,
                  targetId: input.targetId ?? null,
                  outcome: input.outcome,
                  reasonCode: input.reasonCode ?? null,
                  ipAddress: input.ipAddress ?? null,
                  metadata,
                },
              });
            },
            { maxWait: 1000, timeout: 1000 },
          ),
        deadline,
      );
    }

    return this.prisma.securityAuditLog.create({
      data: {
        correlationId,
        actorAccountId: input.actorAccountId ?? null,
        action: input.action,
        targetResource: input.targetResource,
        targetId: input.targetId ?? null,
        outcome: input.outcome,
        reasonCode: input.reasonCode ?? null,
        ipAddress: input.ipAddress ?? null,
        metadata,
      },
    });
  }
}
