import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { expect } from 'vitest';
import type { Response } from 'supertest';
import { z } from 'zod';

type Schema = Record<string, unknown>;
type Reference = { $ref: string };
interface Parameter {
  name: string;
  in: string;
  required?: boolean;
  schema: Schema;
}
interface Header {
  required?: boolean;
  schema: Schema;
}
interface ResponseSpec {
  headers?: Record<string, Header | Reference>;
  content?: { 'application/json': { schema: Schema } };
}
interface Operation {
  operationId: string;
  parameters: Array<Parameter | Reference>;
  responses: Record<string, ResponseSpec | Reference>;
  requestBody?: { content: { 'application/json': { schema: Schema } } };
}
interface Contract {
  openapi: string;
  paths: Record<string, Record<string, Operation>>;
  security: Array<{ SessionCookie: string[] }>;
  components: { schemas: Record<string, Schema> };
}

const load: (source: string) => unknown = createRequire(import.meta.url)('js-yaml').load;
const filename = path.resolve(
  import.meta.dirname,
  '../../../../specs/003-medical-schedules/contracts/schedules-openapi.yaml',
);
const contract = load(readFileSync(filename, 'utf8')) as Contract;
const schemaBase = 'https://hra.invalid/scheduling/schemas/';
const rewrite = (schema: Schema) =>
  JSON.parse(JSON.stringify(schema).replaceAll('#/components/schemas/', schemaBase)) as Schema;
const ajv = new Ajv2020({ allErrors: true });
ajv.addFormat('uuid', { validate: (value: string) => z.uuid().safeParse(value).success });
ajv.addFormat('date', { validate: (value: string) => z.iso.date().safeParse(value).success });
ajv.addFormat('date-time', {
  validate: (value: string) => z.iso.datetime({ offset: true }).safeParse(value).success,
});
for (const [key, schema] of Object.entries(contract.components.schemas)) {
  ajv.addSchema(rewrite(schema), schemaBase + key);
}

function resolve<T>(input: T | Reference): T {
  if (typeof input !== 'object' || !input || !('$ref' in input)) return input as T;
  if (!input.$ref.startsWith('#/')) throw new Error('Expected a local OpenAPI reference.');
  let current: unknown = contract;
  for (const key of input.$ref.slice(2).split('/')) {
    current = (current as Record<string, unknown> | undefined)?.[key];
  }
  if (!current) throw new Error('Unresolved OpenAPI reference: ' + input.$ref);
  return current as T;
}

function validate(schema: Schema, value: unknown) {
  const check = ajv.compile(rewrite(schema));
  expect(check(value), ajv.errorsText(check.errors)).toBe(true);
}

const operations = new Map(
  Object.values(contract.paths)
    .flatMap((methods) => Object.values(methods))
    .map((operation) => [operation.operationId, operation] as const),
);

export function expectSchedulingResponse(
  id: string,
  reply: Response,
  expectedStatus: number,
  correlation: string,
) {
  const operation = operations.get(id);
  const documented = operation?.responses[expectedStatus];
  if (!documented) throw new Error(id + ' has no documented status ' + expectedStatus);
  expect(reply.status, id).toBe(expectedStatus);
  expect(reply.headers['x-correlation-id']).toBe(correlation);
  const response = resolve<ResponseSpec>(documented);
  for (const [name, ref] of Object.entries(response.headers ?? {})) {
    const spec = resolve<Header>(ref);
    const header = reply.headers[name.toLowerCase()];
    if (header === undefined && !spec.required) continue;
    if (spec.schema.type === 'boolean') {
      expect(header).toMatch(/^(true|false)$/);
      validate(spec.schema, header === 'true');
    } else {
      validate(spec.schema, header);
    }
  }
  if (response.content) {
    expect(reply.headers['content-type']).toMatch(/^application\/json\b/);
    validate(response.content['application/json'].schema, reply.body);
    if (expectedStatus >= 400) expect(reply.body.correlationId).toBe(correlation);
  } else {
    expect(reply.text).toBe('');
  }
}

export function verifySchedulingContract() {
  expect(contract.openapi).toBe('3.1.1');
  expect(contract.security).toEqual([{ SessionCookie: [] }]);
  expect(operations.size).toBe(17);
  for (const [route, methods] of Object.entries(contract.paths)) {
    for (const [method, operation] of Object.entries(methods)) {
      const parameters = operation.parameters.map(resolve<Parameter>);
      const requiredPath = parameters
        .filter((p) => p.in === 'path' && p.required)
        .map((p) => p.name);
      expect(requiredPath).toEqual([...route.matchAll(/\{(\w+)\}/g)].map((m) => m[1]));
      if (method !== 'get') {
        expect(parameters.some((p) => p.name === 'X-CSRF-Token' && p.required)).toBe(true);
        expect(parameters.some((p) => p.name === 'Idempotency-Key')).toBe(true);
        expect(operation.requestBody).toBeDefined();
      }
      for (const parameter of parameters) ajv.compile(rewrite(parameter.schema));
      if (operation.requestBody)
        ajv.compile(rewrite(operation.requestBody.content['application/json'].schema));
      for (const response of Object.values(operation.responses).map(resolve<ResponseSpec>)) {
        for (const header of Object.values(response.headers ?? {}).map(resolve<Header>)) {
          ajv.compile(rewrite(header.schema));
        }
        if (response.content) ajv.compile(rewrite(response.content['application/json'].schema));
      }
    }
  }
}
export function checkSchedulingResponse(
  method: string,
  path: string,
  reply: Response,
  correlation: string,
) {
  const requestPath = path.split('?')[0]!;
  for (const [route, methods] of Object.entries(contract.paths)) {
    if (!new RegExp('^' + route.replace(/\{\w+\}/g, '[^/]+') + '$').test(requestPath)) continue;
    const operation = methods[method];
    if (operation)
      expectSchedulingResponse(operation.operationId, reply, reply.status, correlation);
    return operation?.operationId;
  }
}
