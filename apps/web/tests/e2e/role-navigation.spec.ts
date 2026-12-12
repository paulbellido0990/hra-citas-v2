import { expect, test } from '@playwright/test';
import { signInPortalBrowser, withPortalBrowser } from './patient-portal-browser-fixture';

test('DEMO-04 preserves role navigation, active route and keyboard mobile disclosure', async ({
  page,
}) => {
  await withPortalBrowser(page, async (f) => {
    const nav = page.getByRole('navigation', { name: 'Navegación principal' });
    for (const [actor, allowed, denied] of [
      [f.pacienteA, '/mi-portal', '/admin/catalogos'],
      [f.admission, '/admin/pacientes', '/admin/catalogos'],
      [f.securityAdmin, '/admin/catalogos', '/admin/pacientes'],
    ] as const) {
      await signInPortalBrowser(page, actor.cookie);
      await page.goto('/');
      await expect(nav.locator(`a[href="${allowed}"]`)).toBeVisible();
      await expect(nav.locator(`a[href="${denied}"]`)).toHaveCount(0);
      await expect(nav.locator('a[aria-current="page"]')).toHaveAttribute('href', '/');
    }
    await signInPortalBrowser(page, f.pacienteA.cookie);
    for (const width of [1280, 768, 390, 360, 320]) {
      await page.setViewportSize({ width, height: 850 });
      await page.goto('/mi-portal');
      if (width < 768) {
        await expect(nav).toBeHidden();
        const toggle = page.locator('button[aria-controls=app-navigation]');
        await toggle.focus();
        await page.keyboard.press('Enter');
        await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      }
      await expect(nav).toBeVisible();
      await expect(nav.locator('a[aria-current="page"]')).toHaveAttribute('href', '/mi-portal');
      const link = nav.locator('a[href="/mis-citas"]');
      await link.focus();
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/\/mis-citas$/);
      await expect(page.locator('#main-content')).toBeFocused();
      if (width < 768) await expect(nav).toBeHidden();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
    }
    await page.context().clearCookies();
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.goto('/');
    await expect(nav.locator('a[href^="/admin/"]')).toHaveCount(0);
    await expect(nav.locator('a[href="/mi-portal"]')).toHaveCount(0);
  });
});
