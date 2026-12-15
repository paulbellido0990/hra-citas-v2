import { expect, test } from '@playwright/test';
import { signInPortalBrowser, withPortalBrowser } from './patient-portal-browser-fixture';

test.describe('SPEC-006 Acceso asistido acotado y conformidades diferenciadas (E2E-006-04, T037)', () => {
  test('exposes bounded contextual links on /admin/pacientes and a distinct temporary-assistance section separated from RF-015 opt-in on /mi-portal', async ({
    page,
  }) => {
    await withPortalBrowser(page, async (f) => {
      // 1. ADMISION_HRA on /admin/pacientes sees bounded contextual links (without impersonation or opt-in controls)
      await signInPortalBrowser(page, f.admission.cookie);
      await page.goto('/admin/pacientes');

      const assistedRegion = page.getByRole('region', {
        name: /Accesos operativos asistidos acotados/i,
      });
      await expect(assistedRegion).toBeVisible();
      await expect(
        assistedRegion.getByRole('link', { name: /Vinculación de cuentas y registros/i }),
      ).toHaveAttribute('href', '/admin/account-access');
      await expect(
        assistedRegion.getByRole('link', { name: /Citas asistidas con conformidad vigente/i }),
      ).toHaveAttribute('href', '/admin/citas');
      await expect(
        assistedRegion.getByRole('link', { name: /Programación referida con conformidad/i }),
      ).toHaveAttribute('href', '/admin/referencias/conformidades');
      await expect(assistedRegion.getByText(/conformidad vigente del titular/i)).toBeVisible();

      // ADMISION_HRA visiting /mi-portal is denied cleanly
      await page.goto('/mi-portal');
      await expect(
        page.getByText(/Vista exclusiva para titulares con rol de paciente/i),
      ).toBeVisible();

      // 2. Patient on /mi-portal sees distinct section for temporary assistance grants separated from RF-015 opt-in
      await signInPortalBrowser(page, f.pacienteA.cookie);
      await page.goto('/mi-portal');

      await page.getByText('Conformidades puntuales de atención asistida', { exact: true }).click();
      const assistanceSection = page
        .locator('details')
        .filter({ hasText: 'Conformidades puntuales de atención asistida' });
      await expect(assistanceSection).toBeVisible();
      await expect(
        assistanceSection.getByText(/independientes de tus preferencias de notificaciones/i),
      ).toBeVisible();
      await expect(
        assistanceSection.getByRole('link', { name: /Solicitar asistencia al reservar/i }),
      ).toHaveAttribute('href', '/disponibilidad');
      await expect(
        assistanceSection.getByRole('link', { name: /Gestionar conformidades en Mis citas/i }),
      ).toHaveAttribute('href', '/mis-citas');
      await expect(
        assistanceSection.getByRole('link', { name: /Gestionar conformidades de referencias/i }),
      ).toHaveAttribute('href', '/mis-referencias');

      // Opt-in notification consent section stays cleanly separate
      await expect(
        page.getByRole('region', { name: /Preferencias de notificaciones informativas/i }),
      ).toBeVisible();
    });
  });
});
