import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import dotenv from 'dotenv';
import { Secret, TOTP } from 'otpauth';
import { Client } from 'pg';

const root = path.resolve(import.meta.dirname, '../../../..');
dotenv.config({ path: path.join(root, '.env') });
const apiDir = path.join(root, 'apps/api');
const apiOrigin = 'http://127.0.0.1:4002';
const frontendApi = new URL(process.env.VITE_API_BASE_URL ?? 'http://127.0.0.1:4000/api/v1');
const databaseName = 'hra_test_us3_e2e_' + randomBytes(8).toString('hex');
const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const domain = process.env.SYNTHETIC_EMAIL_DOMAIN ?? 'synthetic.hra.local';
const actor = 'actor@' + domain;
const target = 'target@' + domain;
const password = 'Clave-Sintetica-' + randomBytes(8).toString('hex');
let admin: Client;
let db: Client;
let server: ChildProcess;
let exited: Promise<unknown> | undefined;
let created = false;

test.use({ trace: 'off', screenshot: 'off', video: 'off' });
test.beforeAll(async () => {
  const url = new URL(process.env.DATABASE_URL!);
  url.searchParams.delete('schema');
  url.pathname = '/postgres';
  admin = new Client({ connectionString: url.href });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  created = true;
  url.pathname = '/' + databaseName;
  const env = {
    ...process.env,
    DATABASE_URL: url.href,
    NODE_ENV: 'test',
    COOKIE_SECURE: 'false',
    API_HOST: '127.0.0.1',
    API_PORT: '4002',
    WEB_BASE_URL: 'http://127.0.0.1:5173',
  };
  execFileSync(
    process.execPath,
    [path.join(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'],
    { cwd: apiDir, env, stdio: 'pipe' },
  );
  db = new Client({ connectionString: url.href });
  await db.connect();
  await db.query(`
    WITH admin_role AS (
      INSERT INTO roles (id, code, description, is_privileged)
      VALUES (gen_random_uuid(), 'ADMIN_SEGURIDAD', 'Synthetic', true) RETURNING id
    ), reset_permission AS (
      INSERT INTO permissions (id, resource, action)
      VALUES (gen_random_uuid(), 'mfa', 'reset_other') RETURNING id
    )
    INSERT INTO role_permissions (role_id, permission_id)
    SELECT admin_role.id, reset_permission.id FROM admin_role, reset_permission
  `);
  for (const email of [actor, target]) {
    execFileSync(process.execPath, ['dist/cli/bootstrap-admin.js'], {
      cwd: apiDir,
      stdio: 'pipe',
      env: { ...env, BOOTSTRAP_ADMIN_EMAIL: email, BOOTSTRAP_ADMIN_PASSWORD: password },
    });
  }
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
    await db?.end();
    if (created) await admin.query(`DROP DATABASE "${databaseName}"`);
  } finally {
    await admin?.end();
  }
});

test('enrolls, verifies and administers MFA using accessible pages and rotated sessions', async ({
  page,
  browser,
}) => {
  const other = await browser.newContext();
  const targetPage = await other.newPage();
  function routeApi(current: typeof page) {
    return current.route(
      (url) =>
        url.origin === frontendApi.origin && url.pathname.startsWith(frontendApi.pathname + '/'),
      (route) => {
        const url = new URL(route.request().url());
        return route.continue({ url: apiOrigin + url.pathname + url.search });
      },
    );
  }
  async function login(current: typeof page, email: string) {
    await current.goto('/login');
    await current.getByLabel('Correo verificado').fill(email);
    await current.getByLabel('Contraseña').fill(password);
    await current.getByRole('button', { name: 'Iniciar sesión' }).click();
    await expect(current.getByRole('link', { name: 'Configurar autenticador' })).toBeVisible();
    await expect(current.getByRole('link', { name: 'Restablecer MFA' })).toHaveCount(0);
  }
  async function enroll(current: typeof page, email: string) {
    await login(current, email);
    await current.getByRole('link', { name: 'Configurar autenticador' }).click();
    await current.getByRole('button', { name: 'Generar clave de enrolamiento' }).click();
    const data = current.locator('dd code');
    await expect(data).toBeVisible();
    if (current === page)
      expect((await new AxeBuilder({ page }).withTags(tags).analyze()).violations).toEqual([]);
    const manualKey = await data.textContent();
    if (!manualKey) throw new Error('La clave de la fixture no se recibió.');
    const totp = new TOTP({ secret: Secret.fromBase32(manualKey) });
    await current.getByLabel('Código de seis dígitos').fill(totp.generate());
    await current.getByRole('button', { name: 'Confirmar enrolamiento' }).click();
    await expect(current.getByText('Segundo factor verificado.')).toBeVisible();
    return totp;
  }

  try {
    await routeApi(page);
    await routeApi(targetPage);
    await page.setViewportSize({ width: 390, height: 844 });
    const totp = await enroll(page, actor);
    await enroll(targetPage, target);
    await page.getByRole('button', { name: 'Cerrar sesión' }).click();
    await expect(page.getByText('Cerraste sesión.')).toBeVisible();
    await login(page, actor);
    await page.getByRole('link', { name: 'Verificar segundo factor' }).click();
    expect((await new AxeBuilder({ page }).withTags(tags).analyze()).violations).toEqual([]);
    await page
      .getByLabel('Código de seis dígitos')
      .fill(totp.generate({ timestamp: Date.now() + 30_000 }));
    await page.getByRole('button', { name: 'Verificar código' }).click();
    await expect(page.getByText('Segundo factor verificado.')).toBeVisible();

    await page.getByRole('link', { name: 'Restablecer MFA' }).click();
    expect((await new AxeBuilder({ page }).withTags(tags).analyze()).violations).toEqual([]);
    const row = await db.query<{ id: string }>('SELECT id FROM digital_accounts WHERE email = $1', [
      target,
    ]);
    await page.getByLabel('Identificador de la cuenta').fill(row.rows[0]!.id);
    await page.getByLabel('Motivo del restablecimiento').fill('Pérdida del autenticador sintético');
    await page.getByRole('button', { name: 'Restablecer MFA de la cuenta' }).click();
    await expect(page.locator('section [role=status]')).toContainText('MFA restablecido');
    await targetPage.reload();
    await expect(targetPage.getByRole('heading', { name: 'Iniciar sesión' })).toBeVisible();
    expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
  } finally {
    await other.close();
  }
});
