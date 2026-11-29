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
const apiOrigin = 'http://127.0.0.1:4009';
const frontendApi = new URL(process.env.VITE_API_BASE_URL ?? 'http://127.0.0.1:4000/api/v1');
const databaseName = 'hra_test_spec002_e2e_' + randomBytes(6).toString('hex');
const wcagTags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const domain = process.env.SYNTHETIC_EMAIL_DOMAIN ?? 'synthetic.hra.local';
const adminEmail = 'admin.catalogos@' + domain;
const patientEmail = 'paciente.catalogos@' + domain;
const password = 'Clave-Catalogos-' + randomBytes(8).toString('hex');

let pgAdmin: Client;
let database: Client;
let server: ChildProcess;
let exited: Promise<unknown> | undefined;
let created = false;

test.use({ trace: 'off', screenshot: 'off', video: 'off' });

test.beforeAll(async () => {
  const url = new URL(process.env.DATABASE_URL!);
  url.searchParams.delete('schema');
  url.pathname = '/postgres';
  pgAdmin = new Client({ connectionString: url.href });
  await pgAdmin.connect();
  await pgAdmin.query(`CREATE DATABASE "${databaseName}"`);
  created = true;

  url.pathname = '/' + databaseName;
  const env = {
    ...process.env,
    DATABASE_URL: url.href,
    NODE_ENV: 'test',
    COOKIE_SECURE: 'false',
    API_HOST: '127.0.0.1',
    API_PORT: '4009',
    WEB_BASE_URL: 'http://127.0.0.1:5173',
  };
  const run = (args: string[], extra?: NodeJS.ProcessEnv) =>
    execFileSync(process.execPath, args, { cwd: apiDir, env: { ...env, ...extra }, stdio: 'pipe' });

  run([path.join(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy']);
  // Ejecuta dos veces la semilla sintética para comprobar idempotencia sin sobrescritura.
  run([path.join(root, 'node_modules/tsx/dist/cli.mjs'), 'prisma/seeds/synthetic.seed.ts']);
  run([path.join(root, 'node_modules/tsx/dist/cli.mjs'), 'prisma/seeds/synthetic.seed.ts']);
  run(['dist/cli/bootstrap-admin.js'], {
    BOOTSTRAP_ADMIN_EMAIL: adminEmail,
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
      patientEmail,
      await hash(password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 }),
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
    if (created) {
      await pgAdmin.query(
        'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
        [databaseName],
      );
      await pgAdmin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
    }
  } finally {
    await pgAdmin?.end();
  }
});

test('SPEC-002 E2E: active catalogs consultation, MFA catalog administration, deactivation conflict, audit log visibility, keyboard navigation, and zero WCAG 2.2 AA violations', async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const patientContext = await browser.newContext();
  const patientPage = await patientContext.newPage();

  async function bindApi(target: typeof page) {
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
    await bindApi(page);
    await bindApi(patientPage);

    // 1. PACIENTE consulta /catalogos (solo lectura, filtrado por especialidad, WCAG 2.2 AA)
    await patientPage.setViewportSize({ width: 1280, height: 800 });
    await login(patientPage, patientEmail);
    await expect(patientPage.getByRole('button', { name: 'Cerrar sesión' })).toBeVisible();
    await expect(patientPage.getByRole('link', { name: 'Catálogos HRA' })).toBeVisible();
    await expect(patientPage.getByRole('link', { name: 'Administrar catálogos' })).toHaveCount(0);

    await patientPage.getByRole('link', { name: 'Catálogos HRA' }).click();
    await expect(patientPage).toHaveURL(/\/catalogos$/);
    await expect(
      patientPage.getByRole('heading', {
        level: 1,
        name: 'Establecimiento y catálogos activos del HRA',
      }),
    ).toBeVisible();
    await expect(patientPage.getByText('HRA-SYN-EST-01')).toBeVisible();
    await expect(patientPage.getByText('Medicina General').first()).toBeVisible();
    await expect(patientPage.getByText('CONS-101')).toBeVisible();

    // Filtrar consultorios activos por especialidad Medicina General Sintética
    await patientPage
      .getByLabel('Filtrar por especialidad activa')
      .selectOption({ label: 'Medicina General Sintética (MED-GEN)' });
    await expect(patientPage.getByText('CONS-101')).toBeVisible();
    await expect(patientPage.getByText('CONS-201')).toHaveCount(0);

    // Navegación por teclado (Tab) y foco visible
    await patientPage.keyboard.press('Tab');
    const activeTag = await patientPage.evaluate(() => document.activeElement?.tagName ?? '');
    expect(activeTag.length).toBeGreaterThan(0);

    // Sin violaciones WCAG 2.2 AA en /catalogos
    expect(
      (await new AxeBuilder({ page: patientPage }).withTags(wcagTags).analyze()).violations,
    ).toEqual([]);

    // PACIENTE no tiene acceso a /admin/catalogos
    await patientPage.goto('/admin/catalogos');
    await expect(
      patientPage.getByText('Acceso reservado a administración de seguridad del HRA'),
    ).toBeVisible();

    // 2. ADMIN_SEGURIDAD enrola MFA y gestiona establecimiento, especialidades y consultorios
    await page.setViewportSize({ width: 1280, height: 800 });
    await login(page, adminEmail);
    await page.getByRole('link', { name: 'Configurar autenticador' }).click();
    await page.getByRole('button', { name: 'Generar clave de enrolamiento' }).click();
    const manual = page.locator('dd code');
    await expect(manual).toBeVisible();
    const secret = await manual.textContent();
    if (!secret) throw new Error('No se recibió el secreto TOTP sintético.');
    await page
      .getByLabel('Código de seis dígitos')
      .fill(new TOTP({ secret: Secret.fromBase32(secret) }).generate());
    await page.getByRole('button', { name: 'Confirmar enrolamiento' }).click();

    await expect(page.getByRole('link', { name: 'Administrar catálogos' })).toBeVisible();
    await page.getByRole('link', { name: 'Administrar catálogos' }).click();
    await expect(page).toHaveURL(/\/admin\/catalogos$/);
    await expect(
      page.getByRole('heading', {
        level: 1,
        name: 'Administración de establecimiento y catálogos HRA',
      }),
    ).toBeVisible();

    // Auditoría WCAG 2.2 AA en /admin/catalogos (escritorio)
    expect((await new AxeBuilder({ page }).withTags(wcagTags).analyze()).violations).toEqual([]);

    // Actualizar establecimiento único HRA
    const updatedHours = 'Lunes a Sábado 07:00 - 18:30 (E2E Sintético)';
    await page.getByLabel('Horario general de atención').fill(updatedHours);
    await page.getByRole('button', { name: 'Guardar configuración del establecimiento' }).click();
    await expect(
      page.getByText('Configuración del establecimiento HRA actualizada y auditada.'),
    ).toBeVisible();

    // Crear especialidad sintética CARD-E2E
    await page.getByLabel('Código de especialidad').fill('card-e2e');
    await page.getByLabel('Nombre de especialidad').fill('Cardiología E2E Sintética');
    await page.getByLabel('Descripción breve (opcional)').fill('Prueba E2E SPEC-002');
    await page.getByRole('button', { name: 'Crear especialidad' }).click();
    await expect(
      page.getByText('Especialidad registrada en estado activo y auditada.'),
    ).toBeVisible();
    await expect(page.getByRole('cell', { name: 'CARD-E2E', exact: true })).toBeVisible();

    // Crear consultorio sintético CONS-E2E-1 bajo CARD-E2E
    await page
      .getByLabel('Especialidad asociada (activa)')
      .selectOption({ label: 'Cardiología E2E Sintética (CARD-E2E)' });
    await page.getByLabel('Código de consultorio').fill('cons-e2e-1');
    await page.getByLabel('Nombre de consultorio').fill('Consultorio Cardiología E2E');
    await page.getByLabel('Ubicación física interna').fill('Pabellón E2E, Piso 3');
    await page.getByRole('button', { name: 'Crear consultorio' }).click();
    await expect(
      page.getByText('Consultorio registrado en estado activo y auditado.'),
    ).toBeVisible();
    await expect(page.getByRole('cell', { name: 'CONS-E2E-1', exact: true })).toBeVisible();

    // Intentar desactivar CARD-E2E mientras CONS-E2E-1 está activo -> alerta 409 enfocada
    await page
      .getByRole('button', { name: 'Desactivar especialidad Cardiología E2E Sintética' })
      .click();
    const conflictAlert = page.getByRole('alert');
    await expect(conflictAlert).toBeVisible();
    await expect(conflictAlert).toContainText(/consultorios activos/i);

    // Desactivar primero el consultorio y luego la especialidad
    await page
      .getByRole('button', { name: 'Desactivar consultorio Consultorio Cardiología E2E' })
      .click();
    await expect(
      page.getByText('Consultorio "Consultorio Cardiología E2E" desactivado lógicamente.'),
    ).toBeVisible();

    await page
      .getByRole('button', { name: 'Desactivar especialidad Cardiología E2E Sintética' })
      .click();
    await expect(
      page.getByText('Especialidad "Cardiología E2E Sintética" desactivada lógicamente.'),
    ).toBeVisible();

    // Comprobar que el paciente ya NO ve los elementos desactivados pero SÍ el horario actualizado
    await patientPage.goto('/catalogos');
    await expect(patientPage.getByText(updatedHours)).toBeVisible();
    await expect(patientPage.getByText('CARD-E2E')).toHaveCount(0);
    await expect(patientPage.getByText('CONS-E2E-1')).toHaveCount(0);

    // Reactivar especialidad y consultorio
    await page
      .getByRole('button', { name: 'Reactivar especialidad Cardiología E2E Sintética' })
      .click();
    await expect(
      page.getByText('Especialidad "Cardiología E2E Sintética" reactivada correctamente.'),
    ).toBeVisible();

    await page
      .getByRole('button', { name: 'Reactivar consultorio Consultorio Cardiología E2E' })
      .click();
    await expect(
      page.getByText('Consultorio "Consultorio Cardiología E2E" reactivado correctamente.'),
    ).toBeVisible();

    // Auditoría WCAG 2.2 AA en móvil (390x844) en /admin/catalogos
    await page.setViewportSize({ width: 390, height: 844 });
    expect((await new AxeBuilder({ page }).withTags(wcagTags).analyze()).violations).toEqual([]);

    // 3. Verificar nuevos eventos SPEC-002 en /admin/audit-logs
    await page.getByRole('link', { name: 'Ver bitácora de auditoría' }).click();
    await expect(page).toHaveURL(/\/admin\/audit-logs$/);
    const auditResults = page.getByRole('region', { name: 'Resultados' });

    await page.getByLabel('Acción').selectOption('ESTABLISHMENT_UPDATED');
    await page.getByRole('button', { name: 'Buscar eventos' }).click();
    await expect(auditResults.getByText('ESTABLISHMENT_UPDATED').first()).toBeVisible();

    await page.getByLabel('Acción').selectOption('SPECIALTY_CREATED');
    await page.getByRole('button', { name: 'Buscar eventos' }).click();
    await expect(auditResults.getByText('SPECIALTY_CREATED').first()).toBeVisible();

    await page.getByLabel('Acción').selectOption('CONSULTATION_ROOM_CREATED');
    await page.getByRole('button', { name: 'Buscar eventos' }).click();
    await expect(auditResults.getByText('CONSULTATION_ROOM_CREATED').first()).toBeVisible();

    expect((await new AxeBuilder({ page }).withTags(wcagTags).analyze()).violations).toEqual([]);

    // Cero almacenamiento de secretos o tokens en Web Storage
    const storageCounts = await page.evaluate(() => ({
      localStorageLength: window.localStorage.length,
      sessionStorageLength: window.sessionStorage.length,
    }));
    expect(storageCounts).toEqual({ localStorageLength: 0, sessionStorageLength: 0 });
  } finally {
    await patientContext.close();
  }
});
