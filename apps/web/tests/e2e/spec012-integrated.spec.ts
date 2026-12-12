import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import {
  createSpec012BookingFixture,
  startSpec012AiLab,
  type LabSession,
  type Spec012AiLab,
} from '../../../api/tests/support/spec012-ai-lab.js';

test.describe('SPEC-012 integrated React / Express / FastAPI stub / disposable PostgreSQL', () => {
  test.skip(
    process.env.SPEC012_INTEGRATED !== '1',
    'Run with SPEC012_INTEGRATED=1, separate from isolated UI fixtures.',
  );
  test.describe.configure({ mode: 'serial', timeout: 90_000 });
  let lab: Spec012AiLab;
  let vite: ViteDevServer;
  let patient: LabSession;
  let fixture: Awaited<ReturnType<typeof createSpec012BookingFixture>>;

  test.beforeAll(async () => {
    lab = await startSpec012AiLab({ rpmLimit: 15, tpmLimit: 100000 });
    patient = await lab.createPatientSession('pac_integrated');
    fixture = await createSpec012BookingFixture(lab, patient);
    vite = await createServer({
      root: path.resolve(import.meta.dirname, '../..'),
      define: { 'import.meta.env.VITE_API_BASE_URL': JSON.stringify('/api/v1') },
      configFile: path.resolve(import.meta.dirname, '../../vite.config.ts'),
      server: {
        host: '127.0.0.1',
        port: 5173,
        strictPort: true,
        proxy: { '/api': { target: lab.api1Url } },
      },
    });
    await vite.listen();
  });
  test.afterAll(async () => {
    await vite?.close();
    await lab?.cleanup();
  });

  test('E2E-11 / E2E-12: real availability parity, unconfirmed draft, explicit own booking and cancellation; axe 1280/360/320', async ({
    page,
    context,
  }) => {
    await context.addCookies(
      patient.cookieHeader.split('; ').map((entry) => {
        const separator = entry.indexOf('=');
        return {
          name: entry.slice(0, separator),
          value: entry.slice(separator + 1),
          url: 'http://127.0.0.1:5173',
          httpOnly: true,
          sameSite: 'Lax' as const,
        };
      }),
    );
    await page.goto('/');
    await page.getByRole('button', { name: /Asistente Administrativo HRA/i }).click();
    const input = page.getByLabel('Consulta administrativa');
    await expect(input).toBeVisible();
    const before = await lab.db.prisma.appointment.count();
    const slotsResponse = page.waitForResponse((response) =>
      response.url().endsWith('/chatbot/turns'),
    );
    await input.fill(
      `Ver cupos de ${fixture.specialtyName} para ${fixture.date} modalidad PARTICULAR`,
    );
    await page.getByRole('button', { name: 'Enviar', exact: true }).click();
    const slots = await (await slotsResponse).json();
    const canonical = await context.request.get(
      `/api/v1/scheduling/availability?date=${fixture.date}&specialtyId=${fixture.specialtyId}&limit=20`,
    );
    expect(canonical.status()).toBe(200);
    expect(slots.authoritativeResult.items.map((slot: { slotId: string }) => slot.slotId)).toEqual(
      (await canonical.json()).items.map((slot: { id: string }) => slot.id),
    );
    const draftResponse = page.waitForResponse((response) =>
      response.url().endsWith('/chatbot/turns'),
    );
    await page.getByRole('button', { name: 'Preparar borrador', exact: true }).click();
    const draft = (await (await draftResponse).json()).pendingDraft;
    expect(draft.draftId).toBeTruthy();
    await expect(page.getByRole('button', { name: 'Confirmar explícitamente' })).toBeVisible();
    expect(await lab.db.prisma.appointment.count()).toBe(before);
    expect(await lab.db.prisma.chatbotActionDraft.count({ where: { status: 'PENDING' } })).toBe(1);

    for (const width of [1280, 360, 320]) {
      await page.setViewportSize({ width, height: 800 });
      expect(
        (
          await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
            .analyze()
        ).violations,
      ).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    const confirmationResponse = page.waitForResponse((response) =>
      response.url().endsWith(`/chatbot/confirmations/${draft.draftId}`),
    );
    await page.getByRole('button', { name: 'Confirmar explícitamente' }).click();
    expect((await confirmationResponse).status()).toBe(201);
    const confirmed = await (await confirmationResponse).json();
    expect(
      await lab.db.prisma.appointmentTicket.findUnique({ where: { id: confirmed.ticketCode } }),
    ).not.toBeNull();
    expect(await lab.db.prisma.appointment.count()).toBe(before + 1);
    const mineResponse = page.waitForResponse((response) =>
      response.url().endsWith('/chatbot/turns'),
    );
    await input.fill('Ver mis citas propias');
    await page.getByRole('button', { name: 'Enviar', exact: true }).click();
    await mineResponse;
    await page.getByRole('button', { name: 'Preparar cancelación', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Confirmar explícitamente' })).toBeVisible();
    const cancellation = page.waitForResponse((response) =>
      response.url().includes('/chatbot/confirmations/'),
    );
    await page.getByRole('button', { name: 'Confirmar explícitamente' }).click();
    expect((await cancellation).status()).toBe(200);
    expect(
      (
        await lab.db.prisma.appointment.findUniqueOrThrow({
          where: { id: confirmed.appointmentId },
        })
      ).state,
    ).toBe('CANCELLED');
    const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
    expect(storage).not.toContain(patient.email);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: /Asistente Administrativo HRA/i })).toBeFocused();
  });

  test('real late responses are discarded in server and both tabs after clear and logout', async ({
    page,
    context,
  }) => {
    const session = await lab.createPatientSession('late_integrated');
    await context.addCookies(
      session.cookieHeader.split('; ').map((entry) => {
        const separator = entry.indexOf('=');
        return {
          name: entry.slice(0, separator),
          value: entry.slice(separator + 1),
          url: 'http://127.0.0.1:5173',
          httpOnly: true,
          sameSite: 'Lax' as const,
        };
      }),
    );
    await page.goto('/');
    const other = await context.newPage();
    await other.goto('/');
    for (const tab of [page, other])
      await tab.getByRole('button', { name: /Asistente Administrativo HRA/i }).click();
    await lab.configureFault({ delay_ms: 1800 });
    for (const action of ['clear', 'logout']) {
      const response = page.waitForResponse((item) => item.url().endsWith('/chatbot/turns'));
      await page.getByLabel('Consulta administrativa').fill('Ver requisitos de citas');
      await page.getByRole('button', { name: 'Enviar', exact: true }).click();
      await expect
        .poll(() => lab.db.prisma.chatbotConcurrencyLease.count({ where: { state: 'IN_FLIGHT' } }))
        .toBe(1);
      if (action === 'clear') {
        await other.getByRole('button', { name: 'Limpiar conversación', exact: true }).click();
      } else {
        await other.goto('/login');
        await other.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
      }
      expect((await response).status()).toBe(401);
      await expect(page.getByText('Ver requisitos de citas', { exact: true })).toHaveCount(0);
      await expect(other.getByText('Ver requisitos de citas', { exact: true })).toHaveCount(0);
    }
    await other.close();
  });

  test('real adapter shutdown preserves curated FAQ and interactive fallback', async ({
    page,
    context,
  }) => {
    const session = await lab.createPatientSession('fallback_integrated');
    await context.addCookies(
      session.cookieHeader.split('; ').map((entry) => {
        const separator = entry.indexOf('=');
        return {
          name: entry.slice(0, separator),
          value: entry.slice(separator + 1),
          url: 'http://127.0.0.1:5173',
          httpOnly: true,
          sameSite: 'Lax' as const,
        };
      }),
    );
    await lab.stopFastApi();
    await page.goto('/');
    await page.getByRole('button', { name: /Asistente Administrativo HRA/i }).click();
    const response = page.waitForResponse((item) => item.url().endsWith('/chatbot/turns'));
    await page.getByLabel('Consulta administrativa').fill('Ver requisitos de citas');
    await page.getByRole('button', { name: 'Enviar', exact: true }).click();
    expect((await response).status()).toBe(200);
    expect((await (await response).json()).fallbackActivated).toBe(true);
    await expect(page.getByText('Guía FAQ curada del prototipo', { exact: true })).toBeVisible();
    expect((await context.request.get('/api/v1/chatbot/faq')).status()).toBe(200);
    expect((await context.request.get(`${lab.api1Url}/ready`)).status()).toBe(200);
  });

  test('DEMO-02: real fallback routes survive patient, anonymous and expired sessions on mobile and keyboard', async ({
    browser,
  }) => {
    const webOrigin = 'http://127.0.0.1:5173';
    for (const state of ['patient', 'anonymous', 'expired'] as const) {
      const session = state === 'anonymous' ? null : await lab.createPatientSession(`nav_${state}`);
      if (state === 'expired' && session) {
        await lab.db.prisma.session.updateMany({
          where: { accountId: session.accountId },
          data: { idleExpiresAt: new Date(Date.now() - 1) },
        });
      }
      const context = await browser.newContext({ viewport: { width: 320, height: 850 } });
      try {
        if (session)
          await context.addCookies(
            session.cookieHeader.split('; ').map((entry) => {
              const index = entry.indexOf('=');
              return {
                name: entry.slice(0, index),
                value: entry.slice(index + 1),
                url: 'http://127.0.0.1:5173',
                httpOnly: true,
                sameSite: 'Lax' as const,
              };
            }),
          );
        const faqResponse = await context.request.get(`${webOrigin}/api/v1/chatbot/faq`);
        expect(faqResponse.status()).toBe(200);
        const routes = new Set<string>(
          (await faqResponse.json()).items.map(
            (item: { traditionalFormRoute: string }) => item.traditionalFormRoute,
          ),
        );
        expect([...routes].sort()).toEqual(['/disponibilidad', '/mi-portal', '/mis-referencias']);
        const page = await context.newPage();
        await page.goto('http://127.0.0.1:5173');
        await page.getByRole('button', { name: /Asistente Administrativo HRA/i }).click();
        if (state === 'patient') {
          const response = page.waitForResponse((r) => r.url().endsWith('/chatbot/turns'));
          await page.getByLabel('Consulta administrativa').fill('Ver requisitos de citas');
          await page.getByRole('button', { name: 'Enviar', exact: true }).click();
          expect((await (await response).json()).fallbackActivated).toBe(true);
          for (const href of ['/disponibilidad', '/mi-portal']) {
            const link = page.locator(`a[href="${href}"]`).last();
            await link.focus();
            await page.keyboard.press('Enter');
            await expect(page.getByRole('heading', { name: 'Página no encontrada' })).toHaveCount(
              0,
            );
            await page.goBack();
          }
        }
        for (const route of routes) {
          await page.goto(`${webOrigin}${route}`);
          await expect(page.getByRole('heading', { name: 'Página no encontrada' })).toHaveCount(0);
        }
      } finally {
        await context.close();
      }
    }
  });
});
