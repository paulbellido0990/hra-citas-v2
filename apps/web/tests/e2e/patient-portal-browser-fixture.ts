import { once } from 'node:events';
import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { createPatientPortalHttpFixture } from '../../../api/tests/integration/patient-portal-fixture.js';
import { schedulingOrigin } from '../../../api/tests/integration/scheduling-http-fixture.js';

const api = new URL(process.env.VITE_API_BASE_URL ?? 'http://127.0.0.1:4000/api/v1');

export async function signInPortalBrowser(page: Page, cookie: string) {
  await page.context().clearCookies();
  await page.context().addCookies([
    {
      name: 'hra_sid',
      value: cookie.slice('hra_sid='.length),
      url: schedulingOrigin,
      httpOnly: true,
    },
  ]);
}

export async function checkPortalViewportsAndAxe(page: Page) {
  for (const width of [1280, 360, 320]) {
    const height = width === 1280 ? 800 : 800;
    await page.setViewportSize({ width, height });
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollWidth, `Horizontal overflow at ${width}px`).toBeLessThanOrEqual(width);
    if (width === 320) continue;

    const skip = page.getByRole('link', { name: 'Saltar al contenido principal' });
    await skip.focus();
    await expect(skip).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(skip).not.toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(skip).toBeFocused();

    const report = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(report.violations.map(({ id, help }) => `${id}: ${help}`)).toEqual([]);
  }
}

export async function withPortalBrowser(
  page: Page,
  run: (fixture: Awaited<ReturnType<typeof createPatientPortalHttpFixture>>) => Promise<void>,
  options?: { abuseRegisterThreshold?: number; initialTime?: string },
) {
  const fixture = await createPatientPortalHttpFixture(options);
  const server = fixture.app.app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing TEST binding');
    await page.route(
      (url) => url.origin === api.origin && url.pathname.startsWith(api.pathname + '/'),
      (route) => {
        const url = new URL(route.request().url());
        return route.continue({
          url: 'http://127.0.0.1:' + address.port + url.pathname + url.search,
        });
      },
    );
    await run(fixture);
  } finally {
    if (server.listening) {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
    await fixture.app.drainBackgroundWork();
    await fixture.dispose();
  }
}
