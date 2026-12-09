import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AppEnv } from '../../config/env.js';
import {
  AccountStatus,
  AuditAction,
  AuditOutcome,
  MfaStatus,
  SessionStatus,
  type PrismaClient,
} from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import { resolveCorrelationId } from '../../shared/observability/correlation.js';
import {
  deriveOpaqueLimiterKey,
  type AbuseProtectionStore,
} from '../../shared/security/abuse-protection.js';
import type { ActiveSessionContext } from '../access-control/authz.middleware.js';
import { HOSPITAL_DNI_ADAPTER_LOOKUP } from '../access-control/rbac-policy.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import { DniAdapterClient, type InternalNormalizedIdentity } from './dni-adapter.client.js';
import {
  DniAttestationRepository,
  type DniLookupPurposeCode,
} from './dni-attestation.repository.js';
import {
  DniProvenanceService,
  PROVENANCE_FRESHNESS_WINDOW_SECONDS,
} from './dni-provenance.service.js';
import { DniQuotaRepository } from './dni-quota.repository.js';
import { SYNTHETIC_DNI_REGEX } from './hospital-record-validation.js';

export const INSTITUTIONAL_STUB_NOTICE =
  'Resultado en modo stub (datos sintéticos). No equivale a consulta oficial RENIEC, autenticación del titular ni verificación SIS.';

const dniLookupRequestSchema = z
  .object({
    syntheticDni: z
      .string()
      .regex(
        SYNTHETIC_DNI_REGEX,
        'Debe ingresar un único DNI sintético válido de 8 dígitos iniciando en 9.',
      ),
    purposeCode: z.enum([
      'ADMISSION_NEW_RECORD',
      'ADMISSION_RECORD_CORRECTION',
      'ADMISSION_IDENTITY_ASSISTANCE',
    ]),
    consentAttestation: z
      .object({
        attested: z.literal(true, {
          message: 'Se requiere constancia explícita sintética (attested=true).',
        }),
        attestationId: z.uuid('attestationId debe ser un UUID válido.'),
        basisType: z.literal('SYNTHETIC_EXPLICIT_CONSENT'),
        targetScope: z.literal('SINGLE_DNI_LOOKUP'),
      })
      .strict(),
  })
  .strict();

export interface DniLookupActor {
  session: ActiveSessionContext;
  ipAddress?: string | null;
}

export interface DniLookupMatchedResponse {
  status: 'MATCHED';
  operationalMode: 'stub';
  dataSource: 'DNI_ADAPTER_STUB';
  observedAt: string;
  expiresAt: string;
  freshnessWindowSeconds: typeof PROVENANCE_FRESHNESS_WINDOW_SECONDS;
  manualFallbackAllowed: true;
  institutionalNotice: string;
  normalizedIdentity: InternalNormalizedIdentity;
  provenanceReceipt: string;
}

export interface DniLookupNotFoundResponse {
  status: 'NOT_FOUND';
  operationalMode: 'stub';
  dataSource: 'DNI_ADAPTER_STUB';
  observedAt: string;
  manualFallbackAllowed: true;
  institutionalNotice: string;
}

export type DniLookupResponse = DniLookupMatchedResponse | DniLookupNotFoundResponse;

export interface DniLookupServiceDependencies {
  prisma: PrismaClient;
  env: AppEnv;
  auditRepository: AuditRepository;
  abuseProtection: AbuseProtectionStore;
  quotaRepository: DniQuotaRepository;
  attestationRepository: DniAttestationRepository;
  provenanceService: DniProvenanceService | null;
  adapterClient: DniAdapterClient | null;
  clock?: () => Date;
  onBeforePhase3Reauth?: () => Promise<void>;
}

export class DniLookupService {
  private readonly clock: () => Date;

  constructor(private readonly deps: DniLookupServiceDependencies) {
    this.clock = deps.clock ?? (() => new Date());
  }

  private assertConfigured(): {
    provenance: DniProvenanceService;
    client: DniAdapterClient;
  } {
    if (!this.deps.provenanceService || !this.deps.adapterClient) {
      throw new HttpError(
        503,
        'DNI_ADAPTER_UNAVAILABLE',
        'El adaptador DNI no está configurado en esta instancia; continúe con el registro manual.',
      );
    }
    return {
      provenance: this.deps.provenanceService,
      client: this.deps.adapterClient,
    };
  }

  private async resolveActiveEstablishmentId(): Promise<string> {
    const est = await this.deps.prisma.hraEstablishment.findFirst({
      select: { id: true },
    });
    if (!est) {
      throw new HttpError(
        503,
        'ESTABLISHMENT_UNAVAILABLE',
        'No se encontró el establecimiento HRA configurado.',
      );
    }
    return est.id;
  }

  private async assertScopeGranted(accountId: string, establishmentId: string): Promise<void> {
    const scope = await this.deps.prisma.hospitalRecordScope.findUnique({
      where: {
        accountId_establishmentId_action: {
          accountId,
          establishmentId,
          action: 'dni_adapter_lookup',
        },
      },
      select: { revokedAt: true },
    });
    if (!scope || scope.revokedAt !== null) {
      throw new HttpError(
        403,
        'FORBIDDEN',
        'No cuenta con concesión individual vigente para consultar el adaptador DNI.',
      );
    }
  }

  private async reauthorizeBeforeDelivery(params: {
    sessionId: string;
    accountId: string;
    establishmentId: string;
    correlationId: string;
    ipAddress?: string | null;
  }): Promise<void> {
    const now = this.clock();
    const session = await this.deps.prisma.session.findUnique({
      where: { id: params.sessionId },
      include: {
        account: {
          include: {
            accountRoles: {
              include: {
                role: {
                  include: {
                    rolePermissions: {
                      include: { permission: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (
      !session ||
      session.status !== SessionStatus.ACTIVE ||
      session.revokedAt !== null ||
      session.expiresAt <= now ||
      session.idleExpiresAt <= now
    ) {
      await this.recordAuditBestEffort({
        action: AuditAction.AUTHORIZATION_DENIED,
        outcome: AuditOutcome.DENIED,
        actorAccountId: params.accountId,
        targetResource: 'dni_adapter_lookup',
        ipAddress: params.ipAddress ?? null,
        correlationId: params.correlationId,
        metadata: { phase: 'phase3_reauth', reason: 'SESSION_INVALID' },
      });
      throw new HttpError(401, 'UNAUTHORIZED', 'Sesión expirada o revocada antes de entregar el resultado.');
    }

    const account = session.account;
    const hasPerm = account.accountRoles.some((ar) =>
      ar.role.rolePermissions.some(
        (rp) =>
          rp.permission.resource === HOSPITAL_DNI_ADAPTER_LOOKUP.resource &&
          rp.permission.action === HOSPITAL_DNI_ADAPTER_LOOKUP.action,
      ),
    );
    const scope = await this.deps.prisma.hospitalRecordScope.findUnique({
      where: {
        accountId_establishmentId_action: {
          accountId: params.accountId,
          establishmentId: params.establishmentId,
          action: 'dni_adapter_lookup',
        },
      },
      select: { revokedAt: true },
    });

    if (
      account.status !== AccountStatus.ACTIVE ||
      account.mfaStatus !== MfaStatus.ENABLED ||
      !hasPerm ||
      !scope ||
      scope.revokedAt !== null
    ) {
      await this.recordAuditBestEffort({
        action: AuditAction.AUTHORIZATION_DENIED,
        outcome: AuditOutcome.DENIED,
        actorAccountId: params.accountId,
        targetResource: 'dni_adapter_lookup',
        ipAddress: params.ipAddress ?? null,
        correlationId: params.correlationId,
        metadata: { phase: 'phase3_reauth', reason: 'PRIVILEGE_OR_SCOPE_REVOKED' },
      });
      throw new HttpError(
        403,
        'FORBIDDEN',
        'Sus permisos, MFA o concesión fueron revocados antes de entregar el resultado.',
      );
    }
  }

  private async recordAuditStrict(entry: {
    action: AuditAction;
    outcome: typeof AuditOutcome.SUCCESS;
    actorAccountId: string;
    targetResource: string;
    targetId?: string | null;
    ipAddress?: string | null;
    correlationId: string;
    metadata: Record<string, string | number | boolean>;
  }): Promise<void> {
    try {
      await this.deps.prisma.$transaction(async (tx) => {
        await this.deps.auditRepository.recordSuccessInTransaction(tx, {
          action: entry.action,
          actorAccountId: entry.actorAccountId,
          targetResource: entry.targetResource,
          targetId: entry.targetId ?? null,
          ipAddress: entry.ipAddress ?? null,
          correlationId: entry.correlationId,
          metadata: entry.metadata,
        });
      });
    } catch {
      throw new HttpError(
        503,
        'DNI_AUDIT_UNAVAILABLE',
        'No fue posible registrar la evidencia de auditoría obligatoria; no se entregan resultados.',
      );
    }
  }

  private async recordAuditBestEffort(entry: {
    action: AuditAction;
    outcome: typeof AuditOutcome.FAILED | typeof AuditOutcome.DENIED | typeof AuditOutcome.BLOCKED;
    actorAccountId: string;
    targetResource: string;
    targetId?: string | null;
    ipAddress?: string | null;
    correlationId: string;
    metadata: Record<string, string | number | boolean>;
  }): Promise<void> {
    try {
      await this.deps.auditRepository.recordNonSuccessIndependent({
        action: entry.action,
        outcome: entry.outcome,
        actorAccountId: entry.actorAccountId,
        targetResource: entry.targetResource,
        targetId: entry.targetId ?? null,
        ipAddress: entry.ipAddress ?? null,
        correlationId: entry.correlationId,
        metadata: entry.metadata,
      });
    } catch {
      // Best effort on already-failing paths so we preserve the primary error code
    }
  }

  async lookup(
    actor: DniLookupActor,
    rawBody: unknown,
    correlationIdInput?: string,
    signal?: AbortSignal,
  ): Promise<DniLookupResponse> {
    const correlationId = resolveCorrelationId(correlationIdInput);

    // 1. Strict input validation (before quota/abuse consumption)
    const parsed = dniLookupRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new HttpError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Solicitud de consulta DNI inválida.',
      );
    }
    const input = parsed.data;

    // 2. Scope authorization check (before quota/abuse consumption)
    const establishmentId = await this.resolveActiveEstablishmentId();
    try {
      await this.assertScopeGranted(actor.session.accountId, establishmentId);
    } catch (error) {
      await this.recordAuditBestEffort({
        action: AuditAction.AUTHORIZATION_DENIED,
        outcome: AuditOutcome.DENIED,
        actorAccountId: actor.session.accountId,
        targetResource: 'dni_adapter_lookup',
        ipAddress: actor.ipAddress ?? null,
        correlationId,
        metadata: { phase: 'phase1_scope', purposeCode: input.purposeCode },
      });
      throw error;
    }

    const { provenance, client } = this.assertConfigured();

    // 3. Actor anti-abuse check (policy 'dni_adapter_lookup': 1..10 admitted, 11th blocked 15m)
    const limiterKey = deriveOpaqueLimiterKey(
      'dni_adapter_lookup',
      actor.session.accountId,
      this.deps.env.CSRF_SECRET,
    );
    const abuse = await this.deps.abuseProtection.consumeAttempt({
      policy: 'dni_adapter_lookup',
      subjectKey: limiterKey,
      actorAccountId: actor.session.accountId,
      ipAddress: actor.ipAddress ?? null,
      correlationId,
    });
    if (!abuse.allowed) {
      throw new HttpError(
        429,
        'DNI_ABUSE_BLOCKED',
        'Se alcanzó el límite temporal de consultas DNI por actor; continúe con el registro manual.',
        abuse.retryAfterSeconds ?? 900,
      );
    }

    // 4. Register punctual server-validated attestation (PENDING), invalidating prior PENDING/ACTIVE
    const sessionIdHash = provenance.hashSessionBind(actor.session.sessionId);
    const dniHash = provenance.hashDni(input.syntheticDni);
    const attestation = await this.deps.attestationRepository.createPending({
      attestationId: input.consentAttestation.attestationId,
      actorAccountId: actor.session.accountId,
      sessionIdHash,
      establishmentId,
      purposeCode: input.purposeCode as DniLookupPurposeCode,
      dniHash,
    });

    // 5. Reserve authoritative global daily UTC quota and COMMIT BEFORE HTTP I/O
    try {
      await this.deps.quotaRepository.reserveInvocation(this.deps.env.DNI_ADAPTER_DAILY_QUOTA);
    } catch (error) {
      await this.deps.attestationRepository
        .invalidateOpenForSession({
          actorAccountId: actor.session.accountId,
          sessionIdHash,
        })
        .catch(() => undefined);

      const isQuotaExceeded = error instanceof HttpError && error.code === 'DNI_GLOBAL_QUOTA_EXCEEDED';
      await this.recordAuditBestEffort({
        action: isQuotaExceeded
          ? AuditAction.DNI_LOOKUP_QUOTA_EXCEEDED
          : AuditAction.DNI_LOOKUP_FAILED,
        outcome: isQuotaExceeded ? AuditOutcome.BLOCKED : AuditOutcome.FAILED,
        actorAccountId: actor.session.accountId,
        targetResource: 'dni_adapter_lookup',
        targetId: attestation.attestationId,
        ipAddress: actor.ipAddress ?? null,
        correlationId,
        metadata: {
          purposeCode: input.purposeCode,
          operationalMode: 'stub',
          errorCode: error instanceof HttpError ? error.code : 'UNKNOWN',
        },
      });
      throw error;
    }

    // 6. Phase 2: HTTP I/O strictly OUTSIDE any SQL transaction (0 retries)
    let adapterResult;
    try {
      adapterResult = await client.lookup(input.syntheticDni, correlationId, signal);
    } catch (error) {
      await this.deps.attestationRepository
        .invalidateOpenForSession({
          actorAccountId: actor.session.accountId,
          sessionIdHash,
        })
        .catch(() => undefined);

      const isProviderQuota =
        error instanceof HttpError && error.code === 'DNI_PROVIDER_QUOTA_EXCEEDED';
      await this.recordAuditBestEffort({
        action: isProviderQuota
          ? AuditAction.DNI_LOOKUP_QUOTA_EXCEEDED
          : AuditAction.DNI_LOOKUP_FAILED,
        outcome: isProviderQuota ? AuditOutcome.BLOCKED : AuditOutcome.FAILED,
        actorAccountId: actor.session.accountId,
        targetResource: 'dni_adapter_lookup',
        targetId: attestation.attestationId,
        ipAddress: actor.ipAddress ?? null,
        correlationId,
        metadata: {
          purposeCode: input.purposeCode,
          operationalMode: 'stub',
          errorCode: error instanceof HttpError ? error.code : 'DNI_ADAPTER_UNAVAILABLE',
        },
      });
      throw error;
    }

    // Optional test-only causal barrier hook before Phase 3 re-authorization
    if (this.deps.onBeforePhase3Reauth) {
      await this.deps.onBeforePhase3Reauth();
    }

    // 7. Phase 3: Re-authorization before exposing any result
    await this.reauthorizeBeforeDelivery({
      sessionId: actor.session.sessionId,
      accountId: actor.session.accountId,
      establishmentId,
      correlationId,
      ipAddress: actor.ipAddress ?? null,
    });

    const observedAtDate = new Date(adapterResult.observedAt);
    const safeObservedAt = Number.isFinite(observedAtDate.getTime())
      ? observedAtDate
      : this.clock();

    if (adapterResult.status === 'NOT_FOUND') {
      await this.deps.attestationRepository.closeNoMatch({
        attestationId: attestation.attestationId,
        actorAccountId: actor.session.accountId,
        sessionIdHash,
      });

      await this.recordAuditStrict({
        action: AuditAction.DNI_LOOKUP_NOT_FOUND,
        outcome: AuditOutcome.SUCCESS,
        actorAccountId: actor.session.accountId,
        targetResource: 'dni_adapter_lookup',
        targetId: attestation.attestationId,
        ipAddress: actor.ipAddress ?? null,
        correlationId,
        metadata: {
          purposeCode: input.purposeCode,
          operationalMode: 'stub',
          dataSource: 'DNI_ADAPTER_STUB',
          resultStatus: 'NOT_FOUND',
        },
      });

      return {
        status: 'NOT_FOUND',
        operationalMode: 'stub',
        dataSource: 'DNI_ADAPTER_STUB',
        observedAt: safeObservedAt.toISOString(),
        manualFallbackAllowed: true,
        institutionalNotice: INSTITUTIONAL_STUB_NOTICE,
      };
    }

    // MATCHED: Issue ProvenanceReceipt & conditionally transition PENDING -> ACTIVE
    const receiptJti = randomUUID();
    const activation = await this.deps.attestationRepository.activateOnMatch({
      attestationId: attestation.attestationId,
      actorAccountId: actor.session.accountId,
      sessionIdHash,
      receiptJti,
    });
    if (!activation.activated || !activation.expiresAt) {
      await this.recordAuditBestEffort({
        action: AuditAction.AUTHORIZATION_DENIED,
        outcome: AuditOutcome.DENIED,
        actorAccountId: actor.session.accountId,
        targetResource: 'dni_adapter_lookup',
        targetId: attestation.attestationId,
        ipAddress: actor.ipAddress ?? null,
        correlationId,
        metadata: { phase: 'phase3_activation', reason: 'ATTESTATION_INVALIDATED_OR_EXPIRED' },
      });
      throw new HttpError(
        403,
        'FORBIDDEN',
        'La constancia puntual fue invalidada o expiró antes de entregar el resultado.',
      );
    }

    const issued = provenance.issueReceipt({
      jti: receiptJti,
      actorAccountId: actor.session.accountId,
      sessionId: actor.session.sessionId,
      establishmentId,
      attestationId: attestation.attestationId,
      purposeCode: input.purposeCode as DniLookupPurposeCode,
      dataSource: 'DNI_ADAPTER_STUB',
      operationalMode: 'stub',
      syntheticDni: input.syntheticDni,
      fullName: adapterResult.normalizedIdentity!.fullName,
      issuedAt: attestation.issuedAt,
      observedAt: safeObservedAt,
      attestationExpiresAt: activation.expiresAt,
    });

    // Mandatory fail-closed audit BEFORE returning normalizedIdentity
    await this.recordAuditStrict({
      action: AuditAction.DNI_LOOKUP_SUCCEEDED,
      outcome: AuditOutcome.SUCCESS,
      actorAccountId: actor.session.accountId,
      targetResource: 'dni_adapter_lookup',
      targetId: attestation.attestationId,
      ipAddress: actor.ipAddress ?? null,
      correlationId,
      metadata: {
        purposeCode: input.purposeCode,
        operationalMode: 'stub',
        dataSource: 'DNI_ADAPTER_STUB',
        resultStatus: 'MATCHED',
        receiptJti,
      },
    });

    return {
      status: 'MATCHED',
      operationalMode: 'stub',
      dataSource: 'DNI_ADAPTER_STUB',
      observedAt: safeObservedAt.toISOString(),
      expiresAt: issued.expiresAt.toISOString(),
      freshnessWindowSeconds: PROVENANCE_FRESHNESS_WINDOW_SECONDS,
      manualFallbackAllowed: true,
      institutionalNotice: INSTITUTIONAL_STUB_NOTICE,
      normalizedIdentity: adapterResult.normalizedIdentity!,
      provenanceReceipt: issued.receipt,
    };
  }

  async invalidateSessionAttestations(actor: DniLookupActor): Promise<void> {
    const { provenance } = this.assertConfigured();
    const sessionIdHash = provenance.hashSessionBind(actor.session.sessionId);
    try {
      await this.deps.attestationRepository.invalidateOpenForSession({
        actorAccountId: actor.session.accountId,
        sessionIdHash,
      });
    } catch {
      throw new HttpError(
        503,
        'DNI_ADAPTER_UNAVAILABLE',
        'No se pudo confirmar la invalidación de la consulta DNI en el servidor.',
      );
    }
  }
}
