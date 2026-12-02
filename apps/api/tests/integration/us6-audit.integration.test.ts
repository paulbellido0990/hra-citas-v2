import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { seedSyntheticData } from '../../prisma/seeds/synthetic.seed.js';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import type { AuthLevel, RoleCode } from '../../src/generated/prisma/client.js';
import { createDatabaseContext } from '../../src/shared/db/prisma.js';

const root = path.resolve(import.meta.dirname, '../../../..');
dotenv.config({ path: path.join(root, '.env') });
const name = 'hra_test_audit_query_' + randomBytes(8).toString('hex');
const url = new URL(process.env.DATABASE_URL!);
url.searchParams.delete('schema');
url.pathname = '/postgres';
const admin = new Client({ connectionString: url.href });
url.pathname = '/' + name;
const origin = 'http://127.0.0.1:5173';
const env = parseEnv({
  ...process.env,
  DATABASE_URL: url.href,
  NODE_ENV: 'test',
  COOKIE_SECURE: 'false',
  WEB_BASE_URL: origin,
});
const db = createDatabaseContext(url.href);
const app = createApp({ env, db });
const prisma = db.prisma;
const endpoint = '/api/v1/admin/audit-logs';

beforeAll(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE "${name}"`);
  execFileSync(
    process.execPath,
    [path.join(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'],
    {
      cwd: path.join(root, 'apps/api'),
      env: { ...process.env, DATABASE_URL: url.href },
      stdio: 'pipe',
    },
  );
  await seedSyntheticData(prisma);
}, 30_000);

afterAll(async () => {
  try {
    await app.drainBackgroundWork();
    await db.disconnect();
    await admin.query(`DROP DATABASE IF EXISTS "${name}"`);
  } finally {
    await admin.end();
  }
});

async function browser(
  local: string,
  role: RoleCode = 'ADMIN_SEGURIDAD',
  level: AuthLevel = 'MFA_VERIFIED',
) {
  const assigned = await prisma.role.findUniqueOrThrow({ where: { code: role } });
  const account = await prisma.digitalAccount.create({
    data: {
      email: local + '@' + env.SYNTHETIC_EMAIL_DOMAIN,
      status: 'ACTIVE',
      passwordHash: 'synthetic-fixture',
      contactVerifiedAt: new Date(),
      mfaStatus: role === 'PACIENTE' ? 'NOT_REQUIRED' : 'ENABLED',
      accountRoles: { create: { roleId: assigned.id } },
    },
  });
  const session = await app.services.sessionService.createSession({
    accountId: account.id,
    authLevel: level,
  });
  const cookie = 'hra_sid=' + session.rawToken;
  return {
    account,
    cookie,
    get: (params: Record<string, string | number> = {}) =>
      request(app.app).get(endpoint).set('Cookie', cookie).query(params),
  };
}

async function event(data: {
  correlationId: string;
  actorAccountId?: string;
  occurredAt: Date;
  action?: 'LOGIN_FAILED' | 'LOGIN_SUCCEEDED';
  outcome?: 'DENIED' | 'SUCCESS';
}) {
  return prisma.securityAuditLog.create({
    data: { targetResource: 'session', action: 'LOGIN_FAILED', outcome: 'DENIED', ...data },
  });
}

it('combines all filters, projects only AuditLogItem and records filter names without values', async () => {
  const auditor = await browser('filters-admin');
  const other = await browser('filters-other', 'PACIENTE', 'STANDARD');
  const correlationId = randomUUID();
  const selected = await prisma.securityAuditLog.create({
    data: {
      correlationId,
      actorAccountId: auditor.account.id,
      action: 'LOGIN_FAILED',
      outcome: 'DENIED',
      occurredAt: new Date('2026-01-01T12:00:00Z'),
      targetResource: 'session',
      targetId: randomUUID(),
      reasonCode: 'INVALID_CREDENTIALS',
      ipAddress: '192.0.2.8',
      metadata: { password: 'synthetic-redaction-sentinel' },
    },
  });
  const common = {
    correlationId,
    actorAccountId: auditor.account.id,
    occurredAt: selected.occurredAt,
  };
  await Promise.all([
    event({ ...common, actorAccountId: other.account.id }),
    event({ ...common, action: 'LOGIN_SUCCEEDED', outcome: 'SUCCESS' }),
    event({ ...common, outcome: 'SUCCESS' }),
    event({ ...common, correlationId: randomUUID() }),
    event({ ...common, occurredAt: new Date('2025-12-31T23:59:59Z') }),
    event({ ...common, occurredAt: new Date('2026-01-02T00:00:01Z') }),
  ]);
  const result = await auditor
    .get({
      from: '2026-01-01T01:00:00+01:00',
      to: '2026-01-02T00:00:00Z',
      action: 'LOGIN_FAILED',
      outcome: 'DENIED',
      actorAccountId: auditor.account.id,
      correlationId,
    })
    .expect(200);
  expect(result.headers['cache-control']).toBe('no-store');
  expect(result.body.nextCursor).toBeNull();
  expect(result.body.items).toEqual([
    {
      id: selected.id,
      occurredAt: expect.any(String),
      correlationId,
      actorAccountId: auditor.account.id,
      action: 'LOGIN_FAILED',
      targetResource: 'session',
      targetId: selected.targetId,
      outcome: 'DENIED',
      reasonCode: 'INVALID_CREDENTIALS',
    },
  ]);
  expect(JSON.stringify(result.body)).not.toContain('synthetic-redaction-sentinel');
  expect(
    await prisma.securityAuditLog.findFirst({
      where: { correlationId: result.headers['x-correlation-id'], action: 'AUDIT_LOG_QUERIED' },
      select: { actorAccountId: true, outcome: true, metadata: true },
    }),
  ).toEqual({
    actorAccountId: auditor.account.id,
    outcome: 'SUCCESS',
    metadata: {
      scope: 'audit',
      filterFields: ['from', 'to', 'actorAccountId', 'action', 'outcome', 'correlationId'],
      resultCount: 1,
    },
  });
});

it('pages precisely across tied and sub-millisecond timestamps while new events are inserted', async () => {
  const auditor = await browser('cursor-admin');
  const correlationId = randomUUID();
  const ids = ['9', '1', '8', '7', '5'].map(
    (digit) => '00000000-0000-4000-8000-00000000000' + digit,
  );
  async function insert(id: string, instant: string) {
    await db.pool.query(
      'INSERT INTO security_audit_logs (id,correlation_id,occurred_at,action,target_resource,outcome) VALUES ($1,$2,$3,$4,$5,$6)',
      [id, correlationId, instant, 'LOGIN_FAILED', 'session', 'DENIED'],
    );
  }
  for (const [index, fraction] of ['000004', '000003', '000002', '000002', '000001'].entries()) {
    await insert(ids[index]!, '2026-02-01T00:00:00.' + fraction + 'Z');
  }
  const filter = { correlationId, limit: 2 };
  const first = (await auditor.get(filter).expect(200)).body;
  expect(first.items.map(({ id }: { id: string }) => id)).toEqual(ids.slice(0, 2));
  expect(first.nextCursor).toBe(ids[1]);
  const newest = randomUUID();
  const visibleAfterCursor = randomUUID();
  await Promise.all([
    insert(newest, '2026-02-01T00:00:00.000005Z'),
    insert(visibleAfterCursor, '2026-01-31T23:59:59.999999Z'),
  ]);
  const second = (await auditor.get({ ...filter, cursor: first.nextCursor }).expect(200)).body;
  expect(second.items.map(({ id }: { id: string }) => id)).toEqual(ids.slice(2, 4));
  expect(second.nextCursor).toBe(ids[3]);
  const final = (await auditor.get({ ...filter, cursor: second.nextCursor }).expect(200)).body;
  expect(final.items.map(({ id }: { id: string }) => id)).toEqual([ids[4], visibleAfterCursor]);
  expect(final.nextCursor).toBeNull();
  expect((await auditor.get(filter).expect(200)).body.items[0].id).toBe(newest);
  await auditor.get({ ...filter, cursor: randomUUID() }).expect(400);
  await auditor
    .get({ ...filter, cursor: first.nextCursor, correlationId: randomUUID() })
    .expect(400);
});

it('filters and pages SPEC-008 audit evidence without projecting report metadata', async () => {
  const auditor = await browser('spec008-audit-admin');
  const correlationId = randomUUID();
  await prisma.securityAuditLog.createMany({
    data: [
      { action: 'OBSERVABILITY_QUERIED', occurredAt: new Date('2026-12-02T12:00:02Z') },
      { action: 'REPORT_QUERIED', occurredAt: new Date('2026-12-02T12:00:01Z') },
      { action: 'REPORT_QUERIED', occurredAt: new Date('2026-12-02T12:00:00Z') },
    ].map(({ action, occurredAt }) => ({
      action: action as 'OBSERVABILITY_QUERIED' | 'REPORT_QUERIED',
      occurredAt,
      targetResource: 'reports',
      outcome: 'SUCCESS',
      actorAccountId: auditor.account.id,
      correlationId,
      metadata: { scope: 'reports', reportCount: 3 },
    })),
  });
  const params = { action: 'REPORT_QUERIED', correlationId, limit: 1 };
  const first = (await auditor.get(params).expect(200)).body;
  const second = (await auditor.get({ ...params, cursor: first.nextCursor }).expect(200)).body;
  expect(first.items).toHaveLength(1);
  expect(second.items).toHaveLength(1);
  expect(second.nextCursor).toBeNull();
  expect(first.items[0].id).not.toBe(second.items[0].id);
  for (const result of [first, second]) {
    expect(result.items[0]).toMatchObject({ correlationId, action: 'REPORT_QUERIED' });
    expect(result.items[0]).not.toHaveProperty('metadata');
    expect(result.items[0]).not.toHaveProperty('ipAddress');
  }
});

it('defaults to 50, supports empty results and rejects invalid filters or limits', async () => {
  const auditor = await browser('limits-admin');
  const key = randomUUID();
  await prisma.securityAuditLog.createMany({
    data: Array.from({ length: 51 }, () => ({
      correlationId: key,
      action: 'LOGIN_FAILED',
      outcome: 'DENIED',
      targetResource: 'session',
    })),
  });
  const page = (await auditor.get({ correlationId: key }).expect(200)).body;
  expect(page.items).toHaveLength(50);
  expect(
    (await auditor.get({ correlationId: key, cursor: page.nextCursor, limit: 100 }).expect(200))
      .body.items,
  ).toHaveLength(1);
  expect((await auditor.get({ correlationId: randomUUID() }).expect(200)).body).toEqual({
    items: [],
    nextCursor: null,
  });
  const invalidFilters: Record<string, string | number>[] = [
    { limit: 0 },
    { limit: 101 },
    { limit: '1.5' },
    { correlationId: 'invalid' },
    { from: '2026-01-02T00:00:00Z', to: '2026-01-01T00:00:00Z' },
    { action: 'UNKNOWN' },
    { password: 'synthetic-sentinel' },
  ];
  for (const filter of invalidFilters) {
    await auditor.get(filter).expect(400);
  }
});

it('denies unauthenticated, unprivileged and pending sessions and audits forbidden writes', async () => {
  const auditor = await browser('writes-admin');
  const ordinary = await browser('writes-patient', 'PACIENTE', 'STANDARD');
  const pending = await browser('writes-pending', 'ADMIN_SEGURIDAD', 'MFA_PENDING');
  await request(app.app).get(endpoint).expect(401);
  await ordinary.get().expect(403);
  await pending.get().expect(401);
  const row = await event({ correlationId: randomUUID(), occurredAt: new Date() });
  for (const method of ['post', 'put', 'patch', 'delete'] as const) {
    const denied = await request(app.app)
      [method](endpoint + '/' + row.id)
      .set('Cookie', auditor.cookie)
      .send({ password: 'synthetic-write-sentinel' })
      .expect(403);
    const audit = await prisma.securityAuditLog.findFirstOrThrow({
      where: { correlationId: denied.headers['x-correlation-id'], action: 'AUTHORIZATION_DENIED' },
    });
    expect(audit).toMatchObject({
      actorAccountId: auditor.account.id,
      targetResource: 'security_audit',
      outcome: 'DENIED',
    });
    expect(JSON.stringify(audit)).not.toContain('synthetic-write-sentinel');
  }
  const anonymous = await request(app.app).delete(endpoint).expect(403);
  expect(
    await prisma.securityAuditLog.findFirst({
      where: {
        correlationId: anonymous.headers['x-correlation-id'],
        action: 'AUTHORIZATION_DENIED',
        actorAccountId: null,
        targetResource: 'security_audit',
      },
    }),
  ).not.toBeNull();
  expect(await prisma.securityAuditLog.findUnique({ where: { id: row.id } })).toEqual(row);
});

it('rejects SQL UPDATE and DELETE and persists failure independently after read audit rollback', async () => {
  const auditor = await browser('rollback-admin');
  const row = await event({ correlationId: randomUUID(), occurredAt: new Date() });
  for (const sql of [
    "UPDATE security_audit_logs SET reason_code = 'SYNTHETIC_CHANGE' WHERE id = $1",
    'DELETE FROM security_audit_logs WHERE id = $1',
  ]) {
    await expect(db.pool.query(sql, [row.id])).rejects.toMatchObject({
      code: 'P0001',
      message: 'security_audit_logs is append-only',
    });
  }
  const real = app.services.auditRepository.recordSuccessInTransaction.bind(
    app.services.auditRepository,
  );
  const mock = vi
    .spyOn(app.services.auditRepository, 'recordSuccessInTransaction')
    .mockImplementation(async (tx, input) => {
      await real(tx, input);
      throw new Error('Synthetic post-insert failure');
    });
  try {
    const failed = await auditor.get({ correlationId: row.correlationId }).expect(500);
    expect(
      await prisma.securityAuditLog.findMany({
        where: { correlationId: failed.headers['x-correlation-id'] },
        select: { action: true, outcome: true },
      }),
    ).toEqual([{ action: 'AUDIT_LOG_QUERIED', outcome: 'FAILED' }]);
  } finally {
    mock.mockRestore();
  }
  expect(await prisma.securityAuditLog.findUnique({ where: { id: row.id } })).toEqual(row);
});

it('revalidates a permission withdrawn while waiting for the account lock', async () => {
  const auditor = await browser('race-admin');
  const role = await prisma.role.findUniqueOrThrow({ where: { code: 'ADMIN_SEGURIDAD' } });
  const permission = await prisma.permission.findFirstOrThrow({
    where: { resource: 'security_audit', action: 'read' },
  });
  const locker = await db.pool.connect();
  let query: PromiseLike<{ status: number; headers: Record<string, unknown> }> | undefined;
  try {
    await locker.query('BEGIN');
    await locker.query('SELECT id FROM digital_accounts WHERE id = $1::uuid FOR UPDATE', [
      auditor.account.id,
    ]);
    query = auditor.get().then((response) => response);
    await vi.waitFor(
      async () => {
        const { rows } = await db.pool.query<{ waiting: boolean }>(
          "SELECT EXISTS (SELECT FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%ORDER BY id FOR UPDATE%') AS waiting",
        );
        expect(rows[0]?.waiting).toBe(true);
      },
      { timeout: 3000 },
    );
    await locker.query('DELETE FROM role_permissions WHERE role_id = $1 AND permission_id = $2', [
      role.id,
      permission.id,
    ]);
    await locker.query('COMMIT');
    const denied = await query;
    expect(denied.status).toBe(403);
    expect(
      await prisma.securityAuditLog.findMany({
        where: { correlationId: String(denied.headers['x-correlation-id']) },
        select: { action: true, outcome: true },
      }),
    ).toEqual([{ action: 'AUTHORIZATION_DENIED', outcome: 'DENIED' }]);
  } finally {
    try {
      await locker.query('ROLLBACK');
    } finally {
      locker.release();
      if (query) await Promise.allSettled([query]);
      await prisma.rolePermission.upsert({
        where: { roleId_permissionId: { roleId: role.id, permissionId: permission.id } },
        create: { roleId: role.id, permissionId: permission.id },
        update: {},
      });
    }
  }
}, 10000);
