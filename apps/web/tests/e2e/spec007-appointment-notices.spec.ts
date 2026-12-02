import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { AuditRepository } from '../../../api/src/modules/audit/audit.repository.js';
import { notificationPertinenceSql } from '../../../api/src/modules/appointments/appointment-eligibility.js';
import { DemoMailCaptureRepository } from '../../../api/src/modules/notifications/demo-mail-capture.repository.js';
import { NotificationAttemptService } from '../../../api/src/modules/notifications/notification-attempt.service.js';
import { NotificationDispatchService } from '../../../api/src/modules/notifications/notification-dispatch.service.js';
import { NotificationEvidenceRepository } from '../../../api/src/modules/notifications/notification-evidence.repository.js';
import { NotificationIntentService } from '../../../api/src/modules/notifications/notification-intent.service.js';
import { NotificationMechanismService } from '../../../api/src/modules/notifications/notification-mechanism.service.js';
import { NotificationRecoveryService } from '../../../api/src/modules/notifications/notification-recovery.service.js';
import { NotificationResourceSession } from '../../../api/src/modules/notifications/notification-resource-session.js';
import { NotificationWorker } from '../../../api/src/modules/notifications/notification-worker.js';
import {
  activateNotificationFixture,
  installNotificationResourceClock,
} from '../../../api/tests/integration/notification-fixture.js';
import { signInPortalBrowser, withPortalBrowser } from './patient-portal-browser-fixture';

test.describe('SPEC-007 Recorrido completo de cinco avisos administrativos (T057)', () => {
  test('exercises CONFIRMATION, RESCHEDULED (COM-086), REMINDER, IMPACT, CANCELLED and retry (COM-092) with fixture-only artifact inspection', async ({
    page,
  }) => {
    await withPortalBrowser(page, async (f) => {
      await activateNotificationFixture(f);
      await f.db.prisma.schedulingPolicyRevision.updateMany({
        data: { effectiveFrom: new Date('2026-11-30T00:00:00Z') },
      });

      // Patient A grants opt-in through the real portal UI
      await signInPortalBrowser(page, f.pacienteA.cookie);
      await page.goto('/mi-portal');
      await page
        .getByLabel(
          /Autorizo recibir notificaciones informativas por correo electrónico verificado/i,
        )
        .check();
      await page.getByRole('button', { name: /Guardar preferencia/i }).click();
      await expect(page.locator('main').getByRole('status')).toContainText(/guardado|actualizado/i);
      // Portal never exposes an inbox or captured MIME bodies
      await expect(page.locator('main')).not.toContainText(/Confirmacion de reserva|Message-ID/i);

      // Prepare schedules on 2026-12-03 and 2026-12-04 (>24h lead from 2026-12-01T12:00Z)
      const room = await f.db.prisma.consultationRoom.findFirstOrThrow({
        where: { code: 'CONS-101' },
      });
      const physician = (
        await f.admission
          .send('post', '/admin/scheduling/physicians', {
            code: 'MED-SYN-T057',
            displayName: 'Medico sintetico T057',
            specialtyIds: [room.specialtyId],
          })
          .expect(201)
      ).body;
      await f.admission
        .send('put', `/admin/scheduling/physicians/${physician.id}/availability`, {
          expectedVersion: physician.version,
          reasonCode: 'SCHEDULE_CORRECTION',
          windows: [
            { date: '2026-12-03', startLocal: '08:00', endLocal: '12:00' },
            { date: '2026-12-04', startLocal: '08:00', endLocal: '12:00' },
          ],
        })
        .expect(200);
      const publishDay = async (date: string) => {
        const draft = (
          await f.admission
            .send('post', '/admin/scheduling/schedules', {
              date,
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
        return draft;
      };
      await publishDay('2026-12-03');
      const scheduleDec04 = await publishDay('2026-12-04');

      const offer03 = await f.pacienteA
        .get(`/scheduling/availability?date=2026-12-03&physicianId=${physician.id}`)
        .expect(200);
      const offer04 = await f.pacienteA
        .get(`/scheduling/availability?date=2026-12-04&physicianId=${physician.id}`)
        .expect(200);

      // Build worker pipeline bound to isolated TEST DB resource clock
      const evidence = new NotificationEvidenceRepository(new AuditRepository(f.db.prisma));
      const mechanism = new NotificationMechanismService(f.db.prisma);
      const intents = new NotificationIntentService(f.db.prisma, evidence);
      const attempts = new NotificationAttemptService(f.url, evidence);
      const captures = new DemoMailCaptureRepository(
        f.app.services.env.CSRF_SECRET,
        evidence,
        notificationPertinenceSql,
        { url: f.url, useResourceClock: true },
      );
      const recovery = new NotificationRecoveryService(f.url, evidence, {
        url: f.url,
        useResourceClock: true,
      });
      const dispatch = new NotificationDispatchService(
        f.db.prisma,
        attempts,
        captures,
        recovery,
        'http://127.0.0.1:5173',
        { url: f.url, useResourceClock: true },
        evidence,
      );
      const worker = new NotificationWorker(f.db.prisma, mechanism, intents, dispatch, {
        url: f.url,
        useResourceClock: true,
      });
      const rClock = await installNotificationResourceClock(f, new Date('2026-12-01T12:00:00Z'));

      // 1. CONFIRMATION (+ initial REMINDER created for Dec 03 assignment)
      const booked = await f.pacienteA
        .send(
          'post',
          '/appointments',
          { targetSlotId: offer03.body.items[0].id, modality: 'SIS', confirmed: true },
          randomUUID(),
        )
        .expect(201);
      await worker.runCycle();

      const oldReminder = await f.db.prisma.administrativeNotification.findFirstOrThrow({
        where: { assignmentId: booked.body.assignmentId, type: 'REMINDER' },
      });

      // 2. RESCHEDULED (COM-086): moves to Dec 04 -> old reminder becomes obsolete, new reminder generated
      const rescheduled = await f.pacienteA
        .send(
          'post',
          `/appointments/${booked.body.appointmentId}/reschedule`,
          {
            targetSlotId: offer04.body.items[0].id,
            expectedVersion: 1,
            confirmed: true,
            reasonCode: 'PATIENT_REQUEST',
          },
          randomUUID(),
        )
        .expect(200);
      await worker.runCycle();
      const newReminder = await f.db.prisma.administrativeNotification.findFirstOrThrow({
        where: { assignmentId: rescheduled.body.assignmentId, type: 'REMINDER' },
      });

      // Verify old reminder is suppressed as EVENT_OBSOLETE
      await rClock.set(oldReminder.eligibleAt);
      expect(await dispatch.processNotification(oldReminder.id)).toMatchObject({
        status: 'SUPPRESSED',
        reason: 'EVENT_OBSOLETE',
      });

      // 3. REMINDER accepted at T-24h of Dec 04 slot
      await rClock.set(newReminder.eligibleAt);
      await worker.runCycle();

      // 4. IMPACT when Dec 04 schedule is withdrawn
      await f.admission
        .send(
          'post',
          `/admin/scheduling/schedules/${scheduleDec04.id}/withdraw`,
          { expectedVersion: 2, reasonCode: 'SCHEDULE_CORRECTION' },
          randomUUID(),
        )
        .expect(200);
      await rClock.set(new Date('2026-12-01T12:05:00Z'));
      await worker.runCycle();

      // 5. CANCELLED + COM-092 bounded retry traceability (1 aborted slot -> recovery -> +1 min retry -> ACCEPTED)
      await f.pacienteA
        .send(
          'post',
          `/appointments/${booked.body.appointmentId}/cancel`,
          { expectedVersion: 2, confirmed: true },
          randomUUID(),
        )
        .expect(200);
      await intents.consumeSources(25);
      const cancelNotice = await f.db.prisma.administrativeNotification.findFirstOrThrow({
        where: { type: 'CANCELLED', accountId: f.pacienteA.account.id },
      });
      const abortedSession = await NotificationResourceSession.open(f.url);
      await attempts.prepare(cancelNotice.id, abortedSession);
      await abortedSession.close();
      expect(await recovery.recover(cancelNotice.id)).toMatchObject({
        outcome: 'RESOLVED',
        state: 'RETRY_WAIT',
      });
      await rClock.set(new Date('2026-12-01T12:06:00Z'));
      await worker.runCycle();
      const cancelAfterRetry = await f.db.prisma.administrativeNotification.findUniqueOrThrow({
        where: { id: cancelNotice.id },
      });
      expect(cancelAfterRetry.state).toBe('ACCEPTED');
      expect(cancelAfterRetry.budgetUsed).toBe(2);

      // Inspect all 5 captured artifacts EXCLUSIVELY via isolated TEST fixture (never via UI)
      const allCaptures = await f.db.prisma.demoMailCapture.findMany();
      const capturedNotices = await f.db.prisma.administrativeNotification.findMany({
        where: { id: { in: allCaptures.map((c) => c.notificationId) } },
      });
      const capturedTypes = new Set(capturedNotices.map((n) => n.type));
      expect(capturedTypes).toEqual(
        new Set(['CONFIRMATION', 'RESCHEDULED', 'REMINDER', 'IMPACT', 'CANCELLED']),
      );
      for (const cap of allCaptures) {
        const mime = Buffer.from(cap.rfc822Bytes).toString('utf8');
        expect(mime).not.toContain(booked.body.appointmentId);
        expect(mime).toContain('Este aviso no reserva ni garantiza cupo.');
        expect(cap.octetLength).toBeLessThanOrEqual(16_384);
        expect(cap.mimeSha256).toMatch(/^[a-f0-9]{64}$/);
      }

      // Grant ADMISION_HRA operational scope and verify /admin/notificaciones displays metadata without PII/MIME bodies
      const establishment = await f.db.prisma.hraEstablishment.findFirstOrThrow();
      await f.db.prisma.notificationScope.create({
        data: {
          accountId: f.admission.account.id,
          establishmentId: establishment.id,
          action: 'read_work',
        },
      });
      await signInPortalBrowser(page, f.admission.cookie);
      await page.goto('/admin/notificaciones');
      await expect(
        page.locator('article', { hasText: /Aceptada \(captura DEMO\)/i }).first(),
      ).toBeVisible();
      const adminText = await page.locator('main').innerText();
      expect(adminText).not.toContain(f.pacienteA.account.email);
      expect(adminText).not.toContain(booked.body.appointmentId);
      expect(adminText).not.toContain('Confirmacion de reserva');
    });
  });
});
