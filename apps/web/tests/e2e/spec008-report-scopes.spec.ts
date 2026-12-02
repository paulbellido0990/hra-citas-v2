import { expect, test } from '@playwright/test';
import { signInReportBrowser, withReportBrowser } from './report-browser-fixture';

test('a security administrator grants and revokes an individual reporting capability in the browser', async ({
  page,
}) => {
  await withReportBrowser(page, async (f) => {
    const manager = await f.createActor('ADMIN_SEGURIDAD');
    const target = await f.createActor('ADMISION_HRA');
    await signInReportBrowser(page, manager.session);
    await page.goto('/admin/account-access');
    const section = page.getByRole('region', { name: 'Permisos de reportes' });
    await section.getByLabel('Cuenta para permisos de reportes').fill(target.id);
    await section.getByRole('button', { name: 'Consultar permisos' }).click();
    const capability = section.getByRole('group', { name: 'Consultar citas y capacidad' });
    await expect(capability.getByText('Sin concesión')).toBeVisible();
    const refreshed = () =>
      page.waitForResponse(
        (res) =>
          res.url().includes('/report-scopes') && res.request().method() === 'GET' && res.ok(),
      );
    await Promise.all([refreshed(), capability.getByRole('button', { name: 'Conceder' }).click()]);
    await expect(capability.getByText('Concedido')).toBeVisible();
    const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    const scope = () =>
      f.db.prisma.reportScope.findUniqueOrThrow({
        where: {
          accountId_establishmentId_action: {
            accountId: target.id,
            establishmentId: hra.id,
            action: 'appointments_read',
          },
        },
      });
    expect((await scope()).revokedAt).toBeNull();
    await Promise.all([refreshed(), capability.getByRole('button', { name: 'Revocar' }).click()]);
    await expect(capability.getByText('Sin concesión')).toBeVisible();
    expect((await scope()).revokedAt).toBeInstanceOf(Date);
    await signInReportBrowser(page, target.session);
    await page.reload();
    await expect(section).toHaveCount(0);
  });
});
