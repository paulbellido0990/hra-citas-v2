import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { createDatabaseContext } from '../../src/shared/db/prisma.js';
import { generateTotpCode, verifyTotpCode } from '../../src/shared/security/totp.js';
import { hashPassword } from '../../src/shared/security/password.js';

const root = path.resolve(import.meta.dirname, '../../../..');
dotenv.config({ path: path.join(root, '.env') });
const name = 'hra_test_mfa_' + randomBytes(8).toString('hex');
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
  ABUSE_MFA_THRESHOLD: '5',
});
const db = createDatabaseContext(url.href);
let now = new Date();
const app = createApp({ env, db, clock: () => now });
const password = 'Clave-Sintetica-' + randomBytes(8).toString('hex');
const email = (name: string) => name + '@' + env.SYNTHETIC_EMAIL_DOMAIN;
let adminRole: string;

function cli(script: string, variables: NodeJS.ProcessEnv) {
  return execFileSync(
    process.execPath,
    [path.join(root, 'node_modules/tsx/dist/cli.mjs'), 'src/cli/' + script + '.ts'],
    {
      cwd: path.join(root, 'apps/api'),
      stdio: 'pipe',
      env: { ...process.env, DATABASE_URL: url.href, NODE_ENV: 'test', ...variables },
    },
  );
}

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
  const role = await db.prisma.role.create({
    data: { code: 'ADMIN_SEGURIDAD', description: 'Synthetic', isPrivileged: true },
  });
  const permission = await db.prisma.permission.create({
    data: { resource: 'mfa', action: 'reset_other' },
  });
  await db.prisma.rolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
  adminRole = role.id;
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

async function account(local: string, privileged = true) {
  return db.prisma.digitalAccount.create({
    data: {
      email: email(local),
      passwordHash: await hashPassword(password),
      status: 'ACTIVE',
      contactVerifiedAt: now,
      mfaStatus: privileged ? 'REQUIRED_UNCONFIGURED' : 'NOT_REQUIRED',
      accountRoles: privileged ? { create: { roleId: adminRole } } : undefined,
    },
  });
}
function client() {
  const agent = request.agent(app.app);
  const csrf = async () =>
    (await agent.get('/api/v1/auth/csrf-token').expect(200)).body.csrfToken as string;
  const post = (endpoint: string, token: string, body?: object, key?: string) => {
    const call = agent
      .post('/api/v1/' + endpoint)
      .set('Origin', origin)
      .set('X-CSRF-Token', token);
    if (key) call.set('Idempotency-Key', key);
    return body ? call.send(body) : call;
  };
  return {
    csrf,
    post,
    me: () => agent.get('/api/v1/auth/me'),
    login: async (email: string) =>
      post('auth/login', await csrf(), { email, password }).expect(200),
  };
}
async function start(actor: ReturnType<typeof client>) {
  const response = await actor.post('auth/mfa/enroll/start', await actor.csrf()).expect(200);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.body).toMatchObject({ periodSeconds: 30, digits: 6 });
  expect(response.body.otpauthUri).toMatch(/^otpauth:\/\/totp\//);
  return response.body.manualKey as string;
}
const code = (key: string) => generateTotpCode(key, now.getTime());
async function enable(actor: ReturnType<typeof client>, address: string) {
  await actor.login(address);
  const key = await start(actor);
  await actor.post('auth/mfa/enroll/confirm', await actor.csrf(), { code: code(key) }).expect(200);
  return key;
}
function resetPath(id: string) {
  return 'admin/accounts/' + id + '/mfa-reset';
}
const reason = { reason: 'Pérdida del autenticador sintético' };

it('bootstraps and resets through the actual CLIs without rewriting an enrolled admin on repeat', async () => {
  const address = email('cli');
  const input = { BOOTSTRAP_ADMIN_EMAIL: address, BOOTSTRAP_ADMIN_PASSWORD: password };
  cli('bootstrap-admin', input);
  const created = await db.prisma.digitalAccount.findUniqueOrThrow({ where: { email: address } });
  expect(created.mfaStatus).toBe('REQUIRED_UNCONFIGURED');
  const actor = client();
  await enable(actor, address);
  const factor = await db.prisma.mfaFactor.findUniqueOrThrow({ where: { accountId: created.id } });
  cli('bootstrap-admin', { ...input, BOOTSTRAP_ADMIN_PASSWORD: password + '-different' });
  const current = await db.prisma.digitalAccount.findUniqueOrThrow({ where: { id: created.id } });
  expect(current).toMatchObject({ passwordHash: created.passwordHash, mfaStatus: 'ENABLED' });
  expect(await db.prisma.mfaFactor.findUnique({ where: { accountId: created.id } })).toEqual(
    factor,
  );
  expect(
    await db.prisma.securityAuditLog.count({
      where: { action: 'BOOTSTRAP_ADMIN_CREATED', targetId: created.id },
    }),
  ).toBe(1);
  for (let i = 0; i < 2; i++)
    cli('reset-admin-mfa', { RESET_ADMIN_EMAIL: address, RESET_ADMIN_REASON: reason.reason });
  expect(await db.prisma.mfaFactor.count({ where: { accountId: created.id } })).toBe(0);
  expect(
    await db.prisma.session.count({ where: { accountId: created.id, status: 'ACTIVE' } }),
  ).toBe(0);
  expect(
    await db.prisma.securityAuditLog.count({
      where: { action: 'MFA_RESET_BY_ADMIN', targetId: created.id },
    }),
  ).toBe(1);
}, 30_000);

it('enrolls once, stores only ciphertext and rotates the pending session and CSRF', async () => {
  const user = await account('enrollment');
  const actor = client();
  const logged = await actor.login(user.email);
  expect(logged.body.authLevel).toBe('MFA_PENDING');
  await actor.me().expect(401);
  const key = await start(actor);
  const pending = await actor.csrf();
  const factor = await db.prisma.mfaFactor.findUniqueOrThrow({ where: { accountId: user.id } });
  expect(Buffer.from(factor.secretCiphertext).toString()).not.toContain(key);
  expect(factor.secretIv).toHaveLength(12);
  expect(factor.secretAuthTag).toHaveLength(16);
  await actor.post('auth/mfa/enroll/start', pending).expect(403);
  const done = await actor
    .post('auth/mfa/enroll/confirm', pending, { code: code(key) })
    .expect(200);
  expect(done.body).toMatchObject({ authLevel: 'MFA_VERIFIED', mfaStatus: 'ENABLED' });
  expect(
    await db.prisma.session.count({
      where: { accountId: user.id, authLevel: 'MFA_PENDING', status: 'REVOKED' },
    }),
  ).toBe(1);
  await actor.post('auth/logout', pending).expect(403);
  await actor.me().expect(200);
  const audit = await db.prisma.securityAuditLog.findMany({
    where: { targetId: user.id },
    select: { metadata: true, reasonCode: true },
  });
  expect(JSON.stringify(audit)).not.toContain(key);
  await actor.post('auth/logout', await actor.csrf()).expect(204);
});

it('consumes each TOTP step once across concurrent pre-sessions', async () => {
  const user = await account('replay');
  const first = client(),
    second = client();
  const key = await enable(first, user.email);
  now = new Date(now.getTime() + 30_000);
  await first.login(user.email);
  await second.login(user.email);
  const tokens = await Promise.all([first.csrf(), second.csrf()]);
  const attempts = await Promise.all(
    [first, second].map((actor, i) =>
      actor.post('auth/mfa/verify', tokens[i]!, { code: code(key) }),
    ),
  );
  expect(attempts.map(({ status }) => status).sort()).toEqual([200, 401]);
  expect(
    await db.prisma.securityAuditLog.count({
      where: { action: 'MFA_VERIFICATION_SUCCEEDED', targetId: user.id },
    }),
  ).toBe(1);
});

it('rejects ordinary and expired contexts and revokes the pre-session at five failed codes', async () => {
  const ordinary = await account('ordinary', false);
  const outsider = client();
  await outsider.login(ordinary.email);
  await outsider.post('auth/mfa/enroll/start', await outsider.csrf()).expect(403);
  const user = await account('threshold');
  const actor = client();
  const key = await enable(actor, user.email);
  await actor.login(user.email);
  const token = await actor.csrf();
  // A code outside the allowed time window, checked to avoid a coincidental six-digit match.
  let stale = now.getTime() - 120_000;
  while (
    verifyTotpCode({
      secretBase32: key,
      code: generateTotpCode(key, stale),
      timestampMs: now.getTime(),
    }).valid
  )
    stale -= 30_000;
  for (let i = 0; i < 4; i++)
    await actor.post('auth/mfa/verify', token, { code: generateTotpCode(key, stale) }).expect(401);
  const realAudit = app.services.auditRepository.recordSuccessInTransaction.bind(
    app.services.auditRepository,
  );
  const failure = vi
    .spyOn(app.services.auditRepository, 'recordSuccessInTransaction')
    .mockImplementation(async (tx, event) => {
      if (event.action === 'SESSIONS_REVOKED')
        throw new Error('Synthetic revocation audit failure');
      return realAudit(tx, event);
    });
  try {
    await actor.post('auth/mfa/verify', token, { code: generateTotpCode(key, stale) }).expect(500);
  } finally {
    failure.mockRestore();
  }
  expect(await app.services.abuseProtection.isBlocked('mfa', user.id)).toEqual({ blocked: false });
  expect(
    await db.prisma.session.count({
      where: { accountId: user.id, authLevel: 'MFA_PENDING', status: 'ACTIVE' },
    }),
  ).toBe(1);
  const lockout = await actor
    .post('auth/mfa/verify', token, { code: generateTotpCode(key, stale) })
    .expect(429);
  expect(Number(lockout.headers['retry-after'])).toBeGreaterThan(0);
  expect(
    await db.prisma.session.count({
      where: { accountId: user.id, status: 'REVOKED', revokedReason: 'ABUSE_LOCKOUT' },
    }),
  ).toBe(1);
  expect(
    await db.prisma.securityAuditLog.count({
      where: { action: 'MFA_VERIFICATION_FAILED', targetId: user.id },
    }),
  ).toBe(6);
  const expired = await account('expired');
  await actor.login(expired.email);
  now = new Date(now.getTime() + 5 * 60_000);
  await actor.post('auth/mfa/enroll/start', await actor.csrf()).expect(401);
});

it('enforces another verified admin, idempotency and rollback of a failed reset audit', async () => {
  const actorAccount = await account('reset-actor');
  const subjectAccount = await account('reset-subject');
  const actor = client(),
    subject = client();
  await enable(actor, actorAccount.email);
  await enable(subject, subjectAccount.email);
  const token = await actor.csrf();
  await actor
    .post(resetPath(actorAccount.id.toUpperCase()), token, reason, 'synthetic-self-key')
    .expect(403);
  const key = 'synthetic-retry-key';
  const audit = vi
    .spyOn(app.services.auditRepository, 'recordSuccessInTransaction')
    .mockRejectedValueOnce(new Error('Synthetic audit failure'));
  try {
    await actor.post(resetPath(subjectAccount.id), token, reason, key).expect(500);
  } finally {
    audit.mockRestore();
  }
  await subject.me().expect(200);
  expect(await db.prisma.mfaFactor.count({ where: { accountId: subjectAccount.id } })).toBe(1);
  await actor.post(resetPath(subjectAccount.id), token, reason, key).expect(200);
  const replay = await actor.post(resetPath(subjectAccount.id), token, reason, key).expect(200);
  expect(replay.headers['idempotency-replayed']).toBe('true');
  await actor
    .post(resetPath(subjectAccount.id), token, { reason: 'Otro motivo sintético para reset' }, key)
    .expect(409);
  await subject.me().expect(401);
  expect(await db.prisma.mfaFactor.count({ where: { accountId: subjectAccount.id } })).toBe(0);
  expect(
    await db.prisma.securityAuditLog.count({
      where: { action: 'MFA_RESET_BY_ADMIN', targetId: subjectAccount.id, outcome: 'SUCCESS' },
    }),
  ).toBe(1);
});

it('resets MFA without an idempotency key and revalidates permission before replay', async () => {
  const administrator = await account('optional-key-admin');
  const withoutKey = await account('optional-key-target');
  const withKey = await account('replay-key-target');
  const actor = client();
  const target = client();
  await enable(actor, administrator.email);
  await enable(target, withoutKey.email);
  const csrf = await actor.csrf();
  const response = await actor.post(resetPath(withoutKey.id), csrf, reason).expect(200);
  expect(response.headers['idempotency-replayed']).toBeUndefined();
  await target.me().expect(401);
  expect(
    await db.prisma.idempotencyRecord.count({ where: { actorAccountId: administrator.id } }),
  ).toBe(0);

  const key = 'synthetic-optional-replay';
  await actor.post(resetPath(withKey.id), csrf, reason, key).expect(200);
  const replay = await actor.post(resetPath(withKey.id), csrf, reason, key).expect(200);
  expect(replay.headers['idempotency-replayed']).toBe('true');
  await actor
    .post(resetPath(withKey.id), csrf, { reason: 'Otro motivo para esta solicitud' }, key)
    .expect(409);
  const permission = await db.prisma.permission.findFirstOrThrow({
    where: { resource: 'mfa', action: 'reset_other' },
  });
  const locker = await db.pool.connect();
  let replaying: PromiseLike<{ status: number; headers: Record<string, unknown> }> | undefined;
  try {
    await locker.query('BEGIN');
    await locker.query('SELECT id FROM digital_accounts WHERE id = $1::uuid FOR UPDATE', [
      administrator.id,
    ]);
    replaying = actor.post(resetPath(withKey.id), csrf, reason, key).then((result) => result);
    await vi.waitFor(
      async () => {
        const { rows } = await db.pool.query<{ blocked: boolean }>(
          "SELECT EXISTS (SELECT FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%ORDER BY id FOR UPDATE%') AS blocked",
        );
        expect(rows[0]?.blocked).toBe(true);
      },
      { timeout: 3_000 },
    );
    await locker.query(
      'DELETE FROM role_permissions WHERE role_id = $1::uuid AND permission_id = $2::uuid',
      [adminRole, permission.id],
    );
    await locker.query('COMMIT');
    const denied = await replaying;
    expect(denied.status).toBe(403);
    expect(denied.headers['idempotency-replayed']).toBeUndefined();
  } finally {
    try {
      await locker.query('ROLLBACK');
    } finally {
      locker.release();
      if (replaying) await Promise.allSettled([replaying]);
      await db.prisma.rolePermission.upsert({
        where: { roleId_permissionId: { roleId: adminRole, permissionId: permission.id } },
        create: { roleId: adminRole, permissionId: permission.id },
        update: {},
      });
    }
  }
});
