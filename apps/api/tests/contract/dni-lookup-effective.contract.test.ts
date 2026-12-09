import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';

const yaml = createRequire(import.meta.url)('js-yaml') as { load: (text: string) => unknown };

type JsonSchema = Record<string, unknown>;

interface OpenApiDoc {
  openapi: string;
  paths: Record<string, Record<string, Record<string, unknown>>>;
  components: {
    schemas: Record<string, JsonSchema>;
  };
}

const spec006Doc = yaml.load(
  readFileSync(
    new URL(
      '../../../../specs/006-patient-portal/contracts/patient-portal-openapi.yaml',
      import.meta.url,
    ),
    'utf8',
  ),
) as OpenApiDoc;

const spec011Doc = yaml.load(
  readFileSync(
    new URL('../../../../specs/011-dni-adapter/contracts/dni-lookup-openapi.yaml', import.meta.url),
    'utf8',
  ),
) as OpenApiDoc;

function buildAjv(): Ajv2020 {
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  ajv.addFormat('uuid', /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  ajv.addFormat(
    'date-time',
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/,
  );
  return ajv;
}

/**
 * Composes an effective OpenAPI 3.1 schema for RF-009 / RF-013 by preserving ALL original
 * SPEC-006 required fields, constraints, and additionalProperties:false while adding ONLY
 * the optional SPEC-011 provenanceReceipt property (without modifying SPEC-006).
 */
function composeEffectiveRequestSchema(
  baseSchemaName: string,
  extensionSchema: JsonSchema,
): JsonSchema {
  const base = spec006Doc.components.schemas[baseSchemaName];
  if (!base) {
    throw new Error(`Missing SPEC-006 base schema: ${baseSchemaName}`);
  }
  const baseProps = (base.properties as Record<string, JsonSchema> | undefined) ?? {};
  const extProps = (extensionSchema.properties as Record<string, JsonSchema> | undefined) ?? {};

  return {
    ...base,
    additionalProperties: false,
    properties: {
      ...baseProps,
      ...extProps,
    },
    $defs: {
      ...spec006Doc.components.schemas,
    },
  };
}

function resolveRef(doc: OpenApiDoc, ref: string): JsonSchema {
  const parts = ref.replace(/^#\//, '').split('/');
  let cur: unknown = doc;
  for (const part of parts) {
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur as JsonSchema;
}

function inlineLocalRefs(schema: unknown, doc: OpenApiDoc): unknown {
  if (Array.isArray(schema)) {
    return schema.map((item) => inlineLocalRefs(item, doc));
  }
  if (typeof schema !== 'object' || schema === null) {
    return schema;
  }
  const obj = schema as Record<string, unknown>;
  if (typeof obj.$ref === 'string' && obj.$ref.startsWith('#/')) {
    return inlineLocalRefs(resolveRef(doc, obj.$ref), doc);
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = inlineLocalRefs(v, doc);
  }
  return out;
}

describe('VAL-011-04: Effective OpenAPI 3.1 Ajv 2020 validation (SPEC-011 + SPEC-006 intact)', () => {
  it('validates effective RF-009 (POST /admin/hospital-records) request schema positively and negatively without altering SPEC-006', () => {
    const ajv = buildAjv();
    const ext = spec011Doc.components.schemas.HospitalRecordProvenanceExtension!;
    const effectiveCreate = inlineLocalRefs(
      composeEffectiveRequestSchema('CreateHospitalRecordRequest', ext),
      spec006Doc,
    ) as JsonSchema;
    const validate = ajv.compile(effectiveCreate);

    // Positive 1: Legacy SPEC-006 request without provenanceReceipt
    expect(
      validate({
        syntheticDni: '91000001',
        hraHistoryCode: 'HRA-SYN-9101',
        fullName: 'ANA MARIA QUISPE HUAMAN',
        sisCoverageStatus: 'SIS_UNVERIFIED',
      }),
    ).toBe(true);

    // Positive 2: SPEC-011 request with optional provenanceReceipt
    expect(
      validate({
        syntheticDni: '91000001',
        hraHistoryCode: 'HRA-SYN-9101',
        fullName: 'ANA MARIA QUISPE HUAMAN',
        provenanceReceipt: 'v1.cGF5bG9hZA.c2lnbmF0dXJl',
      }),
    ).toBe(true);

    // Negative 1: Missing original SPEC-006 required field (hraHistoryCode)
    expect(
      validate({
        syntheticDni: '91000001',
        fullName: 'ANA MARIA QUISPE HUAMAN',
        provenanceReceipt: 'v1.cGF5bG9hZA.c2lnbmF0dXJl',
      }),
    ).toBe(false);

    // Negative 2: Forged/arbitrary client field (dataSource / observedAt) rejected by additionalProperties: false
    expect(
      validate({
        syntheticDni: '91000001',
        hraHistoryCode: 'HRA-SYN-9101',
        fullName: 'ANA MARIA QUISPE HUAMAN',
        dataSource: 'DNI_ADAPTER_STUB',
      }),
    ).toBe(false);

    // Negative 3: Non-synthetic DNI violates original SPEC-006 pattern
    expect(
      validate({
        syntheticDni: '12345678',
        hraHistoryCode: 'HRA-SYN-9101',
        fullName: 'ANA MARIA QUISPE HUAMAN',
      }),
    ).toBe(false);
  });

  it('validates effective RF-013 (PATCH /admin/hospital-records/{recordId}) request schema positively and negatively', () => {
    const ajv = buildAjv();
    const ext = spec011Doc.components.schemas.HospitalRecordProvenanceExtension!;
    const effectivePatch = inlineLocalRefs(
      composeEffectiveRequestSchema('CorrectHospitalRecordRequest', ext),
      spec006Doc,
    ) as JsonSchema;
    const validate = ajv.compile(effectivePatch);

    // Positive 1: Legacy SPEC-006 correction without provenanceReceipt
    expect(
      validate({
        expectedVersion: 1,
        reasonCode: 'NAME_TYPO_CORRECTION',
        fullName: 'CARLOS ALBERTO MENDOZA RUIZ',
      }),
    ).toBe(true);

    // Positive 2: SPEC-011 correction with optional provenanceReceipt
    expect(
      validate({
        expectedVersion: 2,
        reasonCode: 'NAME_TYPO_CORRECTION',
        fullName: 'CARLOS ALBERTO MENDOZA RUIZ',
        provenanceReceipt: 'v1.cGF5bG9hZA.c2lnbmF0dXJl',
      }),
    ).toBe(true);

    // Negative 1: Missing required expectedVersion
    expect(
      validate({
        reasonCode: 'NAME_TYPO_CORRECTION',
        fullName: 'CARLOS ALBERTO MENDOZA RUIZ',
        provenanceReceipt: 'v1.cGF5bG9hZA.c2lnbmF0dXJl',
      }),
    ).toBe(false);

    // Negative 2: Immutable or arbitrary field (syntheticDni / lastCorrectionSource) rejected
    expect(
      validate({
        expectedVersion: 1,
        reasonCode: 'NAME_TYPO_CORRECTION',
        fullName: 'CARLOS ALBERTO MENDOZA RUIZ',
        syntheticDni: '91000099',
      }),
    ).toBe(false);
    expect(
      validate({
        expectedVersion: 1,
        reasonCode: 'NAME_TYPO_CORRECTION',
        fullName: 'CARLOS ALBERTO MENDOZA RUIZ',
        lastCorrectionSource: 'DNI_ADAPTER_STUB',
      }),
    ).toBe(false);
  });

  it('validates SPEC-011 DniLookupRequest, DniLookupResponse (MATCHED/NOT_FOUND), ModeSourcePair, and ApiErrorBody against Ajv 2020', () => {
    const ajv = buildAjv();
    const validateReq = ajv.compile(
      inlineLocalRefs(spec011Doc.components.schemas.DniLookupRequest!, spec011Doc) as JsonSchema,
    );
    const validateRes = ajv.compile(
      inlineLocalRefs(spec011Doc.components.schemas.DniLookupResponse!, spec011Doc) as JsonSchema,
    );
    const validateErr = ajv.compile(
      inlineLocalRefs(spec011Doc.components.schemas.ApiErrorBody!, spec011Doc) as JsonSchema,
    );

    expect(
      validateReq({
        syntheticDni: '91000001',
        purposeCode: 'ADMISSION_NEW_RECORD',
        consentAttestation: {
          attested: true,
          attestationId: randomUUID(),
          basisType: 'SYNTHETIC_EXPLICIT_CONSENT',
          targetScope: 'SINGLE_DNI_LOOKUP',
        },
      }),
    ).toBe(true);

    // Negative: attested: false or batch array rejected
    expect(
      validateReq({
        syntheticDni: '91000001',
        purposeCode: 'ADMISSION_NEW_RECORD',
        consentAttestation: {
          attested: false,
          attestationId: randomUUID(),
          basisType: 'SYNTHETIC_EXPLICIT_CONSENT',
          targetScope: 'SINGLE_DNI_LOOKUP',
        },
      }),
    ).toBe(false);

    // Positive MATCHED response
    expect(
      validateRes({
        status: 'MATCHED',
        operationalMode: 'stub',
        dataSource: 'DNI_ADAPTER_STUB',
        observedAt: '2026-12-09T12:00:00.000Z',
        expiresAt: '2026-12-09T12:05:00.000Z',
        freshnessWindowSeconds: 300,
        manualFallbackAllowed: true,
        institutionalNotice: 'Modo stub sintético. No equivale a RENIEC ni SIS.',
        normalizedIdentity: { fullName: 'ANA MARIA QUISPE HUAMAN' },
        provenanceReceipt: 'v1.cGF5bG9hZA.c2lnbmF0dXJl',
      }),
    ).toBe(true);

    // Negative: mismatched ModeSourcePair (stub + DNI_ADAPTER_API_PERU) rejected
    expect(
      validateRes({
        status: 'MATCHED',
        operationalMode: 'stub',
        dataSource: 'DNI_ADAPTER_API_PERU',
        observedAt: '2026-12-09T12:00:00.000Z',
        expiresAt: '2026-12-09T12:05:00.000Z',
        freshnessWindowSeconds: 300,
        manualFallbackAllowed: true,
        institutionalNotice: 'Modo stub.',
        normalizedIdentity: { fullName: 'ANA MARIA QUISPE HUAMAN' },
        provenanceReceipt: 'v1.cGF5bG9hZA.c2lnbmF0dXJl',
      }),
    ).toBe(false);

    // Positive NOT_FOUND response
    expect(
      validateRes({
        status: 'NOT_FOUND',
        operationalMode: 'stub',
        dataSource: 'DNI_ADAPTER_STUB',
        observedAt: '2026-12-09T12:00:00.000Z',
        manualFallbackAllowed: true,
        institutionalNotice: 'Modo stub.',
      }),
    ).toBe(true);

    // Positive and negative ApiErrorBody
    expect(
      validateErr({
        code: 'PROVENANCE_NAME_MISMATCH',
        message: 'Nombre no coincide.',
        correlationId: randomUUID(),
      }),
    ).toBe(true);
    expect(
      validateErr({
        code: 'UNKNOWN_UNAPPROVED_CODE',
        message: 'Error.',
        correlationId: randomUUID(),
      }),
    ).toBe(false);
  });
});
