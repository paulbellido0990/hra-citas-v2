import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { signInPortalBrowser, withPortalBrowser } from './patient-portal-browser-fixture';

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)]!;
}

async function assertWcagAndReflow(page: Page, label: string) {
  for (const width of [1280, 360, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(
      scrollWidth,
      `Horizontal overflow on ${label} at ${width}px (scrollWidth=${scrollWidth})`,
    ).toBeLessThanOrEqual(width);

    // Heading hierarchy: exactly one visible H1
    const h1Count = await page.locator('h1:visible').count();
    expect(h1Count, `Expected 1 visible H1 on ${label} at ${width}px`).toBe(1);

    // Keyboard traversal starting from skip link
    const skip = page.getByRole('link', { name: 'Saltar al contenido principal' });
    await skip.focus();
    await expect(skip).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(skip).not.toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(skip).toBeFocused();

    // Axe WCAG 2.2 AA check at every viewport including 320 CSS px reflow
    const report = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(
      report.violations.map(({ id, help, nodes }) => `${id}: ${help} (${nodes.length} nodes)`),
      `WCAG 2.2 AA violations on ${label} at ${width}px`,
    ).toEqual([]);
  }
}

test.describe('SPEC-006 Accesibilidad WCAG 2.2 AA, reflujo 320px y medición técnica SC-001 (T040)', () => {
  test.describe.configure({ mode: 'serial' });

  test('verifies 0 WCAG 2.2 AA violations and 320px reflow across /mi-portal states and /admin/pacientes', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await withPortalBrowser(page, async (f) => {
      // 1. /mi-portal unauthenticated state
      await page.goto('/mi-portal');
      await expect(
        page.getByRole('heading', { level: 1, name: /Mi portal del paciente/i }),
      ).toBeVisible();
      await assertWcagAndReflow(page, '/mi-portal (unauthenticated)');

      // 2. /mi-portal linked state (pacienteA)
      await signInPortalBrowser(page, f.pacienteA.cookie);
      await page.goto('/mi-portal');
      await page.getByText('Tu identificación y registro hospitalario', { exact: true }).click();
      await expect(page.getByText(f.recordA.hraHistoryCode)).toBeVisible();
      await expect(
        page.getByText(/Entorno sintético del Hospital Regional de Ayacucho/i).first(),
      ).toBeVisible();
      await expect(page.getByText(/no constituye acreditación oficial del SIS/i)).toBeVisible();
      await assertWcagAndReflow(page, '/mi-portal (linked)');

      // 3. /mi-portal unlinked limited state
      await signInPortalBrowser(page, f.unlinkedPatient.cookie);
      await page.goto('/mi-portal');
      await expect(
        page.getByText(/Cuenta verificada sin registro hospitalario vinculado/i),
      ).toBeVisible();
      await assertWcagAndReflow(page, '/mi-portal (unlinked)');

      // 4. /mi-portal empty state (pacienteB with 0 appointments / 0 referrals)
      await signInPortalBrowser(page, f.pacienteB.cookie);
      await page.goto('/mi-portal');
      await page.getByText('Tu identificación y registro hospitalario', { exact: true }).click();
      await expect(page.getByText(/Aún no tienes citas próximas confirmadas/i)).toBeVisible();
      await assertWcagAndReflow(page, '/mi-portal (empty)');

      // 5. /mi-portal sanitized error state (simulated transient 500 on summary)
      await page.route('**/api/v1/patient-portal/summary', (route) =>
        route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ code: 'INTERNAL_ERROR', message: 'Error simulado' }),
        }),
      );
      await page.goto('/mi-portal');
      await expect(page.getByRole('alert')).toBeVisible();
      await assertWcagAndReflow(page, '/mi-portal (error)');
      await page.unroute('**/api/v1/patient-portal/summary');

      // 6. /admin/pacientes intake + lookup + loaded record + correction history
      await signInPortalBrowser(page, f.admission.cookie);
      await page.goto('/admin/pacientes');
      await expect(
        page.getByRole('heading', { level: 1, name: /Gestión de pacientes sintéticos del HRA/i }),
      ).toBeVisible();
      await assertWcagAndReflow(page, '/admin/pacientes (initial)');

      // Trigger lookup + correction so detail & correction history are also audited at 1280/360/320
      await page.locator('#lookup-value').fill(f.recordA.syntheticDni);
      await page.getByRole('button', { name: /Consultar registro puntual/i }).click();
      await expect(page.getByText(/consultado correctamente/i)).toBeVisible();

      await f.admission
        .send(
          'patch',
          `/admin/hospital-records/${f.recordA.id}`,
          {
            expectedVersion: 1,
            reasonCode: 'NAME_TYPO_CORRECTION',
            fullName: 'Paciente Uno Accesibilidad',
          },
          randomUUID(),
        )
        .expect(200);
      await page.locator('#lookup-value').fill(f.recordA.syntheticDni);
      await page.getByRole('button', { name: /Consultar registro puntual/i }).click();
      await expect(page.getByText('Paciente Uno Accesibilidad').first()).toBeVisible();
      await assertWcagAndReflow(page, '/admin/pacientes (detail + corrections)');
    });
  });

  test('measures automated SC-001 technical timings T_http_summary and T_portal_ready (N = 20, separate from T_humano_SC001)', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await withPortalBrowser(page, async (f) => {
      await signInPortalBrowser(page, f.pacienteA.cookie);
      await page.setViewportSize({ width: 1280, height: 800 });

      // Warm up Vite asset cache once before measuring N = 20 sequential runs
      await page.goto('/mi-portal');
      await page.getByText('Tu identificación y registro hospitalario', { exact: true }).click();
      await expect(page.getByText(f.recordA.hraHistoryCode)).toBeVisible();

      const httpSamplesMs: number[] = [];
      const portalReadySamplesMs: number[] = [];

      for (let i = 0; i < 20; i++) {
        const navStart = performance.now();
        await page.goto('/mi-portal');
        await page.getByText('Tu identificación y registro hospitalario', { exact: true }).click();
        await expect(page.getByText(f.recordA.hraHistoryCode)).toBeVisible();
        const readyDuration = performance.now() - navStart;

        const httpDuration = await page.evaluate(() => {
          const entries = performance
            .getEntriesByType('resource')
            .filter((entry) => entry.name.includes('/api/v1/patient-portal/summary'));
          const last = entries.at(-1);
          return last ? last.duration : 0;
        });

        httpSamplesMs.push(Number(httpDuration.toFixed(2)));
        portalReadySamplesMs.push(Number(readyDuration.toFixed(2)));
      }

      const sortedHttp = [...httpSamplesMs].sort((a, b) => a - b);
      const sortedReady = [...portalReadySamplesMs].sort((a, b) => a - b);

      const report = {
        scope: 'TECHNICAL_AUTOMATED_ONLY_NOT_HUMAN_SC001',
        n: 20,
        T_http_summary_ms: {
          p50: percentile(sortedHttp, 50),
          p95: percentile(sortedHttp, 95),
          max: sortedHttp.at(-1) ?? 0,
        },
        T_portal_ready_ms: {
          p50: percentile(sortedReady, 50),
          p95: percentile(sortedReady, 95),
          max: sortedReady.at(-1) ?? 0,
        },
      };
      console.log('SPEC-006 SC-001 technical timings:', JSON.stringify(report));

      expect(report.T_http_summary_ms.p95).toBeLessThan(500);
      expect(report.T_portal_ready_ms.p95).toBeLessThan(2000);
    });
  });
});
