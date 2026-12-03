import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { signInReportBrowser, withReportBrowser } from './report-browser-fixture';

test('shows appointment and capacity filters with the audited report cut and empty results', async ({
  page,
}) => {
  await withReportBrowser(page, async (f) => {
    const actor = await f.createActor('ADMISION_HRA');
    const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    await f.db.prisma.reportScope.create({
      data: {
        accountId: actor.id,
        establishmentId: hra.id,
        action: 'appointments_read',
        generation: randomUUID(),
        updatedAt: new Date(),
      },
    });
    await signInReportBrowser(page, actor.session);
    await page.goto('/');
    await page.getByRole('link', { name: 'Reportes de citas' }).click({ timeout: 5_000 });
    await page.getByLabel('Desde').fill('2026-12-01');
    await page.getByLabel('Hasta').fill('2026-12-01');
    await page.getByLabel('Estado').selectOption('CANCELLED');
    const match = (url: URL) => url.pathname.endsWith('/admin/reports/appointments');
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      match,
      async (route) => {
        await barrier;
        await route.fallback();
      },
      { times: 1 },
    );
    const api = page.waitForResponse(
      (response) => match(new URL(response.url())) && response.request().method() === 'GET',
    );
    await page.getByRole('button', { name: 'Consultar reporte' }).click();
    try {
      await expect(page.getByText('Consultando reporte…')).toBeVisible();
    } finally {
      release();
    }
    const response = await api;
    expect(response.status()).toBe(200);
    const { report } = await response.json();
    expect(report.appointments.values.visibleTotal).toBe(0);
    expect(report.capacity.values.rate).toBeNull();
    await expect(page.getByText('Corte del reporte')).toBeVisible();
    await expect(page.getByText('No hay citas para los filtros seleccionados.')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Citas', exact: true })).toContainText(
      'CANCELLED',
    );
    await expect(page.getByRole('region', { name: 'Capacidad' })).not.toContainText('CANCELLED');
    await expect(page.getByRole('region', { name: 'Capacidad' })).toContainText('No aplica');
    await page.getByLabel('Hasta').fill('2026-11-30');
    await page.getByRole('button', { name: 'Consultar reporte' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Capacidad' })).toHaveCount(0);
  });
});
