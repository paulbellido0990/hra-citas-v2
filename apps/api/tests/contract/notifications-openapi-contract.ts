import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { Response } from 'supertest';
import { expect } from 'vitest';
import { z } from 'zod';

type Schema = Record<string, unknown>;
type Ref = { $ref: string };
type Header = { schema: Schema; required?: boolean };
type Reply = {
  headers?: Record<string, Header | Ref>;
  content?: Record<string, { schema: Schema }>;
};
type Operation = { operationId: string; responses: Record<string, Reply | Ref> };
type Contract = {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
};

export const notificationContract = JSON.parse(
  readFileSync(
    new URL(
      '../../../../specs/007-notifications/contracts/notifications-openapi.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as Contract;
const prefix = 'https://hra.invalid/spec007/schemas/';
const ajv = new Ajv2020({ strict: true, strictRequired: false, allErrors: true });
ajv.addFormat('uuid', (value: string) => z.uuid().safeParse(value).success);
ajv.addFormat('email', (value: string) => z.email().safeParse(value).success);
ajv.addFormat(
  'date-time',
  (value: string) => z.iso.datetime({ offset: true }).safeParse(value).success,
);
function rewrite(schema: Schema): Schema {
  return JSON.parse(JSON.stringify(schema).replaceAll('#/components/schemas/', prefix)) as Schema;
}
for (const [name, schema] of Object.entries(notificationContract.components.schemas)) {
  ajv.addSchema(rewrite(schema), prefix + name);
}
function resolve<T>(value: T | Ref): T {
  if (!value || typeof value !== 'object' || !('$ref' in value)) return value as T;
  if (!value.$ref.startsWith('#/')) throw new Error('Expected a local OpenAPI reference.');
  const resolved = value.$ref
    .slice(2)
    .split('/')
    .reduce<unknown>(
      (object, key) => (object as Record<string, unknown> | undefined)?.[key],
      notificationContract,
    );
  if (!resolved) throw new Error('Unresolved OpenAPI reference.');
  return resolved as T;
}
export function assertNotificationSchema(name: string, value: unknown, valid = true) {
  const validate = ajv.getSchema(prefix + name);
  if (!validate) throw new Error('Unknown notification schema: ' + name);
  expect(validate(value), ajv.errorsText(validate.errors)).toBe(valid);
}
export function expectNotificationResponse(
  operationId: string,
  reply: Response,
  correlationId: string,
) {
  const operation = Object.values(notificationContract.paths)
    .flatMap(Object.values)
    .find((op) => op.operationId === operationId);
  if (!operation?.responses[reply.status]) throw new Error('Undocumented operation/status.');
  const definition = resolve<Reply>(operation.responses[reply.status]!);
  expect(reply.headers['x-correlation-id']).toBe(correlationId);
  for (const [name, entry] of Object.entries(definition.headers ?? {})) {
    const { schema, required } = resolve<Header>(entry);
    const value = reply.headers[name.toLowerCase()] as unknown;
    if (value === undefined && !required) continue;
    const numeric = schema.type === 'integer' && typeof value === 'string' && /^\d+$/.test(value);
    const validate = ajv.compile(rewrite(schema));
    expect(validate(numeric ? Number(value) : value), ajv.errorsText(validate.errors)).toBe(true);
  }
  const content = definition.content?.['application/json'];
  if (content) {
    expect(reply.headers['content-type']).toMatch(/^application\/json\b/);
    const validate = ajv.compile(rewrite(content.schema));
    expect(validate(reply.body), ajv.errorsText(validate.errors)).toBe(true);
  }
}
