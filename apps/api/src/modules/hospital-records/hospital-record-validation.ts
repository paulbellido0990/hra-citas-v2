import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type {
  DemoEligibilityDecision,
  HospitalRecordCorrectionReason,
  SisCoverageDisplayStatus,
} from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';

export const SYNTHETIC_DNI_REGEX = /^9[0-9]{7}$/;
export const PERUVIAN_DNI_REGEX = /^[0-9]{8}$/;
export const SYNTHETIC_HISTORY_CODE_REGEX = /^HRA-SYN-[0-9]{4,}$/;
export const LIVE_HISTORY_CODE_REGEX = /^HRA-(?:[A-Z0-9]{2,6}-)?[0-9]{4,}$/;

const CLINICAL_CONTENT_REGEX =
  /\b(diagn[oó]stic\w*|cie-?10|tratamiento|receta|prescripci[oó]n|historia\s+cl[ií]nica|medicaci[oó]n|patolog[ií]a)\b/i;

const SisCoverageStatusSchema = z.enum([
  'SIS_SIMULATED_ELIGIBLE',
  'SIS_UNVERIFIED',
  'SIS_SIMULATED_INELIGIBLE',
]);

const CorrectionReasonSchema = z.enum([
  'NAME_TYPO_CORRECTION',
  'SIS_COVERAGE_VERIFICATION_UPDATE',
  'ADMINISTRATIVE_DATA_CORRECTION',
]);

function normalizeFullName(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}

function assertValidFullName(name: string): string {
  const normalized = normalizeFullName(name);
  if (normalized.length < 3 || normalized.length > 160) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      'El nombre completo sintético debe tener entre 3 y 160 caracteres.',
    );
  }
  if (CLINICAL_CONTENT_REGEX.test(normalized)) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      'No se permite contenido clínico en los datos administrativos sintéticos del HRA.',
    );
  }
  return normalized;
}

const CreateSchema = z
  .object({
    syntheticDni: z.string(),
    hraHistoryCode: z.string(),
    fullName: z.string(),
    sisCoverageStatus: SisCoverageStatusSchema.optional(),
    provenanceReceipt: z.string().min(20).max(4096).optional(),
  })
  .strict();

export interface ValidatedCreateHospitalRecordInput {
  syntheticDni: string;
  hraHistoryCode: string;
  fullName: string;
  sisCoverageStatus: SisCoverageDisplayStatus;
  provenanceReceipt?: string;
}

export function validateCreateHospitalRecordInput(
  raw: unknown,
  options?: { allowRealDni?: boolean },
): ValidatedCreateHospitalRecordInput {
  const allowRealDni = options?.allowRealDni === true;
  const parsed = CreateSchema.safeParse(raw);
  if (!parsed.success) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      allowRealDni
        ? 'Los datos del registro de paciente son inválidos o contienen campos no permitidos.'
        : 'Los datos de alta manual sintética son inválidos o contienen campos no permitidos.',
    );
  }
  const syntheticDni = parsed.data.syntheticDni.trim();
  const hraHistoryCode = parsed.data.hraHistoryCode.trim().toUpperCase();
  const dniRe = allowRealDni ? PERUVIAN_DNI_REGEX : SYNTHETIC_DNI_REGEX;
  if (!dniRe.test(syntheticDni)) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      allowRealDni
        ? 'El DNI debe tener exactamente 8 dígitos numéricos.'
        : 'El DNI sintético debe iniciar con 9 y tener exactamente 8 dígitos.',
    );
  }
  const historyRe = allowRealDni ? LIVE_HISTORY_CODE_REGEX : SYNTHETIC_HISTORY_CODE_REGEX;
  if (!historyRe.test(hraHistoryCode) || hraHistoryCode.length > 32) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      allowRealDni
        ? 'El código de historia HRA debe seguir el patrón HRA-NNNN o HRA-2026-NNNN.'
        : 'El código de historia HRA sintético debe seguir el patrón HRA-SYN-NNNN.',
    );
  }
  const fullName = assertValidFullName(parsed.data.fullName);
  return {
    syntheticDni,
    hraHistoryCode,
    fullName,
    sisCoverageStatus: parsed.data.sisCoverageStatus ?? 'SIS_UNVERIFIED',
    ...(parsed.data.provenanceReceipt !== undefined
      ? { provenanceReceipt: parsed.data.provenanceReceipt }
      : {}),
  };
}

const LookupSchema = z
  .object({
    kind: z.enum(['SYNTHETIC_DNI', 'HRA_HISTORY_CODE']),
    value: z.string(),
  })
  .strict();

export interface ValidatedLookupHospitalRecordInput {
  kind: 'SYNTHETIC_DNI' | 'HRA_HISTORY_CODE';
  value: string;
}

export function validateLookupHospitalRecordInput(
  raw: unknown,
  options?: { allowRealDni?: boolean },
): ValidatedLookupHospitalRecordInput {
  const allowRealDni = options?.allowRealDni === true;
  const parsed = LookupSchema.safeParse(raw);
  if (!parsed.success) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      allowRealDni
        ? 'Debe indicar un criterio exacto válido (DNI o código HRA).'
        : 'Debe indicar un criterio exacto válido (DNI sintético o código HRA).',
    );
  }
  if (parsed.data.kind === 'SYNTHETIC_DNI') {
    const value = parsed.data.value.trim();
    const dniRe = allowRealDni ? PERUVIAN_DNI_REGEX : SYNTHETIC_DNI_REGEX;
    if (!dniRe.test(value)) {
      throw new HttpError(
        400,
        'VALIDATION_ERROR',
        allowRealDni
          ? 'El DNI para consulta puntual debe ser exacto (8 dígitos numéricos).'
          : 'El DNI sintético para consulta puntual debe ser exacto (8 dígitos iniciando con 9).',
      );
    }
    return { kind: 'SYNTHETIC_DNI', value };
  }
  const value = parsed.data.value.trim().toUpperCase();
  const historyRe = allowRealDni ? LIVE_HISTORY_CODE_REGEX : SYNTHETIC_HISTORY_CODE_REGEX;
  if (!historyRe.test(value) || value.length > 32) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      allowRealDni
        ? 'El código de historia HRA debe seguir el patrón HRA-NNNN o HRA-2026-NNNN.'
        : 'El código de historia HRA para consulta puntual debe seguir el patrón HRA-SYN-NNNN.',
    );
  }
  return { kind: 'HRA_HISTORY_CODE', value };
}

const CorrectSchema = z
  .object({
    expectedVersion: z.number().int().min(1),
    reasonCode: CorrectionReasonSchema,
    fullName: z.string().optional(),
    sisCoverageStatus: SisCoverageStatusSchema.optional(),
    provenanceReceipt: z.string().min(20).max(4096).optional(),
  })
  .strict();

export interface ValidatedCorrectHospitalRecordInput {
  expectedVersion: number;
  reasonCode: HospitalRecordCorrectionReason;
  fullName?: string;
  sisCoverageStatus?: SisCoverageDisplayStatus;
  provenanceReceipt?: string;
}

export function validateCorrectHospitalRecordInput(
  raw: unknown,
): ValidatedCorrectHospitalRecordInput {
  const parsed = CorrectSchema.safeParse(raw);
  if (!parsed.success) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      'La solicitud de corrección controlada contiene campos inválidos o inmutables.',
    );
  }
  if (parsed.data.fullName === undefined && parsed.data.sisCoverageStatus === undefined) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      'Debe indicar al menos un campo corregible (nombre completo sintético o cobertura SIS simulada).',
    );
  }
  return {
    expectedVersion: parsed.data.expectedVersion,
    reasonCode: parsed.data.reasonCode,
    fullName:
      parsed.data.fullName !== undefined ? assertValidFullName(parsed.data.fullName) : undefined,
    sisCoverageStatus: parsed.data.sisCoverageStatus,
    ...(parsed.data.provenanceReceipt !== undefined
      ? { provenanceReceipt: parsed.data.provenanceReceipt }
      : {}),
  };
}

export function maskSyntheticDni(dni: string): string {
  const digits = dni.trim();
  return '****' + digits.slice(-4).padStart(4, '0');
}

export interface SisCoverageProjection {
  status: SisCoverageDisplayStatus;
  label: string;
  simulationDisclaimer: string;
  effectiveFrom: string | null;
}

const SIS_SIMULATION_DISCLAIMER =
  'Estado administrativo sintético de prueba del HRA; no constituye acreditación oficial del SIS ni habilita beneficios reales.';

export function buildSisCoverageProjection(
  active: { decision: DemoEligibilityDecision; validFrom: Date } | null,
): SisCoverageProjection {
  if (!active) {
    return {
      status: 'SIS_UNVERIFIED',
      label: 'Estado SIS no verificado',
      simulationDisclaimer: SIS_SIMULATION_DISCLAIMER,
      effectiveFrom: null,
    };
  }
  if (active.decision === 'ELIGIBLE') {
    return {
      status: 'SIS_SIMULATED_ELIGIBLE',
      label: 'SIS simulado elegible',
      simulationDisclaimer: SIS_SIMULATION_DISCLAIMER,
      effectiveFrom: active.validFrom.toISOString(),
    };
  }
  return {
    status: 'SIS_SIMULATED_INELIGIBLE',
    label: 'No elegible en entorno sintético',
    simulationDisclaimer: SIS_SIMULATION_DISCLAIMER,
    effectiveFrom: active.validFrom.toISOString(),
  };
}

function signCursorPayload(payload: string, binding: readonly string[], secret: string): string {
  return createHmac('sha256', secret)
    .update(['hospital-record-corrections', ...binding, payload].join(':'), 'utf8')
    .digest('base64url');
}

export function makeCorrectionsCursor(
  sequence: number,
  binding: readonly [string, string, string],
  secret: string,
): string {
  const payload = String(sequence);
  const sig = signCursorPayload(payload, binding, secret);
  return `${payload}.${sig}`;
}

export function parseCorrectionsCursor(
  cursor: string,
  binding: readonly [string, string, string],
  secret: string,
): number {
  const parts = cursor.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1] || !/^[1-9]\d*$/.test(parts[0])) {
    throw new HttpError(400, 'INVALID_CURSOR', 'El cursor de paginación no es válido.');
  }
  const expected = signCursorPayload(parts[0], binding, secret);
  const actualBuf = Buffer.from(parts[1], 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    throw new HttpError(400, 'INVALID_CURSOR', 'El cursor de paginación no es válido.');
  }
  return Number(parts[0]);
}
