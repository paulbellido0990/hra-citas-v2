import { once } from 'node:events';
import { expect, test, type Page } from '@playwright/test';
import { createReferralHttpFixture } from '../../../api/tests/integration/referrals-fixture.js';
import { schedulingOrigin } from '../../../api/tests/integration/scheduling-http-fixture.js';

const api = new URL(process.env.VITE_API_BASE_URL ?? 'http://127.0.0.1:4000/api/v1');

async function signIn(page: Page, cookie: string) {
  await page.context().addCookies([
    {
      name: 'hra_sid',
      value: cookie.slice('hra_sid='.length),
      url: schedulingOrigin,
      httpOnly: true,
    },
  ]);
}

test('SPEC-005 receives a synthetic referral and opens the scoped HRA worklist', async ({
  page,
}) => {
  test.setTimeout(45_000);
  const fixture = await createReferralHttpFixture();
  const server = fixture.app.app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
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
    const worker = await fixture.employee(['read_work', 'receive']);
    const outsider = await fixture.employee([]);
    const input = fixture.intake('SYN-UI-SPEC005');
    await signIn(page, worker.cookie);
    await page.goto('/admin/referencias');
    await expect(page.getByRole('heading', { name: 'Referencias recibidas' })).toBeVisible();
    await expect(
      page.getByText('Referencia simulada - no es REFCON oficial').first(),
    ).toBeVisible();
    await page.getByLabel('Establecimiento remitente (opcional)').selectOption(input.originId);
    await page.getByRole('button', { name: 'Filtrar referencias', exact: true }).press('Enter');
    await page.getByRole('link', { name: 'Registrar recepción' }).click();
    const receive = page.getByRole('button', { name: 'Registrar referencia' });
    await expect(receive).toBeEnabled();
    await receive.press('Enter');
    await expect(page.getByRole('alert')).toContainText('Revise');
    await page.getByLabel('Establecimiento remitente').selectOption(input.originId);
    await page.getByLabel('Folio sintético').fill(' syn-ui-spec005 ');
    await page.getByLabel('Identificador de paciente sintético').fill(input.patientId);
    await page.getByLabel('Especialidad solicitada').selectOption(input.requestedSpecialtyId);
    await expect(page.getByLabel('Especialidad solicitada')).toHaveValue(
      input.requestedSpecialtyId,
    );
    await page.getByLabel('Fecha de emisión').fill(input.issueDate);
    await page.getByLabel('Fuente administrativa de prueba').selectOption(input.sourceRef);
    await page.getByLabel('Recepción de la fuente').fill(input.sourceReceivedAt.slice(0, 16));
    await receive.press('Enter');
    await expect(page.getByText('Referencia registrada.')).toBeVisible();
    await page.getByRole('link', { name: 'Volver a referencias recibidas' }).click();
    await page.getByRole('link', { name: 'SYN-UI-SPEC005' }).click();
    await expect(page.getByRole('heading', { name: 'Referencia SYN-UI-SPEC005' })).toBeVisible();
    const reader = await fixture.employee(['read_work']);
    await signIn(page, reader.cookie);
    await page.goto('/admin/referencias');
    await expect(page.getByLabel('Identificador de origen (opcional)')).toBeVisible();
    await expect(page.getByLabel('Establecimiento remitente (opcional)')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'SYN-UI-SPEC005' })).toBeVisible();
    await signIn(page, outsider.cookie);
    await page.goto('/admin/referencias');
    await expect(page.getByRole('alert')).toContainText('autorización');
    await expect(page.getByRole('link', { name: 'SYN-UI-SPEC005' })).toHaveCount(0);
  } finally {
    await page.close();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await fixture.app.drainBackgroundWork();
    await fixture.dispose();
  }
});
