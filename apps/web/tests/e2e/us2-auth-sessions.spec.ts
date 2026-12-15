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
const apiOrigin = 'http://127.0.0.1:4001';
const webOrigin = 'http://127.0.0.1:5173';
const frontendApiRoot = new URL(process.env.VITE_API_BASE_URL ?? 'http://127.0.0.1:4000/api/v1');
const mailpit = 'http://127.0.0.1:' + (process.env.MAILPIT_UI_PORT ?? '8025');
const databaseName = 'hra_test_us2_e2e_' + randomBytes(8).toString('hex');
const axeTags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
let admin: Client;
let database: Client;
let server: ChildProcess;
let exited: Promise<unknown> | undefined;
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
    API_PORT: new URL(apiOrigin).port,
    COOKIE_SECURE: 'false',
    WEB_BASE_URL: webOrigin,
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
  exited = new Promise((resolve) => server.once('exit', resolve));
  await expect
    .poll(async () => {
      if (server.exitCode !== null) throw new Error('US2 API process exited before readiness.');
      return (await fetch(apiOrigin + '/health').catch(() => null))?.ok ?? false;
    })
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

test('registers via Mailpit, logs in, renews CSRF, logs out and handles expiration', async ({
  page,
  context,
  request,
}) => {
  const email =
    'us2.' +
    randomBytes(8).toString('hex') +
    '@' +
    (process.env.SYNTHETIC_EMAIL_DOMAIN ?? 'synthetic.hra.local');
  const password = 'Clave-Ficticia-26';
  let messageId: string | undefined;

  // Each live browser suite has its own API and database, including in parallel CI.
  await page.route(
    (url) =>
      url.origin === frontendApiRoot.origin &&
      url.pathname.startsWith(frontendApiRoot.pathname + '/'),
    (route) => {
      const url = new URL(route.request().url());
      return route.continue({ url: apiOrigin + url.pathname + url.search });
    },
  );
  const enterCredentials = async () => {
    await page.getByLabel('Correo verificado').fill(email);
    await page.getByLabel('Contraseña').fill(password);
    await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  };
  const logoutButton = page.getByRole('button', { name: 'Cerrar sesión' });
  const status = page.locator('section [role=status]');

  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/register');
    await page.getByLabel('Correo sintético').fill(email);
    await page.getByLabel('Contraseña').fill(password);
    await page.getByRole('button', { name: 'Solicitar registro' }).click();
    await expect(status).toContainText('Si el correo es elegible');

    await page.locator('button[aria-controls="app-navigation"]').click();
    await page.getByRole('link', { name: 'Iniciar sesión' }).click();
    await enterCredentials();
    await expect(status).toContainText('Correo o contraseña no válidos');
    await expect(status).toBeFocused();
    expect((await new AxeBuilder({ page }).withTags(axeTags).analyze()).violations).toEqual([]);

    await expect
      .poll(async () => {
        const search = await request.get(mailpit + '/api/v1/search', { params: { query: email } });
        expect(search.ok()).toBe(true);
        messageId = ((await search.json()) as { messages?: { ID: string }[] }).messages?.[0]?.ID;
        return Boolean(messageId);
      })
      .toBe(true);
    const delivery = await request.get(mailpit + '/api/v1/message/' + messageId);
    const match = /Token de un solo uso: ([A-Za-z0-9_-]{43})/.exec(
      ((await delivery.json()) as { Text: string }).Text,
    );
    if (!match?.[1]) throw new Error('No se encontró el código sintético en Mailpit.');
    await page.goto('/verify-contact');
    await page.locator('input[name=token]').fill(match[1]);
    await page.getByRole('button', { name: /^Verificar / }).click();
    await expect(status).toContainText('Contacto verificado');

    await page.locator('button[aria-controls="app-navigation"]').click();
    await page.getByRole('link', { name: 'Iniciar sesión' }).click();
    const renewedAtLogin = page.waitForResponse(
      (response) => response.url().endsWith('/auth/csrf-token') && response.ok(),
    );
    await enterCredentials();
    await renewedAtLogin;
    await expect(logoutButton).toBeVisible();
    expect((await new AxeBuilder({ page }).withTags(axeTags).analyze()).violations).toEqual([]);
    const cookie = (await context.cookies()).find(({ name }) => name === 'hra_sid');
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });
    if (!cookie) throw new Error('Cookie de sesión ausente.');
    expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);

    await page.reload();
    await expect(logoutButton).toBeVisible();
    const logout = page.waitForResponse((response) => response.url().endsWith('/auth/logout'));
    await logoutButton.click();
    expect((await logout).status()).toBe(204);
    await expect(status).toContainText('Cerraste sesión');
    expect(
      (
        await request.get(apiOrigin + '/api/v1/auth/me', {
          headers: { Cookie: cookie.name + '=' + cookie.value },
        })
      ).status(),
    ).toBe(401);

    await enterCredentials();
    await expect(logoutButton).toBeVisible();
    const expired = await database.query(
      `UPDATE sessions s SET created_at = now() - interval '32 minutes',
         last_activity_at = now() - interval '31 minutes', idle_expires_at = now() - interval '1 minute'
       FROM digital_accounts a WHERE s.account_id = a.id AND a.email = $1 AND s.status = 'ACTIVE'`,
      [email],
    );
    expect(expired.rowCount).toBe(1);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(status).toContainText('Tu sesión terminó');
    await expect(page.getByRole('heading', { name: 'Iniciar sesión' })).toBeVisible();
  } finally {
    if (messageId)
      await request.delete(mailpit + '/api/v1/messages', { data: { IDs: [messageId] } });
  }
});
