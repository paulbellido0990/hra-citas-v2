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
import { generateOpaqueToken } from '../../src/shared/security/tokens.js';

const root = path.resolve(import.meta.dirname, '../../../..');
dotenv.config({ path: path.join(root, '.env') });
const name = 'hra_test_registration_' + randomBytes(8).toString('hex');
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
  ABUSE_REGISTER_THRESHOLD: '5',
});
const db = createDatabaseContext(url.href);
const application = createApp({ env, db });
const { app, services } = application;
const prisma = db.prisma;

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
  await prisma.role.upsert({
    where: { code: 'PACIENTE' },
    create: { code: 'PACIENTE', isPrivileged: false, description: 'Paciente sintético' },
    update: {},
  });
}, 30_000);

afterAll(async () => {
  try {
    await application.drainBackgroundWork();
    await db.disconnect();
    await admin.query(`DROP DATABASE IF EXISTS "${name}"`);
  } finally {
    await admin.end();
  }
});

async function client() {
  const agent = request.agent(app);
  const csrf = await agent.get('/api/v1/auth/csrf-token').expect(200);
  return (route: string, body: object) =>
    agent
      .post('/api/v1/auth/' + route)
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf.body.csrfToken)
      .send(body);
}

async function tokens(email: string) {
  const messages = await prisma.syntheticOutbox.findMany({
    where: { recipientEmail: email },
    orderBy: { createdAt: 'asc' },
  });
  return messages.map(
    (message) => (message.payload as { verificationToken: string }).verificationToken,
  );
}

it('registers without role, session or hospital link, resends and consumes once under concurrency', async () => {
  const send = await client();
  const email = 'flow@' + env.SYNTHETIC_EMAIL_DOMAIN;
  const credentials = { email, password: 'Clave-Ficticia-25' };
  await send('register', { dni: '12345678' }).expect(400);
  const accepted = await send('register', credentials).expect(202);
  const account = () =>
    prisma.digitalAccount.findUniqueOrThrow({
      where: { email },
      include: { accountRoles: { include: { role: true } }, hospitalLink: true, sessions: true },
    });
  const pending = await account();
  expect(pending.status).toBe('PENDING_VERIFICATION');
  expect(pending.contactVerifiedAt).toBeNull();
  expect(pending.accountRoles).toHaveLength(0);
  expect(pending.sessions).toHaveLength(0);
  expect(pending.hospitalLink).toBeNull();

  const duplicate = await send('register', { ...credentials, password: 'Una-Distinta-45' }).expect(
    202,
  );
  expect(duplicate.body).toEqual(accepted.body);
  await expect.poll(() => tokens(email)).toHaveLength(1);
  const absent = await send('verify-contact/resend', {
    email: 'absent@' + env.SYNTHETIC_EMAIL_DOMAIN,
  }).expect(202);
  const resend = await send('verify-contact/resend', { email }).expect(202);
  expect(resend.body).toEqual(absent.body);
  await expect.poll(() => tokens(email)).toHaveLength(2);
  const codes = await tokens(email);
  expect(codes).toHaveLength(2);
  expect(codes[0] !== codes[1]).toBe(true);
  await send('verify-contact', { token: codes[0] }).expect(400);
  const attempts = await Promise.all([
    send('verify-contact', { token: codes[1] }),
    send('verify-contact', { token: codes[1] }),
  ]);
  expect(attempts.map((r) => r.status).sort()).toEqual([200, 400]);
  const active = await account();
  expect(active.status).toBe('ACTIVE');
  expect(active.accountRoles.map((r) => r.role.code)).toEqual(['PACIENTE']);
  expect(active.sessions).toHaveLength(0);
  expect(active.hospitalLink).toBeNull();
  expect((await send('register', credentials).expect(202)).body).toEqual(accepted.body);
  await services.abuseProtection.reset('verify_contact', '127.0.0.1');
  expect((await send('verify-contact/resend', { email }).expect(202)).body).toEqual(accepted.body);
  expect(await account()).toEqual(active);
  expect(await tokens(email)).toHaveLength(2);
  expect(
    await prisma.securityAuditLog.count({
      where: { action: 'CONTACT_VERIFIED', targetId: pending.id },
    }),
  ).toBe(1);
});

it('rejects expired and altered tokens, audits a real rollback and returns 429 at the threshold', async () => {
  await services.abuseProtection.reset('register', '127.0.0.1');
  await services.abuseProtection.reset('verify_contact', '127.0.0.1');
  const send = await client();
  const email = 'rollback@' + env.SYNTHETIC_EMAIL_DOMAIN;
  await send('register', { email, password: 'Otra-Clave-25' }).expect(202);
  await expect.poll(() => tokens(email)).toHaveLength(1);
  const [token] = await tokens(email);
  const account = await prisma.digitalAccount.findUniqueOrThrow({ where: { email } });
  const expired = generateOpaqueToken();
  await prisma.oneTimeToken.create({
    data: {
      tokenHash: expired.tokenHash,
      accountId: account.id,
      purpose: 'CONTACT_VERIFICATION',
      expiresAt: new Date(0),
    },
  });
  await send('verify-contact', { token: expired.rawToken }).expect(400);
  await send('verify-contact', { token: generateOpaqueToken().rawToken }).expect(400);
  const audit = vi
    .spyOn(services.auditRepository, 'recordSuccessInTransaction')
    .mockRejectedValueOnce(new Error('synthetic audit failure'));
  let failure;
  try {
    failure = await send('verify-contact', { token }).expect(500);
  } finally {
    audit.mockRestore();
  }
  expect((await prisma.digitalAccount.findUniqueOrThrow({ where: { email } })).status).toBe(
    'PENDING_VERIFICATION',
  );
  expect(await prisma.accountRole.count({ where: { accountId: account.id } })).toBe(0);
  expect(
    await prisma.oneTimeToken.count({
      where: { accountId: account.id, consumedAt: { not: null } },
    }),
  ).toBe(0);
  expect(
    await prisma.securityAuditLog.count({
      where: {
        correlationId: failure.headers['x-correlation-id'],
        outcome: 'FAILED',
        action: 'CONTACT_VERIFICATION_FAILED',
      },
    }),
  ).toBe(1);
  await send('verify-contact', { token }).expect(200);
  for (let i = 0; i < 2; i++)
    await send('verify-contact', { token: generateOpaqueToken().rawToken }).expect(400);
  const blocked = await send('verify-contact', { token: generateOpaqueToken().rawToken }).expect(
    429,
  );
  expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  expect(
    await prisma.securityAuditLog.count({
      where: {
        correlationId: blocked.headers['x-correlation-id'],
        action: 'ABUSE_LIMIT_TRIGGERED',
      },
    }),
  ).toBe(1);
});

it('limits malformed registration attempts and audits the threshold', async () => {
  await services.abuseProtection.reset('register', '127.0.0.1');
  const send = await client();
  for (let i = 0; i < 4; i++) await send('register', { dni: '12345678' }).expect(400);
  const blocked = await send('register', { dni: '12345678' }).expect(429);
  expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  expect(
    await prisma.securityAuditLog.count({
      where: {
        correlationId: blocked.headers['x-correlation-id'],
        action: 'ABUSE_LIMIT_TRIGGERED',
      },
    }),
  ).toBe(1);
});

it('responds to registration and resend while synthetic delivery is still pending', async () => {
  await services.abuseProtection.reset('register', '127.0.0.1');
  await services.abuseProtection.reset('verify_contact', '127.0.0.1');
  const send = await client();
  const email = 'slow-delivery@' + env.SYNTHETIC_EMAIL_DOMAIN;
  for (const route of ['register', 'verify-contact/resend']) {
    let release!: () => void;
    let began!: () => void;
    let finished!: () => void;
    const started = new Promise<void>((resolve) => {
      began = resolve;
    });
    const completed = new Promise<void>((resolve) => {
      finished = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const realSend = services.contactDelivery.send.bind(services.contactDelivery);
    const delivery = vi
      .spyOn(services.contactDelivery, 'send')
      .mockImplementationOnce(async (message) => {
        began();
        await gate;
        try {
          return await realSend(message);
        } finally {
          finished();
        }
      });
    const response = send(
      route,
      route === 'register' ? { email, password: 'Clave-Ficticia-25' } : { email },
    ).then((result) => result);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await started;
      const result = await Promise.race([
        response,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('HTTP response waited for delivery')), 1000);
        }),
      ]);
      expect(result.status).toBe(202);
      expect(result.body).toEqual({ message: expect.any(String) });
    } finally {
      clearTimeout(timer);
      release();
      await completed;
      await response;
      delivery.mockRestore();
    }
  }
});

function deferredSignal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it('drains deferred delivery and its audit transaction before database teardown', async () => {
  await services.abuseProtection.reset('register', '127.0.0.1');
  const send = await client();
  const email = 'lifecycle@' + env.SYNTHETIC_EMAIL_DOMAIN;
  await application.drainBackgroundWork();
  const deliveryStarted = deferredSignal();
  const deliveryGate = deferredSignal();
  const auditStarted = deferredSignal();
  const auditGate = deferredSignal();
  const realSend = services.contactDelivery.send.bind(services.contactDelivery);
  const realRecord = services.auditRepository.recordSuccessInTransaction.bind(
    services.auditRepository,
  );
  const delivery = vi
    .spyOn(services.contactDelivery, 'send')
    .mockImplementationOnce(async (message) => {
      deliveryStarted.resolve();
      await deliveryGate.promise;
      return realSend(message);
    });
  const audit = vi
    .spyOn(services.auditRepository, 'recordSuccessInTransaction')
    .mockImplementation(async (tx, event) => {
      if (event.action === 'CONTACT_VERIFICATION_SENT') {
        auditStarted.resolve();
        await auditGate.promise;
      }
      return realRecord(tx, event);
    });

  let drained: Promise<void> | undefined;
  let finished = false;
  try {
    const response = await send('register', { email, password: 'Clave-Ficticia-25' }).expect(202);
    drained = application.drainBackgroundWork().then(() => {
      finished = true;
    });
    await deliveryStarted.promise;
    expect(finished).toBe(false);

    deliveryGate.resolve();
    await auditStarted.promise;
    expect(finished).toBe(false);

    auditGate.resolve();
    await drained;
    expect(
      await prisma.securityAuditLog.count({
        where: {
          action: 'CONTACT_VERIFICATION_SENT',
          correlationId: response.headers['x-correlation-id'],
        },
      }),
    ).toBe(1);
  } finally {
    deliveryGate.resolve();
    auditGate.resolve();
    await drained;
    audit.mockRestore();
    delivery.mockRestore();
  }
});

it('audits duplicate, absent and invalid requests before replying without storing submitted values', async () => {
  await services.abuseProtection.reset('register', '127.0.0.1');
  await services.abuseProtection.reset('verify_contact', '127.0.0.1');
  const send = await client();
  const email = 'audit-existing@' + env.SYNTHETIC_EMAIL_DOMAIN;
  const missing = 'audit-absent@' + env.SYNTHETIC_EMAIL_DOMAIN;
  const password = 'Clave-Ficticia-25';
  const token = generateOpaqueToken().rawToken;
  await send('register', { email, password }).expect(202);
  const scenarios = [
    [
      'register',
      { email, password },
      202,
      'ACCOUNT_REGISTERED',
      'DUPLICATE_REGISTRATION',
      'register',
    ],
    [
      'verify-contact/resend',
      { email: missing },
      202,
      'CONTACT_VERIFICATION_FAILED',
      'CONTACT_NOT_ELIGIBLE',
      'verify_contact',
    ],
    [
      'register',
      { email, password, dni: '12345678' },
      400,
      'ACCOUNT_REGISTERED',
      'INVALID_REGISTRATION_INPUT',
      'register',
    ],
    [
      'verify-contact/resend',
      { email, token },
      400,
      'CONTACT_VERIFICATION_FAILED',
      'INVALID_CONTACT_INPUT',
      'verify_contact',
    ],
    [
      'verify-contact',
      { token, extra: password },
      400,
      'CONTACT_VERIFICATION_FAILED',
      'INVALID_CONTACT_INPUT',
      'verify_contact',
    ],
  ] as const;
  for (const [route, body, status, action, reasonCode, scope] of scenarios) {
    const result = await send(route, body).expect(status);
    const correlationId = result.headers['x-correlation-id'];
    expect(correlationId).toMatch(/^[a-f0-9-]{36}$/);
    const event = await prisma.securityAuditLog.findFirst({ where: { correlationId, action } });
    expect(event).toMatchObject({
      correlationId,
      action,
      reasonCode,
      outcome: 'DENIED',
      actorAccountId: null,
      targetResource: 'digital_account',
      ipAddress: '127.0.0.1',
      occurredAt: expect.any(Date),
      metadata: { scope, channel: 'api' },
    });
    for (const value of [email, missing, password, token, '12345678']) {
      expect(JSON.stringify(event).includes(value)).toBe(false);
    }
  }
});

it('audits malformed JSON on the registration endpoint without retaining its body', async () => {
  await services.abuseProtection.reset('register', '127.0.0.1');
  const agent = request.agent(app);
  const csrf = await agent.get('/api/v1/auth/csrf-token').expect(200);
  const submitted = 'Clave-Ficticia-25';
  const result = await agent
    .post('/api/v1/auth/register')
    .set('Origin', origin)
    .set('X-CSRF-Token', csrf.body.csrfToken)
    .type('json')
    .send('{"password":"' + submitted)
    .expect(400);
  const event = await prisma.securityAuditLog.findFirst({
    where: {
      correlationId: result.headers['x-correlation-id'],
      action: 'ACCOUNT_REGISTERED',
    },
  });
  expect(event).toMatchObject({
    outcome: 'DENIED',
    reasonCode: 'INVALID_REGISTRATION_INPUT',
    ipAddress: '127.0.0.1',
  });
  expect(JSON.stringify(event).includes(submitted)).toBe(false);
});
