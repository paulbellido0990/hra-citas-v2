import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import dotenv from 'dotenv';
import { Client } from 'pg';
import {
  testMaintenanceUrl,
  verifyCreatedTestDatabase,
} from '../../../api/tests/support/test-database-target.js';

const root = path.resolve(import.meta.dirname, '../../../..');
dotenv.config({ path: path.join(root, '.env') });
const apiDir = path.join(root, 'apps/api');
const apiOrigin = 'http://127.0.0.1:4000';
const mailpit = 'http://127.0.0.1:' + (process.env.MAILPIT_UI_PORT ?? '8025');
const databaseName = 'hra_test_us1_e2e_' + randomBytes(8).toString('hex');
const axeTags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
let admin: Client;
let database: Client;
let server: ChildProcess;
let created = false;

test.use({ trace: 'off' });
test.beforeAll(async () => {
  const url = testMaintenanceUrl(process.env.DATABASE_URL, '5433');
  admin = new Client({ connectionString: url.href });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  created = true;
  url.pathname = '/' + databaseName;
  const env = {
    ...process.env,
    DATABASE_URL: url.href,
    NODE_ENV: 'development',
    REPORT_SEAL_KEY: randomBytes(32).toString('hex'),
    API_HOST: '127.0.0.1',
    API_PORT: '4000',
    COOKIE_SECURE: 'false',
    WEB_BASE_URL: 'http://127.0.0.1:5173',
  };
  await verifyCreatedTestDatabase(url, env.DATABASE_URL);
  execFileSync(
    process.execPath,
    [path.join(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'],
    { cwd: apiDir, env, stdio: 'pipe' },
  );
  database = new Client({ connectionString: url.href });
  await database.connect();
  await database.query(
    "INSERT INTO roles (id, code, description, is_privileged) VALUES (gen_random_uuid(), 'PACIENTE', 'Synthetic patient', false)",
  );
  server = spawn(process.execPath, ['dist/index.js'], { cwd: apiDir, env, stdio: 'ignore' });
  await expect
    .poll(async () => {
      if (server.exitCode !== null) return false;
      return (await fetch(apiOrigin + '/health').catch(() => null))?.ok ?? false;
    })
    .toBe(true);
});

test.afterAll(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise<void>((resolve) => server.once('exit', () => resolve()));
    server.kill();
    await exited;
  }
  await database?.end();
  try {
    if (created) await admin.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
  } finally {
    await admin?.end();
  }
});

test('US1 browser registration, synthetic Mailpit delivery and contact activation', async ({
  page,
  request,
}) => {
  const email =
    'us1.' +
    randomBytes(8).toString('hex') +
    '@' +
    (process.env.SYNTHETIC_EMAIL_DOMAIN ?? 'synthetic.hra.local');
  const messageIds = new Set<string>();
  const findMessages = async () => {
    const response = await request.get(mailpit + '/api/v1/search', { params: { query: email } });
    expect(response.ok()).toBe(true);
    const body = (await response.json()) as { messages?: Array<{ ID: string }> };
    for (const message of body.messages ?? []) messageIds.add(message.ID);
    return [...messageIds];
  };
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/register');
    expect((await new AxeBuilder({ page }).withTags(axeTags).analyze()).violations).toEqual([]);
    await page.locator('input[name=email]').fill(email);
    await page.locator('input[name=password]').fill('Clave-Ficticia-25');
    await page.getByRole('button', { name: 'Solicitar registro' }).click();
    const result = page.locator('section [role=status]');
    await expect(result).toContainText('Si el correo es elegible');
    await expect(result).toBeFocused();
    await expect.poll(async () => (await findMessages()).length).toBe(1);
    expect(
      (await database.query('SELECT status FROM digital_accounts WHERE email=$1', [email])).rows[0]
        ?.status,
    ).toBe('PENDING_VERIFICATION');

    await page.getByRole('link', { name: 'Verificar mi contacto' }).click();
    await expect(page.getByRole('heading', { name: 'Verificar contacto' })).toBeVisible();
    expect((await new AxeBuilder({ page }).withTags(axeTags).analyze()).violations).toEqual([]);
    const prior = new Set(messageIds);
    await page.locator('input[name=email]').fill(email);
    await page.getByRole('button', { name: 'Reenviar', exact: false }).click();
    await expect(result).toContainText('Si el correo es elegible');
    await expect.poll(async () => (await findMessages()).length).toBe(2);
    const current = [...messageIds].find((id) => !prior.has(id))!;
    const response = await request.get(mailpit + '/api/v1/message/' + current);
    expect(response.ok()).toBe(true);
    const content = (await response.json()) as { Text?: string };
    const token = /Token de un solo uso: ([A-Za-z0-9_-]{43})/.exec(content.Text ?? '')?.[1];
    if (!token) throw new Error('No se pudo leer el token del canal Mailpit.');
    await page.locator('input[name=token]').fill(token);
    await page.getByRole('button', { name: /^Verificar / }).click();
    await expect(result).toContainText('Contacto verificado');
    await expect(result).toBeFocused();
    const account = await database.query(
      'SELECT a.status, r.code FROM digital_accounts a JOIN account_roles ar ON a.id=ar.account_id JOIN roles r ON r.id=ar.role_id WHERE a.email=$1',
      [email],
    );
    expect(account.rows).toEqual([{ status: 'ACTIVE', code: 'PACIENTE' }]);
  } finally {
    if (messageIds.size)
      await request.delete(mailpit + '/api/v1/messages', { data: { IDs: [...messageIds] } });
  }
});
