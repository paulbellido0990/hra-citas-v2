import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { HttpError } from '../../shared/http/errors.js';
import type { DniLookupPurposeCode } from './dni-attestation.repository.js';

export const PROVENANCE_FRESHNESS_WINDOW_SECONDS = 300;
const PROVENANCE_FRESHNESS_WINDOW_MS = PROVENANCE_FRESHNESS_WINDOW_SECONDS * 1000;

const DOMAIN_PROVENANCE = 'HRA_DNI_PROVENANCE_V1';
const DOMAIN_DNI_HASH = 'HRA_DNI_HASH_V1';
const DOMAIN_NAME_HASH = 'HRA_NAME_HASH_V1';
const DOMAIN_SESSION_BIND = 'HRA_SESSION_BIND_V1';

export type DniAdapterDataSource =
  'DNI_ADAPTER_STUB' | 'DNI_ADAPTER_SANDBOX' | 'DNI_ADAPTER_API_PERU';

export type DniOperationalMode = 'stub' | 'live';

export type ProvenanceErrorCode =
  | 'PROVENANCE_NAME_MISMATCH'
  | 'PROVENANCE_PURPOSE_MISMATCH'
  | 'PROVENANCE_RECEIPT_INVALID'
  | 'PROVENANCE_RECEIPT_ALREADY_CONSUMED';

export class ProvenanceValidationError extends HttpError {
  constructor(code: ProvenanceErrorCode, message: string, statusCode: 400 | 409 = 400) {
    super(statusCode, code, message);
  }
}

export interface ProvenancePayloadV1 {
  v: 1;
  jti: string;
  actorAccountId: string;
  establishmentId: string;
  attestationId: string;
  purposeCode: DniLookupPurposeCode;
  dataSource: DniAdapterDataSource;
  operationalMode: DniOperationalMode;
  sessionBindHash: string;
  dniHash: string;
  nameHash: string;
  observedAt: string;
  expiresAt: string;
}

export interface IssueReceiptInput {
  actorAccountId: string;
  sessionId: string;
  establishmentId: string;
  attestationId: string;
  purposeCode: DniLookupPurposeCode;
  dataSource: DniAdapterDataSource;
  operationalMode: DniOperationalMode;
  syntheticDni: string;
  fullName: string;
  issuedAt: Date;
  observedAt: Date;
  attestationExpiresAt: Date;
  jti?: string;
}

export interface IssuedReceipt {
  jti: string;
  receipt: string;
  expiresAt: Date;
  payload: ProvenancePayloadV1;
}

export interface VerifyForOperationInput {
  receipt: string;
  targetOperation: 'RF-009' | 'RF-013';
  actorAccountId: string;
  sessionId: string;
  establishmentId: string;
  syntheticDni: string;
  fullName: string;
  now?: Date;
}

function normalizeNameForHash(fullName: string): string {
  return fullName.trim().replace(/\s+/g, ' ').toUpperCase();
}

function isPurposeAllowedForOperation(
  purposeCode: DniLookupPurposeCode,
  targetOperation: 'RF-009' | 'RF-013',
): boolean {
  if (targetOperation === 'RF-009') {
    return purposeCode === 'ADMISSION_NEW_RECORD';
  }
  if (targetOperation === 'RF-013') {
    return purposeCode === 'ADMISSION_RECORD_CORRECTION';
  }
  return false;
}

export class DniProvenanceService {
  private readonly keyBuffer: Buffer;

  constructor(sealKeyHex: string) {
    if (!/^[a-f0-9]{64}$/.test(sealKeyHex)) {
      throw new Error('DNI_PROVENANCE_SEAL_KEY requiere 64 caracteres hexadecimales en minúscula.');
    }
    this.keyBuffer = Buffer.from(sealKeyHex, 'hex');
  }

  private keyedHash(domain: string, value: string): string {
    return createHmac('sha256', this.keyBuffer).update(`${domain}\n${value}`, 'utf8').digest('hex');
  }

  hashDni(dni: string): string {
    return this.keyedHash(DOMAIN_DNI_HASH, dni.trim());
  }

  hashFullName(fullName: string): string {
    return this.keyedHash(DOMAIN_NAME_HASH, normalizeNameForHash(fullName));
  }

  hashSessionBind(sessionId: string): string {
    return this.keyedHash(DOMAIN_SESSION_BIND, sessionId.trim());
  }

  private signPayloadB64(payloadB64: string): string {
    return createHmac('sha256', this.keyBuffer)
      .update(`${DOMAIN_PROVENANCE}\n${payloadB64}`, 'utf8')
      .digest('base64url');
  }

  /**
   * Computes effective expiry = min(attestationExpiresAt, issuedAt + 5m, observedAt + 5m) (A-04).
   */
  computeEffectiveExpiresAt(issuedAt: Date, attestationExpiresAt: Date, observedAt?: Date): Date {
    const candidates = [
      attestationExpiresAt.getTime(),
      issuedAt.getTime() + PROVENANCE_FRESHNESS_WINDOW_MS,
    ];
    if (observedAt) {
      candidates.push(observedAt.getTime() + PROVENANCE_FRESHNESS_WINDOW_MS);
    }
    return new Date(Math.min(...candidates));
  }

  issueReceipt(input: IssueReceiptInput): IssuedReceipt {
    const jti = input.jti ?? randomUUID();
    const expiresAt = this.computeEffectiveExpiresAt(
      input.issuedAt,
      input.attestationExpiresAt,
      input.observedAt,
    );
    const payload: ProvenancePayloadV1 = {
      v: 1,
      jti,
      actorAccountId: input.actorAccountId,
      establishmentId: input.establishmentId,
      attestationId: input.attestationId,
      purposeCode: input.purposeCode,
      dataSource: input.dataSource,
      operationalMode: input.operationalMode,
      sessionBindHash: this.hashSessionBind(input.sessionId),
      dniHash: this.hashDni(input.syntheticDni),
      nameHash: this.hashFullName(input.fullName),
      observedAt: input.observedAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
    };

    const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sigB64 = this.signPayloadB64(payloadB64);

    return {
      jti,
      receipt: `v1.${payloadB64}.${sigB64}`,
      expiresAt,
      payload,
    };
  }

  verifyReceiptStructureAndSignature(receipt: string): ProvenancePayloadV1 {
    if (typeof receipt !== 'string' || receipt.length < 20 || receipt.length > 4096) {
      throw new ProvenanceValidationError(
        'PROVENANCE_RECEIPT_INVALID',
        'Recibo de procedencia inválido.',
      );
    }

    const parts = receipt.split('.');
    if (parts.length !== 3 || parts[0] !== 'v1' || !parts[1] || !parts[2]) {
      throw new ProvenanceValidationError(
        'PROVENANCE_RECEIPT_INVALID',
        'Formato de recibo de procedencia inválido.',
      );
    }

    const [, payloadB64, sigB64] = parts;
    const expectedSigB64 = this.signPayloadB64(payloadB64);

    const providedBuf = Buffer.from(sigB64, 'utf8');
    const expectedBuf = Buffer.from(expectedSigB64, 'utf8');
    if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
      throw new ProvenanceValidationError(
        'PROVENANCE_RECEIPT_INVALID',
        'Firma de recibo de procedencia inválida.',
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    } catch {
      throw new ProvenanceValidationError(
        'PROVENANCE_RECEIPT_INVALID',
        'Payload de recibo de procedencia corrupto.',
      );
    }

    if (typeof parsed !== 'object' || parsed === null) {
      throw new ProvenanceValidationError(
        'PROVENANCE_RECEIPT_INVALID',
        'Payload de recibo de procedencia inválido.',
      );
    }

    const p = parsed as Partial<ProvenancePayloadV1>;
    if (
      p.v !== 1 ||
      typeof p.jti !== 'string' ||
      typeof p.actorAccountId !== 'string' ||
      typeof p.establishmentId !== 'string' ||
      typeof p.attestationId !== 'string' ||
      typeof p.purposeCode !== 'string' ||
      typeof p.dataSource !== 'string' ||
      (p.operationalMode !== 'stub' && p.operationalMode !== 'live') ||
      typeof p.sessionBindHash !== 'string' ||
      typeof p.dniHash !== 'string' ||
      typeof p.nameHash !== 'string' ||
      typeof p.observedAt !== 'string' ||
      typeof p.expiresAt !== 'string'
    ) {
      throw new ProvenanceValidationError(
        'PROVENANCE_RECEIPT_INVALID',
        'Campos obligatorios faltantes o modo inválido en recibo de procedencia.',
      );
    }

    return p as ProvenancePayloadV1;
  }

  verifyForOperation(input: VerifyForOperationInput): ProvenancePayloadV1 {
    const payload = this.verifyReceiptStructureAndSignature(input.receipt);

    const now = input.now ?? new Date();
    const expiresAtMs = Date.parse(payload.expiresAt);
    if (!Number.isFinite(expiresAtMs) || now.getTime() >= expiresAtMs) {
      throw new ProvenanceValidationError(
        'PROVENANCE_RECEIPT_INVALID',
        'El recibo de procedencia ha expirado.',
      );
    }

    const expectedSessionBind = this.hashSessionBind(input.sessionId);
    const expectedDniHash = this.hashDni(input.syntheticDni);
    if (
      payload.actorAccountId !== input.actorAccountId ||
      payload.establishmentId !== input.establishmentId ||
      payload.sessionBindHash !== expectedSessionBind ||
      payload.dniHash !== expectedDniHash
    ) {
      throw new ProvenanceValidationError(
        'PROVENANCE_RECEIPT_INVALID',
        'El recibo de procedencia no corresponde al actor, sesión, establecimiento o DNI.',
      );
    }

    if (!isPurposeAllowedForOperation(payload.purposeCode, input.targetOperation)) {
      throw new ProvenanceValidationError(
        'PROVENANCE_PURPOSE_MISMATCH',
        'La finalidad del recibo de procedencia no está autorizada para esta operación.',
      );
    }

    const expectedNameHash = this.hashFullName(input.fullName);
    if (payload.nameHash !== expectedNameHash) {
      throw new ProvenanceValidationError(
        'PROVENANCE_NAME_MISMATCH',
        'El nombre enviado no coincide con la identidad observada; omita provenanceReceipt para registrar como MANUAL_HRA.',
      );
    }

    return payload;
  }
}
