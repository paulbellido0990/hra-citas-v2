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
import * as passwords from '../../src/shared/security/password.js';

const root = path.resolve(import.meta.dirname, '../../../..');
dotenv.config({ path: path.join(root, '.env') });
const name = 'hra_test_login_' + randomBytes(8).toString('hex');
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
  TRUST_PROXY: '127.0.0.1,::1',
  ABUSE_LOGIN_THRESHOLD: '5',
});
const db = createDatabaseContext(url.href);
let now = new Date();
const app = createApp({ env, db, clock: () => now });
const password = 'Clave-Sintetica-25';
let passwordHash: string;
const email = (local: string) => local + '@' + env.SYNTHETIC_EMAIL_DOMAIN;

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
  passwordHash = await passwords.hashPassword(password);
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

async function account(
  local: string,
  status: 'ACTIVE' | 'PENDING_VERIFICATION' | 'SUSPENDED' | 'DEACTIVATED' = 'ACTIVE',
) {
  return db.prisma.digitalAccount.create({
    data: {
      email: email(local),
      passwordHash,
      status,
      contactVerifiedAt: status === 'PENDING_VERIFICATION' ? null : now,
    },
  });
}

function browser(ip: string) {
  const agent = request.agent(app.app);
  return {
    csrf: async () =>
      (await agent.get('/api/v1/auth/csrf-token').expect(200)).body.csrfToken as string,
    me: () => agent.get('/api/v1/auth/me'),
    post: (action: string, csrf: string, data?: object) => {
      const pending = agent
        .post('/api/v1/auth/' + action)
        .set('Origin', origin)
        .set('X-Forwarded-For', ip)
        .set('X-CSRF-Token', csrf);
      return data ? pending.send(data) : pending;
    },
  };
}

it('returns the same denial for ineligible and unknown accounts, wrong passwords and DNI', async () => {
  for (const [local, status] of [
    ['pending', 'PENDING_VERIFICATION'],
    ['suspended', 'SUSPENDED'],
    ['disabled', 'DEACTIVATED'],
    ['active', 'ACTIVE'],
  ] as const)
    await account(local, status);
  const bodies = ['pending', 'suspended', 'disabled', 'unknown', 'active'].map((local) => ({
    email: email(local),
    password: local === 'active' ? 'wrong' : password,
  }));
  let generic: object | undefined;
  for (const [index, body] of [...bodies, { dni: '12345678' }].entries()) {
    const client = browser('192.0.2.' + (index + 1));
    const result = await client.post('login', await client.csrf(), body).expect(401);
    const { correlationId, ...error } = result.body;
    generic ??= error;
    expect(error).toEqual(generic);
    expect(
      await db.prisma.securityAuditLog.findFirst({
        where: { action: 'LOGIN_FAILED', correlationId },
      }),
    ).toBeTruthy();
  }
  expect(await db.prisma.session.count()).toBe(0);
});

it('issues a STANDARD cookie and identity, rotates CSRF and revokes it at logout', async () => {
  const user = await account('patient');
  const client = browser('192.0.2.20');
  const before = await client.csrf();
  const result = await client
    .post('login', before, { email: user.email.toUpperCase(), password })
    .expect(200);
  expect(result.body).toEqual({
    authLevel: 'STANDARD',
    mfaStatus: 'NOT_REQUIRED',
    mfaRequired: false,
    account: { id: user.id, email: user.email, roles: [], hasLinkedHospitalRecord: false },
  });
  const cookies = result.headers['set-cookie'] as unknown as string[];
  const sid = cookies.find((cookie) => cookie.startsWith('hra_sid='))!;
  expect(sid).toMatch(/; Path=\/.*; HttpOnly; SameSite=Lax/);
  expect(sid).not.toMatch(/; (?:Secure|Domain=)/);
  expect((await client.me().expect(200)).body).toEqual({
    authLevel: 'STANDARD',
    mfaStatus: 'NOT_REQUIRED',
    account: result.body.account,
  });
  expect(
    await db.prisma.securityAuditLog.count({
      where: {
        action: 'LOGIN_SUCCEEDED',
        correlationId: result.headers['x-correlation-id'],
        actorAccountId: user.id,
      },
    }),
  ).toBe(1);
  await client.post('logout', before).expect(403);
  const active = await client.csrf();
  const logout = await client.post('logout', active).expect(204);
  expect(
    (logout.headers['set-cookie'] as unknown as string[]).some((cookie) =>
      cookie.startsWith('hra_sid=;'),
    ),
  ).toBe(true);
  await client.post('login', active, { email: user.email, password }).expect(403);
  await request(app.app).get('/api/v1/auth/me').set('Cookie', sid.split(';')[0]!).expect(401);
  expect(
    await db.prisma.session.count({ where: { accountId: user.id, status: 'LOGGED_OUT' } }),
  ).toBe(1);
  expect(
    await db.prisma.securityAuditLog.count({
      where: { action: 'SESSION_LOGGED_OUT', correlationId: logout.headers['x-correlation-id'] },
    }),
  ).toBe(1);
  await client.post('login', await client.csrf(), { email: user.email, password }).expect(200);
});

it('limits privileged pre-sessions to logout in US2', async () => {
  const user = await account('privileged');
  const role = await db.prisma.role.create({
    data: { code: 'ADMIN_SEGURIDAD', isPrivileged: true, description: 'Synthetic' },
  });
  await db.prisma.accountRole.create({ data: { accountId: user.id, roleId: role.id } });
  await db.prisma.digitalAccount.update({
    where: { id: user.id },
    data: { mfaStatus: 'REQUIRED_UNCONFIGURED' },
  });
  const client = browser('192.0.2.21');
  const result = await client
    .post('login', await client.csrf(), { email: user.email, password })
    .expect(200);
  expect(result.body).toMatchObject({
    authLevel: 'MFA_PENDING',
    mfaRequired: true,
    mfaStatus: 'REQUIRED_UNCONFIGURED',
  });
  expect((await client.me().expect(401)).body.code).toBe('MFA_REQUIRED');
  await client.post('logout', await client.csrf()).expect(204);
});

it('persists idle and absolute expiration at the exact boundaries', async () => {
  for (const expiry of ['idle', 'absolute']) {
    const user = await account(expiry);
    const client = browser('192.0.2.22');
    await client.post('login', await client.csrf(), { email: user.email, password }).expect(200);
    const started = now.getTime();
    const absoluteMinutes = env.SESSION_STANDARD_ABSOLUTE_HOURS * 60;
    const idleMinutes = env.SESSION_STANDARD_IDLE_MINUTES;
    if (expiry === 'absolute') {
      for (let minutes = idleMinutes - 1; minutes < absoluteMinutes; minutes += idleMinutes - 1) {
        now = new Date(started + minutes * 60_000);
        await client.me().expect(200);
      }
    }
    now = new Date(started + (expiry === 'idle' ? idleMinutes : absoluteMinutes) * 60_000);
    const result = await client.me().expect(401);
    expect(
      await db.prisma.session.count({ where: { accountId: user.id, status: 'EXPIRED' } }),
    ).toBe(1);
    expect(
      await db.prisma.securityAuditLog.count({
        where: { correlationId: result.headers['x-correlation-id'], action: 'SESSION_EXPIRED' },
      }),
    ).toBe(1);
  }
});

it('enforces separate five-failure quotas for account and IP and audits blocking', async () => {
  const user = await account('limited');
  for (let hit = 0; hit < 5; hit++) {
    const client = browser('198.51.100.' + (10 + hit));
    await client
      .post('login', await client.csrf(), { email: user.email, password: 'wrong' })
      .expect(hit === 4 ? 429 : 401);
  }
  const otherIp = browser('198.51.100.20');
  const accountBlocked = await otherIp
    .post('login', await otherIp.csrf(), { email: user.email, password })
    .expect(429);
  expect(Number(accountBlocked.headers['retry-after'])).toBeGreaterThan(0);
  const otherAccount = await account('not-limited');
  const sameIp = browser('198.51.100.21');
  const token = await sameIp.csrf();
  for (let hit = 0; hit < 5; hit++)
    await sameIp
      .post('login', token, { email: email('missing-' + hit), password: 'wrong' })
      .expect(hit === 4 ? 429 : 401);
  const ipBlocked = await sameIp
    .post('login', token, { email: otherAccount.email, password })
    .expect(429);
  expect(
    await db.prisma.securityAuditLog.count({
      where: {
        correlationId: ipBlocked.headers['x-correlation-id'],
        action: 'ABUSE_LIMIT_TRIGGERED',
      },
    }),
  ).toBe(1);
  await otherIp
    .post('login', await otherIp.csrf(), { email: otherAccount.email, password })
    .expect(200);
});

it('rejects a password replaced after Argon2 verification and rolls back failed success audit', async () => {
  const user = await account('race');
  const client = browser('192.0.2.30');
  const token = await client.csrf();
  const replacedHash = await passwords.hashPassword('Otra-Clave-Para-TEST-26');
  const realVerify = passwords.verifyPassword;
  const verify = vi.spyOn(passwords, 'verifyPassword').mockImplementationOnce(async (...args) => {
    const verified = await realVerify(...args);
    await db.prisma.digitalAccount.update({
      where: { id: user.id },
      data: { passwordHash: replacedHash },
    });
    return verified;
  });
  try {
    await client.post('login', token, { email: user.email, password }).expect(401);
  } finally {
    verify.mockRestore();
  }
  const audit = vi
    .spyOn(app.services.auditRepository, 'recordSuccessInTransaction')
    .mockRejectedValueOnce(new Error('Synthetic audit failure'));
  try {
    const response = await client
      .post('login', token, { email: user.email, password: 'Otra-Clave-Para-TEST-26' })
      .expect(500);
    expect(
      await db.prisma.securityAuditLog.count({
        where: { correlationId: response.headers['x-correlation-id'], action: 'LOGIN_FAILED' },
      }),
    ).toBe(1);
  } finally {
    audit.mockRestore();
  }
  expect(await db.prisma.session.count({ where: { accountId: user.id } })).toBe(0);
});

it('re-reads privilege changes before creating a session', async () => {
  const user = await account('new-privilege');
  const role = await db.prisma.role.findUniqueOrThrow({ where: { code: 'ADMIN_SEGURIDAD' } });
  const client = browser('192.0.2.31');
  const token = await client.csrf();
  const realVerify = passwords.verifyPassword;
  const verify = vi.spyOn(passwords, 'verifyPassword').mockImplementationOnce(async (...args) => {
    const verified = await realVerify(...args);
    await db.prisma.$transaction([
      db.prisma.digitalAccount.update({
        where: { id: user.id },
        data: { mfaStatus: 'REQUIRED_UNCONFIGURED' },
      }),
      db.prisma.accountRole.create({ data: { accountId: user.id, roleId: role.id } }),
    ]);
    return verified;
  });
  try {
    const response = await client.post('login', token, { email: user.email, password }).expect(200);
    expect(response.body).toMatchObject({
      authLevel: 'MFA_PENDING',
      mfaRequired: true,
      mfaStatus: 'REQUIRED_UNCONFIGURED',
    });
    expect(
      await db.prisma.session.count({ where: { accountId: user.id, authLevel: 'STANDARD' } }),
    ).toBe(0);
  } finally {
    verify.mockRestore();
  }
});

async function waitForLockWaiters(expected: number) {
  await vi.waitFor(
    async () => {
      const { rows } = await db.pool.query<{ waiting: number }>(
        "SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
      );
      expect(rows[0]?.waiting).toBe(expected);
    },
    { timeout: 4_000 },
  );
}
it('commits both simultaneous account switches and their audits without a deadlock', async () => {
  const first = await account('switch-first');
  const second = await account('switch-second');
  const firstBrowser = browser('192.0.2.40');
  const secondBrowser = browser('192.0.2.41');
  await firstBrowser
    .post('login', await firstBrowser.csrf(), { email: first.email, password })
    .expect(200);
  await secondBrowser
    .post('login', await secondBrowser.csrf(), { email: second.email, password })
    .expect(200);

  const accountIds = [first.id, second.id];
  const previous = await db.prisma.session.findMany({
    where: { accountId: { in: accountIds }, status: 'ACTIVE' },
  });
  expect(previous).toHaveLength(2);
  const [firstCsrf, secondCsrf] = await Promise.all([firstBrowser.csrf(), secondBrowser.csrf()]);
  const blocker = await db.pool.connect();
  const responses = [];
  try {
    await blocker.query('BEGIN');
    // Hold both old session rows until both logins are waiting in PostgreSQL.
    await blocker.query('SELECT id FROM sessions WHERE id = ANY($1::uuid[]) FOR UPDATE', [
      previous.map(({ id }) => id),
    ]);
    responses.push(
      firstBrowser.post('login', firstCsrf, { email: second.email, password }).then((res) => res),
      secondBrowser.post('login', secondCsrf, { email: first.email, password }).then((res) => res),
    );
    await waitForLockWaiters(2);
  } finally {
    try {
      await blocker.query('ROLLBACK');
    } finally {
      blocker.release();
      await Promise.allSettled(responses);
    }
  }

  const switched = await Promise.all(responses);
  const {
    rows: [stats],
  } = await db.pool.query<{ deadlocks: string }>(
    'SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()',
  );
  expect(
    switched.map(({ status }) => status),
    'PostgreSQL deadlocks: ' + stats?.deadlocks,
  ).toEqual([200, 200]);
  for (const [index, actorBefore, actorAfter] of [
    [0, first, second],
    [1, second, first],
  ] as const) {
    const response = switched[index]!;

    expect(response.body.account.id).toBe(actorAfter.id);
    const oldSession = previous.find(({ accountId }) => accountId === actorBefore.id)!;
    const active = await db.prisma.session.findMany({
      where: { accountId: actorAfter.id, status: 'ACTIVE' },
    });
    expect(active).toHaveLength(1);
    expect(await db.prisma.session.findUnique({ where: { id: oldSession.id } })).toMatchObject({
      status: 'LOGGED_OUT',
      revokedReason: 'USER_LOGOUT',
    });
    expect(
      await db.prisma.securityAuditLog.findMany({
        where: { correlationId: response.headers['x-correlation-id'] },
        select: { action: true, actorAccountId: true, targetId: true, outcome: true },
      }),
    ).toEqual(
      expect.arrayContaining([
        {
          action: 'SESSION_LOGGED_OUT',
          actorAccountId: actorBefore.id,
          targetId: oldSession.id,
          outcome: 'SUCCESS',
        },
        {
          action: 'LOGIN_SUCCEEDED',
          actorAccountId: actorAfter.id,
          targetId: active[0]!.id,
          outcome: 'SUCCESS',
        },
      ]),
    );
  }
}, 15_000);

it('serializes logout and re-login on the same previous session', async () => {
  const user = await account('logout-race');
  const client = browser('192.0.2.42');
  await client.post('login', await client.csrf(), { email: user.email, password }).expect(200);
  const previous = await db.prisma.session.findFirstOrThrow({ where: { accountId: user.id } });
  const csrf = await client.csrf();
  const blocker = await db.pool.connect();
  const responses = [];
  try {
    await blocker.query('BEGIN');
    await blocker.query('SELECT id FROM sessions WHERE id = $1::uuid FOR UPDATE', [previous.id]);
    responses.push(client.post('logout', csrf).then((res) => res));
    await waitForLockWaiters(1);
    responses.push(client.post('login', csrf, { email: user.email, password }).then((res) => res));
    await waitForLockWaiters(2);
  } finally {
    try {
      await blocker.query('ROLLBACK');
    } finally {
      blocker.release();
      await Promise.allSettled(responses);
    }
  }
  expect((await Promise.all(responses)).map(({ status }) => status)).toEqual([204, 200]);
  expect(await db.prisma.session.count({ where: { accountId: user.id, status: 'ACTIVE' } })).toBe(
    1,
  );
  expect(
    await db.prisma.securityAuditLog.count({
      where: { targetId: previous.id, action: 'SESSION_LOGGED_OUT', outcome: 'SUCCESS' },
    }),
  ).toBe(1);
}, 15_000);

it('rolls back a switch and its logout audit when login success cannot be audited', async () => {
  const first = await account('rollback-source');
  const second = await account('rollback-target');
  const client = browser('192.0.2.43');
  await client.post('login', await client.csrf(), { email: first.email, password }).expect(200);
  const previous = await db.prisma.session.findFirstOrThrow({ where: { accountId: first.id } });
  const realAudit = app.services.auditRepository.recordSuccessInTransaction.bind(
    app.services.auditRepository,
  );
  const audit = vi
    .spyOn(app.services.auditRepository, 'recordSuccessInTransaction')
    .mockImplementation(async (tx, event) => {
      if (event.action === 'LOGIN_SUCCEEDED') throw new Error('Synthetic login audit failure');
      return realAudit(tx, event);
    });
  try {
    const response = await client
      .post('login', await client.csrf(), { email: second.email, password })
      .expect(500);
    const events = await db.prisma.securityAuditLog.findMany({
      where: { correlationId: response.headers['x-correlation-id'] },
      select: { action: true, outcome: true },
    });
    expect(events).toEqual([{ action: 'LOGIN_FAILED', outcome: 'FAILED' }]);
  } finally {
    audit.mockRestore();
  }
  expect(await db.prisma.session.findUnique({ where: { id: previous.id } })).toMatchObject({
    status: 'ACTIVE',
    revokedAt: null,
  });
  expect(await db.prisma.session.count({ where: { accountId: second.id } })).toBe(0);
  expect((await client.me().expect(200)).body.account.id).toBe(first.id);
});
