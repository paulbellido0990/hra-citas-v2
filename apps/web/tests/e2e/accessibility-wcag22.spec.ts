import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import dotenv from 'dotenv';
import { Client } from 'pg';
import {
  testMaintenanceUrl,
  verifyCreatedTestDatabase,
} from '../../../api/tests/support/test-database-target.js';

const root = path.resolve(import.meta.dirname, '../../../..');
dotenv.config({ path: path.join(root, '.env') });
const apiDir = path.join(root, 'apps/api');
const api = 'http://127.0.0.1:4006';
const frontendApi = new URL(process.env.VITE_API_BASE_URL ?? 'http://127.0.0.1:4000/api/v1');
const mailpit = 'http://127.0.0.1:' + (process.env.MAILPIT_UI_PORT ?? '8025');
const databaseName = 'hra_test_a11y_' + randomBytes(8).toString('hex');
const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
let admin: Client;
let server: ChildProcess;
let exited: Promise<unknown> | undefined;
let created = false;

test.use({ trace: 'off' });

test.beforeAll(async () => {
  const url = testMaintenanceUrl(process.env.DATABASE_URL, '5433');
  admin = new Client({ connectionString: url.href });
  await admin.connect();
  await admin.query('CREATE DATABASE "' + databaseName + '"');
  created = true;
  url.pathname = '/' + databaseName;
  const env = {
    ...process.env,
    DATABASE_URL: url.href,
    NODE_ENV: 'development',
    REPORT_SEAL_KEY: randomBytes(32).toString('hex'),
    API_HOST: '127.0.0.1',
    API_PORT: new URL(api).port,
    WEB_BASE_URL: 'http://127.0.0.1:5173',
    COOKIE_SECURE: 'false',
  };
  await verifyCreatedTestDatabase(url, env.DATABASE_URL);
  execFileSync(
    process.execPath,
    [path.join(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'],
    { cwd: apiDir, env, stdio: 'pipe' },
  );
  const database = new Client({ connectionString: url.href });
  await database.connect();
  try {
    await database.query(
      "INSERT INTO roles (id, code, description, is_privileged) VALUES (gen_random_uuid(), 'PACIENTE', 'Synthetic patient', false)",
    );
  } finally {
    await database.end();
  }
  server = spawn(process.execPath, ['dist/index.js'], { cwd: apiDir, env, stdio: 'ignore' });
  exited = new Promise((resolve) => server.once('exit', resolve));
  await expect
    .poll(async () => {
      if (server.exitCode !== null)
        throw new Error('Accessibility API process exited before readiness.');
      return (await fetch(api + '/health').catch(() => null))?.ok ?? false;
    })
    .toBe(true);
});

test.afterAll(async () => {
  if (server && server.exitCode === null && server.signalCode === null) {
    server.kill('SIGTERM');
    await exited;
  }
  try {
    if (created) await admin.query('DROP DATABASE "' + databaseName + '"');
  } finally {
    await admin?.end();
  }
});

async function tabTo(page: Page, target: Locator) {
  for (let attempt = 0; attempt < 16; attempt++) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((el) => el === document.activeElement)) break;
  }
  await expect(target).toBeFocused();
  const indicator = await target.evaluate((el) => {
    const style = getComputedStyle(el);
    const hasOutline = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
    return el.matches(':focus-visible') && (hasOutline || style.boxShadow !== 'none');
  });
  expect(indicator, 'keyboard focus indicator').toBe(true);
}

async function checkLayoutAndContrast(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  const results = await new AxeBuilder({ page }).withTags(tags).analyze();
  expect(results.passes.some(({ id }) => id === 'color-contrast')).toBe(true);
  expect(results.violations).toEqual([]);
}

test('SC-009 real registration, contact verification and login by keyboard', async ({
  page,
  request,
}) => {
  test.setTimeout(215_000);
  await page.route(
    (url) =>
      url.origin === frontendApi.origin && url.pathname.startsWith(frontendApi.pathname + '/'),
    (route) => {
      const url = new URL(route.request().url());
      return route.continue({ url: api + url.pathname + url.search });
    },
  );
  const email =
    'a11y.' +
    randomBytes(8).toString('hex') +
    '@' +
    (process.env.SYNTHETIC_EMAIL_DOMAIN ?? 'synthetic.hra.local');
  const password = 'Clave-Ficticia-A11y-25';
  let messageId: string | undefined;
  const status = page.locator('section [role=status]');
  try {
    await page.setViewportSize({ width: 320, height: 720 });
    await page.goto('/register');
    await checkLayoutAndContrast(page);
    const started = performance.now();
    await tabTo(page, page.getByLabel('Correo sintético'));
    await page.keyboard.insertText(email);
    await tabTo(page, page.getByLabel('Contraseña'));
    await page.keyboard.insertText(password);
    await tabTo(page, page.getByRole('button', { name: 'Solicitar registro' }));
    await page.keyboard.press('Enter');
    await expect(status).toContainText('Si el correo es elegible');
    await expect(status).toBeFocused();
    await tabTo(page, page.getByRole('link', { name: 'Verificar mi contacto' }));
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Verificar contacto' })).toBeVisible();
    await checkLayoutAndContrast(page);
    await expect
      .poll(
        async () => {
          const reply = await request.get(mailpit + '/api/v1/search', { params: { query: email } });
          expect(reply.ok()).toBe(true);
          messageId = ((await reply.json()) as { messages?: { ID: string }[] }).messages?.[0]?.ID;
          return Boolean(messageId);
        },
        { timeout: 150_000 },
      )
      .toBe(true);
    const message = await request.get(mailpit + '/api/v1/message/' + messageId);
    expect(message.ok()).toBe(true);
    const token = /Token de un solo uso: ([A-Za-z0-9_-]{43})/.exec(
      ((await message.json()) as { Text: string }).Text,
    )?.[1];
    if (!token) throw new Error('Expected one-time token in synthetic channel.');
    await tabTo(page, page.locator('input[name=token]'));
    await page.keyboard.insertText(token);
    await tabTo(page, page.getByRole('button', { name: /^Verificar / }));
    await page.keyboard.press('Enter');
    await expect(status).toContainText('Contacto verificado');
    await expect(status).toBeFocused();
    const registerMs = Math.round(performance.now() - started);
    expect(registerMs).toBeLessThan(180_000);

    // The primary navigation is now disclosed explicitly on mobile.
    await tabTo(page, page.locator('button[aria-controls="app-navigation"]'));
    await page.keyboard.press('Enter');
    await tabTo(page, page.getByRole('link', { name: 'Iniciar sesión' }));
    await page.keyboard.press('Enter');
    await expect(page.getByLabel('Correo verificado')).toBeVisible();
    await checkLayoutAndContrast(page);
    const loginStarted = performance.now();
    await tabTo(page, page.getByLabel('Correo verificado'));
    await page.keyboard.insertText(email);
    await tabTo(page, page.getByLabel('Contraseña'));
    await page.keyboard.insertText(password);
    await tabTo(page, page.getByRole('button', { name: 'Iniciar sesión' }));
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Cerrar sesión' })).toBeVisible({
      timeout: 30_000,
    });
    const loginMs = Math.round(performance.now() - loginStarted);
    expect(loginMs).toBeLessThan(30_000);
    await checkLayoutAndContrast(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await checkLayoutAndContrast(page);
    // Durations cover the automated journey only, using synthetic accounts and the live Mailpit channel.
    console.log(
      'SC-009 automated: registration + verification=' +
        registerMs +
        ' ms, login=' +
        loginMs +
        ' ms',
    );
  } finally {
    if (messageId)
      await request.delete(mailpit + '/api/v1/messages', { data: { IDs: [messageId] } });
  }
});
