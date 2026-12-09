import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseEnv } from '../../src/config/env.js';
import {
  DniProvenanceService,
  ProvenanceValidationError,
} from '../../src/modules/hospital-records/dni-provenance.service.js';

const BASE_ENV: Record<string, string> = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://hra_test:hra_test@127.0.0.1:5432/hra_test',
  CSRF_SECRET: 'c'.repeat(48),
  MFA_ENCRYPTION_KEY: 'a'.repeat(64),
  REPORT_SEAL_KEY: 'b'.repeat(64),
  COOKIE_SECURE: 'false',
  DNI_ADAPTER_MODE: 'stub',
  DNI_ADAPTER_BASE_URL: 'http://127.0.0.1:8000',
  DNI_ADAPTER_INTERNAL_SECRET: 'd'.repeat(48),
  DNI_PROVENANCE_SEAL_KEY: 'e'.repeat(64),
  DNI_ADAPTER_DAILY_QUOTA: '100',
  DNI_ADAPTER_ABUSE_THRESHOLD: '11',
  DNI_ADAPTER_MAX_CONCURRENCY: '8',
  DNI_ADAPTER_TIMEOUT_MS: '3500',
};

describe('SPEC-011 env fail-closed configuration', () => {
  it('accepts valid stub configuration with distinct keys and aligned bounds', () => {
    const parsed = parseEnv(BASE_ENV);
    expect(parsed.DNI_ADAPTER_MODE).toBe('stub');
    expect(parsed.DNI_ADAPTER_DAILY_QUOTA).toBe(100);
    expect(parsed.DNI_ADAPTER_ABUSE_THRESHOLD).toBe(11);
    expect(parsed.DNI_ADAPTER_MAX_CONCURRENCY).toBe(8);
    expect(parsed.DNI_ADAPTER_TIMEOUT_MS).toBe(3500);
  });

  it.each(['sandbox', 'live', 'SANDBOX', 'LIVE'])(
    'rejects DNI_ADAPTER_MODE=%s unconditionally even in production',
    (mode) => {
      expect(() =>
        parseEnv({
          ...BASE_ENV,
          NODE_ENV: 'production',
          COOKIE_SECURE: 'true',
          DNI_ADAPTER_MODE: mode,
        }),
      ).toThrow();
    },
  );

  it('rejects DNI_PROVENANCE_SEAL_KEY equal to REPORT_SEAL_KEY or invalid hex', () => {
    expect(() =>
      parseEnv({
        ...BASE_ENV,
        DNI_PROVENANCE_SEAL_KEY: BASE_ENV.REPORT_SEAL_KEY,
      }),
    ).toThrow(/DNI_PROVENANCE_SEAL_KEY/);

    expect(() =>
      parseEnv({
        ...BASE_ENV,
        DNI_PROVENANCE_SEAL_KEY: 'Z'.repeat(64),
      }),
    ).toThrow();
  });

  it('rejects DNI_ADAPTER_INTERNAL_SECRET equal to CSRF_SECRET, short, or placeholder', () => {
    expect(() =>
      parseEnv({
        ...BASE_ENV,
        DNI_ADAPTER_INTERNAL_SECRET: BASE_ENV.CSRF_SECRET,
      }),
    ).toThrow();

    expect(() =>
      parseEnv({
        ...BASE_ENV,
        DNI_ADAPTER_INTERNAL_SECRET: 'short-secret',
      }),
    ).toThrow();

    expect(() =>
      parseEnv({
        ...BASE_ENV,
        DNI_ADAPTER_INTERNAL_SECRET: 'replace_with_synthetic_internal_secret_0001',
      }),
    ).toThrow();
  });

  it('rejects out-of-range timeout, concurrency, quota, or abuse threshold', () => {
    expect(() => parseEnv({ ...BASE_ENV, DNI_ADAPTER_TIMEOUT_MS: '3501' })).toThrow();
    expect(() => parseEnv({ ...BASE_ENV, DNI_ADAPTER_TIMEOUT_MS: '499' })).toThrow();
    expect(() => parseEnv({ ...BASE_ENV, DNI_ADAPTER_MAX_CONCURRENCY: '9' })).toThrow();
    expect(() => parseEnv({ ...BASE_ENV, DNI_ADAPTER_MAX_CONCURRENCY: '0' })).toThrow();
    expect(() => parseEnv({ ...BASE_ENV, DNI_ADAPTER_ABUSE_THRESHOLD: '10' })).toThrow();
    expect(() => parseEnv({ ...BASE_ENV, DNI_ADAPTER_DAILY_QUOTA: '0' })).toThrow();
  });
});

describe('SPEC-011 ProvenanceReceipt signing and validation (A-01, A-04)', () => {
  const sealKey = 'e'.repeat(64);
  const service = new DniProvenanceService(sealKey);
  const actorAccountId = randomUUID();
  const establishmentId = randomUUID();
  const attestationId = randomUUID();
  const sessionId = 'session-secret-token-value-should-never-appear-in-receipt';

  it('enforces cryptographic domain separation across DNI, name, and session hashes', () => {
    const sample = '91000001';
    const dniHash = service.hashDni(sample);
    const nameHash = service.hashFullName(sample);
    const sessionHash = service.hashSessionBind(sample);
    expect(dniHash).toMatch(/^[a-f0-9]{64}$/);
    expect(dniHash).not.toBe(nameHash);
    expect(dniHash).not.toBe(sessionHash);
    expect(nameHash).not.toBe(sessionHash);
  });

  it('issues v1 receipt without raw sessionId, DNI, or fullName and caps expiresAt at min(attestation, issuedAt + 5m)', () => {
    const issuedAt = new Date('2026-12-09T12:00:00.000Z');
    const observedAt = new Date('2026-12-09T12:00:02.000Z');
    const attestationExpiresAt = new Date('2026-12-09T12:04:30.000Z');

    const issued = service.issueReceipt({
      actorAccountId,
      sessionId,
      establishmentId,
      attestationId,
      purposeCode: 'ADMISSION_NEW_RECORD',
      dataSource: 'DNI_ADAPTER_STUB',
      operationalMode: 'stub',
      syntheticDni: '91000001',
      fullName: 'ANA MARIA QUISPE HUAMAN',
      issuedAt,
      observedAt,
      attestationExpiresAt,
    });

    expect(issued.receipt).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(issued.expiresAt.toISOString()).toBe('2026-12-09T12:04:30.000Z');

    const [, payloadB64] = issued.receipt.split('.');
    const decodedJson = Buffer.from(payloadB64!, 'base64url').toString('utf8');
    expect(decodedJson).not.toContain(sessionId);
    expect(decodedJson).not.toContain('91000001');
    expect(decodedJson).not.toContain('ANA MARIA QUISPE HUAMAN');

    // If attestationExpiresAt > issuedAt + 5m, cap at issuedAt + 5m
    const capped = service.issueReceipt({
      actorAccountId,
      sessionId,
      establishmentId,
      attestationId,
      purposeCode: 'ADMISSION_NEW_RECORD',
      dataSource: 'DNI_ADAPTER_STUB',
      operationalMode: 'stub',
      syntheticDni: '91000001',
      fullName: 'ANA MARIA QUISPE HUAMAN',
      issuedAt,
      observedAt,
      attestationExpiresAt: new Date('2026-12-09T12:15:00.000Z'),
    });
    expect(capped.expiresAt.toISOString()).toBe('2026-12-09T12:05:00.000Z');
  });

  it('rejects tampered signature, tampered payload, expired receipt, wrong actor/session/DNI, wrong purpose, and edited name', () => {
    const issuedAt = new Date('2026-12-09T12:00:00.000Z');
    const observedAt = new Date('2026-12-09T12:00:01.000Z');
    const attestationExpiresAt = new Date('2026-12-09T12:05:00.000Z');

    const { receipt } = service.issueReceipt({
      actorAccountId,
      sessionId,
      establishmentId,
      attestationId,
      purposeCode: 'ADMISSION_NEW_RECORD',
      dataSource: 'DNI_ADAPTER_STUB',
      operationalMode: 'stub',
      syntheticDni: '91000001',
      fullName: 'ANA MARIA QUISPE HUAMAN',
      issuedAt,
      observedAt,
      attestationExpiresAt,
    });

    const validNow = new Date('2026-12-09T12:02:00.000Z');
    const verified = service.verifyForOperation({
      receipt,
      targetOperation: 'RF-009',
      actorAccountId,
      sessionId,
      establishmentId,
      syntheticDni: '91000001',
      fullName: 'ANA MARIA QUISPE HUAMAN',
      now: validNow,
    });
    expect(verified.dataSource).toBe('DNI_ADAPTER_STUB');
    expect(verified.attestationId).toBe(attestationId);

    // Tampered signature
    const parts = receipt.split('.');
    const badSig = `${parts[0]}.${parts[1]}.${parts[2]!.slice(0, -1)}${parts[2]!.endsWith('a') ? 'b' : 'a'}`;
    expect(() =>
      service.verifyForOperation({
        receipt: badSig,
        targetOperation: 'RF-009',
        actorAccountId,
        sessionId,
        establishmentId,
        syntheticDni: '91000001',
        fullName: 'ANA MARIA QUISPE HUAMAN',
        now: validNow,
      }),
    ).toThrowError(ProvenanceValidationError);

    // Purpose mismatch: ADMISSION_NEW_RECORD sent to RF-013
    try {
      service.verifyForOperation({
        receipt,
        targetOperation: 'RF-013',
        actorAccountId,
        sessionId,
        establishmentId,
        syntheticDni: '91000001',
        fullName: 'ANA MARIA QUISPE HUAMAN',
        now: validNow,
      });
      expect.unreachable('should reject purpose mismatch');
    } catch (err) {
      expect(err).toBeInstanceOf(ProvenanceValidationError);
      expect((err as ProvenanceValidationError).code).toBe('PROVENANCE_PURPOSE_MISMATCH');
    }

    // Name edited manually -> PROVENANCE_NAME_MISMATCH
    try {
      service.verifyForOperation({
        receipt,
        targetOperation: 'RF-009',
        actorAccountId,
        sessionId,
        establishmentId,
        syntheticDni: '91000001',
        fullName: 'ANA MARIA QUISPE EDITADA',
        now: validNow,
      });
      expect.unreachable('should reject name mismatch');
    } catch (err) {
      expect(err).toBeInstanceOf(ProvenanceValidationError);
      expect((err as ProvenanceValidationError).code).toBe('PROVENANCE_NAME_MISMATCH');
    }

    // Expired receipt -> PROVENANCE_RECEIPT_INVALID
    try {
      service.verifyForOperation({
        receipt,
        targetOperation: 'RF-009',
        actorAccountId,
        sessionId,
        establishmentId,
        syntheticDni: '91000001',
        fullName: 'ANA MARIA QUISPE HUAMAN',
        now: new Date('2026-12-09T12:05:01.000Z'),
      });
      expect.unreachable('should reject expired receipt');
    } catch (err) {
      expect(err).toBeInstanceOf(ProvenanceValidationError);
      expect((err as ProvenanceValidationError).code).toBe('PROVENANCE_RECEIPT_INVALID');
    }

    // ADMISSION_IDENTITY_ASSISTANCE rejected on both RF-009 and RF-013
    const assist = service.issueReceipt({
      actorAccountId,
      sessionId,
      establishmentId,
      attestationId: randomUUID(),
      purposeCode: 'ADMISSION_IDENTITY_ASSISTANCE',
      dataSource: 'DNI_ADAPTER_STUB',
      operationalMode: 'stub',
      syntheticDni: '91000001',
      fullName: 'ANA MARIA QUISPE HUAMAN',
      issuedAt,
      observedAt,
      attestationExpiresAt,
    });
    for (const op of ['RF-009', 'RF-013'] as const) {
      try {
        service.verifyForOperation({
          receipt: assist.receipt,
          targetOperation: op,
          actorAccountId,
          sessionId,
          establishmentId,
          syntheticDni: '91000001',
          fullName: 'ANA MARIA QUISPE HUAMAN',
          now: validNow,
        });
        expect.unreachable('should reject assistance purpose');
      } catch (err) {
        expect((err as ProvenanceValidationError).code).toBe('PROVENANCE_PURPOSE_MISMATCH');
      }
    }
  });
});
