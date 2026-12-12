import { expect, test } from '@playwright/test';
import { signInPortalBrowser, withPortalBrowser } from './patient-portal-browser-fixture';

test.describe('SPEC-006 Portal del paciente (E2E-006-01, T030)', () => {
  test('renders linked own profile without UUID, limited unlinked mode, isolation vs pacienteB, and unauthenticated notice', async ({
    page,
  }) => {
    await withPortalBrowser(page, async (f) => {
      // 1. Unauthenticated access -> clear notice without technical leaks (AC-004)
      await page.goto('/mi-portal');
      await expect(
        page.getByRole('heading', { level: 1, name: /Mi portal del paciente/i }),
      ).toBeVisible();
      await expect(page.getByText(/Inicia sesión con tu cuenta de paciente/i)).toBeVisible();
      await expect(page.getByRole('link', { name: /Iniciar sesión/i }).first()).toBeVisible();

      // 2. Linked pacienteA -> automatic own profile without manual UUID (AC-001, AC-002)
      await signInPortalBrowser(page, f.pacienteA.cookie);
      await page.goto('/mi-portal');
      await page.getByText('Tu identificación y registro hospitalario', { exact: true }).click();

      await expect(
        page.getByRole('heading', { level: 1, name: /Mi portal del paciente/i }),
      ).toBeVisible();
      await expect(
        page.getByText(/Entorno sintético del Hospital Regional de Ayacucho/i).first(),
      ).toBeVisible();
      await expect(page.getByText(f.recordA.hraHistoryCode)).toBeVisible();
      await expect(page.getByText(f.recordA.fullName)).toBeVisible();
      await expect(page.getByText('****0001')).toBeVisible();
      // Provenance RF-011 + SIS derived coverage RF-014 with non-official simulation disclaimer
      await expect(page.getByText(/Semilla sintética de demostración/i)).toBeVisible();
      await expect(page.getByText(/SIS simulado elegible/i)).toBeVisible();
      await expect(page.getByText(/no constituye acreditación oficial del SIS/i)).toBeVisible();
      await page.getByText('Conformidades puntuales de atención asistida', { exact: true }).click();
      await expect(page.getByText(/no permiten que el personal actúe en tu nombre/i)).toBeVisible();
      // Isolation vs pacienteB
      await expect(page.locator('body')).not.toContainText(f.recordB.hraHistoryCode);
      await expect(page.locator('body')).not.toContainText(f.recordB.fullName);

      // 3. Unlinked verified patient -> limited mode, guidance to Admisión HRA, zero self-linking, access to /catalogos (AC-003)
      await signInPortalBrowser(page, f.unlinkedPatient.cookie);
      await page.goto('/mi-portal');

      await expect(
        page.getByText(/Cuenta verificada sin registro hospitalario vinculado/i),
      ).toBeVisible();
      await expect(page.getByText(/Admisión HRA/i).first()).toBeVisible();
      await expect(page.getByText(/no permite autovinculación/i)).toBeVisible();
      await expect(
        page.getByRole('link', { name: /Ver catálogos activos/i }).first(),
      ).toBeVisible();
      await expect(page.locator('body')).not.toContainText(f.recordA.hraHistoryCode);
      await expect(page.locator('body')).not.toContainText(f.recordB.hraHistoryCode);

      // 4. Switch to pacienteB -> sees only own profile and SIS_UNVERIFIED
      await signInPortalBrowser(page, f.pacienteB.cookie);
      await page.goto('/mi-portal');
      await page.getByText('Tu identificación y registro hospitalario', { exact: true }).click();
      await expect(page.getByText(f.recordB.hraHistoryCode)).toBeVisible();
      await expect(page.getByText(/Estado SIS no verificado/i)).toBeVisible();
      await expect(page.locator('body')).not.toContainText(f.recordA.hraHistoryCode);
    });
  });
});
