import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createLogger } from '../../src/shared/observability/logger.js';
import { generateTotpCode } from '../../src/shared/security/totp.js';
import { hashPassword } from '../../src/shared/security/password.js';
import { generateOpaqueToken } from '../../src/shared/security/tokens.js';
import { assertSyntheticRecipient } from '../../src/shared/delivery/contact-delivery.js';
import { password, send, useSpec001Database } from '../support/spec001.js';

const logs: string[] = [];
const db = useSpec001Database(
  'hardening',
  createLogger({
    level: 'info',
    destination: {
      write: (line) => {
        logs.push(line);
      },
    },
  }),
);
const prefix = '/api/v1/auth/';
const csrf = async (agent: ReturnType<typeof db.browser>) =>
  (await agent.get(prefix + 'csrf-token').expect(200)).body.csrfToken as string;

it('keeps CSRF bound to its preauthentication or rotated session context', async () => {
  const email = (await db.account('csrf-continuity', 'PACIENTE')).email;
  const agent = db.browser();
  const correlation = randomUUID();
  const credentials = { email, password };
  const pre = await csrf(agent);
  const other = db.browser();
  const unrelated = await csrf(other);
  expect(pre === unrelated).toBe(false);

  const login = (token: string) => send(agent.post(prefix + 'login'), token, credentials);
  await login(unrelated).expect(403);
  const issued = await login(pre).set('X-Correlation-Id', correlation).expect(200);
  const session = await csrf(agent);
  expect(session === pre).toBe(false);
  await send(agent.post(prefix + 'logout'), pre).expect(403);
  await agent.get(prefix + 'me').expect(200);
  await send(agent.post(prefix + 'logout'), session).expect(204);
  await send(agent.post(prefix + 'login'), session, credentials).expect(403);
  await agent.get(prefix + 'me').expect(401);
  const replacement = await csrf(agent);
  await login(replacement).expect(200);

  // Verify actual HTTP log output and persisted audit rows, without dumping sentinel values on error.
  const rawCookie = (issued.get('set-cookie') as unknown as string[])
    .find((item) => item.startsWith('hra_sid='))
    ?.split(';')[0]
    ?.slice('hra_sid='.length);
  expect(Boolean(rawCookie)).toBe(true);
  const rows = await db.prisma.securityAuditLog.findMany({ where: { correlationId: correlation } });
  expect(rows.map(({ action, outcome }) => [action, outcome])).toContainEqual([
    'LOGIN_SUCCEEDED',
    'SUCCESS',
  ]);
  expect(logs.some((line) => line.includes(correlation))).toBe(true);
  const stored = JSON.stringify(await db.prisma.securityAuditLog.findMany());
  for (const [label, value] of Object.entries({
    password,
    session: rawCookie!,
    pre,
    csrf: session,
  })) {
    expect(
      logs.some((line) => line.includes(value)),
      label + ' in Pino',
    ).toBe(false);
    expect(stored.includes(value), label + ' in persisted audit').toBe(false);
  }
});

it('rejects non-synthetic recipients at the application and delivery boundaries', async () => {
  const email = 'fixture@outside.invalid';
  expect(() => assertSyntheticRecipient(email, 'synthetic.hra.local')).toThrow();
  const agent = db.browser();
  const token = await csrf(agent);
  await send(agent.post(prefix + 'verify-contact/resend'), token, { email }).expect(400);
  expect(await db.prisma.digitalAccount.count({ where: { email } })).toBe(0);
  expect(await db.prisma.syntheticOutbox.count({ where: { recipientEmail: email } })).toBe(0);
  const records = await db.prisma.hospitalRecord.findMany({
    select: { isSynthetic: true, syntheticDni: true, hraHistoryCode: true },
  });
  expect(records).toHaveLength(3);
  for (const record of records) {
    expect(record.isSynthetic).toBe(true);
    expect(record.syntheticDni).toMatch(/^9\d{7}$/);
    expect(record.hraHistoryCode).toMatch(/^HRA-SYN-\d{4,}$/);
  }
});

it('uses the socket origin and keeps the shared registration quota under parallel requests', async () => {
  expect(db.app.get('trust proxy')).toBe(false);
  const agent = db.browser();
  const token = await csrf(agent);
  const correlations = Array.from({ length: 7 }, () => randomUUID());
  const results = await Promise.all(
    correlations.map((correlation, index) =>
      send(agent.post(prefix + 'register'), token, {
        email: db.email('burst-' + index),
      })
        .set('X-Correlation-Id', correlation)
        .set('X-Forwarded-For', '192.0.2.' + (index + 1)),
    ),
  );
  expect(results.map(({ status }) => status).sort()).toEqual([400, 400, 400, 400, 429, 429, 429]);
  for (const response of results.filter(({ status }) => status === 429)) {
    expect(Number(response.headers['retry-after'])).toBeGreaterThan(0);
  }
  const audit = await db.prisma.securityAuditLog.findMany({
    where: { correlationId: { in: correlations }, action: 'ABUSE_LIMIT_TRIGGERED' },
  });
  expect(audit).toHaveLength(3);
  expect(audit.every((row) => row.ipAddress?.endsWith('127.0.0.1'))).toBe(true);
}, 20_000);

it('keeps live contact, recovery and MFA secrets out of Pino and persisted audit', async () => {
  const patient = await db.prisma.digitalAccount.create({
    data: {
      email: db.email('redaction-patient'),
      passwordHash: await hashPassword(password),
      status: 'PENDING_VERIFICATION',
    },
  });
  const verification = generateOpaqueToken();
  await db.prisma.oneTimeToken.create({
    data: {
      accountId: patient.id,
      purpose: 'CONTACT_VERIFICATION',
      tokenHash: verification.tokenHash,
      expiresAt: new Date(Date.now() + 60_000),
    },
  });
  const patientAgent = db.browser();
  async function post(
    agent: ReturnType<typeof db.browser>,
    endpoint: string,
    expected: number,
    payload?: object,
  ) {
    const token = await csrf(agent);
    return send(agent.post(prefix + endpoint), token, payload).expect(expected);
  }
  const verified = await post(patientAgent, 'verify-contact', 200, {
    token: verification.rawToken,
  });
  await post(patientAgent, 'recovery/request', 202, { email: patient.email });
  const recovery = await db.deliveredToken(patient.email, 'PASSWORD_RECOVERY');
  const renewed = await post(patientAgent, 'recovery/confirm', 200, {
    token: recovery,
    newPassword: password + '-changed',
  });

  const administrator = await db.account('redaction-administrator', 'ADMIN_SEGURIDAD');
  const admin = db.browser();
  await post(admin, 'login', 200, { email: administrator.email, password });
  const enrollment = await post(admin, 'mfa/enroll/start', 200);
  const manualKey = enrollment.body.manualKey as string;
  const code = generateTotpCode(manualKey, db.now().getTime());
  const confirmed = await post(admin, 'mfa/enroll/confirm', 200, { code });
  const ids = [verified, renewed, confirmed].map(
    ({ headers }) => headers['x-correlation-id'] as string,
  );
  const persisted = await db.prisma.securityAuditLog.findMany();
  for (const [index, action] of [
    'CONTACT_VERIFIED',
    'RECOVERY_COMPLETED',
    'MFA_ENROLLED',
  ].entries()) {
    expect(
      persisted.some((entry) => entry.correlationId === ids[index] && entry.action === action),
    ).toBe(true);
    expect(logs.some((line) => line.includes(ids[index]!))).toBe(true);
  }
  const serialized = JSON.stringify(persisted);
  for (const [kind, value] of Object.entries({
    verification: verification.rawToken,
    recovery,
    manualKey,
    uri: enrollment.body.otpauthUri as string,
    quotedOtp: '"' + code + '"',
  })) {
    expect(Boolean(value), kind + ' obtained').toBe(true);
    expect(
      logs.some((line) => line.includes(value)),
      kind + ' in Pino',
    ).toBe(false);
    expect(serialized.includes(value), kind + ' in audit').toBe(false);
  }
});
