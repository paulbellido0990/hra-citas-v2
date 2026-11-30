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
  requestBody?: { content: Content };
  responses: Record<string, Reply | Ref>;
  'x-permissions': string[];
  'x-mfa-required': boolean;
};
type Contract = {
  openapi: string;
  security: Record<string, string[]>[];
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
};

const yaml = createRequire(import.meta.url)('js-yaml') as { load: (text: string) => unknown };
const contract = yaml.load(
  readFileSync(
    new URL(
      '../../../../specs/005-hospital-referrals/contracts/referrals-openapi.yaml',
      import.meta.url,
    ),
    'utf8',
  ),
) as Contract;
const prefix = 'https://hra.invalid/referrals/schemas/';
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
function compile(schema: Schema) {
  return ajv.compile(rewrite(schema));
}
function rewrite(schema: Schema): Schema {
  return JSON.parse(JSON.stringify(schema).replaceAll('#/components/schemas/', prefix)) as Schema;
}
for (const [name, schema] of Object.entries(contract.components.schemas)) {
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
      contract,
    );
  if (!resolved) throw new Error('Unresolved OpenAPI reference ' + value.$ref);
  return resolved as T;
}

function assertSchema(schema: Schema, data: unknown) {
  const validate = compile(schema);
  expect(validate(data), ajv.errorsText(validate.errors)).toBe(true);
}

const operations = Object.values(contract.paths).flatMap((path) => Object.values(path));

export function expectReferralResponse(
  id: string,
  reply: Response,
  status: number,
  correlationId: string,
) {
  expect(reply.status, id).toBe(status);
  const definition = operations.find((op) => op.operationId === id)?.responses[status];
  if (!definition) throw new Error('Undocumented status ' + status + ' for ' + id);
  const { headers, content } = resolve<Reply>(definition);
  expect(reply.headers['x-correlation-id']).toBe(correlationId);
  for (const [name, entry] of Object.entries(headers ?? {})) {
    const { required, schema } = resolve<Header>(entry);
    const value = reply.headers[name.toLowerCase()] as unknown;
    if (value === undefined && !required) continue;
    const numeric = typeof value === 'string' && /^\d+$/.test(value) && schema.type === 'integer';
    assertSchema(
      schema,
      numeric ? Number(value) : schema.const === true && value === 'true' ? true : value,
    );
  }
  if (content) {
    expect(reply.headers['content-type']).toMatch(/^application\/json\b/);
    assertSchema(content['application/json'].schema, reply.body);
    if (status >= 400) expect(reply.body.correlationId).toBe(correlationId);
  } else {
    expect(reply.text).toBe('');
  }
}

export function verifyReferralsContract() {
  expect(contract.openapi).toBe('3.1.1');
  expect(contract.security).toEqual([{ SessionCookie: [] }]);
  expect(operations).toHaveLength(22);
  expect(new Set(operations.map(({ operationId }) => operationId)).size).toBe(22);
  expect(Object.keys(contract.components.schemas)).toHaveLength(31);
  for (const name of Object.keys(contract.components.schemas))
    expect(ajv.getSchema(prefix + name)).toBeDefined();
  for (const [path, methods] of Object.entries(contract.paths)) {
    for (const [method, operation] of Object.entries(methods)) {
      const parameters = operation.parameters.map(resolve<Parameter>);
      expect(
        parameters
          .filter((p) => p.in === 'path' && p.required)
          .map((p) => p.name)
          .sort(),
      ).toEqual([...path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort());
      expect(operation['x-permissions'].length).toBeGreaterThan(0);
      expect(typeof operation['x-mfa-required']).toBe('boolean');
      if (path.startsWith('/admin/')) expect(operation['x-mfa-required']).toBe(true);
      if (method !== 'get') {
        for (const name of ['X-CSRF-Token', 'Idempotency-Key'])
          expect(parameters.some((p) => p.name === name && p.required)).toBe(true);
      }
      for (const parameter of parameters) compile(parameter.schema);
      if (operation.requestBody) compile(operation.requestBody.content['application/json'].schema);
      for (const [status, response] of Object.entries(operation.responses)) {
        const { headers, content } = resolve<Reply>(response);
        const correlation = headers?.['X-Correlation-Id'];
        expect(correlation && resolve<Header>(correlation).required, operation.operationId).toBe(
          true,
        );
        if (status === '429') {
          const retry = headers?.['Retry-After'];
          expect(retry && resolve<Header>(retry).required, operation.operationId).toBe(true);
        }
        for (const header of Object.values(headers ?? {})) compile(resolve<Header>(header).schema);
        if (content) compile(content['application/json'].schema);
      }
    }
  }
}
