import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';

const yaml = createRequire(import.meta.url)('js-yaml') as { load: (text: string) => unknown };

type JsonSchema = Record<string, unknown>;

interface OpenApiDoc {
  openapi: string;
  paths: Record<string, Record<string, Record<string, unknown>>>;
  components: {
    schemas: Record<string, JsonSchema>;
  };
}

const EXTENDED_DATA_SOURCES = [
  'MANUAL_HRA',
  'DEMO_SEED',
  'LEGACY_PRE_SPEC006',
  'DNI_ADAPTER_STUB',
  'DNI_ADAPTER_SANDBOX',
  'DNI_ADAPTER_API_PERU',
] as const;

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

function buildEffectiveAdminHospitalRecordSchema(): JsonSchema {
  const base = inlineLocalRefs(
    spec006Doc.components.schemas.AdminHospitalRecordResponse!,
    spec006Doc,
  ) as JsonSchema;
  const props = { ...(base.properties as Record<string, JsonSchema>) };
  props.dataSource = { type: 'string', enum: [...EXTENDED_DATA_SOURCES] };
  props.lastCorrectionSource = {
    type: ['string', 'null'],
    enum: [...EXTENDED_DATA_SOURCES, null],
  };
  return { ...base, properties: props };
}

function buildEffectiveCorrectionPageSchema(): JsonSchema {
  const base = inlineLocalRefs(
    spec006Doc.components.schemas.HospitalRecordCorrectionPageResponse!,
    spec006Doc,
  ) as JsonSchema;
  const props = { ...(base.properties as Record<string, JsonSchema>) };
  const itemsSchema = { ...(props.items as JsonSchema) };
  const itemDef = { ...(itemsSchema.items as JsonSchema) };
  const itemProps = { ...(itemDef.properties as Record<string, JsonSchema>) };
  itemProps.dataSource = { type: 'string', enum: [...EXTENDED_DATA_SOURCES] };
  itemDef.properties = itemProps;
  itemsSchema.items = itemDef;
  props.items = itemsSchema;
  return { ...base, properties: props };
}

export interface Spec011EffectiveContractValidators {
  validateAdminHospitalRecord: ValidateFunction;
  validateCorrectionPage: ValidateFunction;
  validateDniLookupMatched: ValidateFunction;
  validateErrorResponse: ValidateFunction;
}

let cached: Spec011EffectiveContractValidators | null = null;

export function getSpec011EffectiveContractValidators(): Spec011EffectiveContractValidators {
  if (cached) return cached;
  const ajv = buildAjv();
  cached = {
    validateAdminHospitalRecord: ajv.compile(buildEffectiveAdminHospitalRecordSchema()),
    validateCorrectionPage: ajv.compile(buildEffectiveCorrectionPageSchema()),
    validateDniLookupMatched: ajv.compile(
      inlineLocalRefs(
        spec011Doc.components.schemas.DniLookupMatchedResponse!,
        spec011Doc,
      ) as JsonSchema,
    ),
    validateErrorResponse: ajv.compile(
      inlineLocalRefs(spec011Doc.components.schemas.ApiErrorBody!, spec011Doc) as JsonSchema,
    ),
  };
  return cached;
}

export function assertEffectiveHttpHeaders(res: Response): void {
  const cacheControl = res.headers.get('cache-control') ?? '';
  if (!cacheControl.toLowerCase().includes('no-store')) {
    throw new Error(`Expected Cache-Control: no-store, got: "${cacheControl}"`);
  }
  const correlationId = res.headers.get('x-correlation-id') ?? '';
  if (correlationId.trim().length < 8) {
    throw new Error(`Expected non-empty X-Correlation-Id header, got: "${correlationId}"`);
  }
}
