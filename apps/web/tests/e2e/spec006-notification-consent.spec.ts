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
      await page.getByText('Tu identificación y registro hospitalario', { exact: true }).click();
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

  test('ignores a delayed stale initial GET response arriving after a newer PUT confirmation (OBS-006-17)', async ({
    page,
  }) => {
    await withPortalBrowser(page, async (f) => {
      // Capture the genuine initial version=0 response from the real API before any PUT happens
      const initialGet = await f.pacienteA.get('/patient-portal/notification-consent').expect(200);
      expect(initialGet.body.consent.version).toBe(0);
      expect(initialGet.body.consent.granted).toBe(false);

      let releaseStaleGet!: () => void;
      const staleGetGate = new Promise<void>((resolve) => {
        releaseStaleGet = resolve;
      });
      let holdInitialGets = true;
      let markStaleGetSeen!: () => void;
      const staleGetSeen = new Promise<void>((resolve) => {
        markStaleGetSeen = resolve;
      });

      await page.route('**/api/v1/patient-portal/notification-consent', async (route) => {
        if (route.request().method() === 'GET' && holdInitialGets) {
          markStaleGetSeen();
          await staleGetGate;
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: {
              'access-control-allow-origin': 'http://127.0.0.1:5173',
              'access-control-allow-credentials': 'true',
              'x-correlation-id':
                initialGet.headers['x-correlation-id'] ?? '00000000-0000-4000-8000-000000000001',
            },
            body: JSON.stringify(initialGet.body),
          });
          return;
        }
        await route.fallback();
      });

      await signInPortalBrowser(page, f.pacienteA.cookie);
      await page.goto('/mi-portal');

      const consentSection = page.getByRole('region', {
        name: /Preferencias de notificaciones informativas/i,
      });
      await expect(consentSection).toBeVisible();
      await staleGetSeen;

      // User toggles early and submits PUT while initial GET (version=0) is still in flight
      const optInCheckbox = consentSection.getByRole('checkbox', {
        name: /Autorizo recibir notificaciones informativas por correo electrónico verificado/i,
      });
      await optInCheckbox.check();
      await consentSection.getByRole('button', { name: /Guardar preferencia/i }).click();
      await expect(consentSection.getByRole('status')).toContainText(/Consentimiento otorgado/i);
      await expect(consentSection.getByText(/Revisión 1/i)).toBeVisible();
      await expect(consentSection.getByText(/#1 · Consentimiento otorgado/i)).toBeVisible();

      // Now release the delayed stale GET (version=0, granted=false, history=[])
      holdInitialGets = false;
      releaseStaleGet();
      // Give React microtasks/render cycle a chance to process the stale response
      await page.waitForTimeout(200);

      // Stale GET MUST NOT overwrite granted state, expectedVersion (Revisión 1), history, or checkbox
      await expect(optInCheckbox).toBeChecked();
      await expect(consentSection.getByText(/Estado: Otorgado/i)).toBeVisible();
      await expect(consentSection.getByText(/Revisión 1/i)).toBeVisible();
      await expect(consentSection.getByText(/#1 · Consentimiento otorgado/i)).toBeVisible();

      // Subsequent revoke MUST still use expectedVersion=1 and succeed cleanly (no 409)
      await optInCheckbox.uncheck();
      await consentSection.getByRole('button', { name: /Guardar preferencia/i }).click();
      await expect(consentSection.getByRole('status')).toContainText(/Consentimiento revocado/i);
      await expect(consentSection.getByText(/Revisión 2/i)).toBeVisible();
    });
  });
});
