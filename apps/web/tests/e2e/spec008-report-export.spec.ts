import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { signInReportBrowser, withReportBrowser } from './report-browser-fixture';

test('saves only the verified CSV for the currently displayed appointment query', async ({
  page,
}) => {
  await withReportBrowser(page, async (f) => {
    await page.addInitScript(() => {
      const active = new Set<string>();
      const create = URL.createObjectURL.bind(URL);
      const revoke = URL.revokeObjectURL.bind(URL);
      URL.createObjectURL = (blob) => {
        const value = create(blob);
        active.add(value);
        return value;
      };
      URL.revokeObjectURL = (value) => {
        active.delete(value);
        revoke(value);
      };
      Object.defineProperty(window, 'testReportObjectUrls', { get: () => active.size });
    });
    const actor = await f.createActor('ADMISION_HRA');
    const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    await f.db.prisma.reportScope.createMany({
      data: (['appointments_read', 'appointments_export'] as const).map((action) => ({
        accountId: actor.id,
        establishmentId: hra.id,
        action,
        generation: randomUUID(),
        updatedAt: new Date(),
      })),
    });
    await signInReportBrowser(page, actor.session);
    await page.goto('/admin/reportes/citas');
    const search = page.getByRole('button', { name: 'Consultar reporte' });
    await search.click();
    const button = page.getByRole('button', { name: 'Descargar CSV' });
    await expect(button).toBeEnabled();
    const [csv] = await Promise.all([page.waitForEvent('download'), button.click()]);
    expect(csv.suggestedFilename()).toBe('hra-demo-appointments.csv');
    const stream = (await csv.createReadStream())!;
    const parts: Buffer[] = [];
    for await (const part of stream) parts.push(part as Buffer);
    const output = Buffer.concat(parts).toString('utf8');
    const cut = await page.locator('time').textContent();
    expect(output).toContain(cut ?? '');
    expect(output).toContain('filtros_efectivos');
    await expect
      .poll(() => page.evaluate(() => Reflect.get(window, 'testReportObjectUrls')))
      .toBe(0);
    await page.getByLabel('Estado').selectOption('CANCELLED');
    await expect(button).toBeDisabled();
    await expect(
      page.getByText('Filtros modificados. Consulta de nuevo para descargar.'),
    ).toBeVisible();
    await search.click();
    await expect(button).toBeEnabled();
    const endpoint = (url: URL) => url.pathname.endsWith('/admin/reports/appointments/export');
    let received = 0;
    page.on('download', () => {
      received++;
    });
    for (const mode of ['TRUNCATED', 'DIGEST']) {
      await page.route(endpoint, async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        const url = new URL(route.request().url());
        const real = await route.fetch({ url: 'http://127.0.0.1:' + f.port + url.pathname });
        expect(real.status()).toBe(200);
        const bytes = await real.body();
        const headers = real.headers();
        if (mode === 'DIGEST') headers['content-digest'] = 'sha-256=:' + 'A'.repeat(43) + '=:';
        await route.fulfill({
          response: real,
          headers,
          body: mode === 'TRUNCATED' ? bytes.subarray(0, -2) : bytes,
        });
        await page.unroute(endpoint);
      });
      await button.click();
      await expect(page.getByRole('alert')).toContainText('No fue posible descargar');
      expect(received).toBe(0);
    }
    await f.db.prisma.reportScope.updateMany({
      where: { accountId: actor.id, action: 'appointments_export' },
      data: { revokedAt: new Date(), generation: randomUUID() },
    });
    await button.click();
    await expect(page.getByRole('alert')).toContainText('No fue posible descargar');
    await expect(button).toBeDisabled();
    expect(received).toBe(0);
  });
});
