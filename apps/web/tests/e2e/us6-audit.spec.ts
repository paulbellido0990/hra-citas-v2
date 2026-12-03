import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { argon2id, hash } from 'argon2';
import dotenv from 'dotenv';
import { Secret, TOTP } from 'otpauth';
import { Client } from 'pg';

const root = path.resolve(import.meta.dirname, '../../../..');
dotenv.config({ path: path.join(root, '.env') });
const apiDir = path.join(root, 'apps/api');
const apiOrigin = 'http://127.0.0.1:4005';
const frontendApi = new URL(process.env.VITE_API_BASE_URL ?? 'http://127.0.0.1:4000/api/v1');
const databaseName = 'hra_test_us6_e2e_' + randomBytes(8).toString('hex');
const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const domain = process.env.SYNTHETIC_EMAIL_DOMAIN ?? 'synthetic.hra.local';
const auditor = 'auditor.us6@' + domain;
const patient = 'paciente.us6@' + domain;
const password = 'Clave-Auditoria-' + randomBytes(8).toString('hex');
const correlation = randomUUID();
let admin: Client;
let database: Client;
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
    API_PORT: '4005',
    WEB_BASE_URL: 'http://127.0.0.1:5173',
  };
  const run = (args: string[], extra?: NodeJS.ProcessEnv) =>
    execFileSync(process.execPath, args, { cwd: apiDir, env: { ...env, ...extra }, stdio: 'pipe' });
  run([path.join(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy']);
  run([path.join(root, 'node_modules/tsx/dist/cli.mjs'), 'prisma/seeds/synthetic.seed.ts']);
  run(['dist/cli/bootstrap-admin.js'], {
    BOOTSTRAP_ADMIN_EMAIL: auditor,
    BOOTSTRAP_ADMIN_PASSWORD: password,
  });
  database = new Client({ connectionString: url.href });
  await database.connect();
  await database.query(
    `
    WITH account AS (
      INSERT INTO digital_accounts (id,email,password_hash,status,contact_verified_at,updated_at)
      VALUES (gen_random_uuid(),$1,$2,'ACTIVE',now(),now()) RETURNING id
    )
    INSERT INTO account_roles (account_id,role_id)
    SELECT account.id, roles.id FROM account,roles WHERE roles.code='PACIENTE'`,
    [
      patient,
      await hash(password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 }),
    ],
  );
  await database.query(
    `
    INSERT INTO security_audit_logs(id,correlation_id,occurred_at,action,target_resource,outcome,reason_code)
    VALUES (gen_random_uuid(),$1,now(),'LOGIN_FAILED','session','DENIED','SYNTHETIC_LATEST'),
      (gen_random_uuid(),$1,now()-interval '1 minute','LOGIN_FAILED','session','DENIED','SYNTHETIC_PREVIOUS'),
      (gen_random_uuid(),$1,now()-interval '2 minutes','REPORT_QUERIED','reports','SUCCESS','SYNTHETIC_REPORT')
  `,
    [correlation],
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

test('requires verified MFA, searches by correlation and paginates the accessible audit view', async ({
  page,
  browser,
}) => {
  const restricted = await browser.newContext();
  const other = await restricted.newPage();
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
  async function login(target: typeof page, email: string) {
    await target.goto('/login');
    await target.getByLabel('Correo verificado').fill(email);
    await target.getByLabel('Contraseña').fill(password);
    await target.getByRole('button', { name: 'Iniciar sesión' }).click();
  }
  try {
    await bind(page);
    await bind(other);
    await page.setViewportSize({ width: 390, height: 844 });
    await login(other, patient);
    await expect(other.getByRole('button', { name: 'Cerrar sesión' })).toBeVisible();
    await other.goto('/admin/audit-logs');
    await expect(other.getByText('Acceso reservado a administración de seguridad')).toBeVisible();
    await login(page, auditor);
    await expect(page.getByRole('link', { name: 'Bitácora de auditoría' })).toHaveCount(0);
    await page.getByRole('link', { name: 'Configurar autenticador' }).click();
    await page.getByRole('button', { name: 'Generar clave de enrolamiento' }).click();
    const manual = page.locator('dd code');
    await expect(manual).toBeVisible();
    const secret = await manual.textContent();
    if (!secret) throw new Error('No se recibió la clave de la fixture.');
    await page
      .getByLabel('Código de seis dígitos')
      .fill(new TOTP({ secret: Secret.fromBase32(secret) }).generate());
    await page.getByRole('button', { name: 'Confirmar enrolamiento' }).click();
    await page.getByRole('link', { name: 'Bitácora de auditoría' }).click();
    await page.getByLabel('Identificador de correlación').fill(correlation);
    await page.getByLabel('Resultados por página').fill('1');
    await page.locator('select[name=action]').selectOption('LOGIN_FAILED');
    await page.getByRole('button', { name: 'Buscar eventos' }).click();
    await expect(page.getByText('SYNTHETIC_LATEST')).toBeVisible();
    expect((await new AxeBuilder({ page }).withTags(tags).analyze()).violations).toEqual([]);
    await page.getByRole('button', { name: 'Página siguiente' }).click();
    await expect(page.getByText('SYNTHETIC_PREVIOUS')).toBeVisible();
    await expect(page.getByText('SYNTHETIC_LATEST')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Página siguiente' })).toHaveCount(0);
    await page.locator('select[name=action]').selectOption('REPORT_QUERIED', { timeout: 5_000 });
    await page.getByRole('button', { name: 'Buscar eventos' }).click();
    await expect(page.getByText('SYNTHETIC_REPORT')).toBeVisible();
    await expect(page.getByText('SYNTHETIC_LATEST')).toHaveCount(0);
    await page.getByLabel('Identificador de correlación').fill(randomUUID());
    await page.getByRole('button', { name: 'Buscar eventos' }).click();
    await expect(page.getByText('No se encontraron eventos')).toBeVisible();
    const read = await database.query(
      `SELECT count(*)::int AS total,
        count(*) FILTER (WHERE metadata->>'reportVariant'='ACTION_CATALOG')::int AS catalog
        FROM security_audit_logs WHERE action='AUDIT_LOG_QUERIED' AND outcome='SUCCESS'`,
    );
    expect(read.rows[0]?.total).toBeGreaterThanOrEqual(3);
    expect(read.rows[0]?.catalog).toBeGreaterThanOrEqual(1);
  } finally {
    await restricted.close();
  }
});
