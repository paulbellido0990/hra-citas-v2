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
import { createDatabaseContext } from '../../src/shared/db/prisma.js';
import * as passwords from '../../src/shared/security/password.js';
import { generateOpaqueToken, hashOpaqueToken } from '../../src/shared/security/tokens.js';

const root = path.resolve(import.meta.dirname, '../../../..');
dotenv.config({ path: path.join(root, '.env') });
const name = 'hra_test_recovery_' + randomBytes(8).toString('hex');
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
  RECOVERY_TOKEN_TTL_MINUTES: '15',
  ABUSE_RECOVERY_REQUEST_THRESHOLD: '3',
  ABUSE_RECOVERY_CONFIRM_THRESHOLD: '5',
  ABUSE_RECOVERY_WINDOW_MINUTES: '15',
  ABUSE_RECOVERY_BLOCK_MINUTES: '15',
});
const db = createDatabaseContext(url.href);
const app = createApp({ env, db });
const prisma = db.prisma;
const oldPassword = 'Primera-Clave-Ficticia-17';
const newPassword = 'Segunda-Clave-Ficticia-28';
let oldHash: string;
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
  await seedSyntheticData(prisma);
  oldHash = await passwords.hashPassword(oldPassword);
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
  name: string,
  status: 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED' | 'PENDING_VERIFICATION' = 'ACTIVE',
  privileged = false,
) {
  const role = await prisma.role.findUniqueOrThrow({
    where: { code: privileged ? 'ADMIN_SEGURIDAD' : 'PACIENTE' },
  });
  return prisma.digitalAccount.create({
    data: {
      email: email(name),
      status,
      passwordHash: oldHash,
      contactVerifiedAt: status === 'PENDING_VERIFICATION' ? null : new Date(),
      mfaStatus: privileged ? 'REQUIRED_UNCONFIGURED' : 'NOT_REQUIRED',
      accountRoles: { create: { roleId: role.id } },
    },
  });
}

async function browser(ip: string) {
  const agent = request.agent(app.app);
  const csrf = (await agent.get('/api/v1/auth/csrf-token').expect(200)).body.csrfToken as string;
  return {
    post: (endpoint: string, data: object) =>
      agent
        .post('/api/v1/auth/' + endpoint)
        .set('Origin', origin)
        .set('X-Forwarded-For', ip)
        .set('X-CSRF-Token', csrf)
        .send(data),
    me: () => agent.get('/api/v1/auth/me'),
  };
}

async function issue(address: string, ip: string) {
  const client = await browser(ip);
  await client.post('recovery/request', { email: address }).expect(202);
  await app.drainBackgroundWork();
  const delivery = await prisma.syntheticOutbox.findFirstOrThrow({
    where: { purpose: 'PASSWORD_RECOVERY', recipientEmail: address },
    orderBy: { createdAt: 'desc' },
  });
  return (delivery.payload as { verificationToken: string }).verificationToken;
}
function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

it('returns one generic response for known, absent and ineligible accounts without awaiting delivery', async () => {
  const active = await account('eligible');
  const ineligible = await Promise.all([
    account('suspended', 'SUSPENDED'),
    account('pending', 'PENDING_VERIFICATION'),
    account('disabled', 'DEACTIVATED'),
  ]);
  const started = gate(),
    release = gate();
  const deliver = app.services.contactDelivery.send.bind(app.services.contactDelivery);
  const spy = vi.spyOn(app.services.contactDelivery, 'send').mockImplementation(async (message) => {
    started.release();
    await release.wait;
    return deliver(message);
  });
  try {
    const bodies = [];
    for (const [index, address] of [
      active.email,
      email('not-found'),
      ...ineligible.map(({ email }) => email),
    ].entries()) {
      const result = await (
        await browser('192.0.2.' + (10 + index))
      )
        .post('recovery/request', { email: address })
        .expect(202);
      expect(result.headers['cache-control']).toBe('no-store');
      expect(result.headers['set-cookie']).toBeUndefined();
      bodies.push(result.body);
    }
    await started.wait;
    expect(bodies).toEqual(Array(5).fill(bodies[0]));
    expect(Object.keys(bodies[0])).toEqual(['message']);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(
      await prisma.syntheticOutbox.count({
        where: { purpose: 'PASSWORD_RECOVERY', recipientEmail: active.email },
      }),
    ).toBe(0);
  } finally {
    release.release();
    await app.drainBackgroundWork();
    spy.mockRestore();
  }
  await (await browser('192.0.2.15')).post('recovery/request', { dni: '91000001' }).expect(400);
  expect(
    await prisma.oneTimeToken.count({
      where: { accountId: { in: ineligible.map(({ id }) => id) } },
    }),
  ).toBe(0);
});

it('consumes one token across concurrent confirmations and revokes every active session', async () => {
  const user = await account('concurrent');
  const sessions = await Promise.all([browser('192.0.2.30'), browser('192.0.2.31')]);
  for (const current of sessions)
    await current.post('login', { email: user.email, password: oldPassword }).expect(200);
  const sibling = await issue(user.email, '192.0.2.32');
  const token = await issue(user.email, '192.0.2.33');
  expect(Buffer.from(token, 'base64url')).toHaveLength(32);
  const issued = await prisma.oneTimeToken.findUniqueOrThrow({
    where: { tokenHash: hashOpaqueToken(token) },
  });
  expect(issued.tokenHash).not.toBe(token);
  expect(issued.expiresAt.getTime() - issued.createdAt.getTime()).toBe(900_000);
  const clients = await Promise.all([browser('192.0.2.34'), browser('192.0.2.35')]);
  const attempts = await Promise.all(
    clients.map((current) => current.post('recovery/confirm', { token, newPassword })),
  );
  expect(attempts.map((result) => result.status).sort()).toEqual([200, 400]);
  for (const current of sessions) await current.me().expect(401);
  expect(
    await prisma.session.count({
      where: { accountId: user.id, status: 'REVOKED', revokedReason: 'PASSWORD_RECOVERY' },
    }),
  ).toBe(2);
  expect(
    await prisma.oneTimeToken.findUnique({ where: { tokenHash: hashOpaqueToken(sibling) } }),
  ).toMatchObject({ invalidatedAt: expect.any(Date) });
  await clients[0]!.post('recovery/confirm', { token, newPassword }).expect(400);
  await clients[0]!.post('login', { email: user.email, password: oldPassword }).expect(401);
  await clients[0]!.post('login', { email: user.email, password: newPassword }).expect(200);
  expect(
    await prisma.securityAuditLog.count({
      where: { targetId: user.id, action: 'RECOVERY_COMPLETED' },
    }),
  ).toBe(1);
});

it('rejects expired, altered, weak and newly suspended confirmations', async () => {
  const user = await account('expiry');
  const token = await issue(user.email, '192.0.2.40');
  const client = await browser('192.0.2.41');
  await client.post('recovery/confirm', { token, newPassword: 'solominusculas' }).expect(400);
  await client
    .post('recovery/confirm', { token: generateOpaqueToken().rawToken, newPassword })
    .expect(400);
  await prisma.oneTimeToken.update({
    where: { tokenHash: hashOpaqueToken(token) },
    data: { expiresAt: new Date(Date.now() - 1_000) },
  });
  await client.post('recovery/confirm', { token, newPassword }).expect(400);
  const stillValid = await issue(user.email, '192.0.2.42');
  await prisma.digitalAccount.update({ where: { id: user.id }, data: { status: 'SUSPENDED' } });
  const result = await client
    .post('recovery/confirm', { token: stillValid, newPassword })
    .expect(400);
  expect(await prisma.digitalAccount.findUnique({ where: { id: user.id } })).toMatchObject({
    status: 'SUSPENDED',
    passwordHash: oldHash,
  });
  expect(
    await prisma.securityAuditLog.count({
      where: { correlationId: result.headers['x-correlation-id'], action: 'RECOVERY_FAILED' },
    }),
  ).toBe(1);
});

it('rejects a login that verified the old password while preserving MFA after recovery', async () => {
  const user = await account('priv-race', 'ACTIVE', true);
  const token = await issue(user.email, '192.0.2.50');
  const login = await browser('192.0.2.51'),
    recovery = await browser('192.0.2.52');
  const checked = gate(),
    release = gate();
  const verify = passwords.verifyPassword;
  const spy = vi.spyOn(passwords, 'verifyPassword').mockImplementationOnce(async (...args) => {
    const valid = await verify(...args);
    checked.release();
    await release.wait;
    return valid;
  });
  const inFlight = login
    .post('login', { email: user.email, password: oldPassword })
    .then((result) => result);
  try {
    await checked.wait;
    await recovery.post('recovery/confirm', { token, newPassword }).expect(200);
  } finally {
    release.release();
    await inFlight;
    spy.mockRestore();
  }
  expect((await inFlight).status).toBe(401);
  expect(await prisma.session.count({ where: { accountId: user.id, status: 'ACTIVE' } })).toBe(0);
  expect(
    (await login.post('login', { email: user.email, password: newPassword }).expect(200)).body,
  ).toMatchObject({
    authLevel: 'MFA_PENDING',
    mfaStatus: 'REQUIRED_UNCONFIGURED',
    account: { roles: ['ADMIN_SEGURIDAD'] },
  });
});

it('rolls back the credential, consumed token, sibling tokens and revocation on audit failure', async () => {
  const user = await account('audit-rollback');
  const session = await browser('192.0.2.60');
  await session.post('login', { email: user.email, password: oldPassword }).expect(200);
  const sibling = await issue(user.email, '192.0.2.61');
  const token = await issue(user.email, '192.0.2.62');
  const client = await browser('192.0.2.63');
  const audit = app.services.auditRepository.recordSuccessInTransaction.bind(
    app.services.auditRepository,
  );
  const spy = vi
    .spyOn(app.services.auditRepository, 'recordSuccessInTransaction')
    .mockImplementation((tx, event) => {
      if (event.action === 'RECOVERY_COMPLETED')
        return Promise.reject(new Error('Synthetic audit failure'));
      return audit(tx, event);
    });
  try {
    const response = await client.post('recovery/confirm', { token, newPassword }).expect(500);
    expect(
      await prisma.securityAuditLog.findMany({
        where: { correlationId: response.headers['x-correlation-id'] },
        select: { action: true, outcome: true },
      }),
    ).toEqual([{ action: 'RECOVERY_FAILED', outcome: 'FAILED' }]);
  } finally {
    spy.mockRestore();
  }
  expect(await prisma.digitalAccount.findUnique({ where: { id: user.id } })).toMatchObject({
    passwordHash: oldHash,
  });
  await session.me().expect(200);
  expect(
    await prisma.oneTimeToken.count({
      where: {
        tokenHash: { in: [hashOpaqueToken(token), hashOpaqueToken(sibling)] },
        consumedAt: null,
        invalidatedAt: null,
      },
    }),
  ).toBe(2);
  await client.post('recovery/confirm', { token, newPassword }).expect(200);
});

it('blocks on the third request and fifth failed confirmation independently of eligibility', async () => {
  const existing = await account('limit-known');
  for (const [index, address] of [existing.email, email('limit-missing')].entries()) {
    const client = await browser('198.51.100.' + (10 + index));
    for (let n = 1; n <= 3; n++)
      await client.post('recovery/request', { email: address }).expect(n === 3 ? 429 : 202);
  }
  const confirm = await browser('198.51.100.20');
  for (let n = 1; n <= 5; n++) {
    const response = await confirm
      .post('recovery/confirm', { token: generateOpaqueToken().rawToken, newPassword })
      .expect(n === 5 ? 429 : 400);
    if (n === 5) {
      expect(Number(response.headers['retry-after'])).toBeGreaterThan(0);
      expect(
        await prisma.securityAuditLog.count({
          where: {
            correlationId: response.headers['x-correlation-id'],
            action: 'ABUSE_LIMIT_TRIGGERED',
          },
        }),
      ).toBe(1);
    }
  }
  await confirm
    .post('recovery/confirm', { token: generateOpaqueToken().rawToken, newPassword })
    .expect(429);
});
