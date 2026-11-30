import { once } from 'node:events';
import { expect, test } from '@playwright/test';
import { createReferredBookingFixture } from '../../../api/tests/integration/referrals-scheduling-fixture.js';
import { checkReferralViewports, signInReferralBrowser } from './referral-browser-fixture';

const api = new URL(process.env.VITE_API_BASE_URL ?? 'http://127.0.0.1:4000/api/v1');

test('SPEC-005 schedules and reads a referred ticket through the holder and private recipient UI', async ({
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
    const ref = await f.accepted('SYN-BOOK-BROWSER');
    await signInReferralBrowser(page, f.patient.cookie);
    await page.goto('/mis-referencias');
    await page.getByRole('link', { name: 'SYN-BOOK-BROWSER' }).click();
    await expect(page.getByText('Sin cita programada.', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Consultar destinatarios' })).toBeVisible();
    await checkReferralViewports(page);
    await page.getByRole('button', { name: 'Consultar destinatarios' }).press('Enter');
    await page.getByLabel('Destinatario de Admisión').selectOption({ index: 1 });
    await page.getByLabel('Fecha del cupo').fill('2026-12-02');
    await page.getByRole('button', { name: 'Buscar cupos para la referencia' }).press('Enter');
    await expect(page.getByText('No hay cupos disponibles para esta fecha.')).toBeVisible();
    await page.getByLabel('Fecha del cupo').fill('2026-12-01');
    await page.getByRole('button', { name: 'Buscar cupos para la referencia' }).press('Enter');
    await page.getByLabel('Cupo exacto').selectOption({ index: 1 });
    await page.getByLabel('Confirmo el trámite con el destinatario y cupo seleccionados').check();
    await page.getByRole('button', { name: 'Autorizar programación' }).press('Enter');
    await expect(page.getByText('Conformidad emitida.', { exact: true })).toBeVisible();
    const grant = await f.db.prisma.assistanceGrant.findFirstOrThrow({
      where: { referralId: ref.id },
    });
    const worker = grant.employeeAccountId === f.admission.account.id ? f.admission : f.recipient;
    await signInReferralBrowser(page, worker.cookie);
    await page.goto('/admin/referencias');
    await page.getByRole('link', { name: 'Conformidades recibidas' }).click();
    await page.getByRole('button', { name: 'Consultar conformidades' }).press('Enter');
    await page.getByLabel('Confirmo la programación solicitada').check();
    const retryKeys: Array<string | undefined> = [];
    await page.route('**/admin/referrals/*/schedule', async (route) => {
      retryKeys.push(route.request().headers()['idempotency-key']);
      if (retryKeys.length > 1) {
        await route.fallback();
        return;
      }
      const url = new URL(route.request().url());
      const discarded = await route.fetch({
        url: `http://127.0.0.1:${bound.port}${url.pathname}${url.search}`,
      });
      expect(discarded.status()).toBe(201);
      await discarded.dispose();
      await route.abort('failed');
    });
    await page.getByRole('button', { name: 'Confirmar cita referida' }).press('Enter');
    await expect(page.getByRole('alert')).toBeVisible();
    await page.getByRole('button', { name: 'Confirmar cita referida' }).press('Enter');
    await expect(page.getByText('Cita referida confirmada.', { exact: true })).toBeVisible();
    expect(retryKeys).toHaveLength(2);
    expect(retryKeys[0]).toBeTruthy();
    expect(retryKeys[1]).toBe(retryKeys[0]);
    await checkReferralViewports(page);
    await signInReferralBrowser(page, f.patient.cookie);
    await page.goto('/mis-referencias');
    await page.getByRole('link', { name: 'SYN-BOOK-BROWSER' }).click();
    await page.getByRole('link', { name: 'Consultar ticket de la cita' }).click();
    await page.getByRole('button', { name: 'Consultar ticket' }).click();
    await expect(page.getByText('Ticket vigente', { exact: true })).toBeVisible();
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
