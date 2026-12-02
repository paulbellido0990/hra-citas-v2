import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { signInReportBrowser, withReportBrowser } from './report-browser-fixture';

test('uses live referral filters, explains scheduling uncertainty and downloads the referral CSV', async ({
  page,
}) => {
  await withReportBrowser(page, async (f) => {
    const actor = await f.createActor('ADMISION_HRA');
    const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    await f.db.prisma.reportScope.createMany({
      data: (['referrals_read', 'referrals_export'] as const).map((action) => ({
        accountId: actor.id,
        establishmentId: hra.id,
        action,
        generation: randomUUID(),
        updatedAt: new Date(),
      })),
    });
    await signInReportBrowser(page, actor.session);
    await page.goto('/');
    await page.getByRole('link', { name: 'Reportes de referencias' }).click({ timeout: 5_000 });
    await page.getByLabel('Desde').fill('2026-12-01');
    await page.getByLabel('Hasta').fill('2026-12-01');
    await page.getByLabel('Origen').selectOption({ index: 1 });
    await page.getByLabel('Especialidad').selectOption({ index: 1 });
    await page.getByRole('button', { name: 'Consultar reporte' }).click();
    await expect(page.getByText(/Referencias simuladas.*REFCON/)).toBeVisible();
    await expect(
      page.getByText('No hay referencias para los filtros seleccionados.'),
    ).toBeVisible();
    await expect(page.getByText('Referencias con evidencia inconsistente')).toBeVisible();
    const button = page.getByRole('button', { name: 'Descargar CSV' });
    await expect(button).toBeEnabled();
    const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
    expect(download.suggestedFilename()).toBe('hra-demo-referrals.csv');
    await page.getByLabel('Estado').selectOption('ACCEPTED');
    await expect(button).toBeDisabled();
  });
});
