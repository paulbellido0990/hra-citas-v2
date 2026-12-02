import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { AuditRepository } from '../../../api/src/modules/audit/audit.repository.js';
import { notificationPertinenceSql } from '../../../api/src/modules/appointments/appointment-eligibility.js';
import { DemoMailCaptureRepository } from '../../../api/src/modules/notifications/demo-mail-capture.repository.js';
import { NotificationAttemptService } from '../../../api/src/modules/notifications/notification-attempt.service.js';
import { NotificationEvidenceRepository } from '../../../api/src/modules/notifications/notification-evidence.repository.js';
import { NotificationIntentService } from '../../../api/src/modules/notifications/notification-intent.service.js';
import { composeNotification } from '../../../api/src/modules/notifications/notification-message.js';
import { NotificationRecoveryService } from '../../../api/src/modules/notifications/notification-recovery.service.js';
import { NotificationResourceSession } from '../../../api/src/modules/notifications/notification-resource-session.js';
import {
  activateNotificationFixture,
  installNotificationResourceClock,
} from '../../../api/tests/integration/notification-fixture.js';
import { signInPortalBrowser, withPortalBrowser } from './patient-portal-browser-fixture';

test.describe('SPEC-007 Operación administrativa de notificaciones DEMO (T042-T044)', () => {
  test('denies unauthorized actors, renders A1 certainties/budget honestly without PII, and runs recovery evaluation end-to-end', async ({
    page,
  }) => {
    await withPortalBrowser(page, async (f) => {
      // 1. PACIENTE is denied access to /admin/notificaciones
      await signInPortalBrowser(page, f.pacienteA.cookie);
      await page.goto('/admin/notificaciones');
      await expect(
        page.getByRole('heading', { level: 1, name: /Notificaciones administrativas DEMO/i }),
      ).toBeVisible();
      await expect(
        page.getByText(/exclusiva para personal autorizado de Admisión HRA/i),
      ).toBeVisible();

      // 2. ADMIN_SEGURIDAD (audit role) is also denied operational access
      await signInPortalBrowser(page, f.securityAdmin.cookie);
      await page.goto('/admin/notificaciones');
      await expect(
        page.getByText(/exclusiva para personal autorizado de Admisión HRA/i),
      ).toBeVisible();

      // 3. Prepare real notifications in multiple A1 states in isolated TEST DB
      await f.db.prisma.schedulingPolicyRevision.updateMany({
        data: { effectiveFrom: new Date('2026-11-30T00:00:00Z') },
      });
      const room = await f.db.prisma.consultationRoom.findFirstOrThrow({
        where: { code: 'CONS-101' },
      });
      const physician = (
        await f.admission
          .send('post', '/admin/scheduling/physicians', {
            code: 'MED-SYN-NOTIF',
            displayName: 'Medico sintetico notif',
            specialtyIds: [room.specialtyId],
          })
          .expect(201)
      ).body;
      await f.admission
        .send('put', `/admin/scheduling/physicians/${physician.id}/availability`, {
          expectedVersion: physician.version,
          reasonCode: 'SCHEDULE_CORRECTION',
          windows: [{ date: '2026-12-01', startLocal: '08:00', endLocal: '12:00' }],
        })
        .expect(200);
      const draft = (
        await f.admission
          .send('post', '/admin/scheduling/schedules', {
            date: '2026-12-01',
            shiftCode: 'AM',
            physicianId: physician.id,
            specialtyId: room.specialtyId,
            roomId: room.id,
            startLocal: '08:00',
            endLocal: '09:00',
            capacity: 2,
          })
          .expect(201)
      ).body;
      await f.admission
        .send('post', `/admin/scheduling/schedules/${draft.id}/publish`, {
          expectedVersion: draft.version,
          reasonCode: 'SCHEDULE_CORRECTION',
        })
        .expect(200);

      await activateNotificationFixture(f);
      await f.pacienteA
        .send(
          'put',
          '/patient-portal/notification-consent',
          { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
          randomUUID(),
        )
        .expect(200);
      const offer = await f.pacienteA
        .get(`/scheduling/availability?date=2026-12-01&physicianId=${physician.id}`)
        .expect(200);
      const booked = await f.pacienteA
        .send(
          'post',
          '/appointments',
          { targetSlotId: offer.body.items[0].id, modality: 'SIS', confirmed: true },
          randomUUID(),
        )
        .expect(201);
      const source = await f.db.prisma.notificationSourceSnapshot.findFirstOrThrow({
        where: { appointmentId: booked.body.appointmentId },
      });
      await installNotificationResourceClock(f, source.eventAt);
      const evidence = new NotificationEvidenceRepository(new AuditRepository(f.db.prisma));
      const intents = new NotificationIntentService(f.db.prisma, evidence);
      const nAccepted = (await intents.materializeSource(source.id))!;

      // Materialize nAccepted to ACCEPTED (CONFIRMED / ACCEPTED)
      const attempts = new NotificationAttemptService(f.url, evidence);
      const captures = new DemoMailCaptureRepository(
        f.app.services.env.CSRF_SECRET,
        evidence,
        notificationPertinenceSql,
        { url: f.url, useResourceClock: true },
      );
      const mail = await composeNotification(
        nAccepted.type,
        nAccepted.recipientEmail,
        'http://127.0.0.1:5173',
      );
      await attempts.execute(nAccepted.id, (r) => captures.materialize(nAccepted.id, r, mail));

      // Create a second intent (REMINDER) left in PROCESSING with durable P (PREPARED / UNKNOWN / UNKNOWN)
      const processingId = randomUUID();
      await f.db.prisma.$executeRaw`
        INSERT INTO administrative_notifications
          (id,source_snapshot_id,source_event_id,account_id,assignment_id,type,establishment_id,link_id,
           recipient_email,consent_event_id,consent_revision,eligible_at,expires_at,event_at,starts_at,correlation_id)
        SELECT ${processingId}::uuid,source_snapshot_id,source_event_id,account_id,assignment_id,'REMINDER',establishment_id,link_id,
          recipient_email,consent_event_id,consent_revision,eligible_at,expires_at,event_at,starts_at,correlation_id
        FROM administrative_notifications WHERE id=${nAccepted.id}::uuid`;
      const rAborted = await NotificationResourceSession.open(f.url);
      await attempts.prepare(processingId, rAborted);
      await rAborted.close();

      // 4. ADMISION_HRA without scope receives safe denied/unavailable view
      await signInPortalBrowser(page, f.admission.cookie);
      await page.goto('/admin/notificaciones');
      await expect(page.getByRole('alert')).toContainText(/ámbito|autorización|disponible/i);

      // 5. Grant read_work + recover scopes to ADMISION_HRA
      const establishment = await f.db.prisma.hraEstablishment.findFirstOrThrow();
      await f.db.prisma.notificationScope.createMany({
        data: [
          {
            accountId: f.admission.account.id,
            establishmentId: establishment.id,
            action: 'read_work',
          },
          {
            accountId: f.admission.account.id,
            establishmentId: establishment.id,
            action: 'recover',
          },
        ],
      });

      await page.reload();
      await expect(page.getByText(/Captura DEMO administrativa/i).first()).toBeVisible();
      await expect(
        page.getByText(/no entrega SMTP ni acredita recepción o lectura/i).first(),
      ).toBeVisible();

      // Verify zero PII/body/appointmentId exposure and zero "recibido"/"leído" claims
      const bodyText = await page.locator('main').innerText();
      expect(bodyText).not.toContain(f.pacienteA.account.email);
      expect(bodyText).not.toContain(booked.body.appointmentId);
      expect(bodyText).not.toMatch(/entregado al buzón|leído por el titular/i);

      // Verify ACCEPTED and PROCESSING rows with separate budget & certainties
      const acceptedRow = page.locator('article', { hasText: nAccepted.id.slice(0, 8) });
      await expect(acceptedRow).toContainText(/Aceptada \(captura DEMO\)/i);
      await expect(acceptedRow).toContainText(/Presupuesto: 1 \/ 3/i);
      await expect(acceptedRow).toContainText(/Inicios confirmados: 1/i);
      await expect(acceptedRow).toContainText(/Inicio: Confirmado/i);
      await expect(acceptedRow).toContainText(/Aceptación: Aceptada/i);

      const processingRow = page.locator('article', { hasText: processingId.slice(0, 8) });
      await expect(processingRow).toContainText(/En procesamiento/i);
      await expect(processingRow).toContainText(/Inicio: Desconocido/i);
      await expect(processingRow).toContainText(/Aceptación: Desconocida/i);
      await expect(processingRow).toContainText(/Sin inicio acreditado/i);

      // Request recovery -> 202 EVALUATION_QUEUED
      await processingRow.getByRole('button', { name: /Solicitar evaluación/i }).click();
      await expect(page.locator('main').getByRole('status')).toContainText(
        /Evaluación de recuperación en cola/i,
      );

      // Run authoritative recovery -> transitions PROCESSING (aborted R) to RETRY_WAIT / NOT_COMMITTED
      const recovery = new NotificationRecoveryService(f.url, evidence, {
        url: f.url,
        useResourceClock: true,
      });
      const recResult = await recovery.recover(processingId);
      expect(recResult).toMatchObject({ outcome: 'RESOLVED', state: 'RETRY_WAIT' });

      await page.getByRole('button', { name: /Actualizar lista/i }).click();
      const resolvedRow = page.locator('article', { hasText: processingId.slice(0, 8) });
      await expect(resolvedRow).toContainText(/En espera de reintento/i);
      await expect(resolvedRow).toContainText(/Aceptación: No confirmada/i);
    });
  });
});
