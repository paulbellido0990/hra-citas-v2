import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'];

test.describe('HRA Citas V2 Accessible Web Shell & HTTP Client (T015)', () => {
  test('supports keyboard skip link, focus management, responsive layout, and zero WCAG 2.2 AA violations across routes', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');

    // Semantic landmarks and initial heading
    await expect(page.getByRole('banner')).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Navegación principal' })).toBeVisible();
    await expect(page.getByRole('main')).toBeVisible();
    await expect(page.getByRole('contentinfo')).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 1, name: /Un camino más simple/ }),
    ).toBeVisible();

    // First Tab reveals skip link with visible focus and jumps to #main-content
    await page.keyboard.press('Tab');
    const skipLink = page.getByRole('link', { name: 'Saltar al contenido principal' });
    await expect(skipLink).toBeFocused();
    await expect(skipLink).toBeVisible();

    await page.keyboard.press('Enter');
    await expect(page.locator('#main-content')).toBeFocused();

    // WCAG 2.2 AA audit on home (desktop)
    const homeDesktopAxe = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(homeDesktopAxe.violations).toEqual([]);

    // Navigate via link to /accesibilidad and verify route focus & live announcement
    await page
      .getByRole('navigation', { name: 'Navegación principal' })
      .getByRole('link', { name: 'Accesibilidad' })
      .click();
    await expect(page).toHaveURL(/\/accesibilidad$/);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Accesibilidad y navegación por teclado' }),
    ).toBeVisible();
    await expect(page.locator('#main-content')).toBeFocused();
    await expect(page.getByRole('status')).toContainText('accesibilidad');

    const a11yAxe = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(a11yAxe.violations).toEqual([]);

    // Mobile responsive viewport check on 404 route
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/ruta-no-disponible');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Página no encontrada' }),
    ).toBeVisible();
    const notFoundAxe = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(notFoundAxe.violations).toEqual([]);

    // Verify zero credentials/session tokens stored in browser web storage
    const storageCounts = await page.evaluate(() => ({
      localStorageLength: window.localStorage.length,
      sessionStorageLength: window.sessionStorage.length,
    }));
    expect(storageCounts).toEqual({ localStorageLength: 0, sessionStorageLength: 0 });
  });

  test('httpClient manages cookies, X-CSRF-Token, session-rotation renewal, X-Correlation-Id, and OpenAPI errors without localStorage', async ({
    page,
  }) => {
    await page.goto('/');

    let csrfIssueCount = 0;
    let activeExpectedToken = '';
    const capturedHeaders: Array<{
      path: string;
      method: string;
      csrfHeader?: string;
      correlationId?: string;
      idempotencyKey?: string;
    }> = [];

    await page.route('**/api/v1/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const headers = req.headers();

      capturedHeaders.push({
        path: url.pathname,
        method: req.method(),
        csrfHeader: headers['x-csrf-token'],
        correlationId: headers['x-correlation-id'],
        idempotencyKey: headers['idempotency-key'],
      });

      if (url.pathname.endsWith('/auth/csrf-token')) {
        csrfIssueCount += 1;
        activeExpectedToken = `csrf-token-gen-${csrfIssueCount}`;
        await route.fulfill({
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
            'X-Correlation-Id':
              headers['x-correlation-id'] ?? '11111111-1111-4111-8111-111111111111',
          },
          body: JSON.stringify({ csrfToken: activeExpectedToken }),
        });
        return;
      }

      if (url.pathname.endsWith('/test/rotate')) {
        if (headers['x-csrf-token'] !== activeExpectedToken) {
          await route.fulfill({
            status: 403,
            headers: {
              'Content-Type': 'application/json',
              'X-Correlation-Id':
                headers['x-correlation-id'] ?? '11111111-1111-4111-8111-111111111111',
            },
            body: JSON.stringify({
              code: 'CSRF_FORBIDDEN',
              message: 'Token CSRF inválido.',
              correlationId: headers['x-correlation-id'],
            }),
          });
          return;
        }
        // Simulate session boundary rotation invalidating prior token
        activeExpectedToken = 'invalidated-until-renewed';
        await route.fulfill({
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'X-Correlation-Id':
              headers['x-correlation-id'] ?? '11111111-1111-4111-8111-111111111111',
          },
          body: JSON.stringify({ rotated: true }),
        });
        return;
      }

      if (url.pathname.endsWith('/test/mutate')) {
        if (headers['x-csrf-token'] !== activeExpectedToken) {
          await route.fulfill({
            status: 403,
            headers: {
              'Content-Type': 'application/json',
              'X-Correlation-Id':
                headers['x-correlation-id'] ?? '11111111-1111-4111-8111-111111111111',
            },
            body: JSON.stringify({
              code: 'CSRF_FORBIDDEN',
              message: 'Token CSRF desactualizado tras rotación de sesión.',
              correlationId: headers['x-correlation-id'],
            }),
          });
          return;
        }
        await route.fulfill({
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'X-Correlation-Id':
              headers['x-correlation-id'] ?? '11111111-1111-4111-8111-111111111111',
            'Idempotency-Replayed': 'true',
          },
          body: JSON.stringify({ ok: true }),
        });
        return;
      }

      await route.continue();
    });

    const outcome = await page.evaluate(async () => {
      const modulePath = '/src/shared/api/httpClient.ts';
      const mod = (await import(
        /* @vite-ignore */ modulePath
      )) as typeof import('../../src/shared/api/httpClient');
      const client = mod.createHttpClient({ baseUrl: `${window.location.origin}/api/v1` });

      // 1. Initial mutation auto-fetches CSRF token and sends X-CSRF-Token + X-Correlation-Id
      const rotateRes = await client.post<{ rotated: boolean }>('/test/rotate', { step: 1 });
      const tokenBeforeRotation = client.getCachedCsrfToken();

      // 2. Without renewing after rotation, server returns 403 CSRF_FORBIDDEN -> client throws ApiClientError and invalidates cache
      let staleError: { status: number; code: string; correlationId: string } | null = null;
      try {
        await client.post('/test/mutate', { step: 2 });
      } catch (err) {
        if (err instanceof mod.ApiClientError) {
          staleError = {
            status: err.status,
            code: err.code,
            correlationId: err.correlationId,
          };
        }
      }

      // 3. Explicit renewal after session rotation obtains fresh token and mutation succeeds
      const renewedToken = await client.renewCsrfTokenAfterSessionRotation();
      const mutateRes = await client.post<{ ok: boolean }>(
        '/test/mutate',
        { step: 3 },
        { idempotencyKey: 'e2e-idempotency-key-123456' },
      );

      return {
        rotateData: rotateRes.data,
        tokenBeforeRotation,
        staleError,
        renewedToken,
        mutateData: mutateRes.data,
        idempotencyReplayed: mutateRes.idempotencyReplayed,
        localStorageLength: window.localStorage.length,
        sessionStorageLength: window.sessionStorage.length,
      };
    });

    expect(outcome.rotateData).toEqual({ rotated: true });
    expect(outcome.tokenBeforeRotation).toBe('csrf-token-gen-1');
    expect(outcome.staleError?.status).toBe(403);
    expect(outcome.staleError?.code).toBe('CSRF_FORBIDDEN');
    expect(outcome.staleError?.correlationId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(outcome.renewedToken).toBe('csrf-token-gen-2');
    expect(outcome.mutateData).toEqual({ ok: true });
    expect(outcome.idempotencyReplayed).toBe(true);
    expect(outcome.localStorageLength).toBe(0);
    expect(outcome.sessionStorageLength).toBe(0);

    // Verify Idempotency-Key and X-Correlation-Id propagated
    const finalMutateCall = capturedHeaders.filter((h) => h.path.endsWith('/test/mutate')).at(-1);
    expect(finalMutateCall?.csrfHeader).toBe('csrf-token-gen-2');
    expect(finalMutateCall?.idempotencyKey).toBe('e2e-idempotency-key-123456');
    expect(finalMutateCall?.correlationId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });
});
