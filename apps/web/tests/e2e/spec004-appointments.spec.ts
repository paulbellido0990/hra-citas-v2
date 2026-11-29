import { once } from 'node:events';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
} from '../../../api/tests/integration/appointments-fixture.js';
import { schedulingOrigin } from '../../../api/tests/integration/scheduling-http-fixture.js';

const frontendApi = new URL(process.env.VITE_API_BASE_URL ?? 'http://127.0.0.1:4000/api/v1');

test('SPEC-004 confirms a reservation from live offer and opens its ticket at 320 px', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const database = await createAppointmentsTestDatabase();
  try {
    const { app, patient } = await publishedAppointmentFixture(database);
    const server = app.app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing TEST binding');
      const base = 'http://127.0.0.1:' + address.port;
      await page.context().addCookies([
        {
          name: 'hra_sid',
          value: patient.cookie.slice(8),
          url: schedulingOrigin,
          httpOnly: true,
        },
      ]);
      await page.route(
        (url) =>
          url.origin === frontendApi.origin && url.pathname.startsWith(frontendApi.pathname + '/'),
        (route) => {
          const url = new URL(route.request().url());
          return route.continue({ url: base + url.pathname + url.search });
        },
      );
      await page.setViewportSize({ width: 320, height: 720 });
      await page.goto('/disponibilidad');
      await page.getByLabel('Fecha', { exact: true }).fill('2026-12-01');
      await page.getByRole('button', { name: 'Consultar disponibilidad' }).click();
      await expect(page.getByText('2 cupos disponibles.', { exact: true })).toBeVisible();
      await page
        .getByRole('link', { name: /Reservar cupo/ })
        .first()
        .click();
      await page.getByRole('combobox', { name: 'Modalidad', exact: true }).selectOption('SIS');
      await page.getByLabel('Confirmo la reserva del cupo seleccionado').check();
      const submit = page.getByRole('button', { name: 'Confirmar reserva', exact: true });
      await submit.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByText('Cita confirmada.', { exact: true })).toBeVisible();
      await page.getByRole('link', { name: 'Ver ticket' }).click();
      await page.getByRole('button', { name: 'Consultar ticket' }).click();
      await expect(page.getByText('Ticket vigente', { exact: true })).toBeVisible();
      const audit = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(audit.violations.map(({ id }) => id)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        320,
      );
      await page.setViewportSize({ width: 1280, height: 720 });
      await expect(page.getByRole('heading', { name: 'Ticket de cita' })).toBeVisible();
      await page.goto('/disponibilidad');
      await page.getByLabel('Fecha', { exact: true }).fill('2026-12-01');
      await page.getByRole('button', { name: 'Consultar disponibilidad' }).click();
      await expect(page.getByText('1 cupo disponible.', { exact: true })).toBeVisible();
    } finally {
      await page.close();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      await app.drainBackgroundWork();
    }
  } finally {
    await database.dispose();
  }
});
