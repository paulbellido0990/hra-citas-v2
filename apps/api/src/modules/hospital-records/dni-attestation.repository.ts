import type {
  HospitalRecordDataSource,
  Prisma,
  PrismaClient,
} from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';

export type DniLookupPurposeCode =
  'ADMISSION_NEW_RECORD' | 'ADMISSION_RECORD_CORRECTION' | 'ADMISSION_IDENTITY_ASSISTANCE';

export type DniAttestationStatus =
  'PENDING' | 'ACTIVE' | 'CONSUMED' | 'INVALIDATED' | 'CLOSED_NO_MATCH';

export interface DniAttestationRow {
  attestationId: string;
  actorAccountId: string;
  sessionIdHash: string;
  establishmentId: string;
  purposeCode: DniLookupPurposeCode;
  basisType: 'SYNTHETIC_EXPLICIT_CONSENT';
  dniHash: string;
  receiptJti: string | null;
  status: DniAttestationStatus;
  issuedAt: Date;
  expiresAt: Date;
  invalidatedAt: Date | null;
}

export interface CreatePendingAttestationInput {
  attestationId: string;
  actorAccountId: string;
  sessionIdHash: string;
  establishmentId: string;
  purposeCode: DniLookupPurposeCode;
  dniHash: string;
}

export interface ConsumptionRecord {
  receiptJti: string;
  attestationId: string;
  actorAccountId: string;
  idempotencyKey: string;
  targetOperation: 'RF-009' | 'RF-013';
  hospitalRecordId: string;
  dataSource: HospitalRecordDataSource;
  observedAt: Date;
  consumedAt: Date;
}

export class AttestationReuseError extends HttpError {
  constructor() {
    super(
      409,
      'ATTESTATION_REUSE_FORBIDDEN',
      'La constancia puntual ya fue utilizada y no puede reutilizarse.',
    );
  }
}

function sessionLockKey(actorAccountId: string, sessionIdHash: string): string {
  return `${actorAccountId}:${sessionIdHash}`;
}

export class DniAttestationRepository {
  constructor(private readonly prisma: PrismaClient) {}

  private async acquireSessionLock(
    tx: Prisma.TransactionClient,
    actorAccountId: string,
    sessionIdHash: string,
  ): Promise<void> {
    const key = sessionLockKey(actorAccountId, sessionIdHash);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  }

  /**
   * Atomically invalidates any open (PENDING/ACTIVE) attestations for this actor+session
   * and registers a new PENDING punctual attestation with 5-minute server-authoritative TTL.
   */
  async createPending(input: CreatePendingAttestationInput): Promise<DniAttestationRow> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.acquireSessionLock(tx, input.actorAccountId, input.sessionIdHash);

        await tx.$executeRaw`
          UPDATE dni_lookup_attestations
          SET status = 'INVALIDATED',
              invalidated_at = clock_timestamp()
          WHERE actor_account_id = ${input.actorAccountId}::uuid
            AND session_id_hash = ${input.sessionIdHash}
            AND status IN ('PENDING', 'ACTIVE')
        `;

        const rows = await tx.$queryRaw<
          Array<{
            attestation_id: string;
            actor_account_id: string;
            session_id_hash: string;
            establishment_id: string;
            purpose_code: DniLookupPurposeCode;
            basis_type: 'SYNTHETIC_EXPLICIT_CONSENT';
            dni_hash: string;
            receipt_jti: string | null;
            status: DniAttestationStatus;
            issued_at: Date;
            expires_at: Date;
            invalidated_at: Date | null;
          }>
        >`
          INSERT INTO dni_lookup_attestations (
            attestation_id,
            actor_account_id,
            session_id_hash,
            establishment_id,
            purpose_code,
            basis_type,
            dni_hash,
            status,
            issued_at,
            expires_at
          )
          VALUES (
            ${input.attestationId}::uuid,
            ${input.actorAccountId}::uuid,
            ${input.sessionIdHash},
            ${input.establishmentId}::uuid,
            ${input.purposeCode},
            'SYNTHETIC_EXPLICIT_CONSENT',
            ${input.dniHash},
            'PENDING',
            clock_timestamp(),
            clock_timestamp() + interval '5 minutes'
          )
          RETURNING *
        `;

        const row = rows[0]!;
        return {
          attestationId: row.attestation_id,
          actorAccountId: row.actor_account_id,
          sessionIdHash: row.session_id_hash,
          establishmentId: row.establishment_id,
          purposeCode: row.purpose_code,
          basisType: row.basis_type,
          dniHash: row.dni_hash,
          receiptJti: row.receipt_jti,
          status: row.status,
          issuedAt: new Date(row.issued_at),
          expiresAt: new Date(row.expires_at),
          invalidatedAt: row.invalidated_at ? new Date(row.invalidated_at) : null,
        };
      });
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: unknown }).code)
          : '';
      const metaCode =
        typeof error === 'object' &&
        error !== null &&
        'meta' in error &&
        typeof (error as { meta?: { code?: unknown } }).meta?.code === 'string'
          ? (error as { meta: { code: string } }).meta.code
          : '';
      const msg = error instanceof Error ? error.message : '';
      if (
        code === '23505' ||
        code === 'P2002' ||
        metaCode === '23505' ||
        msg.includes('23505') ||
        msg.includes('duplicate key value violates unique constraint')
      ) {
        throw new AttestationReuseError();
      }
      throw error;
    }
  }

  /**
   * Conditional PENDING -> ACTIVE transition inside caller's final-decision transaction (AUD-011-02, AUD-011-03).
   * Strictly enforces clock_timestamp() < expires_at and never reactivates closed/invalidated rows.
   */
  async activateOnMatchInTx(
    tx: Prisma.TransactionClient,
    params: {
      attestationId: string;
      actorAccountId: string;
      sessionIdHash: string;
      receiptJti: string;
    },
  ): Promise<{ activated: boolean; expiresAt: Date | null }> {
    await this.acquireSessionLock(tx, params.actorAccountId, params.sessionIdHash);

    const rows = await tx.$queryRaw<Array<{ expires_at: Date }>>`
      UPDATE dni_lookup_attestations
      SET status = 'ACTIVE',
          receipt_jti = ${params.receiptJti}::uuid
      WHERE attestation_id = ${params.attestationId}::uuid
        AND actor_account_id = ${params.actorAccountId}::uuid
        AND session_id_hash = ${params.sessionIdHash}
        AND status = 'PENDING'
        AND clock_timestamp() < expires_at
      RETURNING expires_at
    `;

    if (rows.length === 0) {
      return { activated: false, expiresAt: null };
    }
    return { activated: true, expiresAt: new Date(rows[0]!.expires_at) };
  }

  /**
   * Conditional PENDING -> CLOSED_NO_MATCH transition inside caller's final-decision transaction (AUD-011-03).
   * Strictly checks status = 'PENDING' and clock_timestamp() < expires_at.
   */
  async closeNoMatchInTx(
    tx: Prisma.TransactionClient,
    params: {
      attestationId: string;
      actorAccountId: string;
      sessionIdHash: string;
    },
  ): Promise<boolean> {
    await this.acquireSessionLock(tx, params.actorAccountId, params.sessionIdHash);

    const updated = await tx.$executeRaw`
      UPDATE dni_lookup_attestations
      SET status = 'CLOSED_NO_MATCH'
      WHERE attestation_id = ${params.attestationId}::uuid
        AND actor_account_id = ${params.actorAccountId}::uuid
        AND session_id_hash = ${params.sessionIdHash}
        AND status = 'PENDING'
        AND clock_timestamp() < expires_at
    `;
    return Number(updated) > 0;
  }

  /**
   * Invalidates ONLY a single failed PENDING attestation by ID without touching newer
   * attestations in the same session (AUD-011-03).
   */
  async invalidatePendingById(params: {
    attestationId: string;
    actorAccountId: string;
    sessionIdHash: string;
  }): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      await this.acquireSessionLock(tx, params.actorAccountId, params.sessionIdHash);

      const updated = await tx.$executeRaw`
        UPDATE dni_lookup_attestations
        SET status = 'INVALIDATED',
            invalidated_at = clock_timestamp()
        WHERE attestation_id = ${params.attestationId}::uuid
          AND actor_account_id = ${params.actorAccountId}::uuid
          AND session_id_hash = ${params.sessionIdHash}
          AND status = 'PENDING'
      `;
      return Number(updated) > 0;
    });
  }

  async activateOnMatch(params: {
    attestationId: string;
    actorAccountId: string;
    sessionIdHash: string;
    receiptJti: string;
  }): Promise<{ activated: boolean; expiresAt: Date | null }> {
    return this.prisma.$transaction((tx) => this.activateOnMatchInTx(tx, params));
  }

  async closeNoMatch(params: {
    attestationId: string;
    actorAccountId: string;
    sessionIdHash: string;
  }): Promise<boolean> {
    return this.prisma.$transaction((tx) => this.closeNoMatchInTx(tx, params));
  }

  /**
   * Atomically invalidates ALL open (PENDING and ACTIVE) attestations for actor+session (OBS-011-15, A-03).
   */
  async invalidateOpenForSession(params: {
    actorAccountId: string;
    sessionIdHash: string;
  }): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      await this.acquireSessionLock(tx, params.actorAccountId, params.sessionIdHash);

      const count = await tx.$executeRaw`
        UPDATE dni_lookup_attestations
        SET status = 'INVALIDATED',
            invalidated_at = clock_timestamp()
        WHERE actor_account_id = ${params.actorAccountId}::uuid
          AND session_id_hash = ${params.sessionIdHash}
          AND status IN ('PENDING', 'ACTIVE')
      `;
      return Number(count);
    });
  }

  /**
   * Locks and validates an attestation inside an existing RF-009/RF-013 transaction,
   * checking for prior consumption (idempotent replay vs 409 conflict) and effective expiry.
   */
  async lockAndInspectForConsumption(
    tx: Prisma.TransactionClient,
    params: {
      attestationId: string;
      receiptJti: string;
      actorAccountId: string;
      sessionIdHash: string;
      receiptExpiresAt: Date;
    },
  ): Promise<
    | { state: 'READY' }
    | { state: 'ALREADY_CONSUMED'; consumption: ConsumptionRecord }
    | { state: 'INVALID' }
  > {
    await this.acquireSessionLock(tx, params.actorAccountId, params.sessionIdHash);

    const existingRows = await tx.$queryRaw<
      Array<{
        receipt_jti: string;
        attestation_id: string;
        actor_account_id: string;
        idempotency_key: string;
        target_operation: 'RF-009' | 'RF-013';
        hospital_record_id: string;
        data_source: HospitalRecordDataSource;
        observed_at: Date;
        consumed_at: Date;
      }>
    >`
      SELECT *
      FROM dni_provenance_consumptions
      WHERE receipt_jti = ${params.receiptJti}::uuid
         OR attestation_id = ${params.attestationId}::uuid
      FOR UPDATE
    `;

    if (existingRows.length > 0) {
      const c = existingRows[0]!;
      return {
        state: 'ALREADY_CONSUMED',
        consumption: {
          receiptJti: c.receipt_jti,
          attestationId: c.attestation_id,
          actorAccountId: c.actor_account_id,
          idempotencyKey: c.idempotency_key,
          targetOperation: c.target_operation,
          hospitalRecordId: c.hospital_record_id,
          dataSource: c.data_source,
          observedAt: new Date(c.observed_at),
          consumedAt: new Date(c.consumed_at),
        },
      };
    }

    const attRows = await tx.$queryRaw<
      Array<{
        status: DniAttestationStatus;
        receipt_jti: string | null;
        is_valid_time: boolean;
      }>
    >`
      SELECT
        status,
        receipt_jti,
        (clock_timestamp() < LEAST(expires_at, ${params.receiptExpiresAt}::timestamptz)) AS is_valid_time
      FROM dni_lookup_attestations
      WHERE attestation_id = ${params.attestationId}::uuid
        AND actor_account_id = ${params.actorAccountId}::uuid
        AND session_id_hash = ${params.sessionIdHash}
      FOR UPDATE
    `;

    const att = attRows[0];
    if (
      !att ||
      att.status !== 'ACTIVE' ||
      att.receipt_jti !== params.receiptJti ||
      !att.is_valid_time
    ) {
      return { state: 'INVALID' };
    }

    return { state: 'READY' };
  }

  async recordConsumptionInTx(
    tx: Prisma.TransactionClient,
    params: {
      receiptJti: string;
      attestationId: string;
      actorAccountId: string;
      idempotencyKey: string;
      targetOperation: 'RF-009' | 'RF-013';
      hospitalRecordId: string;
      dataSource: HospitalRecordDataSource;
      observedAt: Date;
    },
  ): Promise<void> {
    await tx.$executeRaw`
      INSERT INTO dni_provenance_consumptions (
        receipt_jti,
        attestation_id,
        actor_account_id,
        idempotency_key,
        target_operation,
        hospital_record_id,
        data_source,
        observed_at,
        consumed_at
      )
      VALUES (
        ${params.receiptJti}::uuid,
        ${params.attestationId}::uuid,
        ${params.actorAccountId}::uuid,
        ${params.idempotencyKey},
        ${params.targetOperation},
        ${params.hospitalRecordId}::uuid,
        ${params.dataSource}::"HospitalRecordDataSource",
        ${params.observedAt}::timestamptz,
        clock_timestamp()
      )
    `;

    await tx.$executeRaw`
      UPDATE dni_lookup_attestations
      SET status = 'CONSUMED'
      WHERE attestation_id = ${params.attestationId}::uuid
        AND status = 'ACTIVE'
    `;
  }
}
