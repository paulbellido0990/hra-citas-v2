import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { signInReportBrowser, withReportBrowser } from './report-browser-fixture';

function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

for (const [family, path] of [
  ['appointments', 'citas'],
  ['referrals', 'referencias'],
] as const) {
  test(
    'ignores superseded ' + family + ' responses and cancels downloads after changing route',
    async ({ page }) => {
      await withReportBrowser(page, async (f) => {
        const actor = await f.createActor('ADMISION_HRA');
        const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
        await f.db.prisma.reportScope.createMany({
          data: ([`${family}_read`, `${family}_export`] as const).map((action) => ({
            accountId: actor.id,
            establishmentId: hra.id,
            action,
            generation: randomUUID(),
            updatedAt: new Date(),
          })),
        });
        await signInReportBrowser(page, actor.session);
        await page.clock.install();
        await page.goto('/admin/reportes/' + path);
        const root = '/api/v1/admin/reports/' + family;
        const search = page.getByRole('button', { name: 'Consultar reporte' });
        const old = barrier();
        const arrived = barrier();
        const delivered = barrier();
        await page.route(
          (url) => url.pathname === root && url.searchParams.get('from') === '2026-12-01',
          async (route) => {
            try {
              const real = await route.fetch({
                url: 'http://127.0.0.1:' + f.port + root + new URL(route.request().url()).search,
              });
              expect(real.ok()).toBe(true);
              arrived.resolve();
              await old.promise;
              await route.fulfill({ response: real }).catch(() => undefined);
            } finally {
              delivered.resolve();
            }
          },
          { times: 1 },
        );
        await page.getByLabel('Desde').fill('2026-12-01');
        await page.getByLabel('Hasta').fill('2026-12-01');
        await search.click();
        try {
          await arrived.promise;
          await page.getByLabel('Desde').fill('2026-12-02');
          await page.getByLabel('Hasta').fill('2026-12-02');
          await search.click();
          await expect(page.getByRole('main')).toContainText('2026-12-02 a 2026-12-02');
        } finally {
          old.resolve();
        }
        await delivered.promise;
        await expect(page.getByRole('main')).not.toContainText('2026-12-01 a 2026-12-01');
        const downloadButton = page.getByRole('button', { name: 'Descargar CSV' });
        await expect(downloadButton).toBeEnabled();
        await page.clock.fastForward(300_001);
        await expect(downloadButton).toBeDisabled();
        await search.click();
        await expect(downloadButton).toBeEnabled();
        const staged = barrier();
        const release = barrier();
        const complete = barrier();
        await page.route(
          (url) => url.pathname === root + '/export',
          async (route) => {
            if (route.request().method() !== 'POST') return route.fallback();
            try {
              const real = await route.fetch({
                url: 'http://127.0.0.1:' + f.port + root + '/export',
              });
              expect(real.ok()).toBe(true);
              staged.resolve();
              await release.promise;
              await route.fulfill({ response: real }).catch(() => undefined);
            } finally {
              complete.resolve();
            }
          },
        );
        let downloads = 0;
        page.on('download', () => {
          downloads++;
        });
        await downloadButton.click();
        try {
          await staged.promise;
          await page.getByRole('link', { name: 'Inicio', exact: true }).click();
        } finally {
          release.resolve();
        }
        await complete.promise;
        expect(downloads).toBe(0);
        await expect(page.getByRole('button', { name: 'Descargar CSV' })).toHaveCount(0);
      });
    },
  );
}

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
    await expect(page.getByRole('alert')).toContainText('Vuelve a consultar el reporte');
    await expect(button).toHaveCount(0);
    await expect(page.locator('main time')).toHaveCount(0);
    expect(received).toBe(0);
  });
});
