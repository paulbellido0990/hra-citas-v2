import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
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
const apiOrigin = 'http://127.0.0.1:4003';
const frontendApi = new URL(process.env.VITE_API_BASE_URL ?? 'http://127.0.0.1:4000/api/v1');
const databaseName = 'hra_test_us4_e2e_' + randomBytes(8).toString('hex');
const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const domain = process.env.SYNTHETIC_EMAIL_DOMAIN ?? 'synthetic.hra.local';
const operator = 'operador.us4@' + domain;
const patient = 'paciente.us4@' + domain;
const password = 'Clave-Sintetica-' + randomBytes(8).toString('hex');
let admin: Client;
let database: Client;
let server: ChildProcess;
let exited: Promise<unknown> | undefined;
let created = false;
let accountId: string;
let ownId: string;
let otherId: string;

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
    API_PORT: '4003',
    WEB_BASE_URL: 'http://127.0.0.1:5173',
  };
  const run = (args: string[], extra?: NodeJS.ProcessEnv) =>
    execFileSync(process.execPath, args, { cwd: apiDir, env: { ...env, ...extra }, stdio: 'pipe' });
  run([path.join(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy']);
  run([path.join(root, 'node_modules/tsx/dist/cli.mjs'), 'prisma/seeds/synthetic.seed.ts']);
  run(['dist/cli/bootstrap-admin.js'], {
    BOOTSTRAP_ADMIN_EMAIL: operator,
    BOOTSTRAP_ADMIN_PASSWORD: password,
  });
  database = new Client({ connectionString: url.href });
  await database.connect();
  const account = await database.query<{ id: string }>(
    `
    WITH new_account AS (
      INSERT INTO digital_accounts (id,email,password_hash,status,contact_verified_at,updated_at)
      VALUES (gen_random_uuid(),$1,$2,'ACTIVE',now(),now()) RETURNING id
    )
    INSERT INTO account_roles (account_id,role_id)
    SELECT new_account.id, roles.id FROM new_account, roles WHERE roles.code='PACIENTE'
    RETURNING account_id AS id`,
    [
      patient,
      await hash(password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 }),
    ],
  );
  accountId = account.rows[0]!.id;
  const records = await database.query<{ id: string }>(
    'SELECT id FROM hospital_records ORDER BY hra_history_code LIMIT 2',
  );
  ownId = records.rows[0]!.id;
  otherId = records.rows[1]!.id;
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

test('links a verified account, shows its own record and revokes access after admin suspension', async ({
  page,
  browser,
}) => {
  const patientContext = await browser.newContext();
  const patientPage = await patientContext.newPage();
  async function bind(current: typeof page) {
    await current.route(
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
  }
  try {
    await bind(page);
    await bind(patientPage);
    await page.setViewportSize({ width: 390, height: 844 });
    await patientPage.setViewportSize({ width: 390, height: 844 });
    await login(page, operator);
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
    await page.getByRole('link', { name: 'Gestionar acceso a cuentas' }).click();
    await expect(page.getByRole('heading', { name: 'Acceso a cuentas' })).toBeVisible();
    const accessStatus = page
      .locator('form')
      .filter({ has: page.getByLabel('Operación') })
      .getByRole('status');
    expect((await new AxeBuilder({ page }).withTags(tags).analyze()).violations).toEqual([]);
    await page.getByLabel('Operación').selectOption('link');
    await page.getByLabel('Identificador de cuenta').fill(accountId);
    await page.getByLabel('Registro hospitalario del HRA').fill(ownId);
    await page.getByLabel('Motivo').fill('Vinculación sintética validada');
    await page.getByRole('button', { name: 'Vincular registro' }).click();
    await expect(accessStatus).toContainText('Registro hospitalario vinculado');

    await login(patientPage, patient);
    await patientPage.getByRole('link', { name: 'Mi registro hospitalario' }).click();
    await patientPage.getByLabel('Identificador del registro').fill(ownId);
    await patientPage.getByRole('button', { name: 'Consultar registro' }).click();
    await expect(patientPage.getByText('HRA-SYN-0001')).toBeVisible();
    expect(
      (await new AxeBuilder({ page: patientPage }).withTags(tags).analyze()).violations,
    ).toEqual([]);
    await patientPage.getByLabel('Identificador del registro').fill(otherId);
    await patientPage.getByRole('button', { name: 'Consultar registro' }).click();
    await expect(patientPage.locator('section [role=status]')).toContainText(
      'No tienes acceso a este registro',
    );
    await expect(patientPage.getByText('HRA-SYN-0001')).toHaveCount(0);

    await page.getByLabel('Operación').selectOption('status');
    await page.getByLabel('Identificador de cuenta').fill(accountId);
    await page.getByLabel('Estado de la cuenta').selectOption('SUSPENDED');
    await page.getByLabel('Motivo').fill('Suspensión sintética de prueba');
    await page.getByRole('button', { name: 'Actualizar estado' }).click();
    await expect(accessStatus).toContainText('Estado de la cuenta actualizado');
    await patientPage.reload();
    await expect(patientPage.getByText('Inicia sesión para consultar tu registro')).toBeVisible();
  } finally {
    await patientContext.close();
  }
});
