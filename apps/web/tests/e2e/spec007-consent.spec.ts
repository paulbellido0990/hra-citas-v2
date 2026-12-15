import { expect, test } from '@playwright/test';
import { activateNotificationFixture } from '../../../api/tests/integration/notification-fixture.js';
import { signInPortalBrowser, withPortalBrowser } from './patient-portal-browser-fixture';

test.describe('SPEC-007 Consentimiento opt-in con capacidad DEMO (T033)', () => {
  test('shows honest DEMO capability when disabled and enabled, persists grant/revoke epochs, and keeps session/profile independent', async ({
    page,
  }) => {
    await withPortalBrowser(page, async (f) => {
      await signInPortalBrowser(page, f.pacienteA.cookie);
      await page.goto('/mi-portal');

      const section = page.getByRole('region', {
        name: /Preferencias de notificaciones informativas/i,
      });
      await expect(section).toBeVisible();
      await expect(section.getByText(/Captura DEMO administrativa deshabilitada/i)).toBeVisible();
      await expect(section.getByText(/no realiza entrega SMTP/i)).toBeVisible();

      const checkbox = section.getByRole('checkbox', {
        name: /Autorizo recibir notificaciones informativas por correo electrónico verificado/i,
      });
      await expect(checkbox).not.toBeChecked();

      // Enable isolated TEST DEMO capability without touching operational default
      await activateNotificationFixture(f);
      await page.reload();

      const activeSection = page.getByRole('region', {
        name: /Preferencias de notificaciones informativas/i,
      });
      await expect(
        activeSection.getByText(/Captura DEMO administrativa habilitada en entorno de prueba/i),
      ).toBeVisible();
      await expect(activeSection.getByText(/no realiza entrega SMTP/i)).toBeVisible();
      const activeCheckbox = activeSection.getByRole('checkbox', {
        name: /Autorizo recibir notificaciones informativas por correo electrónico verificado/i,
      });
      await expect(activeCheckbox).not.toBeChecked();

      // Grant (v0 -> v1), revoke (v1 -> v2), re-grant (v2 -> v3)
      await activeCheckbox.check();
      await activeSection.getByRole('button', { name: /Guardar preferencia/i }).click();
      await expect(activeSection.getByRole('status')).toContainText(/Consentimiento otorgado/i);
      await expect(activeSection.getByText(/Revisión 1/i)).toBeVisible();

      await activeCheckbox.uncheck();
      await activeSection.getByRole('button', { name: /Guardar preferencia/i }).click();
      await expect(activeSection.getByRole('status')).toContainText(/Consentimiento revocado/i);
      await expect(activeSection.getByText(/Revisión 2/i)).toBeVisible();

      // Verify profile/session remain intact and assistance section remains separate
      await page.getByText('Tu identificación y registro hospitalario', { exact: true }).click();
      await expect(page.getByText(f.recordA.hraHistoryCode)).toBeVisible();
      await expect(activeSection.getByText(/recuperación de cuenta/i)).toBeVisible();
      await expect(activeSection.getByText(/conformidades puntuales/i)).toBeVisible();

      // Delayed stale GET (version=0) must not restore superseded epoch
      const staleBody = {
        consent: {
          granted: false,
          channel: 'VERIFIED_ACCOUNT_EMAIL',
          verifiedEmail: f.pacienteA.account.email,
          consentVersion: 'optin-v1',
          version: 0,
          grantedAt: null,
          revokedAt: null,
          updatedAt: null,
          deliveryActive: true,
          deliveryNotice:
            'Captura DEMO administrativa habilitada en entorno de prueba; no realiza entrega SMTP ni acredita recepción o lectura.',
        },
        history: [],
      };
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let hold = true;
      await page.route('**/api/v1/patient-portal/notification-consent', async (route) => {
        if (route.request().method() === 'GET' && hold) {
          hold = false;
          await gate;
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: {
              'access-control-allow-origin': 'http://127.0.0.1:5173',
              'access-control-allow-credentials': 'true',
            },
            body: JSON.stringify(staleBody),
          });
          return;
        }
        await route.fallback();
      });

      await page.reload();
      const reloaded = page.getByRole('region', {
        name: /Preferencias de notificaciones informativas/i,
      });
      await expect(reloaded.getByText(/Revisión 2/i)).toBeVisible();
      release();
      await page.waitForTimeout(150);
      await expect(reloaded.getByText(/Revisión 2/i)).toBeVisible();
      await expect(reloaded.getByText(/Estado: Revocado/i)).toBeVisible();
    });
  });
});
