import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { expect, it } from 'vitest';
import request, { type Response, type Test } from 'supertest';
import { z } from 'zod';
import { generateTotpCode } from '../../src/shared/security/totp.js';
import { password, root, send, useSpec001Database } from '../support/spec001.js';

type Schema = Record<string, unknown>;
interface Reference {
  $ref: string;
}
interface ResponseSpec {
  content?: { 'application/json': { schema: Schema } };
  headers?: Record<string, { schema: Schema } | Reference>;
}
interface Operation {
  operationId: string;
  responses: Record<string, ResponseSpec | Reference>;
}
interface Contract {
  openapi: string;
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
}

const load: (input: string) => unknown = createRequire(import.meta.url)('js-yaml').load;
const contract = load(
  readFileSync(path.join(root, 'specs/001-auth-roles/contracts/auth-openapi.yaml'), 'utf8'),
) as Contract;
const ajv = new Ajv2020({ allErrors: true });
ajv.addFormat('uuid', /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
ajv.addFormat('email', { validate: (value: string) => z.email().safeParse(value).success });
ajv.addFormat('date-time', {
  validate: (value: string) => z.iso.datetime({ offset: true }).safeParse(value).success,
});

function rewriteRefs(schema: Schema): Schema {
  return JSON.parse(
    JSON.stringify(schema).replaceAll('#/components/schemas/', 'https://hra.invalid/schemas/'),
  ) as Schema;
}

for (const [name, schema] of Object.entries(contract.components.schemas)) {
  ajv.addSchema(rewriteRefs(schema), 'https://hra.invalid/schemas/' + name);
}

function resolve<T>(ref: T | Reference): T {
  if (!ref || typeof ref !== 'object' || !('$ref' in ref)) return ref as T;
  const pointer = (ref as Reference).$ref;
  if (!pointer.startsWith('#/')) throw new Error('Expected a local OpenAPI reference');
  return pointer
    .slice(2)
    .split('/')
    .reduce<unknown>((parent, key) => {
      const value = (parent as Record<string, unknown>)[key];
      if (!value) throw new Error('Unresolved reference: ' + pointer);
      return value;
    }, contract) as T;
}

const responses = useSpec001Database('contract');
const prefix = '/api/v1';
const observed = new Set<string>();

function validate(schema: Schema, value: unknown, label: string) {
  const validator = ajv.compile(rewriteRefs(schema));
  expect(validator(value), label + ': ' + ajv.errorsText(validator.errors)).toBe(true);
}

async function exchange(route: string, method: string, call: Test, expectedStatus: number) {
  const op = contract.paths[route]?.[method];
  if (!op) throw new Error('Undocumented operation ' + method + ' ' + route);
  const correlation = randomUUID();
  const reply = await call.set('X-Correlation-Id', correlation);
  expect(reply.status, op.operationId).toBe(expectedStatus);
  const response = op.responses[reply.status];
  if (!response) throw new Error(op.operationId + ' has undocumented status ' + reply.status);
  checkResponse(reply, resolve<ResponseSpec>(response), correlation, op.operationId);
  observed.add(method + ' ' + route);
  return reply;
}

function checkResponse(reply: Response, spec: ResponseSpec, correlation: string, label: string) {
  expect(reply.headers['x-correlation-id']).toBe(correlation);
  for (const [name, header] of Object.entries(spec.headers ?? {})) {
    const schema = resolve<{ schema: Schema }>(header).schema;
    const value: unknown = reply.headers[name.toLowerCase()];
    if (schema.type === 'integer') {
      expect(value).toMatch(/^\d+$/);
      expect(Number(value)).toBeGreaterThan(0);
      validate(schema, Number(value), name);
    } else {
      validate(schema, value, name);
    }
  }
  if (spec.content) {
    expect(reply.headers['content-type']).toMatch(/^application\/json\b/);
    validate(spec.content['application/json'].schema, reply.body, label);
    if (reply.status >= 400) expect(reply.body.correlationId).toBe(correlation);
  } else {
    expect(reply.text).toBe('');
  }
}

function cookie(response: Response, name: string, cleared = false, secure = false) {
  const headers = response.get('set-cookie') as unknown as string[];
  const instruction = headers?.find((item) => item.startsWith(name + '='));
  expect(Boolean(instruction), name + ' must be emitted').toBe(true);
  expect(instruction?.includes('HttpOnly')).toBe(true);
  expect(instruction?.includes('SameSite=Lax')).toBe(true);
  expect(instruction?.split('; ').includes('Path=/')).toBe(true);
  expect(instruction?.split('; ').includes('Secure')).toBe(secure);
  expect(instruction?.split('; ').some((field) => field.toLowerCase().startsWith('domain='))).toBe(
    false,
  );
  expect(instruction?.includes(name + '=;')).toBe(cleared);
}

function browser() {
  const agent = responses.browser();
  const get = (route: string, status: number, actual = route) =>
    exchange(route, 'get', agent.get(prefix + actual), status);
  const csrf = async () => (await get('/auth/csrf-token', 200)).body.csrfToken as string;
  const mutate = async (
    method: 'post' | 'put' | 'patch',
    route: string,
    status: number,
    body?: object,
    actual = route,
  ) => {
    const token = await csrf();
    return exchange(route, method, send(agent[method](prefix + actual), token, body), status);
  };
  const post = (route: string, status: number, body?: object) =>
    mutate('post', route, status, body);
  return { agent, get, post, mutate };
}

it('validates successful HTTP responses across all 18 OpenAPI operations', async () => {
  expect(contract.openapi).toMatch(/^3\.1\./);
  const anonymous = browser();
  const email = responses.email('contract-registration');
  const initial = await anonymous.get('/auth/csrf-token', 200);
  cookie(initial, 'hra_pre');
  cookie(initial, 'hra_csrf');
  await anonymous.post('/auth/register', 202, { email, password });
  await anonymous.post('/auth/login', 401, { email, password });
  await responses.deliveredToken(email, 'CONTACT_VERIFICATION');
  await anonymous.post('/auth/verify-contact/resend', 202, { email });
  const token = await responses.deliveredToken(email, 'CONTACT_VERIFICATION');
  await anonymous.post('/auth/verify-contact', 200, { token });
  await anonymous.post('/auth/verify-contact', 400, { token });

  const login = await anonymous.post('/auth/login', 200, { email, password });
  cookie(login, 'hra_sid');
  const me = await anonymous.get('/auth/me', 200);
  expect(me.body.authLevel).toBe('STANDARD');

  const administrator = await responses.account('contract-admin', 'ADMIN_SEGURIDAD');
  const enrolling = browser();
  const loginAdmin = () =>
    enrolling.post('/auth/login', 200, { email: administrator.email, password });
  expect((await loginAdmin()).body.authLevel).toBe('MFA_PENDING');
  const deniedBeforeMfa = await enrolling.get('/admin/audit-logs', 401);
  expect(deniedBeforeMfa.body.code).toBe('MFA_REQUIRED');
  const enrollment = await enrolling.post('/auth/mfa/enroll/start', 200);
  const code = () => generateTotpCode(enrollment.body.manualKey, responses.now().getTime());
  const confirmed = await enrolling.post('/auth/mfa/enroll/confirm', 200, { code: code() });
  cookie(confirmed, 'hra_sid');
  cookie(await enrolling.post('/auth/logout', 204), 'hra_sid', true);
  await enrolling.get('/auth/me', 401);
  responses.advance(30_000);
  expect((await loginAdmin()).body.authLevel).toBe('MFA_PENDING');
  const verified = await enrolling.post('/auth/mfa/verify', 200, { code: code() });
  cookie(verified, 'hra_sid');

  const subjectId = me.body.account.id;
  const hospital = await responses.prisma.hospitalRecord.findFirstOrThrow({
    orderBy: { hraHistoryCode: 'asc' },
  });
  const reason = 'Motivo ficticio de prueba contractual';
  await enrolling.post('/admin/hospital-record-links', 201, {
    accountId: subjectId,
    hospitalRecordId: hospital.id,
    reason,
  });
  await anonymous.get('/hospital-records/{recordId}', 200, '/hospital-records/' + hospital.id);
  await anonymous.get('/hospital-records/{recordId}', 403, '/hospital-records/' + randomUUID());
  const subject = '/admin/accounts/' + subjectId;
  await enrolling.mutate(
    'put',
    '/admin/accounts/{accountId}/roles',
    200,
    { roles: ['ADMISION_HRA'], reason },
    subject + '/roles',
  );
  const colleague = await responses.account('contract-mfa-reset', 'ADMIN_SEGURIDAD');
  await enrolling.mutate(
    'post',
    '/admin/accounts/{accountId}/mfa-reset',
    200,
    { reason },
    '/admin/accounts/' + colleague.id + '/mfa-reset',
  );
  await enrolling.mutate(
    'patch',
    '/admin/accounts/{accountId}/status',
    200,
    { status: 'SUSPENDED', reason },
    subject + '/status',
  );
  await enrolling.get('/admin/audit-logs', 200);
  for (const { query, code } of [
    { query: { limit: 101 }, code: 'VALIDATION_ERROR' },
    { query: { cursor: 'not-a-uuid' }, code: 'VALIDATION_ERROR' },
    { query: { cursor: randomUUID() }, code: 'INVALID_CURSOR' },
  ]) {
    const denied = await exchange(
      '/admin/audit-logs',
      'get',
      enrolling.agent.get(prefix + '/admin/audit-logs').query(query),
      400,
    );
    expect(denied.body.code).toBe(code);
  }

  const recovery = browser();
  await recovery.post('/auth/recovery/request', 202, { email: colleague.email });
  const recoveryToken = await responses.deliveredToken(colleague.email, 'PASSWORD_RECOVERY');
  await recovery.post('/auth/recovery/confirm', 200, {
    token: recoveryToken,
    newPassword: password + '-renovada',
  });

  const absent = responses.email('contract-rate');
  await recovery.post('/auth/recovery/request', 202, { email: absent });
  await recovery.post('/auth/recovery/request', 429, { email: absent });

  const operations = Object.entries(contract.paths).flatMap(([route, methods]) =>
    Object.keys(methods).map((method) => method + ' ' + route),
  );
  expect(operations).toHaveLength(18);
  expect([...observed].sort()).toEqual(operations.sort());
}, 25_000);

it('validates authentication and CSRF errors against their contract schemas', async () => {
  const publicUser = browser();
  await exchange(
    '/auth/register',
    'post',
    publicUser.agent.post(prefix + '/auth/register').send({}),
    403,
  );
  await publicUser.post('/auth/register', 400, {});
  await publicUser.get('/admin/audit-logs', 401);
});

it('emits host-only Secure cookies under the secure configuration', async () => {
  const account = await responses.account('contract-secure-cookie', 'PACIENTE');
  const http = request(responses.secureApp());
  const pre = await exchange('/auth/csrf-token', 'get', http.get(prefix + '/auth/csrf-token'), 200);
  cookie(pre, '__Host-hra_pre', false, true);
  cookie(pre, '__Host-hra_csrf', false, true);
  const preCookie = (pre.get('set-cookie') as unknown as string[])
    .map((header) => header.split(';')[0])
    .join('; ');
  // Supertest uses local HTTP. Pass the test cookies explicitly to inspect the server's secure policy.
  const login = await exchange(
    '/auth/login',
    'post',
    send(http.post(prefix + '/auth/login').set('Cookie', preCookie), pre.body.csrfToken, {
      email: account.email,
      password,
    }),
    200,
  );
  cookie(login, '__Host-hra_sid', false, true);
});
