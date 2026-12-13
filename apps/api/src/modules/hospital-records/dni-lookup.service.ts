import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AppEnv } from '../../config/env.js';
import {
  AuditAction,
  AuditOutcome,
  type Prisma,
  type PrismaClient,
} from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import { resolveCorrelationId } from '../../shared/observability/correlation.js';
import {
  deriveOpaqueLimiterKey,
  type AbuseProtectionStore,
} from '../../shared/security/abuse-protection.js';
import { forbiddenAccess, HOSPITAL_DNI_ADAPTER_LOOKUP } from '../access-control/rbac-policy.js';
import { authorizeInTransaction, type AccessActor } from '../access-control/transactional-authz.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import { DniAdapterClient, type InternalNormalizedIdentity } from './dni-adapter.client.js';
import {
  AttestationReuseError,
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

export const INSTITUTIONAL_LIVE_NOTICE =
  'Consulta informativa asistida (apiperu.pe) autorizada con consentimiento bajo Ley N.° 29733 (LPDP Perú). No sustituye validación presencial de identidad ni verificación SIS.';

const PERUVIAN_DNI_REGEX = /^[0-9]{8}$/;

function buildDniLookupRequestSchema(allowRealDni: boolean) {
  return z
    .object({
      syntheticDni: z
        .string()
        .regex(
          allowRealDni ? PERUVIAN_DNI_REGEX : SYNTHETIC_DNI_REGEX,
          allowRealDni
            ? 'Debe ingresar un único DNI válido de 8 dígitos numéricos.'
            : 'Debe ingresar un único DNI sintético válido de 8 dígitos iniciando en 9.',
        ),
      purposeCode: z.enum([
        'ADMISSION_NEW_RECORD',
        'ADMISSION_RECORD_CORRECTION',
        'ADMISSION_IDENTITY_ASSISTANCE',
      ]),
      consentAttestation: z
        .object({
          attested: z.literal(true, {
            message: 'Se requiere constancia explícita de consentimiento (attested=true).',
          }),
          attestationId: z.uuid('attestationId debe ser un UUID válido.'),
          basisType: z.literal('SYNTHETIC_EXPLICIT_CONSENT'),
          targetScope: z.literal('SINGLE_DNI_LOOKUP'),
        })
        .strict(),
    })
    .strict();
}

export type DniLookupActor = AccessActor;

export interface DniLookupMatchedResponse {
  status: 'MATCHED';
  operationalMode: 'stub' | 'live';
  dataSource: 'DNI_ADAPTER_STUB' | 'DNI_ADAPTER_API_PERU';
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
  operationalMode: 'stub' | 'live';
  dataSource: 'DNI_ADAPTER_STUB' | 'DNI_ADAPTER_API_PERU';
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
  onBeforePhase3FinalCommit?: () => Promise<void>;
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

  private async assertAdmissionRoleAndScopeInTx(
    tx: Prisma.TransactionClient,
    actor: AccessActor,
  ): Promise<string> {
    // Reuses authorizeInTransaction: validates active session, authLevel=MFA_VERIFIED,
    // account ACTIVE, mfaStatus=ENABLED, and hospital_record:dni_adapter_lookup permission (FOR SHARE).
    await authorizeInTransaction(tx, actor, HOSPITAL_DNI_ADAPTER_LOOKUP, this.clock, {
      requireMfa: true,
    });

    const roles = await tx.$queryRaw<Array<{ code: string }>>`
      SELECT r.code::text AS code
      FROM account_roles ar
      JOIN roles r ON r.id = ar.role_id
      WHERE ar.account_id = ${actor.session.accountId}::uuid
        AND r.code = 'ADMISION_HRA'::"RoleCode"
      FOR SHARE OF ar, r
    `;
    if (roles.length === 0) {
      throw forbiddenAccess();
    }

    const [establishment] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM hra_establishment WHERE singleton_key = 1
    `;
    if (!establishment) {
      throw new HttpError(
        503,
        'ESTABLISHMENT_UNAVAILABLE',
        'No se encontró el establecimiento HRA configurado.',
      );
    }

    const scopes = await tx.$queryRaw<Array<{ action: string }>>`
      SELECT action
      FROM hospital_record_scopes
      WHERE account_id = ${actor.session.accountId}::uuid
        AND establishment_id = ${establishment.id}::uuid
        AND action = 'dni_adapter_lookup'
        AND revoked_at IS NULL
      FOR SHARE
    `;
    if (scopes.length === 0) {
      throw forbiddenAccess('HOSPITAL_RECORD_SCOPE_REQUIRED');
    }

    return establishment.id;
  }

  private async recordAuditBestEffort(entry: {
    action: AuditAction;
    outcome: typeof AuditOutcome.FAILED | typeof AuditOutcome.DENIED | typeof AuditOutcome.BLOCKED;
    actorAccountId: string;
    targetResource: string;
    targetId?: string | null;
    reasonCode?: string | null;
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
        reasonCode: entry.reasonCode ?? null,
        ipAddress: entry.ipAddress ?? null,
        correlationId: entry.correlationId,
        metadata: entry.metadata,
      });
    } catch {
      // Best effort on already-failing paths so the primary error code is preserved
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
    const isLive = this.deps.env.DNI_ADAPTER_MODE === 'live';
    const operationalMode = isLive ? ('live' as const) : ('stub' as const);
    const dataSource = isLive ? ('DNI_ADAPTER_API_PERU' as const) : ('DNI_ADAPTER_STUB' as const);
    const institutionalNotice = isLive ? INSTITUTIONAL_LIVE_NOTICE : INSTITUTIONAL_STUB_NOTICE;
    const parsed = buildDniLookupRequestSchema(isLive).safeParse(rawBody);
    if (!parsed.success) {
      throw new HttpError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Solicitud de consulta DNI inválida.',
      );
    }
    const input = parsed.data;

    // 2. Phase 1 pre-authorization (before quota/abuse consumption)
    let establishmentId: string;
    try {
      establishmentId = await this.deps.prisma.$transaction((tx) =>
        this.assertAdmissionRoleAndScopeInTx(tx, actor),
      );
    } catch (error) {
      await this.recordAuditBestEffort({
        action: AuditAction.AUTHORIZATION_DENIED,
        outcome: AuditOutcome.DENIED,
        actorAccountId: actor.session.accountId,
        targetResource: 'dni_adapter_lookup',
        reasonCode: error instanceof HttpError ? error.code : 'FORBIDDEN',
        ipAddress: actor.ipAddress ?? null,
        correlationId,
        metadata: { purposeCode: input.purposeCode },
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

    // 4. Register punctual server-validated attestation (PENDING); audit reuse attempts (AUD-011-03)
    const sessionIdHash = provenance.hashSessionBind(actor.session.sessionId);
    const dniHash = provenance.hashDni(input.syntheticDni);
    let attestation;
    try {
      attestation = await this.deps.attestationRepository.createPending({
        attestationId: input.consentAttestation.attestationId,
        actorAccountId: actor.session.accountId,
        sessionIdHash,
        establishmentId,
        purposeCode: input.purposeCode as DniLookupPurposeCode,
        dniHash,
      });
    } catch (error) {
      if (error instanceof AttestationReuseError) {
        await this.recordAuditBestEffort({
          action: AuditAction.DNI_LOOKUP_FAILED,
          outcome: AuditOutcome.DENIED,
          actorAccountId: actor.session.accountId,
          targetResource: 'dni_adapter_lookup',
          reasonCode: 'ATTESTATION_REUSE_FORBIDDEN',
          ipAddress: actor.ipAddress ?? null,
          correlationId,
          metadata: {
            purposeCode: input.purposeCode,
            operationalMode: 'stub',
            errorCode: 'ATTESTATION_REUSE_FORBIDDEN',
          },
        });
      }
      throw error;
    }

    // 5. Reserve authoritative global daily UTC quota and COMMIT BEFORE HTTP I/O
    try {
      await this.deps.quotaRepository.reserveInvocation(this.deps.env.DNI_ADAPTER_DAILY_QUOTA);
    } catch (error) {
      // AUD-011-03: Invalidate ONLY this failed PENDING attestation, never newer session lookups
      await this.deps.attestationRepository
        .invalidatePendingById({
          attestationId: attestation.attestationId,
          actorAccountId: actor.session.accountId,
          sessionIdHash,
        })
        .catch(() => undefined);

      const isQuotaExceeded =
        error instanceof HttpError && error.code === 'DNI_GLOBAL_QUOTA_EXCEEDED';
      await this.recordAuditBestEffort({
        action: isQuotaExceeded
          ? AuditAction.DNI_LOOKUP_QUOTA_EXCEEDED
          : AuditAction.DNI_LOOKUP_FAILED,
        outcome: isQuotaExceeded ? AuditOutcome.BLOCKED : AuditOutcome.FAILED,
        actorAccountId: actor.session.accountId,
        targetResource: 'dni_adapter_lookup',
        targetId: attestation.attestationId,
        reasonCode: error instanceof HttpError ? error.code : 'UNKNOWN',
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
      // AUD-011-03: Invalidate ONLY this failed PENDING attestation, never newer session lookups
      await this.deps.attestationRepository
        .invalidatePendingById({
          attestationId: attestation.attestationId,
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
        reasonCode: error instanceof HttpError ? error.code : 'DNI_ADAPTER_UNAVAILABLE',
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

    // Strict observedAt validation (AUD-011-06: never substitute clock() on invalid observedAt)
    const observedAtDate = new Date(adapterResult.observedAt);
    if (!Number.isFinite(observedAtDate.getTime())) {
      await this.deps.attestationRepository
        .invalidatePendingById({
          attestationId: attestation.attestationId,
          actorAccountId: actor.session.accountId,
          sessionIdHash,
        })
        .catch(() => undefined);
      throw new HttpError(
        502,
        'DNI_ADAPTER_INVALID_RESPONSE',
        'Marca temporal observedAt inválida del adaptador DNI.',
      );
    }

    // Optional test-only causal barrier hook after HTTP I/O and before Phase 3 final decision tx
    if (this.deps.onBeforePhase3Reauth) {
      await this.deps.onBeforePhase3Reauth();
    }

    // 7. Phase 3: Single atomic final-decision transaction (AUD-011-02, AUD-011-03)
    // Coordinates: authorizeInTransaction (session + authLevel=MFA_VERIFIED + MFA + permission)
    // + ADMISION_HRA role + hospital_record_scopes + conditional attestation transition
    // + mandatory audit persistence. Zero HTTP I/O inside this transaction.
    try {
      return await this.deps.prisma.$transaction(async (tx) => {
        const finalEstId = await this.assertAdmissionRoleAndScopeInTx(tx, actor);

        if (this.deps.onBeforePhase3FinalCommit) {
          await this.deps.onBeforePhase3FinalCommit();
        }

        if (adapterResult.status === 'NOT_FOUND') {
          const closed = await this.deps.attestationRepository.closeNoMatchInTx(tx, {
            attestationId: attestation.attestationId,
            actorAccountId: actor.session.accountId,
            sessionIdHash,
          });
          if (!closed) {
            throw new HttpError(
              403,
              'FORBIDDEN',
              'La constancia puntual fue invalidada o expiró antes de confirmar la respuesta.',
            );
          }

          try {
            await this.deps.auditRepository.recordSuccessInTransaction(tx, {
              action: AuditAction.DNI_LOOKUP_NOT_FOUND,
              actorAccountId: actor.session.accountId,
              targetResource: 'dni_adapter_lookup',
              targetId: attestation.attestationId,
              ipAddress: actor.ipAddress ?? null,
              correlationId,
              metadata: {
                purposeCode: input.purposeCode,
                operationalMode,
                dataSource,
                resultStatus: 'NOT_FOUND',
              },
            });
          } catch {
            throw new HttpError(
              503,
              'DNI_AUDIT_UNAVAILABLE',
              'No fue posible registrar la evidencia de auditoría obligatoria; no se entregan resultados.',
            );
          }

          return {
            status: 'NOT_FOUND' as const,
            operationalMode,
            dataSource,
            observedAt: observedAtDate.toISOString(),
            manualFallbackAllowed: true as const,
            institutionalNotice,
          };
        }

        const receiptJti = randomUUID();
        const activation = await this.deps.attestationRepository.activateOnMatchInTx(tx, {
          attestationId: attestation.attestationId,
          actorAccountId: actor.session.accountId,
          sessionIdHash,
          receiptJti,
        });
        if (!activation.activated || !activation.expiresAt) {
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
          establishmentId: finalEstId,
          attestationId: attestation.attestationId,
          purposeCode: input.purposeCode as DniLookupPurposeCode,
          dataSource,
          operationalMode,
          syntheticDni: input.syntheticDni,
          fullName: adapterResult.normalizedIdentity!.fullName,
          issuedAt: attestation.issuedAt,
          observedAt: observedAtDate,
          attestationExpiresAt: activation.expiresAt,
        });

        try {
          await this.deps.auditRepository.recordSuccessInTransaction(tx, {
            action: AuditAction.DNI_LOOKUP_SUCCEEDED,
            actorAccountId: actor.session.accountId,
            targetResource: 'dni_adapter_lookup',
            targetId: attestation.attestationId,
            ipAddress: actor.ipAddress ?? null,
            correlationId,
            metadata: {
              purposeCode: input.purposeCode,
              operationalMode,
              dataSource,
              resultStatus: 'MATCHED',
              receiptJti,
            },
          });
        } catch {
          throw new HttpError(
            503,
            'DNI_AUDIT_UNAVAILABLE',
            'No fue posible registrar la evidencia de auditoría obligatoria; no se entregan resultados.',
          );
        }

        return {
          status: 'MATCHED' as const,
          operationalMode,
          dataSource,
          observedAt: observedAtDate.toISOString(),
          expiresAt: issued.expiresAt.toISOString(),
          freshnessWindowSeconds: PROVENANCE_FRESHNESS_WINDOW_SECONDS,
          manualFallbackAllowed: true as const,
          institutionalNotice,
          normalizedIdentity: adapterResult.normalizedIdentity!,
          provenanceReceipt: issued.receipt,
        };
      });
    } catch (error) {
      if (error instanceof HttpError && (error.statusCode === 401 || error.statusCode === 403)) {
        await this.recordAuditBestEffort({
          action: AuditAction.AUTHORIZATION_DENIED,
          outcome: AuditOutcome.DENIED,
          actorAccountId: actor.session.accountId,
          targetResource: 'dni_adapter_lookup',
          targetId: attestation.attestationId,
          reasonCode: error.code,
          ipAddress: actor.ipAddress ?? null,
          correlationId,
          metadata: { purposeCode: input.purposeCode },
        });
      }
      throw error;
    }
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
