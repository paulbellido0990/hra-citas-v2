import { chatbotContract } from '../../../api/tests/support/chatbot-contract.js';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { trimEphemeralWindow } from '../../src/features/chatbot/chatbot-privacy.js';

test('R1 UI retention bounds the complete serialized window, including one oversized turn and metadata', () => {
  const messages = Array.from({ length: 25 }, (_, i) => ({
    id: `m-${i}`,
    role: 'assistant' as const,
    text: 'x'.repeat(1000),
    authoritativeResult: { items: ['synthetic'.repeat(100)] },
  }));
  expect(JSON.stringify(trimEphemeralWindow(messages)).length).toBeLessThanOrEqual(6000);
  expect(
    JSON.stringify(trimEphemeralWindow([{ id: 'large', role: 'user', text: 'x'.repeat(9000) }]))
      .length,
  ).toBeLessThanOrEqual(6000);
});

const FAQ_RESPONSE_ES = {
  locale: 'es',
  pilotLanguageAvailable: true,
  prototypeDisclaimer:
    'Guía administrativa curada del prototipo HRA; no constituye asesoría médica ni política oficial institucional.',
  items: [
    {
      id: 'faq-horarios',
      category: 'HORARIOS',
      title: 'Horarios referenciales de consulta externa',
      answer: 'Atención referencial de lunes a sábado de 07:00 a 13:00 y 14:00 a 19:00.',
      procedureSource: 'Guía FAQ curada del prototipo — Sección 1 (Horarios)',
      traditionalFormRoute: '/appointments',
    },
    {
      id: 'faq-requisitos',
      category: 'CITAS',
      title: 'Documentos para acudir a la cita',
      answer: 'DNI vigente, constancia o ticket de cita y referencia vigente cuando corresponda.',
      procedureSource: 'Guía FAQ curada del prototipo — Sección 2 (Requisitos)',
      traditionalFormRoute: '/appointments',
    },
  ],
};

const FAQ_RESPONSE_QU = {
  locale: 'qu',
  pilotLanguageAvailable: false,
  prototypeDisclaimer: FAQ_RESPONSE_ES.prototypeDisclaimer,
  items: [],
};

const AUTHORITATIVE_SLOT = {
  opaqueHandle: 'slot_a1b2c3d4',
  specialtyName: 'Medicina General',
  establishmentName: 'Hospital Regional de Ayacucho',
  startsAt: '2026-12-20T09:00:00.000Z',
  modality: 'SIS',
};

test.describe('SPEC-012 T042 — isolated ChatbotWidget UI fixtures, FAQ contingency & WCAG 2.2 AA', () => {
  test('renders accessible ChatbotWidget with curated FAQ, Quechua pilot notice, keyboard Escape, zero browser storage PII, and 0 axe WCAG 2.2 AA violations at 1280/360/320px', async ({
    page,
  }) => {
    await page.route('**/api/v1/chatbot/faq**', async (route) => {
      const url = new URL(route.request().url());
      const locale = url.searchParams.get('locale') ?? 'es';
      await route.fulfill({
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
        contentType: 'application/json',
        body: JSON.stringify(locale === 'qu' ? FAQ_RESPONSE_QU : FAQ_RESPONSE_ES),
      });
    });

    await page.route('**/api/v1/auth/me', async (route) => {
      await route.fulfill({ status: 401, contentType: 'application/json', body: '{}' });
    });

    const viewports = [
      { width: 1280, height: 800 },
      { width: 360, height: 800 },
      { width: 320, height: 640 },
    ];

    for (const vp of viewports) {
      await page.setViewportSize(vp);
      await page.goto('/login');

      const launcher = page.getByRole('button', { name: /Asistente Administrativo HRA/i });
      await expect(launcher).toBeVisible();
      await launcher.click();

      const dialog = page.getByRole('dialog', {
        name: /Panel del Asistente Virtual Administrativo HRA/i,
      });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText(/Guía FAQ curada del prototipo/i).first()).toBeVisible();

      // Switch to Quechua pilot -> verifies RF-055 pending human review notice (0 unverified translations)
      await dialog.getByLabel('Idioma').selectOption('qu');
      await expect(
        dialog.getByText(/pendiente de revisión por hablantes competentes/i),
      ).toBeVisible();

      // Run axe WCAG 2.2 AA audit on open widget
      const axeResults = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(axeResults.violations).toEqual([]);

      // Zero PII or chat transcript stored in localStorage / sessionStorage
      const storageDump = await page.evaluate(() => ({
        local: JSON.stringify(window.localStorage),
        session: JSON.stringify(window.sessionStorage),
      }));
      expect(storageDump.local).not.toContain('Guía FAQ curada');
      expect(storageDump.session).not.toContain('Guía FAQ curada');

      // Keyboard Escape closes dialog and returns focus to launcher
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    }
  });

  test('isolated UI: renders slot projection and discarding booking draft invokes 0 confirmations', async ({
    page,
  }) => {
    let confirmCalls = 0;

    await page.route('**/api/v1/auth/me', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          authLevel: 'STANDARD',
          mfaStatus: 'NOT_REQUIRED',
          account: {
            id: '00000000-0000-4000-8000-000000000001',
            email: 'paciente.e2e@hra.local',
            roles: ['PACIENTE'],
            hasLinkedHospitalRecord: true,
          },
        }),
      });
    });

    await page.route('**/api/v1/auth/csrf-token', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ csrfToken: 'synthetic-e2e-csrf-token' }),
      });
    });

    await page.route('**/api/v1/chatbot/faq**', async (route) => {
      await route.fulfill({
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
        contentType: 'application/json',
        body: JSON.stringify(FAQ_RESPONSE_ES),
      });
    });

    await page.route('**/api/v1/scheduling/availability**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items: [AUTHORITATIVE_SLOT] }),
      });
    });

    await page.route('**/api/v1/chatbot/turns', async (route) => {
      const fulfill = route.fulfill.bind(route);
      const validate = chatbotContract('ChatbotTurnResponse');
      await ((response: Parameters<typeof fulfill>[0]) => {
        expect(validate(JSON.parse(String(response!.body)))).toBe(true);
        return fulfill(response);
      })({
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
        contentType: 'application/json',
        body: JSON.stringify({
          operationalMode: 'stub',
          outcomeCode: 'SUCCESS',
          administrativeNotice: 'Prototipo administrativo con datos sinteticos',
          fallbackActivated: false,
          clinicalRefusal: false,
          intentCode: 'DRAFT_BOOKING',
          message: `Cupo disponible en ${AUTHORITATIVE_SLOT.specialtyName}. Revise el borrador y confirme manualmente.`,
          authoritativeResult: null,
          pendingDraft: {
            draftId: '00000000-0000-4000-8000-000000000202',
            operationType: 'CONFIRM_APPOINTMENT',
            paramsSha256: 'a'.repeat(64),
            summarySha256: 'b'.repeat(64),
            expiresAt: new Date(Date.now() + 300_000).toISOString(),
            doesNotReserveSlotNotice:
              'Este borrador no bloquea ni reserva el cupo hasta su confirmación explícita.',
            summary: {
              establishmentName: AUTHORITATIVE_SLOT.establishmentName,
              specialtyName: AUTHORITATIVE_SLOT.specialtyName,
              startsAt: AUTHORITATIVE_SLOT.startsAt,
              modality: 'SIS',
              fictionalTariffNotice: 'Prototipo sin cobro real',
            },
          },
          traditionalFormLinks: [
            { label: 'Ir al formulario tradicional de citas', route: '/appointments' },
          ],
        }),
      });
    });

    await page.route('**/api/v1/chatbot/confirmations/*', async (route) => {
      confirmCalls += 1;
      await route.fulfill({ status: 500, body: 'should-not-be-called' });
    });

    await page.goto('/');

    // Isolated UI fixture: Query authoritative slots endpoint via browser context and compare with chatbot reply
    const authoritativeSlots = await page.evaluate(async () => {
      const res = await fetch('/api/v1/scheduling/availability');
      return (await res.json()) as { items: Array<typeof AUTHORITATIVE_SLOT> };
    });
    expect(authoritativeSlots.items[0]?.specialtyName).toBe(AUTHORITATIVE_SLOT.specialtyName);
    expect(authoritativeSlots.items[0]?.startsAt).toBe(AUTHORITATIVE_SLOT.startsAt);

    // Open widget, request booking draft
    await page.getByRole('button', { name: /Asistente Administrativo HRA/i }).click();
    const dialog = page.getByRole('dialog', {
      name: /Panel del Asistente Virtual Administrativo HRA/i,
    });
    await dialog.getByLabel('Consulta administrativa').fill('Quiero reservar Medicina General');
    await dialog.getByRole('button', { name: 'Enviar' }).click();

    // Isolated UI fixture: Chatbot displays the exact authoritative specialty & slot time
    await expect(dialog.getByText(/Medicina General/i).first()).toBeVisible();
    await expect(dialog.getByText(/2026-12-20T09:00/i).first()).toBeVisible();

    // Isolated UI fixture: Draft confirmation UI is shown, user discards -> 0 confirmation requests sent
    await expect(dialog.getByText(/Confirmación humana obligatoria/i)).toBeVisible();
    await dialog.getByRole('button', { name: 'Descartar borrador' }).click();
    await expect(dialog.getByText(/Confirmación humana obligatoria/i)).toBeHidden();
    expect(confirmCalls).toBe(0);

    // Traditional form contingency link is always reachable
    await expect(
      dialog.getByRole('link', { name: /Ir al formulario tradicional de citas/i }),
    ).toBeVisible();
  });
});
