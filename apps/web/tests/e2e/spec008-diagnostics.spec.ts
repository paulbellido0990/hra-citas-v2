import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { signInReportBrowser, withReportBrowser } from './report-browser-fixture';

test('shows current diagnostics only for an account with a live grant', async ({ page }) => {
  await withReportBrowser(page, async (f) => {
    const actor = await f.createActor('ADMISION_HRA');
    const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    const navLink = page.getByRole('link', { name: /Diagn.stico t.cnico/ });
    await signInReportBrowser(page, actor.session);
    await page.goto('/admin/diagnostico');
    await expect(page.getByRole('alert')).toHaveText(
      'No tienes permiso para consultar el diagnóstico técnico.',
    );
    await expect(navLink).toHaveCount(0);
    const grant = await f.db.prisma.reportScope.create({
      data: {
        accountId: actor.id,
        establishmentId: hra.id,
        action: 'diagnostics_read',
        generation: randomUUID(),
        updatedAt: new Date(),
      },
    });
    await page.goto('/');
    await navLink.click();
    await expect(page.getByRole('heading', { name: 'Diagnóstico técnico' })).toBeVisible();
    await expect(page.getByText('Corte de lectura')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'HEALTH · GET' })).toBeVisible();
    await expect(page.getByText('Percentil 95').first()).toBeVisible();
    await f.db.prisma.reportScope.update({
      where: {
        accountId_establishmentId_action: {
          accountId: grant.accountId,
          establishmentId: grant.establishmentId,
          action: grant.action,
        },
      },
      data: { revokedAt: new Date(), generation: randomUUID() },
    });
    await page.getByRole('button', { name: 'Actualizar métricas' }).click();
    await expect(page.getByRole('alert')).toHaveText(
      'No tienes permiso para consultar el diagnóstico técnico.',
    );
    await expect(page.getByRole('heading', { name: 'HEALTH · GET' })).toHaveCount(0);
  });
});
