import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPatientPortalHttpFixture } from './patient-portal-fixture.js';
import { schedulingActor, schedulingOrigin } from './scheduling-http-fixture.js';

type Fixture = Awaited<ReturnType<typeof createPatientPortalHttpFixture>>;

function getSummary(app: Fixture['app']['app'], actor: Fixture['pacienteA']) {
  return request(app)
    .get('/api/v1/patient-portal/summary')
    .set('Cookie', actor.syntheticHttpCredentials().cookies)
    .set('Origin', schedulingOrigin)
    .set('X-Correlation-Id', randomUUID());
}

describe('Patient Portal Summary authorization, REPEATABLE READ, reconciliation and synthetic boundary (T027)', () => {
  let f: Fixture;

  beforeAll(async () => {
    f = await createPatientPortalHttpFixture();
  }, 60_000);

  afterAll(async () => {
    await f?.dispose();
  });

  it('isolates own linked profile between pacienteA and pacienteB and never exposes non-synthetic legacy rows', async () => {
    const resA = await getSummary(f.app.app, f.pacienteA).expect(200);
    const resB = await getSummary(f.app.app, f.pacienteB).expect(200);

    expect(resA.body.account.id).toBe(f.pacienteA.account.id);
    expect(resA.body.hospitalRecord.hraHistoryCode).toBe(f.recordA.hraHistoryCode);
    expect(resA.body.hospitalRecord.sisCoverage.status).toBe('SIS_SIMULATED_ELIGIBLE');
    expect(resA.body.hospitalRecord.dataSource).toBe('DEMO_SEED');

    expect(resB.body.account.id).toBe(f.pacienteB.account.id);
    expect(resB.body.hospitalRecord.hraHistoryCode).toBe(f.recordB.hraHistoryCode);
    expect(resB.body.hospitalRecord.sisCoverage.status).toBe('SIS_UNVERIFIED');
    expect(JSON.stringify(resA.body)).not.toContain(f.recordB.hraHistoryCode);

    // Negative fixture: link an account to a non-synthetic legacy row -> MUST NOT project non-synthetic data
    const negPatient = await schedulingActor(f.app, 'PACIENTE');
    const client = await f.connect();
    const nonSynId = randomUUID();
    await client.query(
      `INSERT INTO hospital_records (id, synthetic_dni, hra_history_code, full_name, is_synthetic, data_source)
       VALUES ($1, '90000997', 'HRA-SYN-0997', 'No Sintetico Enlace', false, 'LEGACY_PRE_SPEC006')`,
      [nonSynId],
    );
    await f.db.prisma.accountHospitalLink.create({
      data: {
        accountId: negPatient.account.id,
        hospitalRecordId: nonSynId,
        linkedByAccountId: f.admission.account.id,
        reason: 'Fixture negativa',
      },
    });
    const negRes = await getSummary(f.app.app, negPatient).expect(200);
    expect(negRes.body.account.hasLinkedHospitalRecord).toBe(false);
    expect(negRes.body.hospitalRecord).toBeNull();
    expect(JSON.stringify(negRes.body)).not.toContain('HRA-SYN-0997');
  });

  it('denies work roles, fails closed on any revoked resource permission, and rejects revoked/expired sessions', async () => {
    await getSummary(f.app.app, f.admission).expect(403);
    await getSummary(f.app.app, f.securityAdmin).expect(403);

    const pacienteRole = await f.db.prisma.role.findUniqueOrThrow({ where: { code: 'PACIENTE' } });
    const permissionsToRevoke = [
      { resource: 'hospital_record', action: 'read_own_linked', unlinkedStatus: 200 },
      { resource: 'appointment', action: 'read_own', unlinkedStatus: 200 },
      { resource: 'referral', action: 'read_own', unlinkedStatus: 200 },
      { resource: 'notification_consent', action: 'read_own', unlinkedStatus: 403 },
    ] as const;

    for (const item of permissionsToRevoke) {
      const perm = await f.db.prisma.permission.findUniqueOrThrow({
        where: { resource_action: { resource: item.resource, action: item.action } },
      });
      await f.db.prisma.rolePermission.delete({
        where: { roleId_permissionId: { roleId: pacienteRole.id, permissionId: perm.id } },
      });
      try {
        await getSummary(f.app.app, f.pacienteA).expect(403);
        await getSummary(f.app.app, f.unlinkedPatient).expect(item.unlinkedStatus);
      } finally {
        await f.db.prisma.rolePermission.create({
          data: { roleId: pacienteRole.id, permissionId: perm.id },
        });
      }
    }

    // Revoked session -> 401
    const ephemeralPatient = await schedulingActor(f.app, 'PACIENTE');
    await getSummary(f.app.app, ephemeralPatient).expect(200);
    await f.db.prisma.session.updateMany({
      where: { accountId: ephemeralPatient.account.id },
      data: { status: 'REVOKED', revokedAt: new Date('2026-12-01T11:59:00Z') },
    });
    await getSummary(f.app.app, ephemeralPatient).expect(401);
  });

  it('projects upcoming confirmed appointments and reuses SPEC-005 inspectReferralScheduling for PENDING_VERIFICATION', async () => {
    await f.db.prisma.schedulingPolicyRevision.updateMany({
      data: { effectiveFrom: new Date('2026-11-30T00:00:00Z') },
    });
    const room = await f.db.prisma.consultationRoom.findFirstOrThrow({
      where: { code: 'CONS-101' },
    });
    const physician = (
      await f.admission
        .send('post', '/admin/scheduling/physicians', {
          code: 'MED-SYN-PORTAL',
          displayName: 'Medico Portal Sintetico',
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
    const avail = await f.pacienteA
      .get(`/scheduling/availability?date=2026-12-01&physicianId=${physician.id}`)
      .expect(200);
    const slotIds = (avail.body.items as Array<{ id: string }>).map((s) => s.id);
    expect(slotIds.length).toBeGreaterThanOrEqual(2);

    const booked = await f.pacienteA
      .send(
        'post',
        '/appointments',
        {
          targetSlotId: slotIds[0],
          modality: 'SIS',
          confirmed: true,
        },
        randomUUID(),
      )
      .expect(201);

    const client = await f.connect();
    const est = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    const spec = await f.db.prisma.specialty.findFirstOrThrow();
    const originId = randomUUID();
    await client.query(
      `INSERT INTO referral_origins (id, code, label) VALUES ($1, 'SYN-ORIG-PORTAL', 'Origen Portal')`,
      [originId],
    );

    // Referral 1: RECEIVED -> IN_REVIEW -> ACCEPTED without appointment -> acceptedWithoutAppointmentCount = 1
    const refAcceptedId = randomUUID();
    const rev1Id = randomUUID();
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO referrals (id, origin_id, folio, establishment_id, patient_id, origin_label_at_receipt, received_at, current_revision_id, version, state)
       VALUES ($1, $2, 'REF-PORTAL-ACC-1', $3, $4, 'Origen Portal', '2026-12-01T10:00:00Z', $5, 1, 'RECEIVED')`,
      [refAcceptedId, originId, est.id, f.recordA.id, rev1Id],
    );
    await client.query(
      `INSERT INTO referral_revisions (id, referral_id, ordinal, recorded_by, recorded_at, issue_date, requested_specialty_id, source_ref, source_received_at)
       VALUES ($1, $2, 1, $3, '2026-12-01T10:00:00Z', '2026-12-01', $4, 'SYN-SRC-1', '2026-12-01T10:00:00Z')`,
      [rev1Id, refAcceptedId, f.admission.account.id, spec.id],
    );
    await client.query(
      `INSERT INTO referral_events (id, referral_id, sequence, revision_id, actor_account_id, to_state, action, occurred_at, correlation_id)
       VALUES ($1, $2, 1, $3, $4, 'RECEIVED', 'RECEIVE', '2026-12-01T10:00:00Z', $5)`,
      [randomUUID(), refAcceptedId, rev1Id, f.admission.account.id, randomUUID()],
    );
    await client.query(`UPDATE referrals SET state = 'IN_REVIEW', version = 2 WHERE id = $1`, [
      refAcceptedId,
    ]);
    await client.query(`UPDATE referrals SET state = 'ACCEPTED', version = 3 WHERE id = $1`, [
      refAcceptedId,
    ]);

    // Referral 2: RECEIVED -> IN_REVIEW -> ACCEPTED with a PENDING scheduling attempt -> PENDING_VERIFICATION
    const refPendingId = randomUUID();
    const rev2Id = randomUUID();
    await client.query(
      `INSERT INTO referrals (id, origin_id, folio, establishment_id, patient_id, origin_label_at_receipt, received_at, current_revision_id, version, state)
       VALUES ($1, $2, 'REF-PORTAL-PEND-2', $3, $4, 'Origen Portal', '2026-12-01T11:00:00Z', $5, 1, 'RECEIVED')`,
      [refPendingId, originId, est.id, f.recordA.id, rev2Id],
    );
    await client.query(
      `INSERT INTO referral_revisions (id, referral_id, ordinal, recorded_by, recorded_at, issue_date, requested_specialty_id, source_ref, source_received_at)
       VALUES ($1, $2, 1, $3, '2026-12-01T11:00:00Z', '2026-12-01', $4, 'SYN-SRC-2', '2026-12-01T11:00:00Z')`,
      [rev2Id, refPendingId, f.admission.account.id, spec.id],
    );
    await client.query(
      `INSERT INTO referral_events (id, referral_id, sequence, revision_id, actor_account_id, to_state, action, occurred_at, correlation_id)
       VALUES ($1, $2, 1, $3, $4, 'RECEIVED', 'RECEIVE', '2026-12-01T11:00:00Z', $5)`,
      [randomUUID(), refPendingId, rev2Id, f.admission.account.id, randomUUID()],
    );
    await client.query(`UPDATE referrals SET state = 'IN_REVIEW', version = 2 WHERE id = $1`, [
      refPendingId,
    ]);
    await client.query(`UPDATE referrals SET state = 'ACCEPTED', version = 3 WHERE id = $1`, [
      refPendingId,
    ]);
    const grantId = randomUUID();
    await client.query(
      `INSERT INTO appointment_assistance_grants (
        id, patient_id, holder_account_id, employee_account_id, purpose, target_slot_id,
        modality, confirmed_at, expires_at, referral_id, referral_version
      ) VALUES ($1, $2, $3, $4, 'BOOK', $5, 'REFERRED', '2026-12-01T11:04:00Z', '2026-12-01T12:04:00Z', $6, 3)`,
      [
        grantId,
        f.recordA.id,
        f.pacienteA.account.id,
        f.admission.account.id,
        slotIds[1],
        refPendingId,
      ],
    );
    await client.query(
      `INSERT INTO referral_scheduling_attempts (
        id, referral_id, actor_account_id, grant_id, requested_version, key_digest, intent_digest, status, opened_at
      ) VALUES ($1, $2, $3, $4, 3, $5, $6, 'PENDING', '2026-12-01T11:05:00Z')`,
      [randomUUID(), refPendingId, f.admission.account.id, grantId, 'a'.repeat(64), 'b'.repeat(64)],
    );
    await client.query('COMMIT');

    const res = await getSummary(f.app.app, f.pacienteA).expect(200);
    expect(res.body.activity.totalAppointmentsCount).toBe(1);
    expect(res.body.activity.upcomingConfirmedAppointments).toHaveLength(1);
    expect(res.body.activity.upcomingConfirmedAppointments[0]).toMatchObject({
      appointmentId: booked.body.appointmentId,
      ticketId: booked.body.ticketId,
      state: 'CONFIRMED',
      impactPending: false,
    });
    expect(res.body.activity.activeReferralsCount).toBe(2);
    expect(res.body.activity.acceptedWithoutAppointmentCount).toBe(1);
    expect(res.body.activity.pendingVerificationReferralsCount).toBe(1);

    const pendingItem = (
      res.body.activity.latestReferrals as Array<{
        folio: string;
        programming: string;
        appointmentId: string | null;
        ticketId: string | null;
      }>
    ).find((item) => item.folio === 'REF-PORTAL-PEND-2');
    expect(pendingItem).toMatchObject({
      folio: 'REF-PORTAL-PEND-2',
      programming: 'PENDING_VERIFICATION',
      appointmentId: null,
      ticketId: null,
    });
  });
});
