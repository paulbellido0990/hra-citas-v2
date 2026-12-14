import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

type Role = 'PACIENTE' | 'ADMISION_HRA' | 'ADMIN_SEGURIDAD';
const patientId = '00000000-0000-4000-8000-000000000001';
const slotId = '00000000-0000-4000-8000-000000000002';
const appointmentId = '00000000-0000-4000-8000-000000000003';
const ticketId = '00000000-0000-4000-8000-000000000004';
const email = 'paciente.demo@example.test';
const consent = {
  granted: false,
  channel: 'VERIFIED_ACCOUNT_EMAIL',
  verifiedEmail: email,
  consentVersion: 'optin-v1',
  version: 1,
  grantedAt: null,
  revokedAt: null,
  updatedAt: null,
  deliveryActive: false,
  deliveryNotice: 'Avisos de demostración.',
};
const summary = {
  simulationLabel: 'DEMO · Datos ficticios',
  account: { id: patientId, verifiedEmail: email, hasLinkedHospitalRecord: true },
  hospitalRecord: {
    id: patientId,
    hraHistoryCode: 'HRA-DEMO-001',
    maskedSyntheticDni: '****0001',
    fullName: 'Paciente DEMO 01',
    dataSource: 'DEMO_SEED',
    dataRecordedAt: '2026-12-01T15:00:00Z',
    lastCorrectionSource: null,
    lastCorrectedAt: null,
    updatedAt: '2026-12-01T15:00:00Z',
    sisCoverage: {
      status: 'SIS_UNVERIFIED',
      label: 'Estado SIS no verificado',
      simulationDisclaimer: 'No oficial · Datos ficticios',
      effectiveFrom: null,
    },
  },
  linkingGuidance: null,
  notificationConsent: consent,
  activity: {
    totalAppointmentsCount: 1,
    pendingImpactsCount: 0,
    upcomingConfirmedAppointments: [
      {
        appointmentId,
        ticketId,
        specialty: 'Medicina general DEMO',
        localDate: '2026-12-16',
        startsAt: '2026-12-16T14:30:00Z',
        state: 'CONFIRMED',
        impactPending: false,
      },
    ],
    activeReferralsCount: 0,
    acceptedWithoutAppointmentCount: 0,
    pendingVerificationReferralsCount: 0,
    latestReferrals: [],
  },
};

async function mockApi(page: Page, role?: Role, registration = false) {
  const writes: { path: string; body: Record<string, unknown>; key: string | undefined }[] = [];
  await page.route(/\/api\/v1\//, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.split('/api/v1')[1] ?? '';
    const method = request.method();
    const reply = (json: unknown, status = 200) =>
      route.fulfill({
        status,
        json,
        headers: {
          'Access-Control-Allow-Origin': 'http://127.0.0.1:5173',
          'Access-Control-Allow-Credentials': 'true',
        },
      });
    if (method === 'OPTIONS')
      return route.fulfill({
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': 'http://127.0.0.1:5173',
          'Access-Control-Allow-Credentials': 'true',
          'Access-Control-Allow-Headers':
            request.headers()['access-control-request-headers'] ?? '*',
          'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
        },
      });
    if (method !== 'GET')
      writes.push({
        path,
        body: request.postDataJSON() as Record<string, unknown>,
        key: request.headers()['idempotency-key'],
      });
    if (path === '/auth/me')
      return role
        ? reply({
            account: { id: patientId, email, roles: [role], hasLinkedHospitalRecord: true },
            authLevel: role === 'PACIENTE' ? 'STANDARD' : 'MFA_VERIFIED',
            mfaStatus: role === 'PACIENTE' ? 'NOT_REQUIRED' : 'ENABLED',
          })
        : reply({ code: 'UNAUTHENTICATED', message: 'Inicia sesión.' }, 401);
    if (path === '/auth/csrf-token')
      return reply({ csrfToken: 'synthetic-csrf-token-for-ui-tests' });
    if (path === '/auth/registration-config')
      return reply({
        allowRealEmails: false,
        dniAutofillEnabled: registration,
        turnstileSiteKey: registration ? 'synthetic-site-key' : null,
      });
    if (path === '/auth/register/dni-lookup')
      return reply({
        status: 'MATCHED',
        lpdpNotice: 'Resultado informativo DEMO, sin vínculo hospitalario.',
        normalizedIdentity: { fullName: 'Paciente DEMO 01' },
      });
    if (path === '/auth/register')
      return reply({ message: 'Si el correo es elegible, recibirás el enlace de verificación.' });
    if (path === '/auth/verify-contact') return reply({ message: 'Contacto verificado.' });
    if (path === '/auth/recovery/confirm') return reply({ message: 'Contraseña actualizada.' });
    if (path === '/admin/reports/capabilities')
      return reply({
        actions:
          role === 'ADMIN_SEGURIDAD'
            ? ['appointments_read', 'referrals_read', 'diagnostics_read']
            : [],
      });
    if (path === '/patient-portal/summary') return reply(summary);
    if (path === '/patient-portal/notification-consent') return reply({ consent, history: [] });
    if (path.includes('/catalogs/') && method === 'GET')
      return reply({ items: [], nextCursor: null });
    if (path === '/scheduling/availability')
      return reply({
        items: [
          {
            id: slotId,
            physicianName: 'Médico DEMO',
            specialtyName: 'Medicina general DEMO',
            date: '2026-12-16',
            startsAt: '2026-12-16T14:30:00Z',
            endsAt: '2026-12-16T15:00:00Z',
          },
        ],
        nextCursor: null,
        total: 1,
        asOf: '2026-12-13T15:00:00Z',
      });
    if (path === '/appointments' && method === 'POST')
      return reply({ appointmentId, ticketId }, 201);
    if (path.includes('/tickets/'))
      return reply({
        id: ticketId,
        specialty: 'Medicina general DEMO',
        establishment: 'HRA DEMO',
        localDate: '2026-12-16',
        startsAt: '2026-12-16T14:30:00Z',
        endsAt: '2026-12-16T15:00:00Z',
        validity: 'CURRENT',
      });
    return reply(
      {
        code: 'DEMO_UNAVAILABLE',
        message: 'Servicio de prueba no disponible. Intenta nuevamente.',
      },
      503,
    );
  });
  return writes;
}

async function layout(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 });
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    width,
  );
}

async function accessible(page: Page) {
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    result.violations.map(({ id, nodes }) => ({ id, targets: nodes.map((node) => node.target) })),
  ).toEqual([]);
}

test('US1/US4 public access, local 3D, reflow, tokens and reduced motion', async ({ page }) => {
  await mockApi(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Un camino más simple/ })).toBeVisible();
  for (const width of [320, 390, 768, 1440]) {
    await layout(page, width);
    await accessible(page);
  }
  expect(
    await page
      .locator('.hra-hero-art img')
      .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0),
  ).toBe(true);
  expect(
    await page
      .locator('.hra-hero-art img')
      .evaluate((img) => getComputedStyle(img).animationDuration),
  ).toBe('1e-05s');
  for (const path of [
    '/login',
    '/register',
    '/verify-contact?token=DEMO-link-token',
    '/recovery/request',
    '/recovery/confirm?token=DEMO-recovery-token',
    '/mfa/enroll',
    '/mfa/verify',
    '/accesibilidad',
    '/pagina-inexistente',
  ]) {
    await page.goto(path);
    await layout(page, 320);
    await expect(page.locator('#main-content')).toBeVisible();
    if (path.includes('token='))
      await expect(page.locator('input[name=token]')).toHaveValue(
        path.includes('recovery') ? 'DEMO-recovery-token' : 'DEMO-link-token',
      );
    await accessible(page);
  }
});

test('US1 timed service ribbon advances, pauses, loops and honors reduced motion', async ({
  page,
}) => {
  await mockApi(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.clock.install();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  const ribbon = page.getByRole('region', { name: '¿Cómo podemos acompañarte?' });
  const track = ribbon.locator('.hra-ribbon-track');
  await expect(ribbon.locator('article[aria-hidden="false"]')).toHaveCount(3);
  await page.clock.runFor(6100);
  await expect(track).toHaveAttribute('style', /-1 \*/);
  await page.clock.runFor(700);
  await expect(ribbon.locator('article[aria-hidden="false"]')).toHaveCount(3);
  await ribbon.getByRole('button', { name: 'Pausar animación' }).click();
  await page.getByRole('heading', { level: 1 }).click();
  const pausedPosition = await track.getAttribute('style');
  await page.clock.runFor(13000);
  await expect(track).toHaveAttribute('style', pausedPosition!);
  await ribbon.getByRole('button', { name: 'Reanudar animación' }).click();
  await page.getByRole('heading', { level: 1 }).click();
  await page.clock.runFor(6100);
  await expect(track).toHaveAttribute('style', /-2 \*/);
  await page.clock.runFor(6100);
  const focusedCard = ribbon.getByRole('link', { name: 'Buscar una atención' });
  await focusedCard.focus();
  await page.clock.runFor(2000);
  await expect(focusedCard).toBeFocused();
  await expect(track).toHaveAttribute('style', /-3 \*/);
  await page.getByRole('heading', { level: 1 }).click();
  await page.clock.runFor(700);
  await expect(track).toHaveAttribute('style', /-0 \*/);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(ribbon.getByRole('button', { name: 'Sin movimiento automático' })).toBeDisabled();
  await expect(ribbon.locator('article[aria-hidden="false"]')).toHaveCount(1);
  const reducedPosition = await track.getAttribute('style');
  await page.clock.runFor(13000);
  await expect(track).toHaveAttribute('style', reducedPosition!);
  await ribbon.getByRole('button', { name: 'Servicio siguiente' }).click();
  await expect(ribbon.getByRole('heading', { name: 'Tus referencias, paso a paso' })).toBeVisible();
  await expect(ribbon.getByRole('link', { name: 'Consultar referencias' })).toBeVisible();
  await expect(ribbon.getByRole('heading', { name: 'Citas a tu alcance' })).toHaveCount(0);
});

test('US2 reserve retains explicit confirmation, selected slot and authoritative ticket', async ({
  page,
}) => {
  const writes = await mockApi(page, 'PACIENTE');
  await page.goto('/disponibilidad');
  await page.getByRole('button', { name: 'Consultar disponibilidad' }).click();
  await page.getByRole('link', { name: /Reservar cupo de Medicina general DEMO/ }).click();
  await expect(page.locator('.hra-booking-summary')).toContainText('Medicina general DEMO');
  await page.getByRole('combobox', { name: 'Modalidad', exact: true }).selectOption('SIS');
  await page.getByRole('button', { name: 'Confirmar reserva', exact: true }).click();
  expect(writes.filter((write) => write.path === '/appointments')).toHaveLength(0);
  await page.getByLabel('Confirmo la reserva del cupo seleccionado').check();
  await page.getByRole('button', { name: 'Confirmar reserva', exact: true }).click();
  await expect(page.getByText('Tu reserva fue confirmada.')).toBeVisible();
  expect(writes.find((write) => write.path === '/appointments')).toMatchObject({
    body: { targetSlotId: slotId, modality: 'SIS', confirmed: true },
  });
  expect(writes.find((write) => write.path === '/appointments')?.key).toBeTruthy();
  await page.getByRole('link', { name: 'Ver ticket', exact: true }).click();
  await page.getByRole('button', { name: 'Consultar ticket', exact: true }).click();
  await expect(page.locator('.hra-ticket')).toContainText('Ticket vigente');
  await expect(page.locator('.hra-ticket')).toContainText('Medicina general DEMO');
  for (const width of [320, 390, 1440]) {
    await layout(page, width);
    await accessible(page);
  }
});

test('US1 optional DNI requires consent and Turnstile, manual registration remains available', async ({
  page,
}) => {
  const writes = await mockApi(page, undefined, true);
  await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js*', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `window.turnstile={render(host,options){const button=document.createElement('button');button.type='button';button.textContent='Verificar demostración';button.onclick=()=>options.callback('synthetic-antibot-token');host.append(button);return 'demo-widget'},reset(){},remove(){}};`,
    }),
  );
  await page.goto('/register');
  await page.getByLabel('Número de DNI (8 dígitos)').fill('00000001');
  await page.getByRole('button', { name: 'Consultar DNI', exact: true }).click();
  expect(writes.filter((write) => write.path.includes('dni-lookup'))).toHaveLength(0);
  await page.getByLabel(/Autorizo expresamente consultar/).check();
  await page.getByRole('button', { name: 'Verificar demostración' }).click();
  await page.getByRole('button', { name: 'Consultar DNI', exact: true }).click();
  await expect(
    page.getByLabel('Nombres y apellidos consultados (solo referencia visual)'),
  ).toHaveValue('Paciente DEMO 01');
  expect(writes.find((write) => write.path.includes('dni-lookup'))?.body).toMatchObject({
    dni: '00000001',
    lpdpConsent: true,
    turnstileToken: 'synthetic-antibot-token',
  });
  await page.getByLabel(/Autorizo expresamente consultar/).uncheck();
  await page.getByLabel('Correo sintético', { exact: true }).fill(email);
  await page.getByLabel('Contraseña', { exact: true }).fill('Clave-DEMO-Segura-2026');
  await page.getByRole('button', { name: 'Verificar demostración' }).click();
  await page.getByRole('button', { name: 'Solicitar registro' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Si el correo es elegible' }),
  ).toBeVisible();
  expect(writes.find((write) => write.path === '/auth/register')?.body).not.toHaveProperty('dni');
  await layout(page, 320);
  await accessible(page);
});

test('US3/US4 patient, admission and security routes preserve role navigation and recoverable errors', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  for (const [role, allowed, denied, paths] of [
    [
      'PACIENTE',
      '/mi-portal',
      '/admin/account-access',
      [
        '/mi-portal',
        '/disponibilidad',
        '/reservar',
        '/mis-citas',
        '/mis-referencias',
        '/my-hospital-record',
        '/catalogos',
      ],
    ],
    [
      'ADMISION_HRA',
      '/admin/pacientes',
      '/admin/account-access',
      [
        '/admin/citas',
        '/admin/pacientes',
        '/admin/referencias',
        '/admin/referencias/recepcion',
        '/admin/referencias/conformidades',
        '/admin/programacion',
        '/admin/notificaciones',
      ],
    ],
    [
      'ADMIN_SEGURIDAD',
      '/admin/account-access',
      '/admin/pacientes',
      [
        '/admin/account-access',
        '/admin/audit-logs',
        '/admin/mfa-reset',
        '/admin/catalogos',
        '/admin/programacion/politica',
        '/admin/diagnostico',
        '/admin/reportes/citas',
        '/admin/reportes/referencias',
      ],
    ],
  ] as const) {
    await page.unrouteAll({ behavior: 'wait' });
    await mockApi(page, role);
    await layout(page, 1440);
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Navegación principal' });
    await expect(nav.locator(`a[href="${allowed}"]`)).toBeVisible();
    await expect(nav.locator(`a[href="${denied}"]`)).toHaveCount(0);
    for (const path of paths) {
      await page.goto(path);
      await layout(page, 320);
      await expect(page.locator('#main-content')).toBeVisible();
      await page.locator('button[aria-controls="app-navigation"]').click();
      await expect(nav).toBeVisible();
      await page.locator('button[aria-controls="app-navigation"]').click();
      await expect(nav).toBeHidden();
      await accessible(page);
    }
  }
  expect(errors).toEqual([]);
});

test('US4 keyboard navigation focuses content and portal adapts without overlay', async ({
  page,
}) => {
  await mockApi(page, 'PACIENTE');
  await page.goto('/mi-portal');
  await expect(page.getByText('Medicina general DEMO', { exact: true })).toBeVisible();
  for (const width of [320, 390, 768, 1440]) {
    await layout(page, width);
    await accessible(page);
    const main = await page.locator('#main-content').boundingBox();
    if (width >= 768) expect(main?.x).toBeGreaterThanOrEqual(220);
  }
  await layout(page, 390);
  const menu = page.locator('button[aria-controls="app-navigation"]');
  await menu.focus();
  await page.keyboard.press('Enter');
  const link = page
    .getByRole('navigation', { name: 'Navegación principal' })
    .locator('a[href="/mis-citas"]');
  await link.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/mis-citas$/);
  await expect(page.locator('#main-content')).toBeFocused();
  const skip = page.getByRole('link', { name: 'Saltar al contenido principal' });
  await skip.focus();
  expect(await skip.evaluate((node) => getComputedStyle(node).outlineStyle)).not.toBe('none');
});
