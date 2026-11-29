import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import { Client } from 'pg';
import request from 'supertest';
import type { Test } from 'supertest';
import { beforeAll, afterAll } from 'vitest';
import type { Logger } from 'pino';
import { seedSyntheticData } from '../../prisma/seeds/synthetic.seed.js';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import type { RoleCode } from '../../src/generated/prisma/client.js';
import { createDatabaseContext } from '../../src/shared/db/prisma.js';
import { hashPassword } from '../../src/shared/security/password.js';

export const root = path.resolve(import.meta.dirname, '../../../..');
export const origin = 'http://127.0.0.1:5173';
export const password = 'Clave-Sintetica-COM019-25';

export function useSpec001Database(label: 'contract' | 'hardening', logger?: Logger) {
  dotenv.config({ path: path.join(root, '.env') });
  const name = 'hra_test_' + label + '_' + randomBytes(8).toString('hex');
  const url = new URL(process.env.DATABASE_URL!);
  url.searchParams.delete('schema');
  url.pathname = '/postgres';
  const admin = new Client({ connectionString: url.href });
  url.pathname = '/' + name;
  const env = parseEnv({
    ...process.env,
    DATABASE_URL: url.href,
    NODE_ENV: 'test',
    COOKIE_SECURE: 'false',
    WEB_BASE_URL: origin,
    TRUST_PROXY: 'false',
    ABUSE_REGISTER_THRESHOLD: '5',
    ABUSE_LOGIN_THRESHOLD: '5',
    ABUSE_MFA_THRESHOLD: '5',
    ABUSE_RECOVERY_REQUEST_THRESHOLD: '3',
    ABUSE_RECOVERY_CONFIRM_THRESHOLD: '5',
  });
  const db = createDatabaseContext(url.href);
  let now = new Date();
  const { app, drainBackgroundWork } = createApp({ env, db, logger, clock: () => now });
  const prisma = db.prisma;
  let created = false;

  beforeAll(async () => {
    await admin.connect();
    await admin.query('CREATE DATABASE "' + name + '"');
    created = true;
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
      try {
        await drainBackgroundWork();
      } finally {
        await db.disconnect();
      }
      if (created) await admin.query('DROP DATABASE "' + name + '"');
    } finally {
      await admin.end();
    }
  });

  const email = (local: string) => local + '@' + env.SYNTHETIC_EMAIL_DOMAIN;
  async function account(local: string, role: RoleCode) {
    const assigned = await prisma.role.findUniqueOrThrow({ where: { code: role } });
    return prisma.digitalAccount.create({
      data: {
        email: email(local),
        passwordHash: await hashPassword(password),
        status: 'ACTIVE',
        contactVerifiedAt: now,
        mfaStatus: assigned.isPrivileged ? 'REQUIRED_UNCONFIGURED' : 'NOT_REQUIRED',
        accountRoles: { create: { roleId: assigned.id } },
      },
    });
  }

  async function deliveredToken(
    address: string,
    purpose: 'CONTACT_VERIFICATION' | 'PASSWORD_RECOVERY',
  ) {
    await drainBackgroundWork();
    const row = await prisma.syntheticOutbox.findFirstOrThrow({
      where: { recipientEmail: address, purpose },
      orderBy: { createdAt: 'desc' },
    });
    return (row.payload as { verificationToken: string }).verificationToken;
  }

  return {
    app,
    prisma,
    now: () => now,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
    email,
    account,
    deliveredToken,
    browser: () => request.agent(app),
    secureApp: () => createApp({ env: { ...env, COOKIE_SECURE: true }, db }).app,
  };
}

export function send(call: Test, csrf: string, payload?: object) {
  call.set('Origin', origin).set('X-CSRF-Token', csrf);
  return payload === undefined ? call : call.send(payload);
}
