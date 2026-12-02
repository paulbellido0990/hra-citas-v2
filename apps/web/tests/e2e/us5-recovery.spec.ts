import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { argon2id, hash } from 'argon2';
import dotenv from 'dotenv';
import { Client } from 'pg';
import {
  testMaintenanceUrl,
  verifyCreatedTestDatabase,
} from '../../../api/tests/support/test-database-target.js';

const root = path.resolve(import.meta.dirname, '../../../..');
dotenv.config({ path: path.join(root, '.env') });
const apiDir = path.join(root, 'apps/api');
const apiOrigin = 'http://127.0.0.1:4004';
const frontendApi = new URL(process.env.VITE_API_BASE_URL ?? 'http://127.0.0.1:4000/api/v1');
const mailpit = 'http://127.0.0.1:' + (process.env.MAILPIT_UI_PORT ?? '8025');
const databaseName = 'hra_test_us5_e2e_' + randomBytes(8).toString('hex');
const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const email =
  'us5.' +
  randomBytes(8).toString('hex') +
  '@' +
  (process.env.SYNTHETIC_EMAIL_DOMAIN ?? 'synthetic.hra.local');
const oldPassword = 'Clave-Anterior-' + randomBytes(8).toString('hex');
const newPassword = 'Clave-Recuperada-' + randomBytes(8).toString('hex');
let admin: Client;
let database: Client;
let server: ChildProcess;
let exited: Promise<unknown> | undefined;
let created = false;

test.use({ trace: 'off', screenshot: 'off', video: 'off' });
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
    API_PORT: '4004',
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
    `INSERT INTO digital_accounts (id,email,password_hash,status,contact_verified_at,updated_at)
    VALUES (gen_random_uuid(),$1,$2,'ACTIVE',now(),now())`,
    [
      email,
      await hash(oldPassword, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 }),
    ],
  );
  server = spawn(process.execPath, ['dist/index.js'], { cwd: apiDir, env, stdio: 'ignore' });
  exited = new Promise((resolve) => server.once('exit', resolve));
  await expect
    .poll(async () => (await fetch(apiOrigin + '/health').catch(() => null))?.ok ?? false)
    .toBe(true);
});
test.afterAll(async () => {
  if (server && server.exitCode === null && server.signalCode === null) {
    server.kill('SIGTERM');
    await exited;
  }
  try {
    await database?.end();
    if (created) await admin.query(`DROP DATABASE "${databaseName}"`);
  } finally {
    await admin?.end();
  }
});

test('recovers through Mailpit, revokes the previous session and accepts only the new password', async ({
  page,
  browser,
  request,
}) => {
  const previous = await browser.newContext();
  const previousPage = await previous.newPage();
  let messageId: string | undefined;

  async function bind(target: typeof page) {
    await target.route(
      (url) =>
        url.origin === frontendApi.origin && url.pathname.startsWith(frontendApi.pathname + '/'),
      (route) => {
        const url = new URL(route.request().url());
        return route.continue({ url: apiOrigin + url.pathname + url.search });
      },
    );
  }
  async function login(target: typeof page, password: string) {
    await target.getByLabel('Correo verificado').fill(email);
    await target.getByLabel('Contraseña').fill(password);
    await target.getByRole('button', { name: 'Iniciar sesión' }).click();
  }
  try {
    await bind(page);
    await bind(previousPage);
    await previousPage.goto('/login');
    await login(previousPage, oldPassword);
    await expect(previousPage.getByRole('button', { name: 'Cerrar sesión' })).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/login');
    const recovery = page.getByRole('link', { name: 'Recuperar acceso' });
    await expect(recovery).toBeVisible();
    await recovery.click();
    expect((await new AxeBuilder({ page }).withTags(tags).analyze()).violations).toEqual([]);
    await page.getByLabel('Correo de la cuenta').fill(email);
    await page.getByRole('button', { name: 'Enviar solicitud' }).click();
    await expect(page.locator('section [role=status]')).toContainText('Si el correo es elegible');
    await expect
      .poll(async () => {
        const result = await request.get(mailpit + '/api/v1/search', { params: { query: email } });
        expect(result.ok()).toBe(true);
        messageId = ((await result.json()) as { messages?: { ID: string }[] }).messages?.[0]?.ID;
        return Boolean(messageId);
      })
      .toBe(true);
    const delivery = await request.get(mailpit + '/api/v1/message/' + messageId);
    expect(delivery.ok()).toBe(true);
    const match = /Token de un solo uso: ([A-Za-z0-9_-]{43})/.exec(
      ((await delivery.json()) as { Text: string }).Text,
    );
    if (!match?.[1]) throw new Error('No se encontró el código sintético de recuperación.');
    await page.getByRole('link', { name: 'Usar un código de recuperación' }).click();
    expect((await new AxeBuilder({ page }).withTags(tags).analyze()).violations).toEqual([]);
    await page.getByLabel('Código de recuperación').fill(match[1]);
    await page.getByLabel('Nueva contraseña').fill(newPassword);
    await page.getByRole('button', { name: 'Actualizar contraseña' }).click();
    await expect(page.locator('section [role=status]')).toContainText('Contraseña actualizada');
    await expect(page.getByLabel('Código de recuperación')).toHaveValue('');
    await expect(page.getByLabel('Nueva contraseña')).toHaveValue('');

    await previousPage.reload();
    await expect(previousPage.getByRole('heading', { name: 'Iniciar sesión' })).toBeVisible();
    await page.getByRole('link', { name: 'Volver a iniciar sesión' }).click();
    await login(page, oldPassword);
    await expect(page.locator('section [role=status]')).toContainText(
      'Correo o contraseña no válidos',
    );
    await login(page, newPassword);
    await expect(page.getByRole('button', { name: 'Cerrar sesión' })).toBeVisible();
    expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
  } finally {
    await previous.close();
    if (messageId)
      await request.delete(mailpit + '/api/v1/messages', { data: { IDs: [messageId] } });
  }
});
