import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { signInReferralBrowser, withReferralBrowser } from './referral-browser-fixture';

const label = 'Referencia simulada - no es REFCON oficial';

async function assertAccessible(page: Page) {
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(result.violations.map(({ id }) => id)).toEqual([]);
}

test('SPEC-005 P1 labels the simulation and supports keyboard, associated errors, contrast and reflow', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await withReferralBrowser(page, async (fixture) => {
    const worker = await fixture.employee(['receive', 'read_work']);
    const patient = await fixture.holder(worker.account.id, 0);
    const { body } = await worker
      .send('post', '/admin/referrals', fixture.intake('SYN-A11Y'), randomUUID())
      .expect(201);
    const external = new Set<string>();
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (['http:', 'https:'].includes(url.protocol) && url.hostname !== '127.0.0.1')
        external.add(url.origin);
    });
    await signInReferralBrowser(page, worker.cookie);
    for (const width of [1280, 360]) {
      await page.setViewportSize({ width, height: 720 });
      await page.goto('/admin/referencias');
      await expect(page.getByText(label, { exact: true })).toBeVisible();
      await expect(page.getByRole('link', { name: 'SYN-A11Y' })).toBeVisible();
      await page.keyboard.press('Tab');
      await expect(page.getByRole('link', { name: 'Saltar al contenido principal' })).toBeFocused();
      await assertAccessible(page);
      await page.getByRole('link', { name: 'Registrar recepción' }).click();
      const submit = page.getByRole('button', { name: 'Registrar referencia' });
      await expect(submit).toBeEnabled();
      await submit.press('Enter');
      await expect(page.getByRole('alert')).toBeFocused();
      const source = page.getByLabel('Fuente administrativa de prueba');
      await expect(source).toHaveAttribute('aria-invalid', 'true');
      await expect(source).toHaveAccessibleDescription(/Revise los campos/);
      await assertAccessible(page);
    }
    await signInReferralBrowser(page, patient.cookie);
    const paths = ['/mis-referencias', '/mis-referencias/' + body.referralId];
    for (const width of [1280, 360, 320]) {
      await page.setViewportSize({ width, height: 720 });
      for (const path of paths) {
        await page.goto(path);
        await expect(page.getByText(label, { exact: true })).toBeVisible();
        await expect(page.getByText(/Sin cita programada/)).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        );
        if (width !== 320) await assertAccessible(page);
      }
    }
    await signInReferralBrowser(page, worker.cookie);
    for (const path of [
      '/admin/referencias',
      '/admin/referencias/recepcion',
      '/admin/referencias/' + body.referralId,
    ]) {
      await page.goto(path);
      await expect(page.getByText(label, { exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        320,
      );
    }
    expect([...external]).toEqual([]);
  });
});
