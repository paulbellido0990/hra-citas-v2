import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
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
      await bindAppointmentBrowser(page, patient.cookie, address.port);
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
      await page.keyboard.press('Tab');
      await verifyAppointmentVisuals(page, [
        { role: 'heading', name: 'Confirmar reserva', mode: 'text' },
        { role: 'button', name: 'Confirmar reserva', mode: 'focus' },
      ]);
      await submit.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByText('Cita confirmada.', { exact: true })).toBeVisible();
      await verifyAppointmentVisuals(page, [{ role: 'status', mode: 'text' }]);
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
      await verifyAppointmentVisuals(page, [
        { role: 'heading', name: 'Ticket de cita', mode: 'text' },
      ]);
      await page.goto('/disponibilidad');
      await page.getByLabel('Fecha', { exact: true }).fill('2026-12-01');
      await page.getByRole('button', { name: 'Consultar disponibilidad' }).click();
      await expect(page.getByText('1 cupo disponible.', { exact: true })).toBeVisible();
      await page.goto('/mis-citas');
      await page.getByRole('button', { name: 'Consultar mis citas' }).click();
      await page.getByRole('button', { name: 'Ver opciones de la cita' }).click();
      await page.getByLabel('Fecha alternativa').fill('2026-12-01');
      await page.getByRole('button', { name: 'Buscar otro cupo' }).click();
      const alternatives = page.getByRole('combobox', { name: 'Cupo alternativo' });
      await expect(alternatives.locator('option')).toHaveCount(2);
      await alternatives.selectOption({ index: 1 });
      await page.getByRole('checkbox', { name: 'Confirmo el cambio al cupo seleccionado' }).check();
      await page.getByRole('button', { name: 'Reprogramar cita' }).press('Enter');
      await expect(page.getByText('Cita reprogramada.', { exact: true })).toBeVisible();
      await page.getByRole('checkbox', { name: 'Confirmo que quiero cancelar esta cita' }).check();
      await page.getByRole('button', { name: 'Cancelar cita' }).press('Enter');
      await expect(page.getByText('Cancelada', { exact: true })).toBeVisible();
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

async function bindAppointmentBrowser(page: Page, cookie: string, port: number) {
  await page.context().addCookies([
    {
      name: 'hra_sid',
      value: cookie.slice('hra_sid='.length),
      url: schedulingOrigin,
      httpOnly: true,
    },
  ]);
  await page.route(
    (url) =>
      url.origin === frontendApi.origin && url.pathname.startsWith(frontendApi.pathname + '/'),
    (route) => {
      const url = new URL(route.request().url());
      return route.continue({ url: 'http://127.0.0.1:' + port + url.pathname + url.search });
    },
  );
}

test('SPEC-004 resolves an impact through holder consent and the scoped Admission interface', async ({
  page,
  browser,
}) => {
  test.setTimeout(65_000);
  const database = await createAppointmentsTestDatabase();
  try {
    const { app, patient, admission, draft, path } = await publishedAppointmentFixture(database);
    const offer = (await patient.get(path).expect(200)).body;
    const a = (
      await patient
        .send(
          'post',
          '/appointments',
          {
            targetSlotId: offer.items[0].id,
            modality: 'SIS',
            confirmed: true,
          },
          randomUUID(),
        )
        .expect(201)
    ).body;
    const blocked = (
      await admission
        .send('post', '/admin/scheduling/exceptions', {
          date: '2026-12-01',
          startLocal: '08:00',
          endLocal: '08:20',
          targetType: 'SCHEDULE',
          targetId: draft.id,
          reasonCode: 'ABSENCE',
        })
        .expect(201)
    ).body;
    await admission
      .send('post', '/admin/scheduling/exceptions/' + blocked.id + '/end', {
        reasonCode: 'SCHEDULE_CORRECTION',
      })
      .expect(200);

    const server = app.app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const staff = await browser.newContext({ viewport: { width: 320, height: 720 } });
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing TEST binding');
      await bindAppointmentBrowser(page, patient.cookie, address.port);
      await page.setViewportSize({ width: 320, height: 720 });
      await page.goto('/mis-citas');
      await page.getByRole('button', { name: 'Consultar mis citas' }).click();
      await page.getByRole('button', { name: 'Ver opciones de la cita' }).click();
      const consent = page
        .getByRole('heading', { name: 'Conservar el cupo original si vuelve a ser atendible' })
        .locator('..');
      await consent
        .getByRole('textbox', { name: 'Referencia del empleado asignado' })
        .fill(admission.account.id);
      await consent.getByRole('checkbox').check();
      await consent.getByRole('button', { name: 'Autorizar a Admisión' }).click();
      await expect(consent.getByText('Conformidad emitida.', { exact: true })).toBeVisible();
      const grant = await consent.locator('code').innerText();
      const work = await staff.newPage();
      await bindAppointmentBrowser(work, admission.cookie, address.port);
      await work.goto('/admin/citas');
      await work.getByRole('textbox', { name: 'Referencia de la conformidad' }).fill(randomUUID());
      await work.getByRole('button', { name: 'Consultar trámite asignado' }).press('Enter');
      await expect(work.getByRole('alert')).toContainText('El trámite no está disponible');
      await verifyAppointmentVisuals(work, [{ role: 'alert', mode: 'text' }]);
      await work.getByRole('textbox', { name: 'Referencia de la conformidad' }).fill(grant);
      await work.getByRole('button', { name: 'Consultar trámite asignado' }).click();
      await expect(
        work.getByText('Resolver conservando el cupo original', { exact: true }),
      ).toBeVisible();
      await work
        .getByRole('checkbox', { name: 'Confirmo la operación del trámite mostrado' })
        .check();
      await work.getByRole('button', { name: 'Confirmar trámite' }).press('Enter');
      await expect(work.getByText('Trámite confirmado.', { exact: true })).toBeVisible();
      const accessibility = await new AxeBuilder({ page: work })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(accessibility.violations.map((item) => item.id)).toEqual([]);
      expect(await work.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        320,
      );
      await page.goto('/mis-citas/' + a.appointmentId + '/tickets/' + a.ticketId);
      await page.getByRole('button', { name: 'Consultar ticket' }).click();
      await expect(page.getByText('Ticket vigente', { exact: true })).toBeVisible();
      await expect(page.locator('main code')).toHaveText(a.ticketId);
    } finally {
      await staff.close();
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

test('SPEC-004 confirms a booking delegated to the selected Admission employee', async ({
  page,
  browser,
}) => {
  test.setTimeout(60_000);
  const database = await createAppointmentsTestDatabase();
  try {
    const { app, patient, admission, path } = await publishedAppointmentFixture(database);
    const { items } = (await patient.get(path).expect(200)).body;
    const server = app.app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const staff = await browser.newContext();
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing TEST binding');
      await bindAppointmentBrowser(page, patient.cookie, address.port);
      await page.goto('/reservar?cupo=' + items[0].id);
      await page.getByText('Solicitar reserva asistida', { exact: true }).click();
      await page
        .getByRole('textbox', { name: 'Referencia del empleado asignado' })
        .fill(admission.account.id);
      await page
        .getByRole('checkbox', { name: 'Otorgo mi conformidad expresa para el trámite indicado' })
        .check();
      await page.getByRole('button', { name: 'Autorizar a Admisión' }).press('Enter');
      await expect(page.getByText('Conformidad emitida.', { exact: true })).toBeVisible();
      const reference = await page.locator('main code').innerText();

      const work = await staff.newPage();
      await bindAppointmentBrowser(work, admission.cookie, address.port);
      await work.goto('/admin/citas');
      await work.getByRole('textbox', { name: 'Referencia de la conformidad' }).fill(reference);
      await work.getByRole('button', { name: 'Consultar trámite asignado' }).press('Enter');
      await expect(work.getByText('Reserva asistida', { exact: true })).toBeVisible();
      await work
        .getByRole('checkbox', { name: 'Confirmo la operación del trámite mostrado' })
        .check();
      await work.getByRole('button', { name: 'Confirmar trámite' }).press('Enter');
      await expect(work.getByText('Trámite confirmado.', { exact: true })).toBeVisible();

      await page.goto('/mis-citas');
      await page.getByRole('button', { name: 'Consultar mis citas' }).press('Enter');
      await expect(page.getByText('Confirmada', { exact: true })).toBeVisible();
      await expect(page.getByRole('link', { name: /Consultar ticket/ })).toBeVisible();
      expect(await database.db.prisma.appointment.count({ where: { channel: 'ASSISTED' } })).toBe(
        1,
      );
    } finally {
      await staff.close();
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

async function verifyAppointmentVisuals(
  page: Page,
  samples: Array<{
    role: 'button' | 'heading' | 'status' | 'alert';
    name?: string;
    mode: 'text' | 'focus';
  }>,
) {
  for (const sample of samples) {
    const locator = sample.name
      ? page.getByRole(sample.role, { name: sample.name, exact: true })
      : page.locator('main').getByRole(sample.role);
    await expect(locator).toBeVisible();
    if (sample.mode === 'focus') {
      await locator.focus();
      await expect(locator).toBeFocused();
    }
    const result = await locator.evaluate((element, mode) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const pixel = canvas.getContext('2d', { willReadFrequently: true })!;
      function rgba(color: string) {
        pixel.clearRect(0, 0, 1, 1);
        pixel.fillStyle = color;
        pixel.fillRect(0, 0, 1, 1);
        return Array.from(pixel.getImageData(0, 0, 1, 1).data);
      }
      let behind: Element | null = mode === 'focus' ? element.parentElement : element;
      while (behind && rgba(getComputedStyle(behind).backgroundColor)[3] !== 255)
        behind = behind.parentElement;
      if (!behind) throw new Error('Expected opaque background');
      const style = getComputedStyle(element);
      function luminance(color: string) {
        const values = rgba(color);
        if (values[3] !== 255) throw new Error('Expected opaque foreground');
        return [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
          const s = values[i]! / 255;
          return sum + weight * (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
        }, 0);
      }
      const fg = luminance(mode === 'focus' ? style.outlineColor : style.color);
      const bg = luminance(getComputedStyle(behind).backgroundColor);
      return {
        ratio: (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05),
        visible: element.matches(':focus-visible') && style.outlineStyle !== 'none',
      };
    }, sample.mode);
    expect(result.ratio).toBeGreaterThanOrEqual(sample.mode === 'focus' ? 3 : 4.5);
    if (sample.mode === 'focus') expect(result.visible).toBe(true);
    console.info(
      'SPEC-004 contraste ' +
        (sample.name ?? sample.role) +
        ' ' +
        sample.mode +
        ' ' +
        result.ratio.toFixed(2) +
        ':1',
    );
  }
  const geometry = await page.evaluate(() => ({
    viewport: innerWidth,
    scroll: document.documentElement.scrollWidth,
    overflow: [
      ...document.querySelectorAll('main button,main a,main input,main select,main [role="alert"]'),
    ].filter((el) => {
      const b = el.getBoundingClientRect();
      return b.width > 0 && (b.left < 0 || b.right > innerWidth + 0.5);
    }).length,
  }));
  expect(geometry.overflow).toBe(0);
  expect(geometry.scroll).toBeLessThanOrEqual(geometry.viewport);
  const violations = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    violations.violations.map(({ id, nodes }) => ({ id, targets: nodes.map((n) => n.target) })),
  ).toEqual([]);
}
