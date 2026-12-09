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
        const lateGate: { release?: () => void } = {};
        let lateRequestObserved: (() => void) | null = null;
        const lateRequestObservedPromise = new Promise<void>((resolve) => {
          lateRequestObserved = resolve;
        });

        await page.route('**/api/v1/admin/hospital-records/dni-lookup', async (route) => {
          lookupCount += 1;
          const body = route.request().postDataJSON() as { syntheticDni: string };
          if (body.syntheticDni === '91000005') {
            lateRequestObserved?.();
            await new Promise<void>((resolve) => {
              lateGate.release = resolve;
            });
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
                institutionalNotice: 'Modo stub sintético. No equivale a RENIEC ni SIS.',
                normalizedIdentity: { fullName: 'MARIA ELENA ROJAS CHAVEZ' },
                provenanceReceipt: 'v1.bGF0ZS1wYXlsb2Fk.bGF0ZS1zaWc',
              }),
            });
            return;
          }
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

        // 1. VAL-011-07: Full keyboard-only lookup flow (Tab / Shift+Tab / Space / Enter) — zero DNI echo, zero storage PII
        const dniInput = page.getByLabel(/dni sintético puntual/i);
        await dniInput.focus();
        await page.keyboard.type('91000001');
        await page.keyboard.press('Tab'); // -> purposeCode select
        await expect(page.getByLabel(/finalidad administrativa autorizada/i)).toBeFocused();
        await page.keyboard.press('Shift+Tab'); // -> back to dniInput
        await expect(dniInput).toBeFocused();
        await page.keyboard.press('Tab'); // -> purposeCode select
        await page.keyboard.press('Tab'); // -> consent checkbox
        await expect(page.getByLabel(/constancia explícita sintética puntual/i)).toBeFocused();
        await page.keyboard.press('Space'); // check consent via keyboard
        await page.keyboard.press('Tab'); // -> submit button
        await expect(page.getByRole('button', { name: 'Consultar DNI sintético' })).toBeFocused();
        await page.keyboard.press('Enter'); // submit via keyboard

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

        // 4. AUD-011-05: Checkbox resets after submit, DNI change, and purpose change (truly punctual)
        await expect(page.getByLabel(/constancia explícita sintética puntual/i)).not.toBeChecked();
        await page.getByRole('button', { name: 'Consultar DNI sintético' }).click();
        await expect(
          page.getByRole('alert').filter({ hasText: /constancia explícita sintética puntual/i }),
        ).toBeVisible();

        // Changing DNI triggers remote invalidate; if 503, clears local memory and shows explicit warning
        invalidateStatus = 503;
        await page.getByLabel(/dni sintético puntual/i).fill('91000002');
        await expect(matchedCard).toBeHidden();
        await expect(
          page.getByRole('alert').filter({ hasText: /no se pudo confirmar la invalidación/i }),
        ).toBeVisible();
        expect(invalidateCalls).toBeGreaterThanOrEqual(1);

        // 5. NOT_FOUND and 503 degraded error preserve manual continuity (re-confirm consent each time!)
        invalidateStatus = 204;
        await page.getByLabel(/dni sintético puntual/i).fill('91999901');
        await page.getByLabel(/constancia explícita sintética puntual/i).check();
        await page.getByRole('button', { name: 'Consultar DNI sintético' }).click();
        await expect(page.getByText(/sin coincidencia en el adaptador/i)).toBeVisible();

        await page.getByLabel(/dni sintético puntual/i).fill('91999951');
        await page.getByLabel(/constancia explícita sintética puntual/i).check();
        await page.getByRole('button', { name: 'Consultar DNI sintético' }).click();
        await expect(
          page.getByRole('alert').filter({ hasText: /continúe con el registro manual/i }),
        ).toBeVisible();

        // 6. VAL-011-07: Causal late-response discard after changing DNI during in-flight request
        await page.getByLabel(/dni sintético puntual/i).fill('91000005');
        await page.getByLabel(/constancia explícita sintética puntual/i).check();
        await page.getByRole('button', { name: 'Consultar DNI sintético' }).click();
        await lateRequestObservedPromise;
        // Change DNI while 91000005 is still in-flight -> invalidates and increments requestSeqRef
        await page.getByLabel(/dni sintético puntual/i).fill('91000009');
        // Now release the late 91000005 MATCHED response
        lateGate.release?.();
        await page.waitForTimeout(200);
        await expect(matchedCard).toBeHidden();
        await expect(page.getByText('MARIA ELENA ROJAS CHAVEZ')).toHaveCount(0);

        // 7. AUD-011-04: RF-013 correction integration for selected record (HRA-SYN-9191 / ****0001)
        const patchPayloads: Array<Record<string, unknown>> = [];
        await page.route('**/api/v1/admin/hospital-records/*', async (route) => {
          if (route.request().method() === 'PATCH') {
            patchPayloads.push(route.request().postDataJSON() as Record<string, unknown>);
          }
          await route.fallback();
        });
        await page
          .getByLabel(/finalidad administrativa autorizada/i)
          .selectOption('ADMISSION_RECORD_CORRECTION');
        await expect(page.getByLabel(/constancia explícita sintética puntual/i)).not.toBeChecked();
        await page.getByLabel(/dni sintético puntual/i).fill('91000001');
        await page.getByLabel(/constancia explícita sintética puntual/i).check();
        await page.getByRole('button', { name: 'Consultar DNI sintético' }).click();
        await expect(matchedCard).toBeVisible();
        await page
          .getByRole('button', { name: /usar resultado en formulario de corrección/i })
          .click();
        await expect(page.getByLabel('Nuevo nombre completo sintético')).toHaveValue(
          'ANA MARIA QUISPE HUAMAN',
        );
        await page.getByRole('button', { name: 'Guardar corrección controlada' }).click();
        expect(patchPayloads.length).toBeGreaterThanOrEqual(1);
        expect(patchPayloads.at(-1)?.provenanceReceipt).toBe(
          'v1.c3ludGhldGljLXBheWxvYWQtZm9yLWUyZQ.c3ludGhldGljLXNpZ25hdHVyZQ',
        );
        expect(lookupCount).toBe(5);
      },
      { abuseRegisterThreshold: 20 },
    );
  });

  test('AUD-011-04-R1: clears unedited provider-derived names on form DNI change, new lookup/NOT_FOUND, expiration, and record switch while preserving manual edits and surfacing remote invalidate failure', async ({
    page,
  }) => {
    await withPortalBrowser(
      page,
      async (f) => {
        await signInPortalBrowser(page, f.admission.cookie);

        let invalidateStatus = 204;
        let nextExpiresOffsetMs = 300_000;

        await page.route('**/api/v1/admin/hospital-records/dni-lookup', async (route) => {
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
                institutionalNotice: 'Modo stub sintético. No equivale a RENIEC ni SIS.',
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
              expiresAt: new Date(Date.now() + nextExpiresOffsetMs).toISOString(),
              freshnessWindowSeconds: 300,
              manualFallbackAllowed: true,
              institutionalNotice: 'Modo stub sintético. No equivale a RENIEC ni SIS.',
              normalizedIdentity: { fullName: 'ANA MARIA QUISPE HUAMAN' },
              provenanceReceipt: 'v1.c3ludGhldGljLXBheWxvYWQtZm9yLWUyZQ.c3ludGhldGljLXNpZ25hdHVyZQ',
            }),
          });
        });

        await page.route(
          '**/api/v1/admin/hospital-records/dni-lookup/invalidate',
          async (route) => {
            await route.fulfill({
              status: invalidateStatus,
              headers: { 'Cache-Control': 'no-store' },
              body: '',
            });
          },
        );

        await page.goto('/admin/pacientes');
        const matchedCard = page.getByTestId('dni-lookup-matched-card');

        // 1. Apply MATCHED -> change create-dni with remote invalidate 503 -> clears unedited create-name AND surfaces explicit alert
        await page.getByLabel(/dni sintético puntual/i).fill('91000001');
        await page.getByLabel(/constancia explícita sintética puntual/i).check();
        await page.getByRole('button', { name: 'Consultar DNI sintético' }).click();
        await expect(matchedCard).toBeVisible();
        await page.getByRole('button', { name: 'Usar resultado en formulario de alta' }).click();
        await expect(page.getByLabel('Nombre completo sintético')).toHaveValue(
          'ANA MARIA QUISPE HUAMAN',
        );

        invalidateStatus = 503;
        await page.locator('#create-dni').fill('91000099');
        await expect(page.getByLabel('Nombre completo sintético')).toHaveValue('');
        // AUD-011-04-R2: Panel MATCHED card is ALSO invalidated so old result CANNOT be re-applied
        await expect(matchedCard).toBeHidden();
        await expect(
          page.getByRole('button', { name: 'Usar resultado en formulario de alta' }),
        ).toHaveCount(0);
        await expect(
          page
            .getByRole('alert')
            .filter({ hasText: /no se pudo confirmar la invalidación en el servidor/i }),
        ).toBeVisible();

        // 2. Apply MATCHED -> submit new lookup returning NOT_FOUND -> clears unedited provider name (no orphan name without provenance)
        invalidateStatus = 204;
        await page.getByLabel(/dni sintético puntual/i).fill('91000001');
        await page.getByLabel(/constancia explícita sintética puntual/i).check();
        await page.getByRole('button', { name: 'Consultar DNI sintético' }).click();
        await expect(matchedCard).toBeVisible();
        await page.getByRole('button', { name: 'Usar resultado en formulario de alta' }).click();
        await expect(page.getByLabel('Nombre completo sintético')).toHaveValue(
          'ANA MARIA QUISPE HUAMAN',
        );

        await page.getByLabel(/dni sintético puntual/i).fill('91999901');
        await page.getByLabel(/constancia explícita sintética puntual/i).check();
        await page.getByRole('button', { name: 'Consultar DNI sintético' }).click();
        await expect(page.getByText(/sin coincidencia en el adaptador/i)).toBeVisible();
        await expect(page.getByLabel('Nombre completo sintético')).toHaveValue('');

        // 3. Apply MATCHED -> independent manual edit -> new NOT_FOUND lookup preserves legitimate manual edit
        await page.getByLabel(/dni sintético puntual/i).fill('91000001');
        await page.getByLabel(/constancia explícita sintética puntual/i).check();
        await page.getByRole('button', { name: 'Consultar DNI sintético' }).click();
        await expect(matchedCard).toBeVisible();
        await page.getByRole('button', { name: 'Usar resultado en formulario de alta' }).click();
        await page.getByLabel('Nombre completo sintético').fill('NOMBRE MANUAL INDEPENDIENTE');
        await page.getByLabel(/dni sintético puntual/i).fill('91999901');
        await page.getByLabel(/constancia explícita sintética puntual/i).check();
        await page.getByRole('button', { name: 'Consultar DNI sintético' }).click();
        await expect(page.getByText(/sin coincidencia en el adaptador/i)).toBeVisible();
        await expect(page.getByLabel('Nombre completo sintético')).toHaveValue(
          'NOMBRE MANUAL INDEPENDIENTE',
        );

        // 4. Short-lived expiresAt -> automatic expiration clears unedited provider-derived name (never silently becomes MANUAL_HRA)
        nextExpiresOffsetMs = 450;
        await page.getByLabel(/dni sintético puntual/i).fill('91000001');
        await page.getByLabel(/constancia explícita sintética puntual/i).check();
        await page.getByRole('button', { name: 'Consultar DNI sintético' }).click();
        await expect(matchedCard).toBeVisible();
        await page.getByRole('button', { name: 'Usar resultado en formulario de alta' }).click();
        await expect(page.getByLabel('Nombre completo sintético')).toHaveValue(
          'ANA MARIA QUISPE HUAMAN',
        );
        await expect(matchedCard).toBeHidden({ timeout: 3000 });
        await expect(page.getByLabel('Nombre completo sintético')).toHaveValue('');

        // 5. Switching selected record invalidates pending ADMISSION_RECORD_CORRECTION matched card (no cross-record apply)
        nextExpiresOffsetMs = 300_000;
        // Create two synthetic records manually so we can switch between them
        await page.locator('#create-dni').fill('91000001');
        await page.getByLabel('Código de historia HRA sintético').fill('HRA-SYN-9201');
        await page.getByLabel('Nombre completo sintético').fill('PACIENTE UNO SINTETICO');
        await page.getByRole('button', { name: 'Registrar paciente sintético' }).click();
        await expect(page.getByRole('status').filter({ hasText: /HRA-SYN-9201/i })).toBeVisible();

        await page
          .getByLabel(/finalidad administrativa autorizada/i)
          .selectOption('ADMISSION_RECORD_CORRECTION');
        await page.getByLabel(/dni sintético puntual/i).fill('91000001');
        await page.getByLabel(/constancia explícita sintética puntual/i).check();
        await page.getByRole('button', { name: 'Consultar DNI sintético' }).click();
        await expect(matchedCard).toBeVisible();
        await expect(
          page.getByRole('button', { name: /usar resultado en formulario de corrección/i }),
        ).toBeVisible();

        // Register a second record (switches selected record to HRA-SYN-9202) -> correction card must be invalidated
        await page.locator('#create-dni').fill('91000002');
        await page.getByLabel('Código de historia HRA sintético').fill('HRA-SYN-9202');
        await page.locator('#create-name').fill('PACIENTE DOS SINTETICO');
        await page.getByRole('button', { name: 'Registrar paciente sintético' }).click();
        await expect(page.getByRole('status').filter({ hasText: /HRA-SYN-9202/i })).toBeVisible();
        await expect(matchedCard).toBeHidden();
        await expect(
          page.getByRole('button', { name: /usar resultado en formulario de corrección/i }),
        ).toHaveCount(0);
      },
      { abuseRegisterThreshold: 30 },
    );
  });
});
