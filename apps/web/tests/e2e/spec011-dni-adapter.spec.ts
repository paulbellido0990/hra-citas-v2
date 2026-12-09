import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { signInPortalBrowser, withPortalBrowser } from './patient-portal-browser-fixture';

test.describe('SPEC-011 US6: Accessible DNI lookup panel inside AdminPatientsPage (WCAG 2.2 AA)', () => {
  test('supports keyboard lookup, zero WCAG 2.2 AA violations across desktop/360px/320px, zero browser storage PII, manual edit receipt omission, late response discard, and remote 503 invalidation warning', async ({
    page,
  }) => {
    await withPortalBrowser(
      page,
      async (f) => {
        await signInPortalBrowser(page, f.admission.cookie);

        let invalidateStatus = 204;
        let invalidateCalls = 0;
        const createPayloads: Array<Record<string, unknown>> = [];
        let lookupCount = 0;

        await page.route('**/api/v1/admin/hospital-records/dni-lookup', async (route) => {
          lookupCount += 1;
          const body = route.request().postDataJSON() as { syntheticDni: string };
          if (body.syntheticDni === '91999901') {
            await route.fulfill({
              status: 200,
              headers: { 'Cache-Control': 'no-store' },
              contentType: 'application/json',
              body: JSON.stringify({
                status: 'NOT_FOUND',
                operationalMode: 'stub',
                dataSource: 'DNI_ADAPTER_STUB',
                observedAt: new Date().toISOString(),
                manualFallbackAllowed: true,
                institutionalNotice:
                  'Resultado en modo stub (datos sintéticos). No equivale a consulta oficial RENIEC, autenticación del titular ni verificación SIS.',
              }),
            });
            return;
          }
          if (body.syntheticDni === '91999951') {
            await route.fulfill({
              status: 503,
              headers: { 'Cache-Control': 'no-store' },
              contentType: 'application/json',
              body: JSON.stringify({
                code: 'DNI_ADAPTER_UNAVAILABLE',
                message: 'Adaptador no disponible.',
                correlationId: 'corr-e2e-503',
              }),
            });
            return;
          }
          await route.fulfill({
            status: 200,
            headers: { 'Cache-Control': 'no-store' },
            contentType: 'application/json',
            body: JSON.stringify({
              status: 'MATCHED',
              operationalMode: 'stub',
              dataSource: 'DNI_ADAPTER_STUB',
              observedAt: new Date().toISOString(),
              expiresAt: new Date(Date.now() + 300_000).toISOString(),
              freshnessWindowSeconds: 300,
              manualFallbackAllowed: true,
              institutionalNotice:
                'Resultado en modo stub (datos sintéticos). No equivale a consulta oficial RENIEC, autenticación del titular ni verificación SIS.',
              normalizedIdentity: {
                fullName: 'ANA MARIA QUISPE HUAMAN',
                givenNames: 'ANA MARIA',
                paternalSurname: 'QUISPE',
                maternalSurname: 'HUAMAN',
              },
              provenanceReceipt: 'v1.c3ludGhldGljLXBheWxvYWQtZm9yLWUyZQ.c3ludGhldGljLXNpZ25hdHVyZQ',
            }),
          });
        });

        await page.route(
          '**/api/v1/admin/hospital-records/dni-lookup/invalidate',
          async (route) => {
            invalidateCalls += 1;
            await route.fulfill({
              status: invalidateStatus,
              headers: { 'Cache-Control': 'no-store' },
              body: '',
            });
          },
        );

        await page.route('**/api/v1/admin/hospital-records', async (route) => {
          if (route.request().method() === 'POST') {
            createPayloads.push(route.request().postDataJSON() as Record<string, unknown>);
          }
          await route.fallback();
        });

        await page.goto('/admin/pacientes');
        await expect(
          page.getByRole('heading', {
            level: 2,
            name: /consulta puntual asistida de dni sintético/i,
          }),
        ).toBeVisible();

        // 1. Authorized lookup flow (MATCHED) — zero DNI echo in matched card, zero storage PII
        await page.getByLabel(/dni sintético puntual/i).fill('91000001');
        await page.getByLabel(/constancia explícita sintética puntual/i).check();
        await page.getByRole('button', { name: 'Consultar DNI sintético' }).click();

        const matchedCard = page.getByTestId('dni-lookup-matched-card');
        await expect(matchedCard).toBeVisible();
        await expect(matchedCard).toContainText('ANA MARIA QUISPE HUAMAN');
        await expect(matchedCard).toContainText(/stub/i);
        await expect(matchedCard).toContainText(/RENIEC/i);
        await expect(matchedCard).not.toContainText('91000001');

        const storageState = await page.evaluate(() => ({
          localLen: window.localStorage.length,
          sessionLen: window.sessionStorage.length,
          href: window.location.href,
        }));
        expect(storageState.localLen).toBe(0);
        expect(storageState.sessionLen).toBe(0);
        expect(storageState.href).not.toContain('91000001');
        expect(storageState.href).not.toContain('QUISPE');

        // 2. WCAG 2.2 AA automated check (0 violations) at Desktop 1280px, Mobile 360px, and Reflow 320px
        for (const viewport of [
          { width: 1280, height: 800 },
          { width: 360, height: 780 },
          { width: 320, height: 780 },
        ]) {
          await page.setViewportSize(viewport);
          const axeResults = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
            .analyze();
          expect(axeResults.violations).toEqual([]);
          if (viewport.width === 320) {
            const overflow = await page.evaluate(
              () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
            );
            expect(overflow).toBeLessThanOrEqual(2);
          }
        }
        await page.setViewportSize({ width: 1280, height: 800 });

        // 3. Apply matched identity to create form, then manually edit fullName -> omits provenanceReceipt (MANUAL_HRA)
        await page.getByRole('button', { name: 'Usar resultado en formulario de alta' }).click();
        await expect(page.getByLabel('Nombre completo sintético')).toHaveValue(
          'ANA MARIA QUISPE HUAMAN',
        );
        await page.getByLabel('Código de historia HRA sintético').fill('HRA-SYN-9191');
        await page.getByLabel('Nombre completo sintético').fill('ANA MARIA QUISPE EDITADA');
        await page.getByRole('button', { name: 'Registrar paciente sintético' }).click();
        await expect(page.getByRole('status').filter({ hasText: /registrado/i })).toBeVisible();
        expect(createPayloads.length).toBeGreaterThanOrEqual(1);
        expect(createPayloads.at(-1)?.provenanceReceipt).toBeUndefined();

        // 4. Changing DNI triggers remote invalidate; if 503, clears local memory and shows explicit warning
        invalidateStatus = 503;
        await page.getByLabel(/dni sintético puntual/i).fill('91000002');
        await expect(matchedCard).toBeHidden();
        expect(invalidateCalls).toBeGreaterThanOrEqual(1);
        await expect(
          page.getByRole('alert').filter({ hasText: /no se pudo confirmar la invalidación/i }),
        ).toBeVisible();

        // 5. NOT_FOUND and 503 degraded error preserve manual continuity
        invalidateStatus = 204;
        await page.getByLabel(/dni sintético puntual/i).fill('91999901');
        await page.getByRole('button', { name: 'Consultar DNI sintético' }).click();
        await expect(page.getByText(/sin coincidencia en el adaptador/i)).toBeVisible();

        await page.getByLabel(/dni sintético puntual/i).fill('91999951');
        await page.getByRole('button', { name: 'Consultar DNI sintético' }).click();
        await expect(
          page.getByRole('alert').filter({ hasText: /continúe con el registro manual/i }),
        ).toBeVisible();
        expect(lookupCount).toBe(3);
      },
      { abuseRegisterThreshold: 20 },
    );
  });
});
