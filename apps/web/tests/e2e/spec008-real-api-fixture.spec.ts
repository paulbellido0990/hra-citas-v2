import { expect, test } from '@playwright/test';
import { withReferralBrowser } from './referral-browser-fixture';
import { attachReportBrowser, signInReportBrowser } from './report-browser-fixture';
import { createReportHttpFixture } from '../../../api/tests/integration/report-http-fixture.js';

test('the existing real browser harness reaches an isolated PostgreSQL-backed API', async ({
  page,
}) => {
  await withReferralBrowser(page, async (f) => {
    await page.goto('/');
    const reply = await page.evaluate(async () => {
      const response = await fetch('http://127.0.0.1:4000/api/v1/admin/reports/capabilities', {
        credentials: 'include',
      });
      return { status: response.status, correlationId: response.headers.get('x-correlation-id') };
    });
    expect(reply.status).toBe(401);
    expect(reply.correlationId).toBeTruthy();
    expect(
      await f.app.services.db.prisma.securityAuditLog.count({
        where: { correlationId: reply.correlationId!, action: 'AUTHORIZATION_DENIED' },
      }),
    ).toBe(1);
  });
});

test('isolates concurrent report fixtures and verifies real MFA and persisted browser evidence', async ({
  browser,
}) => {
  test.setTimeout(60_000);
  const a = await browser.newContext();
  const b = await browser.newContext();
  const inspect = async (
    context: typeof a,
    f: Awaited<ReturnType<typeof createReportHttpFixture>>,
    verified: boolean,
  ) => {
    const page = await context.newPage();
    const detach = await attachReportBrowser(page, f.port);
    try {
      const actor = await f.createActor('ADMIN_SEGURIDAD', verified);
      await signInReportBrowser(page, actor.session);
      await page.goto('/');
      const reply = await page.evaluate(async (url) => {
        const res = await fetch(url + '/admin/reports/capabilities', { credentials: 'include' });
        return { status: res.status, correlationId: res.headers.get('x-correlation-id') };
      }, process.env.VITE_API_BASE_URL ?? 'http://127.0.0.1:4000/api/v1');
      expect(reply.status).toBe(verified ? 200 : 401);
      expect(reply.correlationId).toBeTruthy();
      const event = await f.db.prisma.securityAuditLog.findFirst({
        where: {
          correlationId: reply.correlationId!,
          actorAccountId: actor.id,
        },
      });
      expect(event?.outcome).toBe(verified ? 'SUCCESS' : 'DENIED');
    } finally {
      try {
        await detach();
      } finally {
        await page.close();
      }
    }
  };
  const fixtures: Awaited<ReturnType<typeof createReportHttpFixture>>[] = [];
  try {
    // Deploy uses a synchronous migration subprocess. Provision sequentially on this
    // worker so it cannot starve the other fixture's asynchronous Prisma startup.
    const first = await createReportHttpFixture();
    fixtures.push(first);
    const second = await createReportHttpFixture();
    fixtures.push(second);
    expect(first.name).not.toBe(second.name);
    expect(first.port).not.toBe(second.port);
    const results = await Promise.allSettled([inspect(a, first, true), inspect(b, second, false)]);
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  } finally {
    try {
      await Promise.all([a.close(), b.close()]);
    } finally {
      await Promise.all(fixtures.map((fixture) => fixture.dispose()));
    }
  }
});
