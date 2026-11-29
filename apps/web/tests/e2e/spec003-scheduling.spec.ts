import { once } from 'node:events';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { createApp } from '../../../api/src/app.js';
import { parseEnv } from '../../../api/src/config/env.js';
import { seedSyntheticData } from '../../../api/prisma/seeds/synthetic.seed.js';
import {
  createSchedulingTestDatabase,
  schedulingClock,
} from '../../../api/tests/integration/scheduling-fixture.js';
import {
  schedulingActor,
  schedulingOrigin,
} from '../../../api/tests/integration/scheduling-http-fixture.js';

const frontendApi = new URL(process.env.VITE_API_BASE_URL ?? 'http://127.0.0.1:4000/api/v1');

type Contrast = 'text' | 'border' | 'fill' | 'focus';
async function measureContrast(control: Locator, name: string, kind: Contrast = 'text') {
  await expect(control).toBeVisible();
  const measured = await control.evaluate((node, kind) => {
    // Chromium converts computed colors, including Tailwind OKLCH, to sRGB.
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const pixel = canvas.getContext('2d', { willReadFrequently: true })!;
    function rgba(color: string) {
      pixel.clearRect(0, 0, 1, 1);
      pixel.fillStyle = color;
      pixel.fillRect(0, 0, 1, 1);
      return Array.from(pixel.getImageData(0, 0, 1, 1).data);
    }
    function behind(element: Element | null) {
      for (; element; element = element.parentElement) {
        const background = getComputedStyle(element).backgroundColor;
        if (rgba(background)[3] === 255) return background;
      }
      throw new Error('Expected an opaque background for a scheduling control.');
    }
    const style = getComputedStyle(node);
    const foreground =
      kind === 'focus'
        ? style.outlineColor
        : kind === 'border'
          ? style.borderTopColor
          : kind === 'fill'
            ? style.backgroundColor
            : style.color;
    const background = behind(kind === 'text' ? node : node.parentElement);
    function luminance(color: string) {
      const [r, g, b, alpha] = rgba(color);
      if (alpha !== 255) throw new Error('Expected an opaque color for this contrast sample.');
      const linear = [r!, g!, b!].map((v) => {
        const srgb = v / 255;
        return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
      });
      return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722;
    }
    const a = luminance(foreground),
      b = luminance(background);
    return { foreground, background, ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) };
  }, kind);
  console.info(
    'COM-045 contraste ' +
      name +
      ': ' +
      measured.ratio.toFixed(2) +
      ':1 (' +
      measured.foreground +
      ' / ' +
      measured.background +
      ')',
  );
  expect(measured.ratio, name).toBeGreaterThanOrEqual(kind === 'text' ? 4.5 : 3);
}

async function checkReflow(page: Page, state: string) {
  const widths = await page.evaluate(() => ({
    viewport: innerWidth,
    height: innerHeight,
    document: document.documentElement.scrollWidth,
    main: document.querySelector('main')!.scrollWidth,
    clipped: [
      ...document.querySelectorAll(
        'main input, main select, main button, main a, main [role="status"], main [role="alert"]',
      ),
    ]
      .filter((node) => {
        const box = node.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && (box.left < -0.5 || box.right > innerWidth + 0.5);
      })
      .map((node) => node.getAttribute('name') ?? node.textContent?.trim()),
  }));
  console.info('COM-045 reflujo ' + state + ' ' + JSON.stringify(widths));
  expect(widths, state).toMatchObject({ viewport: 320, height: 720, clipped: [] });
  expect(widths.document, state).toBeLessThanOrEqual(widths.viewport);
  expect(widths.main, state).toBeLessThanOrEqual(widths.viewport);
}

async function keyboardActivate(page: Page, name: string) {
  const control = page.getByRole('button', { name, exact: true });
  await expect(control).toBeVisible();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (let tab = 0; tab < 200; tab++) {
    await page.keyboard.press('Tab');
    if (await control.evaluate((node) => node === document.activeElement)) break;
  }
  await expect(control).toBeFocused();
  expect(
    await control.evaluate((node) => {
      const style = getComputedStyle(node);
      return (
        node.matches(':focus-visible') &&
        (style.outlineStyle !== 'none' || style.boxShadow !== 'none')
      );
    }),
  ).toBe(true);
  await measureContrast(control, name + ' foco', 'focus');
  await page.keyboard.press('Enter');
}

async function checkAccessibility(page: Page) {
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    result.violations.map(({ id, nodes }) => ({ id, nodes: nodes.map(({ target }) => target) })),
  ).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
}

test('SPEC-003 automated keyboard publication, filtered availability and blocking at 320 px', async ({
  page,
  browser,
}) => {
  test.setTimeout(60_000);
  const database = await createSchedulingTestDatabase();
  const clock = schedulingClock('2026-12-01T12:00:00Z');
  try {
    database.deploy();
    console.info('COM-045 navegador Chromium ' + browser.version());
    const prisma = database.db.prisma;
    await seedSyntheticData(prisma);
    await prisma.schedulingPolicyRevision.updateMany({
      data: { effectiveFrom: new Date('2026-11-30T00:00:00Z') },
    });
    const app = createApp({
      db: database.db,
      clock: clock.now,
      env: parseEnv({
        ...process.env,
        DATABASE_URL: database.url,
        NODE_ENV: 'test',
        COOKIE_SECURE: 'false',
        WEB_BASE_URL: schedulingOrigin,
      }),
    });
    const server = app.app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (typeof address !== 'object' || !address) throw new Error('Missing TEST HTTP binding.');
    const origin = 'http://127.0.0.1:' + address.port;
    const visitor = await browser.newContext({ viewport: { width: 320, height: 720 } });
    try {
      async function bind(target: Page, cookie: string) {
        await target.context().addCookies([
          {
            name: 'hra_sid',
            value: cookie.slice('hra_sid='.length),
            url: schedulingOrigin,
            httpOnly: true,
          },
        ]);
        await target.route(
          (url) =>
            url.origin === frontendApi.origin &&
            url.pathname.startsWith(frontendApi.pathname + '/'),
          (route) => {
            const url = new URL(route.request().url());
            return route.continue({ url: origin + url.pathname + url.search });
          },
        );
      }
      const admissions = await schedulingActor(app, 'ADMISION_HRA');
      const patient = await schedulingActor(app, 'PACIENTE');
      const room = await prisma.consultationRoom.findFirstOrThrow({ where: { code: 'CONS-101' } });
      const date = '2026-12-01';
      const offer = await visitor.newPage();
      await bind(page, admissions.cookie);
      await bind(offer, patient.cookie);
      await page.setViewportSize({ width: 320, height: 720 });
      await page.goto('/admin/programacion');
      const physicianForm = page
        .locator('form')
        .filter({ has: page.getByRole('button', { name: 'Guardar médico', exact: true }) });
      await physicianForm.getByLabel('Código', { exact: true }).fill('MED-DEMO-E2E');
      await physicianForm.getByLabel('Nombre sintético').fill('Médico sintético E2E');
      await physicianForm
        .locator('input[name="specialtyId"][value="' + room.specialtyId + '"]')
        .check();
      await physicianForm.getByRole('button', { name: 'Guardar médico' }).click();
      await expect(page.getByRole('status').filter({ hasText: 'Médico guardado.' })).toBeVisible();
      const physician = await prisma.physician.findFirstOrThrow({
        where: { codeNormalized: 'MED-DEMO-E2E' },
      });
      await page.getByLabel('Médico para disponibilidad').selectOption(physician.id);
      const addWindow = page
        .locator('form')
        .filter({ has: page.getByRole('button', { name: 'Añadir ventana', exact: true }) });
      await addWindow.getByLabel('Fecha (Lima)').fill(date);
      await addWindow.getByLabel('Hora de inicio').fill('08:00');
      await addWindow.getByLabel('Hora de fin').fill('09:00');
      await addWindow.getByRole('button', { name: 'Añadir ventana' }).click();
      await page.getByLabel('Motivo de disponibilidad').selectOption('SCHEDULE_CORRECTION');
      await page.getByRole('button', { name: 'Guardar disponibilidad' }).click();
      await expect(
        page.getByRole('status').filter({ hasText: 'Disponibilidad del médico guardada.' }),
      ).toBeVisible();

      const agenda = page
        .locator('form')
        .filter({ has: page.getByRole('button', { name: 'Guardar agenda', exact: true }) });
      await agenda.getByLabel('Médico de la agenda').selectOption(physician.id);
      await agenda.getByLabel('Especialidad de la agenda').selectOption(room.specialtyId);
      await agenda.getByLabel('Consultorio').selectOption(room.id);
      await agenda.getByLabel('Código de turno').fill('AM');
      await agenda.getByLabel('Fecha (Lima)').fill(date);
      await agenda.getByLabel('Hora de inicio').fill('08:00');
      await agenda.getByLabel('Hora de fin').fill('09:00');
      await agenda.getByLabel('Capacidad', { exact: true }).fill('1');
      await agenda.getByRole('button', { name: 'Guardar agenda' }).click();
      await expect(page.getByRole('status').filter({ hasText: 'Agenda guardada.' })).toBeVisible();
      const prepared = await prisma.schedule.findFirstOrThrow();
      await offer.goto('/disponibilidad');
      await expect(
        offer.getByRole('heading', { name: 'Disponibilidad de atención' }),
      ).toBeVisible();
      await offer.getByLabel('Fecha', { exact: true }).fill(date);
      await keyboardActivate(offer, 'Consultar disponibilidad');
      await expect(offer.getByText('No hay cupos para estos filtros.')).toBeVisible();
      await expect(offer.getByRole('heading', { name: 'Cupos publicados' })).toBeFocused();
      await checkReflow(offer, 'consulta vacía');
      await measureContrast(offer.getByText('No hay cupos para estos filtros.'), 'estado vacío');
      await measureContrast(offer.getByLabel('Fecha', { exact: true }), 'campo fecha', 'border');
      await measureContrast(
        offer.getByRole('combobox', { name: /Especialidad/ }),
        'selector de especialidad',
        'border',
      );
      await measureContrast(
        offer.getByLabel('Identificador del médico (opcional)'),
        'texto de campo',
      );
      await checkReflow(page, 'publicación');

      await page
        .getByLabel('Motivo para agenda del ' + date + ' a las 08:00')
        .selectOption('SCHEDULE_CORRECTION');
      await measureContrast(
        page.getByRole('button', { name: 'Publicar agenda' }),
        'texto de publicación',
      );
      await measureContrast(
        page.getByRole('button', { name: 'Publicar agenda' }),
        'botón publicar',
        'fill',
      );
      await keyboardActivate(page, 'Publicar agenda');
      await expect(page.getByRole('status').filter({ hasText: 'Agenda publicada.' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Agendas registradas' })).toBeFocused({
        timeout: 1500,
      });
      await keyboardActivate(offer, 'Consultar disponibilidad');
      await expect(offer.getByText('Médico sintético E2E')).toBeVisible();
      await expect(offer.getByRole('status').filter({ hasText: '1 cupo disponible.' })).toBeVisible(
        { timeout: 1500 },
      );
      await checkAccessibility(offer);
      await checkReflow(offer, 'consulta con resultados');
      await measureContrast(offer.getByText('1 cupo disponible.', { exact: true }), 'resultado');
      await measureContrast(offer.getByText('Médico sintético E2E'), 'texto de cupo');
      await measureContrast(
        page.getByText('Agenda publicada.', { exact: true }),
        'confirmación de publicación',
      );

      const exceptions = page
        .locator('section')
        .filter({ has: page.getByRole('heading', { name: 'Bloqueos y excepciones', exact: true }) })
        .last();
      await exceptions.getByLabel('Tipo de recurso').selectOption('SCHEDULE');
      await exceptions.getByLabel('Recurso a bloquear').selectOption(prepared.id);
      await exceptions.getByLabel('Fecha (Lima)').fill(date);
      await exceptions.getByLabel('Hora de inicio').fill('08:00');
      await exceptions.getByLabel('Hora de fin').fill('08:20');
      await exceptions.getByLabel('Motivo del bloqueo').selectOption('ABSENCE');
      await measureContrast(
        exceptions.getByLabel('Motivo del bloqueo'),
        'borde motivo de bloqueo',
        'border',
      );
      await measureContrast(
        exceptions.getByRole('button', { name: 'Registrar bloqueo' }),
        'texto de bloqueo',
      );
      await exceptions.getByLabel('Hora de fin').fill('08:00');
      await keyboardActivate(page, 'Registrar bloqueo');
      await expect(exceptions.getByRole('alert')).toContainText(
        'El final debe ser posterior al inicio',
      );
      await measureContrast(exceptions.getByRole('alert'), 'error de intervalo');
      await checkReflow(page, 'bloqueo con error');
      await exceptions.getByLabel('Hora de fin').fill('08:20');
      await keyboardActivate(page, 'Registrar bloqueo');
      await expect(
        page.getByRole('status').filter({ hasText: 'Bloqueo registrado.' }),
      ).toBeVisible();
      await keyboardActivate(offer, 'Consultar disponibilidad');
      await expect(offer.getByText('No hay cupos para estos filtros.')).toBeVisible();
      await measureContrast(
        page.getByText('Bloqueo registrado.', { exact: true }),
        'confirmación de bloqueo',
      );
      await checkReflow(page, 'bloqueo confirmado');
      await checkAccessibility(page);
    } finally {
      await visitor.close();
      await app.drainBackgroundWork();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  } finally {
    await database.dispose();
  }
});
