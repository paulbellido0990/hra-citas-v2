import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { activateNotificationFixture } from '../../../api/tests/integration/notification-fixture.js';
import { signInPortalBrowser, withPortalBrowser } from './patient-portal-browser-fixture';

test.describe('SPEC-007 Límites del aviso de cupo y diferimiento RF-031 (T058-T059)', () => {
  test('explains that notices never enroll in a waitlist or reserve slots and that RF-031 is deferred without an assigned stage', async ({
    page,
  }) => {
    await withPortalBrowser(page, async (f) => {
      await activateNotificationFixture(f);
      await signInPortalBrowser(page, f.pacienteA.cookie);
      await page.goto('/mi-portal');

      const consentSection = page.getByRole('region', {
        name: /Preferencias de notificaciones informativas/i,
      });

      // Grant opt-in
      await consentSection
        .getByLabel(
          /Autorizo recibir notificaciones informativas por correo electrónico verificado/i,
        )
        .check();
      await consentSection.getByRole('button', { name: /Guardar preferencia/i }).click();
      await expect(consentSection.getByRole('status')).toContainText(/guardado|actualizado/i);

      // Absence regression: no waitlist enrollment, hold, offer, or automatic slot booking controls exist
      const mainText = await page.locator('main').innerText();
      expect(mainText).not.toMatch(
        /inscribirme en lista de espera|reservar cupo automáticamente|oferta de cupo liberado/i,
      );
      await expect(
        page.getByRole('button', { name: /lista de espera|cupo liberado/i }),
      ).toHaveCount(0);

      // T058 RED -> T059 GREEN: explicit portal explanation of no-waitlist boundary and RF-031 deferral
      await expect(consentSection).toContainText(
        /no inscriben en una lista de espera ni retienen, ofertan o reservan cupos/i,
      );
      await expect(consentSection).toContainText(
        /RF-031.*diferid[oa] fuera de SPEC-007 sin etapa futura asignada/i,
      );

      // Releasing an appointment via API does not create any waitlist UI or auto-booking for patient B
      await f.pacienteB
        .send(
          'put',
          '/patient-portal/notification-consent',
          { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
          randomUUID(),
        )
        .expect(200);
      await signInPortalBrowser(page, f.pacienteB.cookie);
      await page.goto('/mi-portal');
      await expect(page.locator('main')).toContainText(
        /no inscriben en una lista de espera ni retienen, ofertan o reservan cupos/i,
      );
    });
  });
});
