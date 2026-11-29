import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { Response } from 'supertest';
import { expect } from 'vitest';
import { z } from 'zod';

type Schema = Record<string, unknown>;
type Ref = { $ref: string };
type Parameter = { name: string; in: string; required?: boolean; schema: Schema };
type Header = { required?: boolean; schema: Schema };
type Content = { 'application/json': { schema: Schema } };
type Reply = { headers?: Record<string, Header | Ref>; content?: Content };
type Operation = {
  operationId: string;
  parameters: (Parameter | Ref)[];
  requestBody?: { content: Content };
  responses: Record<string, Reply | Ref>;
};
type Contract = {
  openapi: string;
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
};

const yaml = createRequire(import.meta.url)('js-yaml') as { load: (s: string) => unknown };
const contract = yaml.load(
  readFileSync(
    new URL(
      '../../../../specs/004-appointment-booking/contracts/appointments-openapi.yaml',
      import.meta.url,
    ),
    'utf8',
  ),
) as Contract;
const ajv = new Ajv2020({
  allErrors: true,
  strict: true,
  strictRequired: false,
  strictTypes: false,
});
ajv.addFormat('uuid', { validate: (value: string) => z.uuid().safeParse(value).success });
ajv.addFormat('date', { validate: (value: string) => z.iso.date().safeParse(value).success });
ajv.addFormat('date-time', {
  validate: (value: string) => z.iso.datetime({ offset: true }).safeParse(value).success,
});
const schemaBase = 'https://hra.invalid/appointments/schemas/';
const rewrite = (schema: Schema) =>
  JSON.parse(JSON.stringify(schema).replaceAll('#/components/schemas/', schemaBase)) as Schema;
for (const [name, schema] of Object.entries(contract.components.schemas)) {
  ajv.addSchema(rewrite(schema), schemaBase + name);
}

function resolve<T>(input: T | Ref): T {
  if (typeof input !== 'object' || !input || !('$ref' in input)) return input as T;
  if (!input.$ref.startsWith('#/')) throw new Error('Only local contract references are allowed.');
  let current: unknown = contract;
  for (const segment of input.$ref.slice(2).split('/')) {
    current = (current as Record<string, unknown> | undefined)?.[segment];
  }
  if (!current) throw new Error('Unresolved contract reference: ' + input.$ref);
  return current as T;
}

const operations = Object.values(contract.paths).flatMap((methods) => Object.values(methods));

export function expectAppointmentResponse(
  id: string,
  reply: Response,
  status: number,
  correlationId: string,
) {
  expect(reply.status, id).toBe(status);
  expect(reply.headers['x-correlation-id']).toBe(correlationId);
  const response = operations.find(({ operationId }) => id === operationId)?.responses[status];
  if (!response) throw new Error('Undocumented status ' + status + ' for ' + id);
  const { headers, content } = resolve<Reply>(response);
  const validate = (schema: Schema, value: unknown) => {
    const check = ajv.compile(rewrite(schema));
    expect(check(value), ajv.errorsText(check.errors)).toBe(true);
  };
  for (const [name, entry] of Object.entries(headers ?? {})) {
    const spec = resolve<Header>(entry);
    const value = reply.headers[name.toLowerCase()];
    if (value === undefined && !spec.required) continue;
    const actual =
      spec.schema.type === 'boolean' && typeof value === 'string' && /^(true|false)$/.test(value)
        ? value === 'true'
        : value;
    validate(spec.schema, actual);
  }
  if (content) {
    expect(reply.headers['content-type']).toMatch(/^application\/json\b/);
    validate(content['application/json'].schema, reply.body);
    if (status >= 400) expect(reply.body.correlationId).toBe(correlationId);
  } else {
    expect(reply.text).toBe('');
  }
}

export function verifyAppointmentsContract() {
  expect(contract.openapi).toBe('3.1.1');
  expect(operations).toHaveLength(14);
  expect(new Set(operations.map(({ operationId }) => operationId)).size).toBe(14);
  for (const [path, methods] of Object.entries(contract.paths)) {
    for (const [method, operation] of Object.entries(methods)) {
      const parameters = operation.parameters.map(resolve<Parameter>);
      expect(parameters.filter((p) => p.in === 'path' && p.required).map((p) => p.name)).toEqual(
        [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]),
      );
      if (method === 'post') {
        for (const name of ['X-CSRF-Token', 'Idempotency-Key']) {
          expect(parameters.some((p) => p.name === name && p.required)).toBe(true);
        }
      }
      for (const parameter of parameters) ajv.compile(rewrite(parameter.schema));
      if (operation.requestBody)
        ajv.compile(rewrite(operation.requestBody.content['application/json'].schema));
      for (const entry of Object.values(operation.responses)) {
        const { headers, content } = resolve<Reply>(entry);
        for (const header of Object.values(headers ?? {}))
          ajv.compile(rewrite(resolve<Header>(header).schema));
        if (content) ajv.compile(rewrite(content['application/json'].schema));
      }
    }
  }
}
