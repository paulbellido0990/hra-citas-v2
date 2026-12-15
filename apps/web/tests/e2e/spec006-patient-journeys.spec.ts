import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { signInPortalBrowser, withPortalBrowser } from './patient-portal-browser-fixture';

test.describe('SPEC-006 Trámites propios integrados y D4 E2E-01–03 (T034)', () => {
  test('covers E2E-01 active specialties, E2E-02 SIS booking + ticket, E2E-03 PARTICULAR booking, RF-034 history, referral distinction and empty states', async ({
    page,
  }) => {
    await withPortalBrowser(page, async (f) => {
      // Prepare published schedule on 2026-12-01 (2 slots) + PARTICULAR demo eligibility for pacienteB
      await f.db.prisma.schedulingPolicyRevision.updateMany({
        data: { effectiveFrom: new Date('2026-11-30T00:00:00Z') },
      });
      const room = await f.db.prisma.consultationRoom.findFirstOrThrow({
        where: { code: 'CONS-101' },
      });
      const physician = (
        await f.admission
          .send('post', '/admin/scheduling/physicians', {
            code: 'MED-SYN-JRN',
            displayName: 'Dra. Sintetica Jornada',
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

      // pacienteB already has PARTICULAR demo eligibility from synthetic seed; verify via DB client below
      const client = await f.connect();

      // Seed 2 referrals for pacienteA: 1 ACCEPTED without appointment + 1 ACCEPTED with PENDING attempt
      const est = await f.db.prisma.hraEstablishment.findFirstOrThrow();
      const spec = await f.db.prisma.specialty.findFirstOrThrow();
      const originId = randomUUID();
      await client.query(
        `INSERT INTO referral_origins (id, code, label) VALUES ($1, 'SYN-ORIG-JRN', 'Centro Sintetico Origen')`,
        [originId],
      );
      const availForGrant = await f.pacienteA
        .get(`/scheduling/availability?date=2026-12-01&physicianId=${physician.id}`)
        .expect(200);
      const grantSlotId = (availForGrant.body.items as Array<{ id: string }>)[1]!.id;

      const refAcceptedId = randomUUID();
      const rev1Id = randomUUID();
      const refPendingId = randomUUID();
      const rev2Id = randomUUID();
      const grantId = randomUUID();
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO referrals (id, origin_id, folio, establishment_id, patient_id, origin_label_at_receipt, received_at, current_revision_id, version, state)
         VALUES ($1, $2, 'REF-JRN-ACC-01', $3, $4, 'Centro Sintetico Origen', '2026-12-01T09:00:00Z', $5, 1, 'RECEIVED')`,
        [refAcceptedId, originId, est.id, f.recordA.id, rev1Id],
      );
      await client.query(
        `INSERT INTO referral_revisions (id, referral_id, ordinal, recorded_by, recorded_at, issue_date, requested_specialty_id, source_ref, source_received_at)
         VALUES ($1, $2, 1, $3, '2026-12-01T09:00:00Z', '2026-12-01', $4, 'SRC-JRN-1', '2026-12-01T09:00:00Z')`,
        [rev1Id, refAcceptedId, f.admission.account.id, spec.id],
      );
      await client.query(
        `INSERT INTO referral_events (id, referral_id, sequence, revision_id, actor_account_id, to_state, action, occurred_at, correlation_id)
         VALUES ($1, $2, 1, $3, $4, 'RECEIVED', 'RECEIVE', '2026-12-01T09:00:00Z', $5)`,
        [randomUUID(), refAcceptedId, rev1Id, f.admission.account.id, randomUUID()],
      );
      await client.query(`UPDATE referrals SET state = 'IN_REVIEW', version = 2 WHERE id = $1`, [
        refAcceptedId,
      ]);
      await client.query(`UPDATE referrals SET state = 'ACCEPTED', version = 3 WHERE id = $1`, [
        refAcceptedId,
      ]);

      await client.query(
        `INSERT INTO referrals (id, origin_id, folio, establishment_id, patient_id, origin_label_at_receipt, received_at, current_revision_id, version, state)
         VALUES ($1, $2, 'REF-JRN-PEND-02', $3, $4, 'Centro Sintetico Origen', '2026-12-01T10:00:00Z', $5, 1, 'RECEIVED')`,
        [refPendingId, originId, est.id, f.recordA.id, rev2Id],
      );
      await client.query(
        `INSERT INTO referral_revisions (id, referral_id, ordinal, recorded_by, recorded_at, issue_date, requested_specialty_id, source_ref, source_received_at)
         VALUES ($1, $2, 1, $3, '2026-12-01T10:00:00Z', '2026-12-01', $4, 'SRC-JRN-2', '2026-12-01T10:00:00Z')`,
        [rev2Id, refPendingId, f.admission.account.id, spec.id],
      );
      await client.query(
        `INSERT INTO referral_events (id, referral_id, sequence, revision_id, actor_account_id, to_state, action, occurred_at, correlation_id)
         VALUES ($1, $2, 1, $3, $4, 'RECEIVED', 'RECEIVE', '2026-12-01T10:00:00Z', $5)`,
        [randomUUID(), refPendingId, rev2Id, f.admission.account.id, randomUUID()],
      );
      await client.query(`UPDATE referrals SET state = 'IN_REVIEW', version = 2 WHERE id = $1`, [
        refPendingId,
      ]);
      await client.query(`UPDATE referrals SET state = 'ACCEPTED', version = 3 WHERE id = $1`, [
        refPendingId,
      ]);
      await client.query(
        `INSERT INTO appointment_assistance_grants (
          id, patient_id, holder_account_id, employee_account_id, purpose, target_slot_id,
          modality, confirmed_at, expires_at, referral_id, referral_version
        ) VALUES ($1, $2, $3, $4, 'BOOK', $5, 'REFERRED', '2026-12-01T10:01:00Z', '2026-12-01T11:01:00Z', $6, 3)`,
        [
          grantId,
          f.recordA.id,
          f.pacienteA.account.id,
          f.admission.account.id,
          grantSlotId,
          refPendingId,
        ],
      );
      await client.query(
        `INSERT INTO referral_scheduling_attempts (
          id, referral_id, actor_account_id, grant_id, requested_version, key_digest, intent_digest, status, opened_at
        ) VALUES ($1, $2, $3, $4, 3, $5, $6, 'PENDING', '2026-12-01T10:02:00Z')`,
        [
          randomUUID(),
          refPendingId,
          f.admission.account.id,
          grantId,
          'c'.repeat(64),
          'd'.repeat(64),
        ],
      );
      await client.query('COMMIT');

      // --- E2E-01 (D4): Paciente inicia sesión, ingresa a /mi-portal y consulta especialidades activas ---
      await signInPortalBrowser(page, f.pacienteA.cookie);
      await page.goto('/mi-portal');
      await expect(page.getByText(/Aún no tienes citas próximas confirmadas/i)).toBeVisible();
      // Referral cards clearly distinguish ACCEPTED without appointment vs PENDING_VERIFICATION
      const referralsRegion = page.getByRole('region', { name: /Tus referencias recientes/i });
      await expect(referralsRegion).toBeVisible();
      await expect(referralsRegion.getByText('REF-JRN-ACC-01')).toBeVisible();
      await expect(
        referralsRegion.getByText(/Referencia aceptada — aún sin cita confirmada/i),
      ).toBeVisible();
      await expect(referralsRegion.getByText('REF-JRN-PEND-02')).toBeVisible();
      await expect(
        referralsRegion.getByText(/Programación pendiente de comprobación/i),
      ).toBeVisible();

      await page
        .getByRole('navigation', { name: 'Navegación principal' })
        .getByRole('link', { name: 'Catálogos HRA', exact: true })
        .first()
        .click();
      await expect(page).toHaveURL(/\/catalogos/);
      await expect(page.getByText(/Especialidades activas/i).first()).toBeVisible();

      // --- E2E-02 (D4): Paciente SIS sintético reserva un cupo habilitado desde /mi-portal -> /disponibilidad -> /reservar ---
      await page.goto('/mi-portal');
      await page
        .getByRole('link', { name: /^Reservar cita$/i })
        .first()
        .click();
      await expect(page).toHaveURL(/\/disponibilidad/);
      await page.locator('input[name="date"]').fill('2026-12-01');
      await page.getByRole('button', { name: /Consultar disponibilidad/i }).click();
      await expect(page.getByText(/2 cupos disponibles/i)).toBeVisible();

      await page
        .getByRole('link', { name: /Reservar cupo de/i })
        .first()
        .click();
      await expect(page).toHaveURL(/\/reservar\?cupo=/);
      await page.locator('select[name="modality"]').selectOption('SIS');
      await page.locator('input[name="confirmed"]').check();
      await page.getByRole('button', { name: /Confirmar reserva/i }).click();
      await expect(page.getByText(/Cita confirmada\./i)).toBeVisible();
      await page.getByRole('link', { name: /Ver ticket/i }).click();
      await expect(page).toHaveURL(/\/mis-citas\/.+\/tickets\/.+/);
      await expect(page.getByText(/Hospital Regional de Ayacucho/i).first()).toBeVisible();

      // Back to /mi-portal: upcoming confirmed appointment appears clearly with ticket link (RF-034)
      await page.goto('/mi-portal');
      const appointmentsRegion = page.getByRole('region', {
        name: /Tus próximas citas confirmadas/i,
      });
      await expect(appointmentsRegion).toBeVisible();
      await expect(appointmentsRegion.getByText(/Cita confirmada/i).first()).toBeVisible();
      await expect(appointmentsRegion.getByRole('link', { name: /Ver ticket/i })).toBeVisible();

      // --- E2E-03 (D4): Paciente particular registra modalidad con condición de prueba y reserva ---
      await signInPortalBrowser(page, f.pacienteB.cookie);
      await page.goto('/mi-portal');
      await expect(page.getByText(/Aún no tienes referencias registradas/i)).toBeVisible();

      await page
        .getByRole('link', { name: /^Reservar cita$/i })
        .first()
        .click();
      await page.locator('input[name="date"]').fill('2026-12-01');
      await page.getByRole('button', { name: /Consultar disponibilidad/i }).click();
      await expect(page.getByText(/1 cupo disponible/i)).toBeVisible();

      await page
        .getByRole('link', { name: /Reservar cupo de/i })
        .first()
        .click();
      await page.locator('select[name="modality"]').selectOption('PARTICULAR');
      await expect(
        page.getByText(/modalidad particular es una simulación sin pago/i),
      ).toBeVisible();
      await page.locator('input[name="demo"]').check();
      await page.locator('input[name="confirmed"]').check();
      await page.getByRole('button', { name: /Confirmar reserva/i }).click();
      await expect(page.getByText(/Cita confirmada\./i)).toBeVisible();

      // Own history RF-034 via /mis-citas
      await page.goto('/mi-portal');
      await page.getByRole('link', { name: /Mis citas y tickets/i }).click();
      await expect(page).toHaveURL(/\/mis-citas/);
      await page.getByRole('button', { name: /Consultar mis citas/i }).click();
      await expect(page.getByText(/Confirmada/i).first()).toBeVisible();
    });
  });
});
