import { expect, test } from '@playwright/test';
import { activateNotificationFixture } from '../../../api/tests/integration/notification-fixture.js';
import {
  checkPortalViewportsAndAxe,
  signInPortalBrowser,
  withPortalBrowser,
} from './patient-portal-browser-fixture';

test.describe('SPEC-007 Accesibilidad WCAG 2.2 AA y reflujo 320 CSS px (T045/T047/T048)', () => {
  test('passes automated WCAG 2.2 AA, keyboard traversal and 320 CSS px reflow on consent controls and /admin/notificaciones', async ({
    page,
  }) => {
    await withPortalBrowser(page, async (f) => {
      await activateNotificationFixture(f);
      const establishment = await f.db.prisma.hraEstablishment.findFirstOrThrow();
      await f.db.prisma.notificationScope.createMany({
        data: [
          {
            accountId: f.admission.account.id,
            establishmentId: establishment.id,
            action: 'read_work',
          },
          {
            accountId: f.admission.account.id,
            establishmentId: establishment.id,
            action: 'recover',
          },
        ],
      });

      // 1. Patient portal consent controls with DEMO capability badge
      await signInPortalBrowser(page, f.pacienteA.cookie);
      await page.goto('/mi-portal');
      const consentSection = page.getByRole('region', {
        name: /Preferencias de notificaciones informativas/i,
      });
      await expect(consentSection.getByText(/Capacidad DEMO: Habilitada en prueba/i)).toBeVisible();
      await checkPortalViewportsAndAxe(page);

      // Keyboard toggle + submit on consent controls
      await page.setViewportSize({ width: 1280, height: 800 });
      const checkbox = consentSection.getByRole('checkbox', {
        name: /Autorizo recibir notificaciones informativas por correo electrónico verificado/i,
      });
      await checkbox.focus();
      await expect(checkbox).toBeFocused();
      await page.keyboard.press('Space');
      await expect(checkbox).toBeChecked();
      const saveBtn = consentSection.getByRole('button', { name: /Guardar preferencia/i });
      await saveBtn.focus();
      await page.keyboard.press('Enter');
      await expect(consentSection.getByRole('status')).toContainText(/Consentimiento otorgado/i);

      // 2. Administrative notifications operational view
      await signInPortalBrowser(page, f.admission.cookie);
      await page.goto('/admin/notificaciones');
      await expect(
        page.getByRole('heading', { level: 1, name: /Notificaciones administrativas DEMO/i }),
      ).toBeVisible();
      await checkPortalViewportsAndAxe(page);

      // Keyboard interaction with state filter select
      await page.setViewportSize({ width: 1280, height: 800 });
      const filter = page.getByLabel(/Filtrar por estado operativo/i);
      await filter.focus();
      await expect(filter).toBeFocused();
      await filter.selectOption('ACCEPTED');
      await expect(filter).toHaveValue('ACCEPTED');
    });
  });
});
