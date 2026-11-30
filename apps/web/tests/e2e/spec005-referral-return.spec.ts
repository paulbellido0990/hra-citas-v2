import { once } from 'node:events';
import { expect, test } from '@playwright/test';
import { createReferredBookingFixture } from '../../../api/tests/integration/referrals-scheduling-fixture.js';
import { checkReferralViewports, signInReferralBrowser } from './referral-browser-fixture';

const api = new URL(process.env.VITE_API_BASE_URL ?? 'http://127.0.0.1:4000/api/v1');

test('SPEC-005 records the simulated return, then separately closes with owner-visible status', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const f = await createReferredBookingFixture();
  const server = f.app.app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const bound = server.address();
    if (!bound || typeof bound === 'string') throw new Error('Missing TEST binding.');
    await page.route(
      (url) => url.origin === api.origin && url.pathname.startsWith(api.pathname + '/'),
      (route) => {
        const url = new URL(route.request().url());
        return route.continue({
          url: `http://127.0.0.1:${bound.port}${url.pathname}${url.search}`,
        });
      },
    );
    const ref = await f.book('SYN-RETURN-BROWSER');
    await f.outcome(ref.appointmentId, 'ATTENDED');
    await signInReferralBrowser(page, f.admission.cookie);
    await page.goto('/admin/referencias');
    await page.getByRole('link', { name: 'SYN-RETURN-BROWSER' }).click();
    await expect(page.getByRole('button', { name: 'Registrar contrarreferencia' })).toBeVisible();
    await page.getByRole('button', { name: 'Registrar contrarreferencia' }).press('Enter');
    await expect(page.getByText('Contrarreferencia registrada.', { exact: true })).toBeVisible();
    await expect(
      page.getByText('Contrarreferencia simulada - no es REFCON oficial', { exact: true }),
    ).toBeVisible();
    await expect(page.getByText('Aceptada', { exact: true })).toBeVisible();
    await page.getByLabel('Confirmo el cierre administrativo').check();
    await page.getByRole('button', { name: 'Cerrar referencia' }).press('Enter');
    await expect(page.getByText('Referencia cerrada.', { exact: true })).toBeVisible();
    await checkReferralViewports(page);
    await signInReferralBrowser(page, f.patient.cookie);
    await page.goto('/mis-referencias');
    await page.getByRole('link', { name: 'SYN-RETURN-BROWSER' }).click();
    await expect(page.getByText('Cerrada', { exact: true })).toBeVisible();
    await expect(page.getByText('Cita atendida.', { exact: true })).toBeVisible();
  } finally {
    await page.close();
    if (server.listening)
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    await f.app.drainBackgroundWork();
    await f.dispose();
  }
});
