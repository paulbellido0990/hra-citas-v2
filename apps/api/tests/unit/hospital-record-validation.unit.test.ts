import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buildSisCoverageProjection,
  maskSyntheticDni,
  makeCorrectionsCursor,
  parseCorrectionsCursor,
  validateCorrectHospitalRecordInput,
  validateCreateHospitalRecordInput,
  validateLookupHospitalRecordInput,
} from '../../src/modules/hospital-records/hospital-record-validation.js';

describe('HospitalRecord synthetic validation, masking, SIS display and HMAC cursors (T012)', () => {
  it('normalizes and validates synthetic DNI, HRA history code and fullName rejecting clinical text', () => {
    const valid = validateCreateHospitalRecordInput({
      syntheticDni: ' 90001234 ',
      hraHistoryCode: ' hra-syn-1234 ',
      fullName: '  Paciente   Sintético   Prueba  ',
    });
    expect(valid).toEqual({
      syntheticDni: '90001234',
      hraHistoryCode: 'HRA-SYN-1234',
      fullName: 'Paciente Sintético Prueba',
      sisCoverageStatus: 'SIS_UNVERIFIED',
    });

    expect(() =>
      validateCreateHospitalRecordInput({
        syntheticDni: '12345678',
        hraHistoryCode: 'HRA-SYN-1234',
        fullName: 'Paciente Prueba',
      }),
    ).toThrow();

    expect(() =>
      validateCreateHospitalRecordInput({
        syntheticDni: '90001234',
        hraHistoryCode: 'REAL-HIST-001',
        fullName: 'Paciente Prueba',
      }),
    ).toThrow();

    expect(() =>
      validateCreateHospitalRecordInput({
        syntheticDni: '90001234',
        hraHistoryCode: 'HRA-SYN-1234',
        fullName: 'Diagnostico CIE-10 diabetes tratamiento insulina',
      }),
    ).toThrow();
  });

  it('masks synthetic DNI to ****NNNN and validates lookup and correction payloads strictly', () => {
    expect(maskSyntheticDni('90001234')).toBe('****1234');
    expect(
      validateLookupHospitalRecordInput({ kind: 'SYNTHETIC_DNI', value: ' 90001234 ' }),
    ).toEqual({ kind: 'SYNTHETIC_DNI', value: '90001234' });
    expect(
      validateLookupHospitalRecordInput({ kind: 'HRA_HISTORY_CODE', value: ' hra-syn-0001 ' }),
    ).toEqual({ kind: 'HRA_HISTORY_CODE', value: 'HRA-SYN-0001' });
    expect(() =>
      validateLookupHospitalRecordInput({ kind: 'SYNTHETIC_DNI', value: '9000*' }),
    ).toThrow();

    expect(
      validateCorrectHospitalRecordInput({
        expectedVersion: 1,
        reasonCode: 'NAME_TYPO_CORRECTION',
        fullName: 'Nuevo Nombre Sintetico',
      }),
    ).toEqual({
      expectedVersion: 1,
      reasonCode: 'NAME_TYPO_CORRECTION',
      fullName: 'Nuevo Nombre Sintetico',
      sisCoverageStatus: undefined,
    });

    // Rejects missing editable fields and rejects immutable identifier mutations
    expect(() =>
      validateCorrectHospitalRecordInput({
        expectedVersion: 1,
        reasonCode: 'NAME_TYPO_CORRECTION',
      }),
    ).toThrow();
    expect(() =>
      validateCorrectHospitalRecordInput({
        expectedVersion: 1,
        reasonCode: 'NAME_TYPO_CORRECTION',
        fullName: 'Nuevo Nombre',
        syntheticDni: '90009999',
      }),
    ).toThrow();
  });

  it('derives SIS coverage projections strictly from DemoEligibility decisions', () => {
    const effective = new Date('2026-12-01T12:00:00Z');
    const eligible = buildSisCoverageProjection({ decision: 'ELIGIBLE', validFrom: effective });
    expect(eligible.status).toBe('SIS_SIMULATED_ELIGIBLE');
    expect(eligible.effectiveFrom).toBe('2026-12-01T12:00:00.000Z');
    expect(eligible.simulationDisclaimer.toLowerCase()).toContain('prueba');

    const ineligible = buildSisCoverageProjection({ decision: 'INELIGIBLE', validFrom: effective });
    expect(ineligible.status).toBe('SIS_SIMULATED_INELIGIBLE');

    const unverified = buildSisCoverageProjection(null);
    expect(unverified.status).toBe('SIS_UNVERIFIED');
    expect(unverified.effectiveFrom).toBeNull();
  });

  it('binds correction pagination cursors via HMAC to actor, record and establishment', () => {
    const secret = 'test-hmac-secret-32-chars-minimum-1234';
    const actorId = randomUUID();
    const recordId = randomUUID();
    const estId = randomUUID();
    const cursor = makeCorrectionsCursor(4, [actorId, recordId, estId], secret);

    expect(parseCorrectionsCursor(cursor, [actorId, recordId, estId], secret)).toBe(4);
    expect(() => parseCorrectionsCursor(cursor, [randomUUID(), recordId, estId], secret)).toThrow();
    expect(() => parseCorrectionsCursor(cursor, [actorId, randomUUID(), estId], secret)).toThrow();
    expect(() =>
      parseCorrectionsCursor(cursor + 'x', [actorId, recordId, estId], secret),
    ).toThrow();
  });
});
