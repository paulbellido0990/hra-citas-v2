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
    const origin = await f.db.prisma.referralOrigin.findFirstOrThrow({ orderBy: { code: 'asc' } });
    const specialty = await f.db.prisma.specialty.findFirstOrThrow({ orderBy: { code: 'asc' } });
    const patient = await f.db.prisma.hospitalRecord.findFirstOrThrow();
    await f.db.prisma.referralScope.create({
      data: {
        accountId: actor.id,
        establishmentId: hra.id,
        action: 'receive',
      },
    });
    const apiRoot = 'http://127.0.0.1:' + f.port + '/api/v1';
    const csrf = await page.request.get(apiRoot + '/auth/csrf-token');
    expect(csrf.ok()).toBe(true);
    const now = new Date().toISOString();
    const folio = 'PRIVATE-REFERRAL-FIXTURE';
    const received = await page.request.post(apiRoot + '/admin/referrals', {
      headers: {
        Origin: f.app.services.env.WEB_BASE_URL,
        'X-CSRF-Token': (await csrf.json()).csrfToken,
        'Idempotency-Key': randomUUID(),
      },
      data: {
        originId: origin.id,
        folio,
        patientId: patient.id,
        issueDate: now.slice(0, 10),
        requestedSpecialtyId: specialty.id,
        sourceRef: 'SYN-SOURCE-001',
        sourceReceivedAt: now,
      },
    });
    expect(received.status()).toBe(201);
    const referralId = (await received.json()).referralId;
    await page.reload();
    await page.getByLabel('Desde').fill('');
    await page.getByLabel('Hasta').fill('');
    await page.getByLabel('Origen').selectOption(origin.code);
    await page.getByLabel('Especialidad').selectOption(specialty.code);
    await page.getByLabel('Estado').selectOption('RECEIVED');
    await page.getByRole('button', { name: 'Consultar reporte' }).click();
    const result = page.getByRole('region', { name: 'Referencias recibidas', exact: true });
    await expect(
      result.getByText('Referencias recibidas', { exact: true }).last().locator('..'),
    ).toContainText('1');
    await expect(result).not.toContainText(folio);
    await expect(result).not.toContainText(referralId);
    let downloads = 0;
    page.on('download', () => {
      downloads++;
    });
    const exportEndpoint = (url: URL) => url.pathname.endsWith('/admin/reports/referrals/export');
    for (const failure of ['length', 'digest']) {
      await page.route(exportEndpoint, async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        const real = await route.fetch({ url: apiRoot + '/admin/reports/referrals/export' });
        expect(real.status()).toBe(200);
        const bytes = await real.body();
        const headers = real.headers();
        if (failure === 'digest') headers['content-digest'] = 'sha-256=:' + 'A'.repeat(43) + '=:';
        await route.fulfill({
          response: real,
          headers,
          body: failure === 'length' ? bytes.subarray(0, -1) : bytes,
        });
        await page.unroute(exportEndpoint);
      });
      await button.click();
      await expect(page.getByRole('alert')).toContainText('No fue posible descargar');
      expect(downloads).toBe(0);
    }
    await f.db.prisma.reportScope.updateMany({
      where: { accountId: actor.id, action: 'referrals_export' },
      data: { revokedAt: new Date(), generation: randomUUID() },
    });
    await button.click();
    await expect(page.getByRole('alert')).toContainText('Vuelve a consultar el reporte');
    await expect(result).toHaveCount(0);
    expect(downloads).toBe(0);
  });
});
