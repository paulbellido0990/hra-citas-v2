import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { Response, Test } from 'supertest';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { AuditAction } from '../../src/generated/prisma/client.js';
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
const catalogsContract = load(
  readFileSync(path.join(root, 'specs/002-hra-catalogs/contracts/catalogs-openapi.yaml'), 'utf8'),
) as Contract;
const authContract = load(
  readFileSync(path.join(root, 'specs/001-auth-roles/contracts/auth-openapi.yaml'), 'utf8'),
) as Contract;

function createContractValidator(contract: Contract, namespace: string) {
  const ajv = new Ajv2020({ allErrors: true });
  ajv.addFormat('uuid', /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
  ajv.addFormat('email', { validate: (value: string) => z.email().safeParse(value).success });
  ajv.addFormat('date-time', {
    validate: (value: string) => z.iso.datetime({ offset: true }).safeParse(value).success,
  });

  const rewriteRefs = (schema: Schema): Schema =>
    JSON.parse(
      JSON.stringify(schema).replaceAll(
        '#/components/schemas/',
        `https://hra.invalid/${namespace}/schemas/`,
      ),
    ) as Schema;

  for (const [name, schema] of Object.entries(contract.components.schemas)) {
    ajv.addSchema(rewriteRefs(schema), `https://hra.invalid/${namespace}/schemas/${name}`);
  }

  const resolve = <T>(ref: T | Reference): T => {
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
  };

  const validate = (schema: Schema, value: unknown, label: string) => {
    const validator = ajv.compile(rewriteRefs(schema));
    expect(validator(value), `${label}: ${ajv.errorsText(validator.errors)}`).toBe(true);
  };

  const checkResponse = (
    reply: Response,
    spec: ResponseSpec,
    correlation: string,
    label: string,
  ) => {
    expect(reply.headers['x-correlation-id']).toBe(correlation);
    for (const [name, header] of Object.entries(spec.headers ?? {})) {
      const schema = resolve<{ schema: Schema }>(header).schema;
      const value: unknown = reply.headers[name.toLowerCase()];
      if (schema.type === 'integer') {
        expect(value).toMatch(/^\d+$/);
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
  };

  return { contract, resolve, checkResponse };
}

const catalogsValidator = createContractValidator(catalogsContract, 'catalogs');
const authValidator = createContractValidator(authContract, 'auth');

const responses = useSpec001Database('contract');
const prefix = '/api/v1';

async function exchangeWith(
  validator: ReturnType<typeof createContractValidator>,
  observed: Set<string>,
  route: string,
  method: string,
  call: Test,
  expectedStatus: number,
) {
  const op = validator.contract.paths[route]?.[method];
  if (!op) throw new Error(`Undocumented operation ${method} ${route}`);
  const correlation = randomUUID();
  const reply = await call.set('X-Correlation-Id', correlation);
  expect(reply.status, op.operationId).toBe(expectedStatus);
  const response = op.responses[reply.status];
  if (!response) throw new Error(`${op.operationId} has undocumented status ${reply.status}`);
  validator.checkResponse(
    reply,
    validator.resolve<ResponseSpec>(response),
    correlation,
    op.operationId,
  );
  observed.add(`${method} ${route}`);
  return reply;
}

function createClient(
  validator: ReturnType<typeof createContractValidator>,
  observed: Set<string>,
) {
  const agent = responses.browser();
  const get = (route: string, status: number, actual = route) =>
    exchangeWith(validator, observed, route, 'get', agent.get(prefix + actual), status);
  const csrf = async () => {
    const res = await agent.get(`${prefix}/auth/csrf-token`).expect(200);
    return res.body.csrfToken as string;
  };
  const mutate = async (
    method: 'post' | 'put' | 'patch',
    route: string,
    status: number,
    body?: object,
    actual = route,
    idempotencyKey?: string,
  ) => {
    const token = await csrf();
    const req = send(agent[method](prefix + actual), token, body);
    if (idempotencyKey) {
      req.set('Idempotency-Key', idempotencyKey);
    }
    return exchangeWith(validator, observed, route, method, req, status);
  };
  return { agent, csrf, get, mutate };
}

it('validates all 14 SPEC-002 OpenAPI 3.1 operations and validates real SPEC-002 audit events against the extended SPEC-001 auth-openapi contract', async () => {
  const observedCatalogOps = new Set<string>();
  const observedAuthOps = new Set<string>();

  const anon = createClient(catalogsValidator, observedCatalogOps);
  const patient = createClient(catalogsValidator, observedCatalogOps);
  const admin = createClient(catalogsValidator, observedCatalogOps);

  // Unauthenticated checks on read endpoints
  await anon.get('/establishment', 401);
  await anon.get('/catalogs/specialties', 401);
  await anon.get('/catalogs/consultation-rooms', 401);

  // Authenticate PACIENTE
  const patientAccount = await responses.account('cat-pat', 'PACIENTE');
  const patientCsrf = await patient.csrf();
  await send(patient.agent.post(`${prefix}/auth/login`), patientCsrf, {
    email: patientAccount.email,
    password,
  }).expect(200);

  // Authenticate MFA-verified ADMIN_SEGURIDAD
  const adminAccount = await responses.account('cat-adm', 'ADMIN_SEGURIDAD');
  const adminLoginCsrf = await admin.csrf();
  await send(admin.agent.post(`${prefix}/auth/login`), adminLoginCsrf, {
    email: adminAccount.email,
    password,
  }).expect(200);
  const enrollStartCsrf = await admin.csrf();
  const enroll = await send(
    admin.agent.post(`${prefix}/auth/mfa/enroll/start`),
    enrollStartCsrf,
  ).expect(200);
  const secret = enroll.body.manualKey as string;
  const enrollConfirmCsrf = await admin.csrf();
  await send(admin.agent.post(`${prefix}/auth/mfa/enroll/confirm`), enrollConfirmCsrf, {
    code: generateTotpCode(secret, responses.now().getTime()),
  }).expect(200);

  // 1. GET /establishment (200)
  await patient.get('/establishment', 200);

  // 2. PUT /admin/establishment (200 + 400 + 403 + 409)
  const estPayload = {
    name: 'Hospital Regional de Ayacucho (Contrato Sintético)',
    address: 'Av. Independencia Sintética 300, Ayacucho',
    contactChannel: 'contacto.contrato@synthetic.hra.local',
    generalHours: 'Lunes a Sábado 07:00 - 19:00 (Sintético)',
    operationalStatus: 'OPERATIONAL',
  };
  await patient.mutate('put', '/admin/establishment', 403, estPayload);
  await admin.mutate('put', '/admin/establishment', 400, { name: 'X' });
  const estKey = `contract-est-${randomUUID()}`;
  await admin.mutate(
    'put',
    '/admin/establishment',
    200,
    estPayload,
    '/admin/establishment',
    estKey,
  );
  await admin.mutate(
    'put',
    '/admin/establishment',
    409,
    { ...estPayload, operationalStatus: 'SCHEDULED_MAINTENANCE' },
    '/admin/establishment',
    estKey,
  );

  // 3. GET /admin/specialties (200 + 400 + 403)
  await patient.get('/admin/specialties', 403);
  await admin.get('/admin/specialties', 200, '/admin/specialties?status=ALL&limit=10');
  await admin.get('/admin/specialties', 400, `/admin/specialties?cursor=${randomUUID()}`);

  // 4. POST /admin/specialties (201 + 400 + 403 + 409)
  await patient.mutate('post', '/admin/specialties', 403, {
    code: 'CTR-DENY',
    name: 'Especialidad Denegada',
  });
  await admin.mutate('post', '/admin/specialties', 400, { code: 'A', name: 'X' });
  const createdSpec = await admin.mutate('post', '/admin/specialties', 201, {
    code: 'CTR-NEURO',
    name: 'Neurología Contractual Sintética',
    description: 'Especialidad de prueba contractual OpenAPI',
  });
  const specialtyId = createdSpec.body.id as string;
  await admin.mutate('post', '/admin/specialties', 409, {
    code: 'ctr-neuro',
    name: 'Otra Neurología',
  });

  // 5. PATCH /admin/specialties/{specialtyId} (200 + 400 + 404 + 409)
  await admin.mutate(
    'patch',
    '/admin/specialties/{specialtyId}',
    200,
    { description: 'Descripción contractual actualizada' },
    `/admin/specialties/${specialtyId}`,
  );
  await admin.mutate(
    'patch',
    '/admin/specialties/{specialtyId}',
    400,
    {},
    `/admin/specialties/${specialtyId}`,
  );
  await admin.mutate(
    'patch',
    '/admin/specialties/{specialtyId}',
    404,
    { description: 'No existe' },
    `/admin/specialties/${randomUUID()}`,
  );
  await admin.mutate(
    'patch',
    '/admin/specialties/{specialtyId}',
    409,
    { code: 'MED-GEN' },
    `/admin/specialties/${specialtyId}`,
  );

  // 6. GET /admin/consultation-rooms (200 + 400 + 403)
  await patient.get('/admin/consultation-rooms', 403);
  await admin.get(
    '/admin/consultation-rooms',
    200,
    '/admin/consultation-rooms?status=ALL&limit=10',
  );
  await admin.get(
    '/admin/consultation-rooms',
    400,
    `/admin/consultation-rooms?cursor=${randomUUID()}`,
  );

  // 7. POST /admin/consultation-rooms (201 + 400 + 404 + 409)
  await admin.mutate('post', '/admin/consultation-rooms', 400, { code: 'X' });
  await admin.mutate('post', '/admin/consultation-rooms', 404, {
    specialtyId: randomUUID(),
    code: 'CTR-RM-404',
    name: 'Consultorio Sin Especialidad',
    internalLocation: 'Pabellón Sintético X',
  });
  const createdRoom = await admin.mutate('post', '/admin/consultation-rooms', 201, {
    specialtyId,
    code: 'CTR-RM-01',
    name: 'Consultorio Neurología Contractual',
    internalLocation: 'Pabellón Contractual, Piso 2',
  });
  const roomId = createdRoom.body.id as string;
  await admin.mutate('post', '/admin/consultation-rooms', 409, {
    specialtyId,
    code: 'ctr-rm-01',
    name: 'Consultorio Duplicado',
    internalLocation: 'Pabellón Contractual, Piso 2',
  });

  // 8. PATCH /admin/consultation-rooms/{roomId} (200 + 400 + 404 + 409)
  await admin.mutate(
    'patch',
    '/admin/consultation-rooms/{roomId}',
    200,
    { internalLocation: 'Pabellón Contractual, Piso 3' },
    `/admin/consultation-rooms/${roomId}`,
  );
  await admin.mutate(
    'patch',
    '/admin/consultation-rooms/{roomId}',
    400,
    {},
    `/admin/consultation-rooms/${roomId}`,
  );
  await admin.mutate(
    'patch',
    '/admin/consultation-rooms/{roomId}',
    404,
    { internalLocation: 'Pabellón 404' },
    `/admin/consultation-rooms/${randomUUID()}`,
  );
  await admin.mutate(
    'patch',
    '/admin/consultation-rooms/{roomId}',
    409,
    { code: 'CONS-101' },
    `/admin/consultation-rooms/${roomId}`,
  );

  // 9. GET /catalogs/specialties (200 + 400) & 10. GET /catalogs/consultation-rooms (200 + 400)
  await patient.get('/catalogs/specialties', 200, '/catalogs/specialties?limit=20');
  await patient.get('/catalogs/specialties', 400, `/catalogs/specialties?cursor=${randomUUID()}`);
  await patient.get(
    '/catalogs/consultation-rooms',
    200,
    `/catalogs/consultation-rooms?specialtyId=${specialtyId}`,
  );
  await patient.get(
    '/catalogs/consultation-rooms',
    400,
    `/catalogs/consultation-rooms?cursor=${randomUUID()}`,
  );

  // 11. POST /admin/specialties/{specialtyId}/deactivate (409 while active room exists, then 200 + 404)
  await admin.mutate(
    'post',
    '/admin/specialties/{specialtyId}/deactivate',
    409,
    undefined,
    `/admin/specialties/${specialtyId}/deactivate`,
  );
  await admin.mutate(
    'post',
    '/admin/specialties/{specialtyId}/deactivate',
    404,
    undefined,
    `/admin/specialties/${randomUUID()}/deactivate`,
  );

  // 12. POST /admin/consultation-rooms/{roomId}/deactivate (200 + 404)
  await admin.mutate(
    'post',
    '/admin/consultation-rooms/{roomId}/deactivate',
    200,
    undefined,
    `/admin/consultation-rooms/${roomId}/deactivate`,
  );
  await admin.mutate(
    'post',
    '/admin/consultation-rooms/{roomId}/deactivate',
    404,
    undefined,
    `/admin/consultation-rooms/${randomUUID()}/deactivate`,
  );

  // Now deactivate specialty -> 200
  await admin.mutate(
    'post',
    '/admin/specialties/{specialtyId}/deactivate',
    200,
    undefined,
    `/admin/specialties/${specialtyId}/deactivate`,
  );

  // 13. POST /admin/consultation-rooms/{roomId}/reactivate (409 while specialty inactive, then 200 + 404)
  await admin.mutate(
    'post',
    '/admin/consultation-rooms/{roomId}/reactivate',
    409,
    undefined,
    `/admin/consultation-rooms/${roomId}/reactivate`,
  );
  await admin.mutate(
    'post',
    '/admin/consultation-rooms/{roomId}/reactivate',
    404,
    undefined,
    `/admin/consultation-rooms/${randomUUID()}/reactivate`,
  );

  // 14. POST /admin/specialties/{specialtyId}/reactivate (200 + 404)
  await admin.mutate(
    'post',
    '/admin/specialties/{specialtyId}/reactivate',
    200,
    undefined,
    `/admin/specialties/${specialtyId}/reactivate`,
  );
  await admin.mutate(
    'post',
    '/admin/specialties/{specialtyId}/reactivate',
    404,
    undefined,
    `/admin/specialties/${randomUUID()}/reactivate`,
  );

  // Now reactivate consultation room -> 200
  await admin.mutate(
    'post',
    '/admin/consultation-rooms/{roomId}/reactivate',
    200,
    undefined,
    `/admin/consultation-rooms/${roomId}/reactivate`,
  );

  // Confirm 100% coverage of all 14 operations in catalogs-openapi.yaml
  const documentedCatalogOps = Object.entries(catalogsContract.paths).flatMap(([route, methods]) =>
    Object.keys(methods).map((method) => `${method} ${route}`),
  );
  expect(documentedCatalogOps).toHaveLength(14);
  expect(Array.from(observedCatalogOps).sort()).toEqual(documentedCatalogOps.sort());

  // Cross-contract validation: real GET /api/v1/admin/audit-logs responses for all 9 new catalog
  // AuditAction events MUST validate strictly against the extended SPEC-001 auth-openapi.yaml!
  const newAuditActions: AuditAction[] = [
    AuditAction.ESTABLISHMENT_UPDATED,
    AuditAction.SPECIALTY_CREATED,
    AuditAction.SPECIALTY_UPDATED,
    AuditAction.SPECIALTY_DEACTIVATED,
    AuditAction.SPECIALTY_REACTIVATED,
    AuditAction.CONSULTATION_ROOM_CREATED,
    AuditAction.CONSULTATION_ROOM_UPDATED,
    AuditAction.CONSULTATION_ROOM_DEACTIVATED,
    AuditAction.CONSULTATION_ROOM_REACTIVATED,
  ];
  for (const action of newAuditActions) {
    const auditReply = await exchangeWith(
      authValidator,
      observedAuthOps,
      '/admin/audit-logs',
      'get',
      admin.agent.get(`${prefix}/admin/audit-logs?action=${action}&limit=5`),
      200,
    );
    expect(auditReply.body.items.length, `expected events for ${action}`).toBeGreaterThanOrEqual(1);
  }
}, 30_000);
