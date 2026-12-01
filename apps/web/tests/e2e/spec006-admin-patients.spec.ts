import { expect, test } from '@playwright/test';
import { signInPortalBrowser, withPortalBrowser } from './patient-portal-browser-fixture';

test('E2E-006-03: ADMISION_HRA creates, looks up, corrects synthetic patient and PACIENTE is denied', async ({
  page,
}) => {
  await withPortalBrowser(
    page,
    async (f) => {
      // 1. PACIENTE is denied access to /admin/pacientes
      await signInPortalBrowser(page, f.pacienteA.cookie);
      await page.goto('/admin/pacientes');
      await expect(page.getByText(/acceso restringido|admisión hra/i).first()).toBeVisible();

      // 2. ADMISION_HRA with MFA and scopes accesses /admin/pacientes
      await signInPortalBrowser(page, f.admission.cookie);
      await page.goto('/admin/pacientes');
      await expect(
        page.getByRole('heading', { level: 1, name: /gestión de pacientes sintéticos/i }),
      ).toBeVisible();
      await expect(
        page.getByText(/sin consulta externa|no consulta servicios externos/i).first(),
      ).toBeVisible();

      // 3. Manual synthetic intake
      await page.getByLabel('DNI sintético (8 dígitos, inicia en 9)').fill('90006301');
      await page.getByLabel('Código de historia HRA sintético').fill('HRA-SYN-6301');
      await page.getByLabel('Nombre completo sintético').fill('Paciente Manual Browser');
      await page
        .getByLabel('Cobertura SIS simulada inicial')
        .selectOption('SIS_SIMULATED_ELIGIBLE');
      await page.getByRole('button', { name: 'Registrar paciente sintético' }).click();

      await expect(page.getByRole('status').filter({ hasText: /registrado/i })).toBeVisible();
      await expect(page.getByText('HRA-SYN-6301').first()).toBeVisible();
      await expect(page.getByText('****6301').first()).toBeVisible();
      await expect(page.locator('dd', { hasText: 'SIS simulado elegible' })).toBeVisible();

      // 4. Exact lookup by HRA history code (no open directory)
      await page.getByLabel('Criterio exacto').selectOption('HRA_HISTORY_CODE');
      await page.getByLabel('Valor exacto').fill('HRA-SYN-6301');
      await page.getByRole('button', { name: 'Consultar registro puntual' }).click();
      await expect(
        page.getByRole('status').filter({ hasText: /consultado correctamente/i }),
      ).toBeVisible();
      await expect(page.locator('dd', { hasText: 'Paciente Manual Browser' })).toBeVisible();

      // 5. Controlled correction (fullName + SIS coverage) with immutable DNI/HRA code notice
      f.clock.set('2026-12-01T12:03:00Z');
      await page.getByLabel('Nuevo nombre completo sintético').fill('Paciente Manual Corregido');
      await page.getByLabel('Nueva cobertura SIS simulada').selectOption('SIS_UNVERIFIED');
      await page
        .getByLabel('Motivo administrativo obligatorio')
        .selectOption('ADMINISTRATIVE_DATA_CORRECTION');
      await page.getByRole('button', { name: 'Guardar corrección controlada' }).click();

      await expect(
        page.getByRole('status').filter({ hasText: /corrección registrada/i }),
      ).toBeVisible();
      await expect(page.locator('dd', { hasText: 'Paciente Manual Corregido' })).toBeVisible();
      await expect(page.locator('dd', { hasText: 'Estado SIS no verificado' })).toBeVisible();
      await expect(
        page.getByRole('heading', { level: 3, name: /historial de correcciones/i }),
      ).toBeVisible();
      await expect(page.getByText(/ADMINISTRATIVE_DATA_CORRECTION/)).toBeVisible();
    },
    { abuseRegisterThreshold: 15 },
  );
});
