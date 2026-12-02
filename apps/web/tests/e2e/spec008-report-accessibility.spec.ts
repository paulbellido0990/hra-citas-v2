import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { signInReportBrowser, withReportBrowser } from './report-browser-fixture';

test('supports keyboard, focus and WCAG checks across both reports and the audit log', async ({
  page,
}) => {
  await withReportBrowser(page, async (f) => {
    const admission = await f.createActor('ADMISION_HRA');
    const admin = await f.createActor('ADMIN_SEGURIDAD');
    const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    await f.db.prisma.reportScope.createMany({
      data: (
        ['appointments_read', 'appointments_export', 'referrals_read', 'referrals_export'] as const
      ).map((action) => ({
        accountId: admission.id,
        establishmentId: hra.id,
        action,
        generation: randomUUID(),
        updatedAt: new Date(),
      })),
    });
    await signInReportBrowser(page, admission.session);
    const axe = async () => {
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(
        results.violations.map(({ id, nodes }) => ({
          id,
          selectors: nodes.map(({ target }) => target),
        })),
      ).toEqual([]);
    };
    for (const [family, label] of [
      ['citas', 'Reportes de citas'],
      ['referencias', 'Reportes de referencias'],
    ]) {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto('/');
      const link = page.getByRole('link', { name: label });
      await link.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('main')).toBeFocused();
      await expect(page.getByRole('heading', { name: label })).toBeVisible();
      await expect(page).toHaveURL(new RegExp('/' + family + '$'));
      await page.getByLabel('Desde').fill('2026-12-01');
      await page.getByLabel('Hasta').fill('2026-12-01');
      const submit = page.getByRole('button', { name: 'Consultar reporte' });
      await expect(submit).toBeEnabled();
      await submit.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('heading', { name: 'Resultado del reporte' })).toBeFocused();
      await expect(page.locator('main time')).toBeVisible();
      await axe();
      for (const width of [360, 320]) {
        await page.setViewportSize({ width, height: 800 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        );
        await axe();
      }
      const button = page.getByRole('button', { name: 'Descargar CSV' });
      await button.focus();
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.keyboard.press('Enter'),
      ]);
      expect(download.suggestedFilename()).toMatch(/\.csv$/);
      await page.getByLabel('Hasta').fill('2026-11-30');
      await submit.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('alert')).toBeFocused();
      await expect(page.locator('main time')).toHaveCount(0);
    }
    await signInReportBrowser(page, admin.session);
    await page.goto('/admin/audit-logs');
    await expect(page.getByRole('combobox', { name: 'Acción' })).toBeEnabled();
    await page.getByRole('button', { name: 'Buscar eventos' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Resultados' })).toBeFocused();
    await axe();
  });
});
