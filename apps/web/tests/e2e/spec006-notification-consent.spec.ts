import { expect, test } from '@playwright/test';
import { signInPortalBrowser, withPortalBrowser } from './patient-portal-browser-fixture';

test.describe('SPEC-006 Consentimiento opt-in de notificaciones (E2E-006-02, T031)', () => {
  test('defaults unchecked on verified email, grants explicitly, persists across reload, revokes cleanly and stays separated from recovery/assistance', async ({
    page,
  }) => {
    await withPortalBrowser(page, async (f) => {
      await signInPortalBrowser(page, f.pacienteA.cookie);
      await page.goto('/mi-portal');

      const consentSection = page.getByRole('region', {
        name: /Preferencias de notificaciones informativas/i,
      });
      await expect(consentSection).toBeVisible();

      // Default opt-in MUST NOT be preselected (AC-014)
      const optInCheckbox = consentSection.getByRole('checkbox', {
        name: /Autorizo recibir notificaciones informativas por correo electrónico verificado/i,
      });
      await expect(optInCheckbox).not.toBeChecked();
      await expect(
        consentSection.locator('dd', { hasText: f.pacienteA.account.email }),
      ).toBeVisible();
      await expect(consentSection.getByText(/SPEC-007/i).first()).toBeVisible();
      await expect(consentSection.getByText(/recuperación de cuenta/i)).toBeVisible();
      await expect(consentSection.getByText(/conformidades puntuales/i)).toBeVisible();

      // Explicit grant (AC-015)
      await optInCheckbox.check();
      await consentSection.getByRole('button', { name: /Guardar preferencia/i }).click();
      await expect(consentSection.getByRole('status')).toContainText(/Consentimiento otorgado/i);

      // Persists after full reload
      await page.reload();
      const consentAfterReload = page.getByRole('region', {
        name: /Preferencias de notificaciones informativas/i,
      });
      await expect(
        consentAfterReload.getByRole('checkbox', {
          name: /Autorizo recibir notificaciones informativas por correo electrónico verificado/i,
        }),
      ).toBeChecked();
      await expect(consentAfterReload.getByText(/Otorgado/i).first()).toBeVisible();

      // Explicit revocation without affecting session or portal access (AC-016)
      await consentAfterReload
        .getByRole('checkbox', {
          name: /Autorizo recibir notificaciones informativas por correo electrónico verificado/i,
        })
        .uncheck();
      await consentAfterReload.getByRole('button', { name: /Guardar preferencia/i }).click();
      await expect(consentAfterReload.getByRole('status')).toContainText(
        /Consentimiento revocado/i,
      );

      // Reload confirms revoked state and session/profile still intact
      await page.reload();
      await expect(page.getByText(f.recordA.hraHistoryCode)).toBeVisible();
      await expect(
        page
          .getByRole('region', { name: /Preferencias de notificaciones informativas/i })
          .getByRole('checkbox', {
            name: /Autorizo recibir notificaciones informativas por correo electrónico verificado/i,
          }),
      ).not.toBeChecked();
    });
  });
});
