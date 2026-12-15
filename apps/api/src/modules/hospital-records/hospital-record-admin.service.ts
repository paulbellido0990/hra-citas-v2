import { randomUUID } from 'node:crypto';
import {
  AuditOutcome,
  Prisma,
  type HospitalRecordDataSource,
  type PrismaClient,
  type SisCoverageDisplayStatus,
} from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import {
  assertNoSecretsInIdempotentResponse,
  computeIdempotencyRequestHash,
  DEFAULT_IDEMPOTENCY_TTL_MS,
  deriveAdvisoryLockKey,
  parseRequiredIdempotencyKey,
} from '../../shared/http/idempotency.middleware.js';
import { resolveCorrelationId } from '../../shared/observability/correlation.js';
import type { AbuseProtectionStore } from '../../shared/security/abuse-protection.js';
import { secureCompareHexHashes } from '../../shared/security/tokens.js';
import {
  forbiddenAccess,
  HOSPITAL_CORRECT,
  HOSPITAL_CREATE_MANUAL,
  HOSPITAL_DNI_ADAPTER_LOOKUP,
  HOSPITAL_LOOKUP,
  type PermissionPair,
} from '../access-control/rbac-policy.js';
import { DniAttestationRepository } from './dni-attestation.repository.js';
import {
  DniProvenanceService,
  ProvenanceValidationError,
  type ProvenancePayloadV1,
} from './dni-provenance.service.js';
import { authorizeInTransaction, type AccessActor } from '../access-control/transactional-authz.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import { lockSchedulingEstablishment } from '../medical-schedules/scheduling-transaction.js';
import { applySisCoverageTransition, readActiveSisCoverage } from './hospital-record-sis.js';
import {
  makeCorrectionsCursor,
  maskSyntheticDni,
  parseCorrectionsCursor,
  validateCorrectHospitalRecordInput,
  validateCreateHospitalRecordInput,
  validateLookupHospitalRecordInput,
  type SisCoverageProjection,
} from './hospital-record-validation.js';

type Tx = Prisma.TransactionClient;

type ScopeAction = 'create_manual' | 'lookup' | 'correct' | 'dni_adapter_lookup';
type LookupKind = 'SYNTHETIC_DNI' | 'HRA_HISTORY_CODE' | 'RECORD_ID' | 'CORRECTIONS';

export interface AdminHospitalRecordView {
  id: string;
  hraHistoryCode: string;
  maskedSyntheticDni: string;
  fullName: string;
  isSynthetic: true;
  dataSource: HospitalRecordDataSource;
  dataRecordedAt: string;
  lastCorrectionSource: HospitalRecordDataSource | null;
  lastCorrectedAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
  hasLinkedAccount: boolean;
  sisCoverage: SisCoverageProjection;
}

interface HospitalRecordRow {
  id: string;
  synthetic_dni: string;
  hra_history_code: string;
  full_name: string;
  is_synthetic: boolean;
  data_source: HospitalRecordDataSource;
  data_recorded_at: Date;
  last_correction_source: HospitalRecordDataSource | null;
  last_corrected_at: Date | null;
  created_at: Date;
  updated_at: Date;
  version: number;
}

function toAdminView(
  row: HospitalRecordRow,
  hasLinkedAccount: boolean,
  sisCoverage: SisCoverageProjection,
): AdminHospitalRecordView {
  return {
    id: row.id,
    hraHistoryCode: row.hra_history_code,
    maskedSyntheticDni: maskSyntheticDni(row.synthetic_dni),
    fullName: row.full_name,
    isSynthetic: true,
    dataSource: row.data_source,
    dataRecordedAt: row.data_recorded_at.toISOString(),
    lastCorrectionSource: row.last_correction_source,
    lastCorrectedAt: row.last_corrected_at ? row.last_corrected_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    version: row.version,
    hasLinkedAccount,
    sisCoverage,
  };
}

function notFoundRecord() {
  return new HttpError(
    404,
    'NOT_FOUND',
    'Registro hospitalario sintético no encontrado en el HRA.',
  );
}

async function resolveAuthoritativeNow(tx: Tx, clock?: () => Date): Promise<Date> {
  if (clock) return clock();
  const [row] = await tx.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS now`;
  return row.now;
}

async function assertAdmissionRoleAndScope(
  tx: Tx,
  actor: AccessActor,
  permission: PermissionPair,
  scopeAction: ScopeAction,
  clock: () => Date,
): Promise<string> {
  await authorizeInTransaction(tx, actor, permission, clock, { requireMfa: true });
  const roles = await tx.$queryRaw<{ code: string }[]>`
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
  const [establishment] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM hra_establishment WHERE singleton_key = 1
  `;
  if (!establishment) {
    throw new HttpError(503, 'SERVICE_UNAVAILABLE', 'El servicio no está disponible.');
  }
  const scopes = await tx.$queryRaw<{ action: string }[]>`
    SELECT action
    FROM hospital_record_scopes
    WHERE account_id = ${actor.session.accountId}::uuid
      AND establishment_id = ${establishment.id}::uuid
      AND action = ${scopeAction}
      AND revoked_at IS NULL
    FOR SHARE
  `;
  if (scopes.length === 0) {
    throw forbiddenAccess('HOSPITAL_RECORD_SCOPE_REQUIRED');
  }
  return establishment.id;
}

function isUniqueViolation(error: unknown): { constraint?: string } | null {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    const target = Array.isArray(error.meta?.target) ? error.meta.target.join(',') : '';
    return { constraint: target };
  }
  if (typeof error === 'object' && error !== null) {
    const pgCode = error as { code?: string; meta?: { code?: string; message?: string } };
    if (pgCode.code === '23505' || pgCode.meta?.code === '23505') {
      return { constraint: pgCode.meta?.message ?? '' };
    }
    const msg = error instanceof Error ? error.message : '';
    if (msg.includes('23505') || msg.includes('duplicate key value violates unique constraint')) {
      return { constraint: msg };
    }
  }
  return null;
}

export class HospitalRecordAdminService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly audit: AuditRepository,
    private readonly abuseProtection: AbuseProtectionStore,
    private readonly cursorSecret: string,
    private readonly clock?: () => Date,
    private readonly dniProvenance?: DniProvenanceService | null,
    private readonly dniAttestations?: DniAttestationRepository | null,
    private readonly allowRealDni = false,
  ) {}

  private async validateProvenanceForTx(
    tx: Tx,
    params: {
      receipt: string;
      targetOperation: 'RF-009' | 'RF-013';
      actor: AccessActor;
      establishmentId: string;
      syntheticDni: string;
      fullName: string;
      now: Date;
    },
  ): Promise<ProvenancePayloadV1> {
    if (!this.dniProvenance || !this.dniAttestations) {
      throw new ProvenanceValidationError(
        'PROVENANCE_RECEIPT_INVALID',
        'El servicio de verificación de procedencia DNI no está disponible.',
      );
    }
    const payload = this.dniProvenance.verifyForOperation({
      receipt: params.receipt,
      targetOperation: params.targetOperation,
      actorAccountId: params.actor.session.accountId,
      sessionId: params.actor.session.sessionId,
      establishmentId: params.establishmentId,
      syntheticDni: params.syntheticDni,
      fullName: params.fullName,
      now: params.now,
    });
    const sessionIdHash = this.dniProvenance.hashSessionBind(params.actor.session.sessionId);
    const inspection = await this.dniAttestations.lockAndInspectForConsumption(tx, {
      attestationId: payload.attestationId,
      receiptJti: payload.jti,
      actorAccountId: params.actor.session.accountId,
      sessionIdHash,
      receiptExpiresAt: new Date(payload.expiresAt),
    });
    if (inspection.state === 'ALREADY_CONSUMED') {
      throw new ProvenanceValidationError(
        'PROVENANCE_RECEIPT_ALREADY_CONSUMED',
        'El recibo de procedencia ya fue consumido en otra operación.',
        409,
      );
    }
    if (inspection.state === 'INVALID') {
      throw new ProvenanceValidationError(
        'PROVENANCE_RECEIPT_INVALID',
        'La constancia puntual asociada al recibo fue invalidada o expiró.',
      );
    }
    return payload;
  }

  private async consumeLookupQuota(actor: AccessActor): Promise<void> {
    const result = await this.abuseProtection.consumeAttempt({
      policy: 'hospital_record_lookup',
      subjectKey: `actor:${actor.session.accountId}`,
      actorAccountId: actor.session.accountId,
      ipAddress: actor.ipAddress ?? null,
    });
    if (!result.allowed) {
      throw new HttpError(
        429,
        'RATE_LIMITED',
        'Se superó temporalmente el límite de consultas puntuales de registros hospitalarios.',
        result.retryAfterSeconds ?? 60,
      );
    }
  }

  private async auditFailure(
    actor: AccessActor,
    action: 'HOSPITAL_RECORD_CREATED' | 'HOSPITAL_RECORD_LOOKUP' | 'HOSPITAL_RECORD_CORRECTED',
    error: unknown,
    options: { targetId?: string | null; lookupKind?: LookupKind } = {},
  ): Promise<never> {
    if (error instanceof HttpError && error.statusCode === 429) {
      // AbuseProtectionStore already recorded a single ABUSE_LIMIT_TRIGGERED event.
      throw error;
    }
    const known = error instanceof HttpError;
    const isAuth = known && (error.statusCode === 401 || error.statusCode === 403);
    const isLookupNotFound =
      action === 'HOSPITAL_RECORD_LOOKUP' && known && error.statusCode === 404;

    await this.audit.recordNonSuccessIndependent({
      action: isAuth ? 'AUTHORIZATION_DENIED' : action,
      targetResource: 'hospital_record',
      targetId: isLookupNotFound || isAuth ? null : (options.targetId ?? null),
      actorAccountId: actor.session.accountId,
      ipAddress: actor.ipAddress ?? null,
      outcome: known ? AuditOutcome.DENIED : AuditOutcome.FAILED,
      reasonCode: isLookupNotFound
        ? 'LOOKUP_NOT_FOUND'
        : known
          ? error.code
          : 'HOSPITAL_RECORD_TRANSACTION_FAILED',
      metadata: {
        scope: 'patient_portal',
        ...(options.lookupKind ? { lookupKind: options.lookupKind } : {}),
      },
    });

    throw known
      ? error
      : new HttpError(500, 'INTERNAL_SERVER_ERROR', 'No fue posible completar la operación.');
  }

  async createManual(
    actor: AccessActor,
    rawBody: unknown,
    suppliedKey: string | undefined,
  ): Promise<{ status: 201; body: AdminHospitalRecordView; replayed: boolean }> {
    const operation = 'createSyntheticHospitalRecord';
    try {
      const idempotencyKey = parseRequiredIdempotencyKey(suppliedKey);
      const input = validateCreateHospitalRecordInput(rawBody, {
        allowRealDni: this.allowRealDni,
      });
      const requestHash = computeIdempotencyRequestHash({ operation, body: input });
      const lockKey = deriveAdvisoryLockKey(actor.session.accountId, operation, idempotencyKey);
      const fallbackClock = this.clock ?? (() => new Date());

      return await this.prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lockKey}::bigint)`;
          await assertAdmissionRoleAndScope(
            tx,
            actor,
            HOSPITAL_CREATE_MANUAL,
            'create_manual',
            fallbackClock,
          );
          await lockSchedulingEstablishment(tx);
          const now = await resolveAuthoritativeNow(tx, this.clock);
          const establishmentId = await assertAdmissionRoleAndScope(
            tx,
            actor,
            HOSPITAL_CREATE_MANUAL,
            'create_manual',
            () => now,
          );
          if (input.provenanceReceipt) {
            await assertAdmissionRoleAndScope(
              tx,
              actor,
              HOSPITAL_DNI_ADAPTER_LOOKUP,
              'dni_adapter_lookup',
              () => now,
            );
          }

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
              const replayBody =
                prior.responseBody as unknown as Partial<AdminHospitalRecordView> | null;
              if (!replayBody?.id || replayBody.isSynthetic !== true) {
                throw notFoundRecord();
              }
              const [stillSynthetic] = await tx.$queryRaw<{ id: string }[]>`
                SELECT id FROM hospital_records WHERE id = ${replayBody.id}::uuid AND is_synthetic = true
              `;
              if (!stillSynthetic) {
                throw notFoundRecord();
              }
              return {
                status: 201 as const,
                body: replayBody as AdminHospitalRecordView,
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

          let provenancePayload: ProvenancePayloadV1 | null = null;
          if (input.provenanceReceipt) {
            provenancePayload = await this.validateProvenanceForTx(tx, {
              receipt: input.provenanceReceipt,
              targetOperation: 'RF-009',
              actor,
              establishmentId,
              syntheticDni: input.syntheticDni,
              fullName: input.fullName,
              now,
            });
          }
          const effectiveDataSource: HospitalRecordDataSource =
            provenancePayload?.dataSource ?? 'MANUAL_HRA';

          const recordId = randomUUID();
          let inserted: HospitalRecordRow;
          try {
            const rows = await tx.$queryRaw<HospitalRecordRow[]>`
              INSERT INTO hospital_records (
                id,
                synthetic_dni,
                hra_history_code,
                full_name,
                is_synthetic,
                created_at,
                data_source,
                data_recorded_at,
                created_by_account_id,
                updated_at,
                version
              )
              VALUES (
                ${recordId}::uuid,
                ${input.syntheticDni},
                ${input.hraHistoryCode},
                ${input.fullName},
                true,
                ${now},
                ${effectiveDataSource}::"HospitalRecordDataSource",
                ${now},
                ${actor.session.accountId}::uuid,
                ${now},
                1
              )
              RETURNING
                id,
                synthetic_dni,
                hra_history_code,
                full_name,
                is_synthetic,
                data_source,
                data_recorded_at,
                last_correction_source,
                last_corrected_at,
                created_at,
                updated_at,
                version
            `;
            inserted = rows[0]!;
            if (provenancePayload && this.dniAttestations) {
              await this.dniAttestations.recordConsumptionInTx(tx, {
                receiptJti: provenancePayload.jti,
                attestationId: provenancePayload.attestationId,
                actorAccountId: actor.session.accountId,
                idempotencyKey,
                targetOperation: 'RF-009',
                hospitalRecordId: inserted.id,
                dataSource: effectiveDataSource,
                observedAt: new Date(provenancePayload.observedAt),
              });
            }
          } catch (error) {
            const dup = isUniqueViolation(error);
            if (dup) {
              const isCode = dup.constraint?.includes('hra_history_code');
              throw new HttpError(
                409,
                isCode ? 'DUPLICATE_HRA_HISTORY_CODE' : 'DUPLICATE_SYNTHETIC_DNI',
                'Ya existe un registro hospitalario sintético con el identificador indicado.',
              );
            }
            throw error;
          }

          const sisResult = await applySisCoverageTransition(
            tx,
            inserted.id,
            input.sisCoverageStatus,
            now,
            'manual_hra_intake',
          );

          const body = toAdminView(inserted, false, sisResult.projection);
          assertNoSecretsInIdempotentResponse(body);

          await this.audit.recordSuccessInTransaction(tx, {
            action: 'HOSPITAL_RECORD_CREATED',
            targetResource: 'hospital_record',
            targetId: inserted.id,
            actorAccountId: actor.session.accountId,
            ipAddress: actor.ipAddress ?? null,
            reasonCode: 'MANUAL_HRA_INTAKE',
            metadata: {
              scope: 'patient_portal',
              sisStatusAfter: sisResult.projection.status,
            },
          });

          if (sisResult.changed) {
            await this.audit.recordSuccessInTransaction(tx, {
              action: 'SIS_COVERAGE_UPDATED',
              targetResource: 'hospital_record',
              targetId: inserted.id,
              actorAccountId: actor.session.accountId,
              ipAddress: actor.ipAddress ?? null,
              reasonCode: 'MANUAL_HRA_INTAKE',
              metadata: {
                scope: 'patient_portal',
                sisStatusAfter: sisResult.projection.status,
              },
            });
          }

          await tx.idempotencyRecord.create({
            data: {
              idempotencyKey,
              actorAccountId: actor.session.accountId,
              operation,
              requestHash,
              responseStatus: 201,
              responseBody: body as unknown as Prisma.InputJsonObject,
              expiresAt: new Date(now.getTime() + DEFAULT_IDEMPOTENCY_TTL_MS),
            },
          });

          return { status: 201 as const, body, replayed: false };
        },
        { maxWait: 15_000, timeout: 20_000 },
      );
    } catch (error) {
      return this.auditFailure(actor, 'HOSPITAL_RECORD_CREATED', error);
    }
  }

  async lookup(actor: AccessActor, rawBody: unknown): Promise<AdminHospitalRecordView> {
    let lookupKind: LookupKind | undefined;
    try {
      const fallbackClock = this.clock ?? (() => new Date());
      // Validate authorization, MFA and active scope BEFORE validating existence or consuming quota.
      await this.prisma.$transaction(async (tx) => {
        await assertAdmissionRoleAndScope(tx, actor, HOSPITAL_LOOKUP, 'lookup', fallbackClock);
      });

      const input = validateLookupHospitalRecordInput(rawBody, {
        allowRealDni: this.allowRealDni,
      });
      lookupKind = input.kind;

      // Shared out-of-transaction quota (404/429 never roll back quota consumption).
      await this.consumeLookupQuota(actor);

      return await this.prisma.$transaction(async (tx) => {
        const now = await resolveAuthoritativeNow(tx, this.clock);
        await assertAdmissionRoleAndScope(tx, actor, HOSPITAL_LOOKUP, 'lookup', () => now);

        const rows =
          input.kind === 'SYNTHETIC_DNI'
            ? await tx.$queryRaw<HospitalRecordRow[]>`
                SELECT id, synthetic_dni, hra_history_code, full_name, is_synthetic,
                       data_source, data_recorded_at, last_correction_source, last_corrected_at,
                       created_at, updated_at, version
                FROM hospital_records
                WHERE synthetic_dni = ${input.value} AND is_synthetic = true
                LIMIT 1
              `
            : await tx.$queryRaw<HospitalRecordRow[]>`
                SELECT id, synthetic_dni, hra_history_code, full_name, is_synthetic,
                       data_source, data_recorded_at, last_correction_source, last_corrected_at,
                       created_at, updated_at, version
                FROM hospital_records
                WHERE hra_history_code = ${input.value} AND is_synthetic = true
                LIMIT 1
              `;

        const record = rows[0];
        if (!record) {
          throw notFoundRecord();
        }

        const link = await tx.accountHospitalLink.findUnique({
          where: { hospitalRecordId: record.id },
          select: { id: true },
        });
        const sisCoverage = await readActiveSisCoverage(tx, record.id, now);

        await this.audit.recordSuccessInTransaction(tx, {
          action: 'HOSPITAL_RECORD_LOOKUP',
          targetResource: 'hospital_record',
          targetId: record.id,
          actorAccountId: actor.session.accountId,
          ipAddress: actor.ipAddress ?? null,
          reasonCode: 'LOOKUP_MATCHED',
          metadata: { scope: 'patient_portal', lookupKind: input.kind },
        });

        return toAdminView(record, Boolean(link), sisCoverage);
      });
    } catch (error) {
      return this.auditFailure(actor, 'HOSPITAL_RECORD_LOOKUP', error, { lookupKind });
    }
  }

  async getDetail(actor: AccessActor, recordId: string): Promise<AdminHospitalRecordView> {
    try {
      const fallbackClock = this.clock ?? (() => new Date());
      await this.prisma.$transaction(async (tx) => {
        await assertAdmissionRoleAndScope(tx, actor, HOSPITAL_LOOKUP, 'lookup', fallbackClock);
      });

      await this.consumeLookupQuota(actor);

      return await this.prisma.$transaction(async (tx) => {
        const now = await resolveAuthoritativeNow(tx, this.clock);
        await assertAdmissionRoleAndScope(tx, actor, HOSPITAL_LOOKUP, 'lookup', () => now);

        const rows = await tx.$queryRaw<HospitalRecordRow[]>`
          SELECT id, synthetic_dni, hra_history_code, full_name, is_synthetic,
                 data_source, data_recorded_at, last_correction_source, last_corrected_at,
                 created_at, updated_at, version
          FROM hospital_records
          WHERE id = ${recordId}::uuid AND is_synthetic = true
          LIMIT 1
        `;
        const record = rows[0];
        if (!record) {
          throw notFoundRecord();
        }

        const link = await tx.accountHospitalLink.findUnique({
          where: { hospitalRecordId: record.id },
          select: { id: true },
        });
        const sisCoverage = await readActiveSisCoverage(tx, record.id, now);

        await this.audit.recordSuccessInTransaction(tx, {
          action: 'HOSPITAL_RECORD_LOOKUP',
          targetResource: 'hospital_record',
          targetId: record.id,
          actorAccountId: actor.session.accountId,
          ipAddress: actor.ipAddress ?? null,
          reasonCode: 'LOOKUP_MATCHED',
          metadata: { scope: 'patient_portal', lookupKind: 'RECORD_ID' },
        });

        return toAdminView(record, Boolean(link), sisCoverage);
      });
    } catch (error) {
      return this.auditFailure(actor, 'HOSPITAL_RECORD_LOOKUP', error, {
        lookupKind: 'RECORD_ID',
      });
    }
  }

  async correct(
    actor: AccessActor,
    recordId: string,
    rawBody: unknown,
    suppliedKey: string | undefined,
  ): Promise<{ status: 200; body: AdminHospitalRecordView; replayed: boolean }> {
    const operation = 'correctSyntheticHospitalRecord';
    try {
      const idempotencyKey = parseRequiredIdempotencyKey(suppliedKey);
      const input = validateCorrectHospitalRecordInput(rawBody);
      const requestHash = computeIdempotencyRequestHash({
        operation,
        params: { recordId },
        body: input,
      });
      const lockKey = deriveAdvisoryLockKey(actor.session.accountId, operation, idempotencyKey);
      const fallbackClock = this.clock ?? (() => new Date());

      return await this.prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lockKey}::bigint)`;
          await assertAdmissionRoleAndScope(tx, actor, HOSPITAL_CORRECT, 'correct', fallbackClock);
          await lockSchedulingEstablishment(tx);
          const now = await resolveAuthoritativeNow(tx, this.clock);
          const establishmentId = await assertAdmissionRoleAndScope(
            tx,
            actor,
            HOSPITAL_CORRECT,
            'correct',
            () => now,
          );
          if (input.provenanceReceipt) {
            await assertAdmissionRoleAndScope(
              tx,
              actor,
              HOSPITAL_DNI_ADAPTER_LOOKUP,
              'dni_adapter_lookup',
              () => now,
            );
          }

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
              // Confirm target record still satisfies is_synthetic = true before replay.
              const [stillSynthetic] = await tx.$queryRaw<{ id: string }[]>`
                SELECT id FROM hospital_records WHERE id = ${recordId}::uuid AND is_synthetic = true
              `;
              if (!stillSynthetic) throw notFoundRecord();
              return {
                status: 200 as const,
                body: prior.responseBody as unknown as AdminHospitalRecordView,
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

          const rows = await tx.$queryRaw<HospitalRecordRow[]>`
            SELECT id, synthetic_dni, hra_history_code, full_name, is_synthetic,
                   data_source, data_recorded_at, last_correction_source, last_corrected_at,
                   created_at, updated_at, version
            FROM hospital_records
            WHERE id = ${recordId}::uuid AND is_synthetic = true
            FOR UPDATE
          `;
          const record = rows[0];
          if (!record) {
            throw notFoundRecord();
          }

          if (record.version !== input.expectedVersion) {
            throw new HttpError(
              409,
              'VERSION_CONFLICT',
              'El registro hospitalario fue modificado previamente; actualice los datos antes de reintentar.',
            );
          }

          const nameChanged = input.fullName !== undefined && input.fullName !== record.full_name;
          let sisChanged = false;
          let sisStatusBefore: SisCoverageDisplayStatus | null = null;
          let sisStatusAfter: SisCoverageDisplayStatus | null = null;
          let sisProjection: SisCoverageProjection;

          if (input.sisCoverageStatus !== undefined) {
            const transition = await applySisCoverageTransition(
              tx,
              record.id,
              input.sisCoverageStatus,
              now,
              'manual_hra_correction',
            );
            sisChanged = transition.changed;
            sisProjection = transition.projection;
            if (sisChanged) {
              sisStatusBefore = transition.previousStatus;
              sisStatusAfter = transition.projection.status;
            }
          } else {
            sisProjection = await readActiveSisCoverage(tx, record.id, now);
          }

          if (!nameChanged && !sisChanged) {
            throw new HttpError(
              400,
              'NO_EFFECTIVE_CHANGE',
              'La corrección solicitada no produce ningún cambio efectivo sobre el registro.',
            );
          }

          const nextFullName = nameChanged ? input.fullName! : record.full_name;
          let provenancePayload: ProvenancePayloadV1 | null = null;
          if (input.provenanceReceipt) {
            if (input.fullName === undefined) {
              throw new ProvenanceValidationError(
                'PROVENANCE_NAME_MISMATCH',
                'Para adjuntar provenanceReceipt en una corrección debe incluir fullName coincidente.',
              );
            }
            provenancePayload = await this.validateProvenanceForTx(tx, {
              receipt: input.provenanceReceipt,
              targetOperation: 'RF-013',
              actor,
              establishmentId,
              syntheticDni: record.synthetic_dni,
              fullName: nextFullName,
              now,
            });
          }
          const effectiveCorrectionSource: HospitalRecordDataSource =
            provenancePayload?.dataSource ?? 'MANUAL_HRA';

          const updatedRows = await tx.$queryRaw<HospitalRecordRow[]>`
            UPDATE hospital_records
            SET full_name = ${nextFullName},
                last_correction_source = ${effectiveCorrectionSource}::"HospitalRecordDataSource",
                last_corrected_at = ${now},
                updated_at = ${now},
                version = version + 1
            WHERE id = ${record.id}::uuid AND is_synthetic = true
            RETURNING
              id,
              synthetic_dni,
              hra_history_code,
              full_name,
              is_synthetic,
              data_source,
              data_recorded_at,
              last_correction_source,
              last_corrected_at,
              created_at,
              updated_at,
              version
          `;
          const updated = updatedRows[0]!;
          if (provenancePayload && this.dniAttestations) {
            await this.dniAttestations.recordConsumptionInTx(tx, {
              receiptJti: provenancePayload.jti,
              attestationId: provenancePayload.attestationId,
              actorAccountId: actor.session.accountId,
              idempotencyKey,
              targetOperation: 'RF-013',
              hospitalRecordId: record.id,
              dataSource: effectiveCorrectionSource,
              observedAt: new Date(provenancePayload.observedAt),
            });
          }

          const [seqRow] = await tx.$queryRaw<[{ next_seq: number }]>`
            SELECT COALESCE(MAX(sequence), 0)::int + 1 AS next_seq
            FROM hospital_record_corrections
            WHERE hospital_record_id = ${record.id}::uuid
          `;
          const changedFields: ('fullName' | 'sisCoverageStatus')[] = [];
          if (nameChanged) changedFields.push('fullName');
          if (sisChanged) changedFields.push('sisCoverageStatus');

          await tx.hospitalRecordCorrection.create({
            data: {
              id: randomUUID(),
              hospitalRecordId: record.id,
              sequence: seqRow.next_seq,
              actorAccountId: actor.session.accountId,
              reasonCode: input.reasonCode,
              changedFields,
              previousFullName: nameChanged ? record.full_name : null,
              newFullName: nameChanged ? nextFullName : null,
              sisStatusBefore,
              sisStatusAfter,
              dataSource: effectiveCorrectionSource,
              occurredAt: now,
              correlationId: resolveCorrelationId(),
            },
          });

          const link = await tx.accountHospitalLink.findUnique({
            where: { hospitalRecordId: record.id },
            select: { id: true },
          });
          const body = toAdminView(updated, Boolean(link), sisProjection);
          assertNoSecretsInIdempotentResponse(body);

          await this.audit.recordSuccessInTransaction(tx, {
            action: 'HOSPITAL_RECORD_CORRECTED',
            targetResource: 'hospital_record',
            targetId: record.id,
            actorAccountId: actor.session.accountId,
            ipAddress: actor.ipAddress ?? null,
            reasonCode: input.reasonCode,
            metadata: {
              scope: 'patient_portal',
              ...(sisStatusAfter ? { sisStatusAfter } : {}),
            },
          });

          if (sisChanged && sisStatusAfter) {
            await this.audit.recordSuccessInTransaction(tx, {
              action: 'SIS_COVERAGE_UPDATED',
              targetResource: 'hospital_record',
              targetId: record.id,
              actorAccountId: actor.session.accountId,
              ipAddress: actor.ipAddress ?? null,
              reasonCode: input.reasonCode,
              metadata: {
                scope: 'patient_portal',
                sisStatusAfter,
              },
            });
          }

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
      return this.auditFailure(actor, 'HOSPITAL_RECORD_CORRECTED', error, { targetId: recordId });
    }
  }

  async listCorrections(
    actor: AccessActor,
    recordId: string,
    page: { cursor?: string; limit: number },
  ) {
    try {
      const fallbackClock = this.clock ?? (() => new Date());
      await this.prisma.$transaction(async (tx) => {
        await assertAdmissionRoleAndScope(tx, actor, HOSPITAL_LOOKUP, 'lookup', fallbackClock);
      });

      await this.consumeLookupQuota(actor);

      return await this.prisma.$transaction(async (tx) => {
        const now = await resolveAuthoritativeNow(tx, this.clock);
        const establishmentId = await assertAdmissionRoleAndScope(
          tx,
          actor,
          HOSPITAL_LOOKUP,
          'lookup',
          () => now,
        );

        const binding: readonly [string, string, string] = [
          actor.session.accountId,
          recordId,
          establishmentId,
        ];
        const beforeSequence = page.cursor
          ? parseCorrectionsCursor(page.cursor, binding, this.cursorSecret)
          : undefined;

        const [record] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM hospital_records WHERE id = ${recordId}::uuid AND is_synthetic = true
        `;
        if (!record) {
          throw notFoundRecord();
        }

        const rows = await tx.hospitalRecordCorrection.findMany({
          where: {
            hospitalRecordId: record.id,
            ...(beforeSequence !== undefined ? { sequence: { lt: beforeSequence } } : {}),
          },
          orderBy: { sequence: 'desc' },
          take: page.limit + 1,
          select: {
            id: true,
            sequence: true,
            actorAccountId: true,
            reasonCode: true,
            changedFields: true,
            sisStatusBefore: true,
            sisStatusAfter: true,
            dataSource: true,
            occurredAt: true,
            correlationId: true,
          },
        });

        const hasMore = rows.length > page.limit;
        const slice = rows.slice(0, page.limit);
        const nextCursor =
          hasMore && slice.length > 0
            ? makeCorrectionsCursor(slice[slice.length - 1]!.sequence, binding, this.cursorSecret)
            : null;

        await this.audit.recordSuccessInTransaction(tx, {
          action: 'HOSPITAL_RECORD_LOOKUP',
          targetResource: 'hospital_record',
          targetId: record.id,
          actorAccountId: actor.session.accountId,
          ipAddress: actor.ipAddress ?? null,
          reasonCode: 'LOOKUP_MATCHED',
          metadata: { scope: 'patient_portal', lookupKind: 'CORRECTIONS' },
        });

        return {
          items: slice.map((item) => ({
            id: item.id,
            sequence: item.sequence,
            actorAccountId: item.actorAccountId,
            reasonCode: item.reasonCode,
            changedFields: item.changedFields as ('fullName' | 'sisCoverageStatus')[],
            sisStatusBefore: item.sisStatusBefore,
            sisStatusAfter: item.sisStatusAfter,
            dataSource: item.dataSource,
            occurredAt: item.occurredAt.toISOString(),
            correlationId: item.correlationId,
          })),
          nextCursor,
        };
      });
    } catch (error) {
      return this.auditFailure(actor, 'HOSPITAL_RECORD_LOOKUP', error, {
        lookupKind: 'CORRECTIONS',
      });
    }
  }
}
