import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test('renders base shell with WCAG 2.2 AA compliance', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'HRA Citas V2' })).toBeVisible();

  const axeResults = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
    .analyze();

  expect(axeResults.violations).toEqual([]);
});
