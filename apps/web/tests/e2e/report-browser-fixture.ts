import type { Page, Route } from '@playwright/test';
import { createReportHttpFixture } from '../../../api/tests/integration/report-http-fixture.js';
import { schedulingOrigin } from '../../../api/tests/integration/scheduling-http-fixture.js';

const api = new URL(process.env.VITE_API_BASE_URL ?? 'http://127.0.0.1:4000/api/v1');
const matchesApi = (url: URL) =>
  url.origin === api.origin && url.pathname.startsWith(api.pathname + '/');

export async function attachReportBrowser(page: Page, port: number) {
  const routeHandler = (route: Route) => {
    const url = new URL(route.request().url());
    return route.continue({ url: `http://127.0.0.1:${port}${url.pathname}${url.search}` });
  };
  await page.route(matchesApi, routeHandler);
  return async () => {
    if (!page.isClosed()) await page.unroute(matchesApi, routeHandler);
  };
}

export async function signInReportBrowser(page: Page, session: string) {
  await page
    .context()
    .addCookies([{ name: 'hra_sid', value: session, url: schedulingOrigin, httpOnly: true }]);
}

export async function withReportBrowser(
  page: Page,
  run: (fixture: Awaited<ReturnType<typeof createReportHttpFixture>>) => Promise<void>,
) {
  const fixture = await createReportHttpFixture();
  let detach: (() => Promise<void>) | undefined;
  try {
    detach = await attachReportBrowser(page, fixture.port);
    await run(fixture);
  } finally {
    try {
      await detach?.();
    } finally {
      try {
        await page.close();
      } finally {
        await fixture.dispose();
      }
    }
  }
}
