import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { expect } from 'vitest';
import { z } from 'zod';
import type { Response } from 'supertest';

type Schema = Record<string, unknown>;
type Ref = { $ref: string };
type Header = { schema: Schema; required?: boolean };
type Parameter = Header & { name: string; in: string };
type Content = { 'application/json': { schema: Schema } };
type Reply = { headers?: Record<string, Header | Ref>; content?: Content };
type Operation = {
  operationId: string;
  parameters: (Parameter | Ref)[];
  requestBody?: { required?: boolean; content: Content };
  responses: Record<string, Reply | Ref>;
  'x-required-role': string;
  'x-permissions': string[];
  'x-mfa-required': boolean;
};
type Contract = {
  openapi: string;
  security: Record<string, string[]>[];
  paths: Record<string, Record<string, Operation>>;
  components: {
    securitySchemes: Record<string, unknown>;
    headers: Record<string, Header>;
    parameters: Record<string, Parameter>;
    schemas: Record<string, Schema>;
    responses: Record<string, Reply>;
  };
};

const yaml = createRequire(import.meta.url)('js-yaml') as { load: (text: string) => unknown };
const portalContractText = readFileSync(
  new URL(
    '../../../../specs/006-patient-portal/contracts/patient-portal-openapi.yaml',
    import.meta.url,
  ),
  'utf8',
);
const portalContract = yaml.load(portalContractText) as Contract;

const authContractText = readFileSync(
  new URL('../../../../specs/001-auth-roles/contracts/auth-openapi.yaml', import.meta.url),
  'utf8',
);
const authContract = yaml.load(authContractText) as {
  components: { schemas: { AuditAction?: { enum?: string[] } } };
};

const prefix = 'https://hra.invalid/patient-portal/schemas/';
const ajv = new Ajv2020({
  strict: true,
  strictRequired: false,
  strictTypes: false,
  allErrors: true,
});
ajv.addFormat('uuid', (value: string) => z.uuid().safeParse(value).success);
ajv.addFormat('date', (value: string) => z.iso.date().safeParse(value).success);
ajv.addFormat(
  'date-time',
  (value: string) => z.iso.datetime({ offset: true }).safeParse(value).success,
);
ajv.addFormat('email', (value: string) => z.email().safeParse(value).success);

function rewrite(schema: Schema): Schema {
  return JSON.parse(JSON.stringify(schema).replaceAll('#/components/schemas/', prefix)) as Schema;
}
function compile(schema: Schema) {
  return ajv.compile(rewrite(schema));
}
for (const [name, schema] of Object.entries(portalContract.components.schemas)) {
  ajv.addSchema(rewrite(schema), prefix + name);
}

function resolve<T>(value: T | Ref): T {
  if (!value || typeof value !== 'object' || !('$ref' in value)) return value as T;
  if (!value.$ref.startsWith('#/')) throw new Error('Expected a local OpenAPI reference.');
  const resolved = value.$ref
    .slice(2)
    .split('/')
    .reduce<unknown>(
      (entry, key) => (entry as Record<string, unknown> | undefined)?.[key],
      portalContract,
    );
  if (!resolved) throw new Error('Unresolved OpenAPI reference ' + value.$ref);
  return resolved as T;
}

export function assertPortalSchema(schemaName: string, data: unknown) {
  const validate = ajv.getSchema(prefix + schemaName);
  if (!validate) throw new Error('Unknown portal OpenAPI schema: ' + schemaName);
  expect(validate(data), ajv.errorsText(validate.errors)).toBe(true);
}

const operations = Object.values(portalContract.paths).flatMap((path) => Object.values(path));

export function expectPatientPortalResponse(
  operationId: string,
  reply: Response,
  status: number,
  correlationId: string,
) {
  expect(reply.status, operationId).toBe(status);
  const definition = operations.find((op) => op.operationId === operationId)?.responses[status];
  if (!definition) throw new Error(`Undocumented status ${status} for ${operationId}`);
  const { headers, content } = resolve<Reply>(definition);
  expect(reply.headers['x-correlation-id']).toBe(correlationId);
  for (const [name, entry] of Object.entries(headers ?? {})) {
    const { required, schema } = resolve<Header>(entry);
    const value = reply.headers[name.toLowerCase()] as unknown;
    if (value === undefined && !required) continue;
    const numeric = typeof value === 'string' && /^\d+$/.test(value) && schema.type === 'integer';
    const validate = compile(schema);
    expect(validate(numeric ? Number(value) : value), ajv.errorsText(validate.errors)).toBe(true);
  }
  if (content) {
    expect(reply.headers['content-type']).toMatch(/^application\/json\b/);
    const validate = compile(content['application/json'].schema);
    expect(validate(reply.body), ajv.errorsText(validate.errors)).toBe(true);
    if (status >= 400) expect(reply.body.correlationId).toBe(correlationId);
  }
}

export function verifyPatientPortalContract() {
  expect(portalContract.openapi).toBe('3.1.1');
  expect(portalContract.security).toEqual([{ SessionCookie: [] }]);
  expect(operations).toHaveLength(8);
  expect(new Set(operations.map(({ operationId }) => operationId)).size).toBe(8);
  expect(Object.keys(portalContract.components.schemas)).toHaveLength(19);

  const componentCount =
    Object.keys(portalContract.components.securitySchemes).length +
    Object.keys(portalContract.components.headers).length +
    Object.keys(portalContract.components.parameters).length +
    Object.keys(portalContract.components.schemas).length +
    Object.keys(portalContract.components.responses).length;
  // SPEC009 adds exactly one error response; retain all 37 base components.
  expect(portalContract.components.responses.AdmissionUnavailable).toBeDefined();
  expect(componentCount).toBe(37 + 1);
  const admission = portalContract.components.responses.AdmissionUnavailable!;
  expect(admission.headers?.['Cache-Control']).toBeDefined();
  expect(admission.headers?.['X-Correlation-Id']).toBeDefined();
  expect(admission.headers?.['Retry-After']).toBeDefined();
  for (const operation of operations) {
    expect(operation.responses['503']).toEqual({
      $ref: '#/components/responses/AdmissionUnavailable',
    });
  }

  const refs = new Set(portalContractText.match(/#\/components\/[A-Za-z]+\/[A-Za-z0-9_]+/g) ?? []);
  expect(refs.has('#/components/responses/AdmissionUnavailable')).toBe(true);
  expect(refs.size).toBe(36 + 1);
  for (const ref of refs) {
    expect(resolve({ $ref: ref })).toBeDefined();
  }

  for (const name of Object.keys(portalContract.components.schemas)) {
    expect(ajv.getSchema(prefix + name)).toBeDefined();
  }

  const writeIds = [
    'updateOwnNotificationConsent',
    'createSyntheticHospitalRecord',
    'correctSyntheticHospitalRecord',
  ];
  for (const id of writeIds) {
    const op = operations.find((item) => item.operationId === id);
    expect(op).toBeDefined();
    const params = op!.parameters.map((entry) => resolve<Parameter>(entry));
    const idem = params.find((p) => p.name === 'Idempotency-Key');
    expect(idem?.required).toBe(true);
    const successKey = id === 'createSyntheticHospitalRecord' ? '201' : '200';
    const reply = resolve<Reply>(op!.responses[successKey]!);
    expect(reply.headers?.['Idempotency-Replayed']).toBeDefined();
  }

  const adminReadIds = [
    'lookupSyntheticHospitalRecord',
    'getAdminHospitalRecord',
    'listHospitalRecordCorrections',
  ];
  for (const id of adminReadIds) {
    const op = operations.find((item) => item.operationId === id);
    expect(op?.responses['429']).toBeDefined();
    const rateLimit = resolve<Reply>(op!.responses['429']!);
    expect(rateLimit.headers?.['Retry-After']).toBeDefined();
  }

  // Validate UpdateNotificationConsentRequest strictly requires consentVersion = 'optin-v1'
  const validateConsentReq = ajv.getSchema(prefix + 'UpdateNotificationConsentRequest')!;
  expect(
    validateConsentReq({ granted: true, expectedVersion: 0, consentVersion: 'optin-v1' }),
  ).toBe(true);
  expect(
    validateConsentReq({ granted: true, expectedVersion: 0, consentVersion: 'optin-v99' }),
  ).toBe(false);

  // Validate CorrectHospitalRecordRequest enforces anyOf + additionalProperties: false
  const validateCorrectReq = ajv.getSchema(prefix + 'CorrectHospitalRecordRequest')!;
  expect(
    validateCorrectReq({
      expectedVersion: 1,
      reasonCode: 'NAME_TYPO_CORRECTION',
      fullName: 'Nombre Corregido Sintetico',
    }),
  ).toBe(true);
  expect(validateCorrectReq({ expectedVersion: 1, reasonCode: 'NAME_TYPO_CORRECTION' })).toBe(
    false,
  );
  expect(
    validateCorrectReq({
      expectedVersion: 1,
      reasonCode: 'NAME_TYPO_CORRECTION',
      fullName: 'Nombre Corregido Sintetico',
      syntheticDni: '90000099',
    }),
  ).toBe(false);

  // Validate additive AuditAction (+5 SPEC-006 actions) in auth-openapi.yaml
  const auditEnum = new Set(authContract.components.schemas.AuditAction?.enum ?? []);
  for (const action of [
    'HOSPITAL_RECORD_CREATED',
    'HOSPITAL_RECORD_LOOKUP',
    'HOSPITAL_RECORD_CORRECTED',
    'SIS_COVERAGE_UPDATED',
    'NOTIFICATION_CONSENT_UPDATED',
  ]) {
    expect(auditEnum.has(action), `Missing ${action} in auth-openapi.yaml`).toBe(true);
  }
}
