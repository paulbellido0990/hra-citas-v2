import { expect, test } from '@playwright/test';
import { activateNotificationFixture } from '../../../api/tests/integration/notification-fixture.js';
import { signInPortalBrowser, withPortalBrowser } from './patient-portal-browser-fixture';

test.describe('SPEC-007 Honestidad de capacidad DEMO sin SMTP ni lectura (T046/T047)', () => {
  test('clearly distinguishes deliveryActive=false vs true, capability vs acceptance, and never claims SMTP delivery, receipt or reading', async ({
    page,
  }) => {
    await withPortalBrowser(page, async (f) => {
      await signInPortalBrowser(page, f.pacienteA.cookie);
      await page.goto('/mi-portal');

      const section = page.getByRole('region', {
        name: /Preferencias de notificaciones informativas/i,
      });
      await expect(section.getByText(/Capacidad DEMO: Deshabilitada/i)).toBeVisible();
      await expect(section.getByText(/no realiza entrega SMTP/i)).toBeVisible();
      await expect(
        section.getByText(/ni acredita recepción o lectura|no acredita recepción ni lectura/i),
      ).toBeVisible();
      await expect(
        section.getByText(/no existe buzón del paciente|sin buzón de mensajes/i),
      ).toBeVisible();

      const bodyDisabled = await section.innerText();
      expect(bodyDisabled).not.toMatch(
        /entregado al buzón|leído por el titular|aprobación oficial/i,
      );

      await activateNotificationFixture(f);
      await page.reload();

      const activeSection = page.getByRole('region', {
        name: /Preferencias de notificaciones informativas/i,
      });
      await expect(activeSection.getByText(/Capacidad DEMO: Habilitada en prueba/i)).toBeVisible();
      await expect(
        activeSection.getByText(
          /capacidad activa no equivale a consentimiento, envío SMTP, recepción ni lectura/i,
        ),
      ).toBeVisible();
    });
  });
});
