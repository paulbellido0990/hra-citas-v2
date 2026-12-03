import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { signInReportBrowser, withReportBrowser } from './report-browser-fixture';

async function checkAxe(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    results.violations.map(({ id, nodes }) => ({
      id,
      selectors: nodes.map(({ target }) => target),
    })),
  ).toEqual([]);
}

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
      await checkAxe(page);
      for (const width of [360, 320]) {
        await page.setViewportSize({ width, height: 800 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        );
        await checkAxe(page);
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
    await checkAxe(page);
  });
});

for (const [route, family, permission] of [
  ['citas', 'appointments', 'appointments_read'],
  ['referencias', 'referrals', 'referrals_read'],
] as const) {
  test('associates date errors with the ' + family + ' date controls', async ({ page }) => {
    await withReportBrowser(page, async (f) => {
      const actor = await f.createActor('ADMISION_HRA');
      const establishment = await f.db.prisma.hraEstablishment.findFirstOrThrow();
      await f.db.prisma.reportScope.create({
        data: {
          accountId: actor.id,
          establishmentId: establishment.id,
          action: permission,
          generation: randomUUID(),
          updatedAt: new Date(),
        },
      });
      await signInReportBrowser(page, actor.session);
      await page.goto('/admin/reportes/' + route);
      const from = page.getByLabel('Desde');
      const to = page.getByLabel('Hasta');
      const submit = page.getByRole('button', { name: 'Consultar reporte' });
      const alert = page.getByRole('alert');
      async function submitWithKeyboard() {
        await expect(submit).toBeEnabled();
        await submit.focus();
        await page.keyboard.press('Enter');
      }

      await from.fill('2026-12-01');
      await to.fill('2026-11-30');
      await submitWithKeyboard();
      await expect(alert).toBeFocused();
      const description = (await alert.textContent())!.trim();
      for (const date of [from, to]) {
        await expect(date).toHaveAttribute('aria-invalid', 'true', { timeout: 1_000 });
        await expect(date).toHaveAccessibleDescription(description);
      }
      await expect(page.locator('main time')).toHaveCount(0);
      for (const width of [360, 320]) {
        await page.setViewportSize({ width, height: 800 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        );
        await checkAxe(page);
      }

      await to.fill('2027-01-01');
      await submitWithKeyboard();
      await expect(alert).toBeFocused();
      await expect(to).toHaveAttribute('aria-invalid', 'true');
      await expect(to).toHaveAccessibleDescription((await alert.textContent())!.trim());
      await to.fill('');
      await submitWithKeyboard();
      await expect(alert).toBeFocused();
      await expect(to).toHaveAccessibleDescription('Completa ambas fechas del periodo.');
      await to.fill('2026-12-01');
      for (const date of [from, to]) {
        await expect(date).not.toHaveAttribute('aria-invalid', 'true');
        await expect(date).toHaveAccessibleDescription('');
      }
      await expect(alert).toHaveCount(0);
      await submitWithKeyboard();
      await expect(page.getByRole('heading', { name: 'Resultado del reporte' })).toBeFocused();

      for (const [status, code] of [
        [503, 'REPORT_UNAVAILABLE'],
        [403, 'FORBIDDEN'],
      ] as const) {
        await page.route(
          (url) => url.pathname.endsWith('/admin/reports/' + family),
          (route) =>
            route.fulfill({
              status,
              headers: {
                'Access-Control-Allow-Origin': 'http://127.0.0.1:5173',
                'Access-Control-Allow-Credentials': 'true',
              },
              json: { code, message: 'Error de prueba.', correlationId: randomUUID() },
            }),
          { times: 1 },
        );
        await to.fill('2026-11-30');
        await submitWithKeyboard();
        await expect(alert).toBeFocused();
        await expect(alert).toContainText('Error de prueba.');
        for (const date of [from, to]) {
          await expect(date).not.toHaveAttribute('aria-invalid', 'true');
          await expect(date).toHaveAccessibleDescription('');
        }
        await to.fill('2026-12-01');
      }
    });
  });
}
