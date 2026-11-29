import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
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
const name = 'hra_test_rbac_' + randomBytes(8).toString('hex');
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
const reason = 'Justificación sintética de prueba';
const rolesPath = (id: string) => 'admin/accounts/' + id + '/roles';
const statusPath = (id: string) => 'admin/accounts/' + id + '/status';
const links = 'admin/hospital-record-links';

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

async function account(local: string, role: RoleCode = 'PACIENTE', pending = false) {
  const linkedRole = await prisma.role.findUniqueOrThrow({ where: { code: role } });
  return prisma.digitalAccount.create({
    data: {
      email: local + '@' + env.SYNTHETIC_EMAIL_DOMAIN,
      passwordHash: 'unused-synthetic-fixture',
      status: pending ? 'PENDING_VERIFICATION' : 'ACTIVE',
      contactVerifiedAt: pending ? null : new Date(),
      mfaStatus: role === 'PACIENTE' ? 'NOT_REQUIRED' : 'ENABLED',
      accountRoles: { create: { roleId: linkedRole.id } },
    },
  });
}

async function client(id: string, level: AuthLevel = 'STANDARD') {
  const created = await app.services.sessionService.createSession({
    accountId: id,
    authLevel: level,
  });
  const cookie = 'hra_sid=' + created.rawToken;
  const csrf = await request(app.app)
    .get('/api/v1/auth/csrf-token')
    .set('Cookie', cookie)
    .expect(200);
  const cookies = [
    cookie,
    ...((csrf.headers['set-cookie'] ?? []) as unknown as string[]).map(
      (value) => value.split(';')[0]!,
    ),
  ].join('; ');
  function get(endpoint: string) {
    return request(app.app)
      .get('/api/v1/' + endpoint)
      .set('Cookie', cookies);
  }
  function send(method: 'post' | 'put' | 'patch', endpoint: string, body: object, key?: string) {
    const pending = request(app.app)
      [method]('/api/v1/' + endpoint)
      .set('Cookie', cookies)
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf.body.csrfToken);
    if (key) pending.set('Idempotency-Key', key);
    return pending.send(body);
  }
  return { get, send, sid: created.session.id };
}
async function record(number: number, synthetic = true) {
  return prisma.hospitalRecord.create({
    data: {
      syntheticDni: String(91000000 + number),
      hraHistoryCode: 'HRA-SYN-' + (1000 + number),
      fullName: 'Registro sintético ' + number,
      isSynthetic: synthetic,
    },
  });
}

it('links via a verified privileged actor and reads only the linked summary as its owner', async () => {
  const admission = await client((await account('admission', 'ADMISION_HRA')).id, 'MFA_VERIFIED');
  const subject = await account('owner');
  const owner = await client(subject.id);
  const stranger = await client((await account('stranger')).id);
  const hra = await record(1);
  await request(app.app)
    .get('/api/v1/hospital-records/' + hra.id)
    .expect(401);
  await owner.get('hospital-records/' + hra.syntheticDni).expect(403);
  await owner.get('hospital-records/' + hra.id).expect(403);
  await admission
    .send('post', links, { accountId: subject.id, dni: hra.syntheticDni, reason })
    .expect(400);
  const body = { accountId: subject.id, hospitalRecordId: hra.id, reason };
  await stranger.send('post', links, body).expect(403);
  await admission.send('post', links, body).expect(201);
  expect((await owner.get('hospital-records/' + hra.id).expect(200)).body).toEqual({
    id: hra.id,
    hraHistoryCode: hra.hraHistoryCode,
    fullName: hra.fullName,
  });
  const denied = await stranger.get('hospital-records/' + hra.id).expect(403);
  expect(
    await prisma.securityAuditLog.count({
      where: { correlationId: denied.headers['x-correlation-id'], action: 'AUTHORIZATION_DENIED' },
    }),
  ).toBe(1);
  await admission.get('hospital-records/' + hra.id).expect(403);
  await owner.get('referring-hospitals/' + hra.id).expect(404);
  const other = await record(2, false);
  await admission.send('post', links, { ...body, hospitalRecordId: other.id }).expect(403);
});

it('requires MFA for administration, forbids self-escalation and revokes on privilege changes', async () => {
  const administrator = await account('admin-roles', 'ADMIN_SEGURIDAD');
  const actor = await client(administrator.id, 'MFA_VERIFIED');
  const pending = await client(administrator.id, 'MFA_PENDING');
  const subject = await account('role-subject');
  const previous = await client(subject.id);
  const put = { roles: ['ADMISION_HRA'], reason };
  await pending.send('put', rolesPath(subject.id), put).expect(401);
  await previous.send('put', rolesPath(subject.id), put).expect(403);
  await actor
    .send('put', rolesPath(administrator.id.toUpperCase()), {
      roles: ['ADMIN_SEGURIDAD', 'ADMISION_HRA'],
      reason,
    })
    .expect(403);
  await actor
    .send('put', rolesPath(subject.id), { roles: ['PACIENTE', 'PACIENTE'], reason })
    .expect(400);
  const changed = await actor.send('put', rolesPath(subject.id), put).expect(200);
  expect(await prisma.digitalAccount.findUnique({ where: { id: subject.id } })).toMatchObject({
    mfaStatus: 'REQUIRED_UNCONFIGURED',
  });
  expect(await prisma.session.findUnique({ where: { id: previous.sid } })).toMatchObject({
    status: 'REVOKED',
    revokedReason: 'ROLE_CHANGED',
  });
  await previous.get('auth/me').expect(401);
  const assignments = await prisma.accountRole.findMany({
    where: { accountId: subject.id },
    include: { role: true },
  });
  expect(assignments).toEqual([
    expect.objectContaining({
      assignedByAccountId: administrator.id,
      role: expect.objectContaining({ code: 'ADMISION_HRA' }),
    }),
  ]);
  expect(
    await prisma.securityAuditLog.count({
      where: {
        action: 'ROLE_ASSIGNMENT_UPDATED',
        correlationId: changed.headers['x-correlation-id'],
      },
    }),
  ).toBe(1);
  await prisma.mfaFactor.create({
    data: {
      accountId: subject.id,
      secretCiphertext: Uint8Array.of(1),
      secretIv: new Uint8Array(12),
      secretAuthTag: new Uint8Array(16),
    },
  });
  const privileged = await client(subject.id, 'MFA_PENDING');
  await actor.send('put', rolesPath(subject.id), { roles: ['PACIENTE'], reason }).expect(200);
  expect(await prisma.digitalAccount.findUnique({ where: { id: subject.id } })).toMatchObject({
    mfaStatus: 'NOT_REQUIRED',
  });
  expect(await prisma.mfaFactor.count({ where: { accountId: subject.id } })).toBe(0);
  await privileged.get('auth/me').expect(401);
});

it('enforces state transitions and rolls back revocation when success audit fails', async () => {
  const actor = await client((await account('admin-state', 'ADMIN_SEGURIDAD')).id, 'MFA_VERIFIED');
  const subject = await account('state-subject');
  const pending = await account('not-verified', 'PACIENTE', true);
  const previous = await client(subject.id);
  await actor.send('patch', statusPath(pending.id), { status: 'ACTIVE', reason }).expect(409);
  const realAudit = app.services.auditRepository.recordSuccessInTransaction.bind(
    app.services.auditRepository,
  );
  const audit = vi
    .spyOn(app.services.auditRepository, 'recordSuccessInTransaction')
    .mockImplementation((tx, event) => {
      if (event.action === 'ACCOUNT_STATUS_UPDATED')
        return Promise.reject(new Error('Synthetic audit failure'));
      return realAudit(tx, event);
    });
  try {
    const failed = await actor
      .send('patch', statusPath(subject.id), { status: 'SUSPENDED', reason })
      .expect(500);
    expect(
      await prisma.securityAuditLog.count({
        where: {
          correlationId: failed.headers['x-correlation-id'],
          action: 'ACCOUNT_STATUS_UPDATED',
          outcome: 'FAILED',
        },
      }),
    ).toBe(1);
  } finally {
    audit.mockRestore();
  }
  await previous.get('auth/me').expect(200);
  await actor.send('patch', statusPath(subject.id), { status: 'SUSPENDED', reason }).expect(200);
  expect(await prisma.session.findUnique({ where: { id: previous.sid } })).toMatchObject({
    status: 'REVOKED',
    revokedReason: 'ACCOUNT_SUSPENDED',
  });
  await previous.get('auth/me').expect(401);
  await actor.send('patch', statusPath(subject.id), { status: 'ACTIVE', reason }).expect(200);
  const restored = await client(subject.id);
  await actor.send('patch', statusPath(subject.id), { status: 'DEACTIVATED', reason }).expect(200);
  expect(await prisma.session.findUnique({ where: { id: restored.sid } })).toMatchObject({
    status: 'REVOKED',
    revokedReason: 'ACCOUNT_DEACTIVATED',
  });
  await actor.send('patch', statusPath(subject.id), { status: 'ACTIVE', reason }).expect(409);
});

it('commits one concurrent link, supports optional keys and revalidates permission before replay', async () => {
  const administrator = await account('admin-links', 'ADMIN_SEGURIDAD');
  const actor = await client(administrator.id, 'MFA_VERIFIED');
  const secondActor = await client(
    (await account('admin-links2', 'ADMISION_HRA')).id,
    'MFA_VERIFIED',
  );
  const subjects = [await account('link-first'), await account('link-second')];
  const hra = await record(3);
  const contenders = await Promise.all(
    [actor, secondActor].map((operator, index) =>
      operator.send('post', links, {
        accountId: subjects[index]!.id,
        hospitalRecordId: hra.id,
        reason,
      }),
    ),
  );
  expect(contenders.map(({ status }) => status).sort()).toEqual([201, 409]);
  expect(await prisma.accountHospitalLink.count({ where: { hospitalRecordId: hra.id } })).toBe(1);
  const denied = await account('link-pending', 'PACIENTE', true);
  const spare = await record(4);
  await actor
    .send('post', links, { accountId: denied.id, hospitalRecordId: spare.id, reason })
    .expect(403);
  const target = await account('status-replay');
  const key = 'synthetic-status-replay';
  const body = { status: 'SUSPENDED', reason };
  await actor.send('patch', statusPath(target.id), body, key).expect(200);
  const cached = await actor.send('patch', statusPath(target.id), body, key).expect(200);
  expect(cached.headers['idempotency-replayed']).toBe('true');
  await actor
    .send('patch', statusPath(target.id), { ...body, status: 'DEACTIVATED' }, key)
    .expect(409);
  const role = await prisma.role.findUniqueOrThrow({ where: { code: 'ADMIN_SEGURIDAD' } });
  const permission = await prisma.permission.findFirstOrThrow({
    where: { resource: 'digital_account', action: 'manage_status' },
  });
  const locker = await db.pool.connect();
  let pendingReplay: PromiseLike<{ status: number; headers: Record<string, unknown> }> | undefined;
  try {
    await locker.query('BEGIN');
    await locker.query('SELECT id FROM digital_accounts WHERE id = $1::uuid FOR UPDATE', [
      administrator.id,
    ]);
    pendingReplay = actor
      .send('patch', statusPath(target.id), body, key)
      .then((response) => response);
    await vi.waitFor(
      async () => {
        const { rows } = await db.pool.query<{ waiting: boolean }>(
          "SELECT EXISTS (SELECT FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%ORDER BY id FOR UPDATE%') AS waiting",
        );
        expect(rows[0]?.waiting).toBe(true);
      },
      { timeout: 3000 },
    );
    await locker.query(
      'DELETE FROM role_permissions WHERE role_id = $1::uuid AND permission_id = $2::uuid',
      [role.id, permission.id],
    );
    await locker.query('COMMIT');
    const refused = await pendingReplay;
    expect(refused.status).toBe(403);
    expect(refused.headers['idempotency-replayed']).toBeUndefined();
  } finally {
    try {
      await locker.query('ROLLBACK');
    } finally {
      locker.release();
      if (pendingReplay) await Promise.allSettled([pendingReplay]);
      await prisma.rolePermission.upsert({
        where: { roleId_permissionId: { roleId: role.id, permissionId: permission.id } },
        create: { roleId: role.id, permissionId: permission.id },
        update: {},
      });
    }
  }
});
