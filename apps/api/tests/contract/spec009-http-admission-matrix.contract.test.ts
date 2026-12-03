import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import request, { type Test, type Response } from 'supertest';
import { afterAll, beforeAll, beforeEach, expect, it, vi, type MockInstance } from 'vitest';
import { createApp, type CreatedApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { createDatabaseContext } from '../../src/shared/db/prisma.js';
import { createLogger } from '../../src/shared/observability/logger.js';
import { hashPassword } from '../../src/shared/security/password.js';
import { seedSyntheticData } from '../../prisma/seeds/synthetic.seed.js';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import { AuthLevel } from '../../src/generated/prisma/client.js';
import type { HttpWorkToken } from '../../src/shared/db/resource-admission.js';

const repo = path.resolve(import.meta.dirname, '../../../..');
const load: (text: string) => unknown = createRequire(import.meta.url)('js-yaml').load;
type Ref = { $ref: string };
type Reply = {
  headers?: Record<string, unknown>;
  content?: Record<
    string,
    { schema: Record<string, unknown>; examples?: Record<string, { value: { code: string } }> }
  >;
};
type Operation = { operationId: string; responses: Record<string, Reply | Ref> };
type Contract = {
  servers?: { url: string }[];
  paths: Record<string, Record<string, Operation>>;
  components: {
    schemas: Record<string, Record<string, unknown>>;
    responses?: Record<string, Reply>;
  };
};
const files = [
  '001-auth-roles/contracts/auth-openapi.yaml',
  '002-hra-catalogs/contracts/catalogs-openapi.yaml',
  '003-medical-schedules/contracts/schedules-openapi.yaml',
  '004-appointment-booking/contracts/appointments-openapi.yaml',
  '005-hospital-referrals/contracts/referrals-openapi.yaml',
  '006-patient-portal/contracts/patient-portal-openapi.yaml',
  '007-notifications/contracts/notifications-openapi.json',
  '008-reports-audit/contracts/reports-openapi.json',
];
const docs = files.map(
  (file) => load(readFileSync(path.join(repo, 'specs', file), 'utf8')) as Contract,
);
const methods = ['get', 'post', 'put', 'patch', 'delete'];
const entries = docs.flatMap((doc, contract) =>
  Object.entries(doc.paths).flatMap(([uri, item]) =>
    Object.entries(item)
      .filter(([method]) => methods.includes(method))
      .map(([method, op]) => ({
        method: method.toUpperCase(),
        uri: (doc.servers?.[0]?.url ?? '') + uri,
        op,
        doc,
        contract,
      })),
  ),
);
const text = readFileSync(
  path.join(repo, 'specs/009-cache-and-scaling/contracts/cache-performance.md'),
  'utf8',
);
const matrix = [
  ...text.matchAll(
    /^\| \[0\d\d\].*?\| (GET|POST|PUT|PATCH|DELETE) \| `([^`]+)` \| (\w+) \| (N|R|RF|RA|H|Q) \|/gm,
  ),
].map((match) => ({ method: match[1]!, uri: match[2]!, id: match[3]!, profile: match[4]! }));
function resolveReply(doc: Contract, reply: Reply | Ref): Reply {
  if ('$ref' in reply) {
    const name = reply.$ref.replace('#/components/responses/', '');
    const found = doc.components.responses?.[name];
    if (!found) throw new Error('Missing local reply ' + name);
    return found;
  }
  return reply;
}
function concrete(uri: string) {
  return uri
    .replaceAll('{family}', 'appointments')
    .replaceAll('{dimension}', 'specialty')
    .replaceAll('{action}', 'appointments_read')
    .replace(/\{[^}]+\}/g, '12345678-1234-4234-8234-123456789abc');
}
function expectedCode(profile: string) {
  return ['R', 'RF', 'RA'].includes(profile) ? 'REPORT_UNAVAILABLE' : 'SERVICE_UNAVAILABLE';
}

it('matches 109 canonical entries / 107 unique operations and preserves both consent duplicates', () => {
  expect(entries).toHaveLength(109);
  expect(matrix).toHaveLength(107);
  expect(docs.map((_doc, i) => entries.filter((e) => e.contract === i).length)).toEqual([
    18, 14, 17, 14, 22, 8, 5, 11,
  ]);
  const counts = new Map<string, number>();
  for (const e of entries) {
    const key = e.method + ' ' + e.uri;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  expect(counts.size).toBe(107);
  expect(
    [...counts]
      .filter(([, n]) => n === 2)
      .map(([key]) => key)
      .sort(),
  ).toEqual([
    'GET /api/v1/patient-portal/notification-consent',
    'PUT /api/v1/patient-portal/notification-consent',
  ]);
  for (const row of matrix)
    expect(
      entries.some(
        (e) => e.method === row.method && e.uri === row.uri && e.op.operationId === row.id,
      ),
      row.id,
    ).toBe(true);
});

it.each(entries.filter((e) => e.uri.startsWith('/api/v1')))(
  'formalizes early 503 for $op.operationId (contract $contract)',
  ({ op, doc, uri, method }) => {
    expect(op.responses['503'], op.operationId).toBeDefined();
    const reply = resolveReply(doc, op.responses['503']!);
    expect(Object.keys(reply.headers ?? {})).toEqual(
      expect.arrayContaining(['Retry-After', 'Cache-Control', 'X-Correlation-Id']),
    );
    const profile = matrix.find((m) => m.uri === uri && m.method === method)!.profile;
    expect(reply.content?.['application/json']?.examples?.spec009Admission?.value.code).toBe(
      expectedCode(profile),
    );
  },
);

let created: CreatedApp,
  db: ReturnType<typeof createDatabaseContext>,
  server: Server,
  url: string,
  validCookie: string,
  csrfCookie: string,
  csrfToken: string;
let held: HttpWorkToken[] = [];
let finishFixture: (() => void) | undefined;
let fixtureJob: Promise<void>;
let fixtureError: unknown;
let sessionSpy: MockInstance<CreatedApp['services']['sessionService']['validateSession']>;
let auditSpy: MockInstance<
  CreatedApp['services']['auditRepository']['recordNonSuccessIndependent']
>;
let connectSpy: MockInstance<typeof db.pool.connect>;
const sqlKinds: (string | undefined)[] = [];
function call(method: string, uri: string): Test {
  const address = server.address();
  if (
    !server.listening ||
    !address ||
    typeof address === 'string' ||
    address.address !== '127.0.0.1' ||
    url !== `http://127.0.0.1:${address.port}` ||
    address.port < 49152
  )
    throw new Error('Exclusive HTTP listener not established');
  const agent = request(url);
  return agent[
    method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete' | 'head' | 'options'
  ](uri);
}
async function saturate() {
  held = await Promise.all(Array.from({ length: 256 }, () => db.resources!.acquireHttp()));
}
async function withCapacity<T>(work: () => Promise<T>): Promise<T> {
  for (const token of held) token.finish();
  held = [];
  try {
    return await work();
  } finally {
    await saturate();
  }
}
function envelope(reply: Response, code: string, correlation: string) {
  expect(reply.status).toBe(503);
  expect(reply.headers['retry-after']).toBe('1');
  expect(reply.headers['cache-control']).toBe('no-store');
  expect(reply.headers['x-correlation-id']).toBe(correlation);
  expect(reply.headers['content-type']).toMatch(/^application\/json/);
  expect(Object.keys(reply.body).sort()).toEqual(['code', 'correlationId', 'message']);
  expect(reply.body).toMatchObject({ code, correlationId: correlation });
  expect(typeof reply.body.message).toBe('string');
}
beforeAll(async () => {
  let ready!: () => void, failed!: (error: unknown) => void;
  const started = new Promise<void>((resolve, reject) => {
    ready = resolve;
    failed = reject;
  });
  const ending = new Promise<void>((resolve) => {
    finishFixture = resolve;
  });
  fixtureJob = withSpec009GenerationDatabase(
    async (f) => {
      await f.migrate(false);
      db = createDatabaseContext(f.connection, {
        resources: {
          runId: f.runId,
          instanceId: randomUUID(),
          verifyClosed: async (identity) =>
            (
              await f.client.query(
                'SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND backend_start=$2::timestamptz AND application_name=$3',
                [identity.pid, identity.backendStart, identity.applicationName],
              )
            ).rowCount === 0,
        },
      });
      try {
        await db.resources!.scope('foreground', () => seedSyntheticData(db.prisma));
        const env = parseEnv({
          NODE_ENV: 'test',
          DATABASE_URL: f.connection,
          COOKIE_SECURE: 'false',
          CSRF_SECRET: 'spec009-synthetic-only-csrf-key-'.repeat(2),
          MFA_ENCRYPTION_KEY: 'a'.repeat(64),
          REPORT_SEAL_KEY: 'b'.repeat(64),
        });
        created = createApp({ db, env, logger: createLogger({ level: 'silent' }) });
        const passwordHash = await hashPassword('Synthetic-Spec009-only-password!');
        const patient = await db.resources!.scope('foreground', () =>
          db.prisma.digitalAccount.create({
            data: {
              email: 'spec009-matrix@synthetic.hra.local',
              passwordHash,
              status: 'ACTIVE',
              contactVerifiedAt: new Date(),
              accountRoles: { create: { role: { connect: { code: 'PACIENTE' } } } },
            },
          }),
        );
        const session = await db.resources!.scope('foreground', () =>
          created.services.sessionService.createSession({
            accountId: patient.id,
            authLevel: AuthLevel.STANDARD,
          }),
        );
        validCookie = created.services.authzDeps.sessionCookieName + '=' + session.rawToken;
        const target = f.httpTarget;
        if (!target || target.runId !== f.runId || target.host !== '127.0.0.1')
          throw new Error('Frozen explicit HTTP target required');
        server = createServer(created.app);
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(target.port, target.host, resolve);
        });
        url = `http://${target.host}:${target.port}`;
        const csrf = await call('GET', '/api/v1/auth/csrf-token').set('Cookie', validCookie);
        expect(csrf.status).toBe(200);
        csrfToken = csrf.body.csrfToken as string;
        const cookies = csrf.headers['set-cookie'] as unknown as string[];
        csrfCookie = [validCookie, ...cookies.map((cookie) => cookie.split(';')[0])].join('; ');
        await saturate();
        sessionSpy = vi.spyOn(created.services.sessionService, 'validateSession');
        auditSpy = vi.spyOn(created.services.auditRepository, 'recordNonSuccessIndependent');
        const native = db.pool.connect.bind(db.pool);
        connectSpy = vi.spyOn(db.pool, 'connect').mockImplementation(((...args: unknown[]) => {
          sqlKinds.push(db.resources!.current()?.kind);
          return Reflect.apply(native, db.pool, args);
        }) as typeof db.pool.connect);
        ready();
        await ending;
      } finally {
        for (const token of held) token.finish();
        held = [];
        sessionSpy?.mockRestore();
        auditSpy?.mockRestore();
        connectSpy?.mockRestore();
        if (server?.listening)
          await new Promise<void>((resolve, reject) => {
            server.close((error) => (error ? reject(error) : resolve()));
            server.closeAllConnections();
          });
        await created?.drainBackgroundWork();
        await db.disconnect();
      }
    },
    { http: true },
  ).catch((error) => {
    fixtureError = error;
    failed(error);
  });
  await started;
}, 120000);
afterAll(async () => {
  finishFixture?.();
  await fixtureJob;
  if (fixtureError) throw fixtureError;
}, 120000);
beforeEach(() => {
  sqlKinds.length = 0;
  sessionSpy?.mockClear();
  auditSpy?.mockClear();
});

it.each(matrix.filter((row) => !['H', 'Q'].includes(row.profile)))(
  'admission[$id] rejects before parsers/session/foreground with actor null',
  async ({ method, uri, profile }) => {
    const correlation = randomUUID();
    const reply = await call(method, concrete(uri))
      .set('X-Correlation-Id', correlation)
      .set('Cookie', validCookie)
      .set('Content-Type', 'application/json')
      .send('{');
    envelope(reply, expectedCode(profile), correlation);
    expect(reply.headers['set-cookie']).toBeUndefined();
    expect(sessionSpy.mock.calls.length).toBe(0);
    expect(sqlKinds.every((kind) => kind === 'independent')).toBe(true);
    for (const [input] of auditSpy.mock.calls) expect(input.actorAccountId ?? null).toBeNull();
    if (['R', 'RF', 'RA'].includes(profile)) expect(auditSpy).toHaveBeenCalled();
  },
  10000,
);

it('baseline: health and reserved readiness remain available while HTTP admission is full', async () => {
  expect((await call('GET', '/health')).status).toBe(200);
  expect((await call('GET', '/ready')).status).toBe(200);
  expect(sqlKinds).toEqual(['readiness']);
});
it('baseline: HEAD authorized and denied keep GET status/headers without a body', async () =>
  withCapacity(async () => {
    const allowed = await call('HEAD', '/api/v1/catalogs/specialties').set('Cookie', validCookie);
    expect(allowed.status).toBe(200);
    expect(allowed.text).toBeUndefined();
    const denied = await call('HEAD', '/api/v1/catalogs/specialties');
    expect(denied.status).toBe(401);
    expect(denied.text).toBeUndefined();
  }));
it('HEAD under saturation has GET capacity headers without running session context', async () => {
  const before = created.metrics.snapshot();
  const old = before.series.find(
    (row) => row.operation === 'API.V1.CATALOGS.SPECIALTIES' && row.method === 'GET',
  )!.completed;
  const reply = await call('HEAD', '/api/v1/catalogs/specialties').set('Cookie', validCookie);
  expect(reply.status).toBe(503);
  expect(reply.headers['retry-after']).toBe('1');
  const after = created.metrics.snapshot();
  const count = after.series.find(
    (row) => row.operation === 'API.V1.CATALOGS.SPECIALTIES' && row.method === 'GET',
  )!.completed;
  expect(count).toBe(before.windowStart === after.windowStart ? old + 1 : 1);
  expect(reply.text).toBeUndefined();
  expect(sessionSpy.mock.calls.length).toBe(0);
});
it('baseline: CORS-handled OPTIONS finishes before G without SQL', async () => {
  const reply = await call('OPTIONS', '/api/v1/appointments')
    .set('Origin', created.services.env.WEB_BASE_URL)
    .set('Access-Control-Request-Method', 'POST')
    .set('Cookie', validCookie);
  expect(reply.status).toBe(204);
  expect(sqlKinds).toEqual([]);
  expect(sessionSpy.mock.calls.length).toBe(0);
});
it.each([undefined, 'https://not-allowed.invalid'])(
  'OPTIONS that continues through CORS uses G (origin %s)',
  async (origin) => {
    const correlation = randomUUID();
    let pending = call('OPTIONS', '/api/v1/catalogs/specialties')
      .set('Cookie', validCookie)
      .set('X-Correlation-Id', correlation);
    if (origin) pending = pending.set('Origin', origin);
    envelope(await pending, 'SERVICE_UNAVAILABLE', correlation);
    expect(sessionSpy.mock.calls.length).toBe(0);
    expect(sqlKinds).toEqual([]);
  },
);
it('baseline: continuing OPTIONS preserves its prior route result when capacity is available', async () =>
  withCapacity(async () => {
    const reply = await call('OPTIONS', '/api/v1/catalogs/specialties').set('Cookie', validCookie);
    expect(reply.status).toBe(200);
    expect(sessionSpy).toHaveBeenCalled();
  }));
const prohibited = [
  ['POST', '/api/v1/admin/establishment'],
  ['DELETE', '/api/v1/admin/establishment'],
  ['DELETE', '/api/v1/admin/specialties/12345678-1234-4234-8234-123456789abc'],
  ['DELETE', '/api/v1/admin/consultation-rooms/12345678-1234-4234-8234-123456789abc'],
];
it.each(prohibited)(
  'prohibited %s %s is capacity-controlled before CSRF/authentication',
  async (method, uri) => {
    const correlation = randomUUID();
    envelope(
      await call(method!, uri!).set('Cookie', validCookie).set('X-Correlation-Id', correlation),
      'SERVICE_UNAVAILABLE',
      correlation,
    );
    expect(sessionSpy.mock.calls.length).toBe(0);
  },
);
it.each(prohibited)(
  'baseline: prohibited %s %s keeps 403 FORBIDDEN and its audit',
  async (method, uri) =>
    withCapacity(async () => {
      const reply = await call(method!, uri!)
        .set('Cookie', csrfCookie)
        .set('X-CSRF-Token', csrfToken)
        .set('Origin', created.services.env.WEB_BASE_URL)
        .send({});
      expect(reply.status).toBe(403);
      expect(reply.body.code).toBe('FORBIDDEN');
      expect(auditSpy.mock.calls.some(([input]) => input.action === 'AUTHORIZATION_DENIED')).toBe(
        true,
      );
    }),
);
it.each([
  '/api/v1/admin/audit-logs',
  '/api/v1/admin/audit-logs/12345678-1234-4234-8234-123456789abc',
])('audit mutator %s cannot bypass G without CSRF', async (uri) => {
  const correlation = randomUUID();
  envelope(
    await call('DELETE', uri).set('Cookie', validCookie).set('X-Correlation-Id', correlation),
    'SERVICE_UNAVAILABLE',
    correlation,
  );
  expect(sessionSpy.mock.calls.length).toBe(0);
});
it('baseline: audit mutation without CSRF keeps FORBIDDEN and AUDIT_MUTATION_DENIED', async () =>
  withCapacity(async () => {
    const reply = await call('DELETE', '/api/v1/admin/audit-logs').set('Cookie', validCookie);
    expect(reply.status).toBe(403);
    expect(reply.body.code).toBe('FORBIDDEN');
    expect(
      auditSpy.mock.calls.some(([input]) => input.reasonCode === 'AUDIT_MUTATION_DENIED'),
    ).toBe(true);
  }));
it('unknown API URI is rejected by G before a valid cookie can query SQL', async () => {
  const correlation = randomUUID();
  envelope(
    await call('GET', '/api/v1/spec009-unknown-route')
      .set('Cookie', validCookie)
      .set('X-Correlation-Id', correlation),
    'SERVICE_UNAVAILABLE',
    correlation,
  );
  expect(sessionSpy.mock.calls.length).toBe(0);
  expect(sqlKinds).toEqual([]);
});
it('baseline: unknown API URI keeps NOT_FOUND with capacity available', async () =>
  withCapacity(async () => {
    const reply = await call('GET', '/api/v1/spec009-unknown-route').set('Cookie', validCookie);
    expect(reply.status).toBe(404);
    expect(reply.body.code).toBe('NOT_FOUND');
  }));

it(
  'foreground checkout exhaustion is capacity503 and never an abuse429 or a hidden500',
  async () =>
    withCapacity(async () => {
      const leases = [];
      try {
        for (let i = 0; i < 17; i++)
          leases.push(await db.resources!.scope('foreground', () => db.pool.connect()));
        const correlation = randomUUID();
        const reply = await call('GET', '/api/v1/catalogs/specialties')
          .set('Cookie', validCookie)
          .set('X-Correlation-Id', correlation);
        envelope(reply, 'SERVICE_UNAVAILABLE', correlation);
        expect(
          auditSpy.mock.calls.some(([input]) => input.action === 'ABUSE_LIMIT_TRIGGERED'),
        ).toBe(false);
      } finally {
        for (const lease of leases) lease.release();
      }
    }),
  15000,
);

it.each(['/api/v1/auth/register', '/api/v1/admin/reports/appointments/export'])(
  'G precedes the body size parser for %s',
  async (uri) => {
    const correlation = randomUUID();
    const code = uri.includes('/reports/') ? 'REPORT_UNAVAILABLE' : 'SERVICE_UNAVAILABLE';
    envelope(
      await call('POST', uri)
        .set('Cookie', validCookie)
        .set('X-Correlation-Id', correlation)
        .send({ synthetic: 'x'.repeat(70000) }),
      code,
      correlation,
    );
    expect(sessionSpy.mock.calls.length).toBe(0);
    expect(sqlKinds.every((kind) => kind === 'independent')).toBe(true);
  },
);
it('queue admission preserves the report deadline created before G rather than restarting eight seconds', async () => {
  const nativeAcquire = db.resources!.acquireHttp.bind(db.resources);
  const nativeWith = db.resources!.withHttp.bind(db.resources);
  let reached!: () => void;
  const queued = new Promise<void>((resolve) => {
    reached = resolve;
  });
  let original: number | undefined, admitted: number | undefined;
  const acquire = vi.spyOn(db.resources!, 'acquireHttp').mockImplementation((options) => {
    original = options?.deadline;
    const result = nativeAcquire(options);
    reached();
    return result;
  });
  const withHttp = vi.spyOn(db.resources!, 'withHttp').mockImplementation(((
    ...args: Parameters<typeof nativeWith>
  ) => {
    admitted = args[2]?.deadline;
    return Reflect.apply(nativeWith, db.resources, args);
  }) as typeof nativeWith);
  let freed = false;
  try {
    const response = call('GET', '/api/v1/admin/reports/appointments')
      .set('Cookie', validCookie)
      .then((reply) => reply);
    await queued;
    expect(db.resources!.snapshot().http.waiting).toBe(1);
    held.pop()!.finish();
    freed = true;
    expect((await response).body.code).toBe('MFA_REQUIRED');
    expect(typeof original).toBe('number');
    expect(admitted).toBe(original);
  } finally {
    acquire.mockRestore();
    withHttp.mockRestore();
    if (freed) held.push(await db.resources!.acquireHttp());
  }
});

async function withFullAudit<T>(work: () => Promise<T>): Promise<T> {
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const channel = db.independent!;
  const pending = [
    channel.run('A', 'matrix-audit-0', async () => {
      await barrier;
    }),
  ];
  for (let i = 1; i < 256; i++) pending.push(channel.run('A', `matrix-audit-${i}`, async () => {}));
  const settled = Promise.allSettled(pending);
  try {
    return await work();
  } finally {
    release();
    await settled;
  }
}
it.each([
  ['GET', '/api/v1/catalogs/specialties', false, 401, 'UNAUTHENTICATED'],
  ['GET', '/api/v1/catalogs/specialties?limit=0', true, 400, 'VALIDATION_ERROR'],
  ['DELETE', '/api/v1/admin/audit-logs', true, 403, 'FORBIDDEN'],
] as const)(
  'preserves a decided %s %s rejection when A is full',
  async (method, uri, cookie, status, code) =>
    withCapacity(() =>
      withFullAudit(async () => {
        const correlation = randomUUID();
        let pending = call(method, uri).set('X-Correlation-Id', correlation);
        if (cookie) pending = pending.set('Cookie', validCookie);
        const reply = await pending;
        expect(reply.status).toBe(status);
        expect(reply.body.code).toBe(code);
        const count = await db.prisma.securityAuditLog.count({
          where: { correlationId: correlation },
        });
        expect(count).toBe(0);
      }),
    ),
  15000,
);
it(
  'keeps a decided abuse429 distinct from capacity even when its independent audit cannot enter',
  async () =>
    withCapacity(async () => {
      const input = { policy: 'login' as const, subjectKey: 'ip:127.0.0.1' };
      try {
        const first = await created.services.abuseProtection.consumeAttempt(input);
        for (let i = 0; i < first.threshold; i++)
          await created.services.abuseProtection.consumeAttempt(input);
        await withFullAudit(async () => {
          const reply = await call('POST', '/api/v1/auth/login')
            .set('Cookie', csrfCookie)
            .set('X-CSRF-Token', csrfToken)
            .set('Origin', created.services.env.WEB_BASE_URL)
            .send({
              email: 'spec009-matrix@synthetic.hra.local',
              password: 'Synthetic-Spec009-only-password!',
            });
          expect(reply.status).toBe(429);
          expect(reply.body.code).toBe('ABUSE_LIMIT_TRIGGERED');
          expect(Number(reply.headers['retry-after'])).toBeGreaterThan(0);
        });
      } finally {
        await created.services.abuseProtection.reset('login', input.subjectKey);
      }
    }),
  15000,
);
