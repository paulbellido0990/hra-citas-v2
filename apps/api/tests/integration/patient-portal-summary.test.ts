import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { waitForBlockedTransactions } from './appointments-fixture.js';
import { createPatientPortalHttpFixture, queryOne } from './patient-portal-fixture.js';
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

  it('excludes referred appointments with incompatible/pending reconciliation from upcomingConfirmedAppointments and counters without deleting consolidated rows (OBS-006-16)', async () => {
    const client = await f.connect();
    const est = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    const spec = await f.db.prisma.specialty.findFirstOrThrow();

    // Fresh patient with 1 valid SIS appointment + 1 REFERRED appointment whose referral has incompatible evidence (no matching committed attempt/receipt)
    const holder = await schedulingActor(f.app, 'PACIENTE');
    const recId = randomUUID();
    await client.query(
      `INSERT INTO hospital_records (id, synthetic_dni, hra_history_code, full_name, is_synthetic, data_source, created_by_account_id)
       VALUES ($1, '90006616', 'HRA-SYN-6616', 'Titular Coherencia Referencia', true, 'MANUAL_HRA', $2)`,
      [recId, f.admission.account.id],
    );
    await f.db.prisma.accountHospitalLink.create({
      data: {
        accountId: holder.account.id,
        hospitalRecordId: recId,
        linkedByAccountId: f.admission.account.id,
        reason: 'Fixture OBS-006-16',
      },
    });
    await client.query(
      `INSERT INTO appointment_demo_eligibility (id, patient_id, modality, decision, valid_from, fixture_ref)
       VALUES ($1, $2, 'SIS', 'ELIGIBLE', '2026-11-30T00:00:00Z', 'OBS_006_16')`,
      [randomUUID(), recId],
    );

    const room = await f.db.prisma.consultationRoom.findFirstOrThrow({
      where: { code: 'CONS-101' },
    });
    const physician = (
      await f.admission
        .send('post', '/admin/scheduling/physicians', {
          code: 'MED-SYN-OBS16',
          displayName: 'Medico Coherencia OBS16',
          specialtyIds: [room.specialtyId],
        })
        .expect(201)
    ).body;
    await f.admission
      .send('put', `/admin/scheduling/physicians/${physician.id}/availability`, {
        expectedVersion: physician.version,
        reasonCode: 'SCHEDULE_CORRECTION',
        windows: [{ date: '2026-12-01', startLocal: '10:00', endLocal: '12:00' }],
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
          startLocal: '10:00',
          endLocal: '11:00',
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
    const avail = (
      await holder
        .get(`/scheduling/availability?date=2026-12-01&physicianId=${physician.id}`)
        .expect(200)
    ).body;
    const slotIds = (avail.items as Array<{ id: string }>).map((s) => s.id);
    const slot2 = await f.db.prisma.availabilitySlot.findUniqueOrThrow({
      where: { id: slotIds[1]! },
    });

    // 1. Valid SIS booking on slot 0 (on 2026-12-01)
    const sisBooked = await holder
      .send(
        'post',
        '/appointments',
        { targetSlotId: slotIds[0], modality: 'SIS', confirmed: true },
        randomUUID(),
      )
      .expect(201);

    // 2. Referred appointment on another specialty/slot whose referral lacks a committed receipt/attempt -> inspectReferralScheduling returns inconsistent=true
    const otherRoom = await f.db.prisma.consultationRoom.findFirstOrThrow({
      where: { specialtyId: { not: room.specialtyId } },
    });
    const phys2 = (
      await f.admission
        .send('post', '/admin/scheduling/physicians', {
          code: 'MED-SYN-OBS16B',
          displayName: 'Medico Referido OBS16',
          specialtyIds: [otherRoom.specialtyId],
        })
        .expect(201)
    ).body;
    await f.admission
      .send('put', `/admin/scheduling/physicians/${phys2.id}/availability`, {
        expectedVersion: phys2.version,
        reasonCode: 'SCHEDULE_CORRECTION',
        windows: [{ date: '2026-12-01', startLocal: '11:00', endLocal: '12:00' }],
      })
      .expect(200);
    const draft2 = (
      await f.admission
        .send('post', '/admin/scheduling/schedules', {
          date: '2026-12-01',
          shiftCode: 'AM',
          physicianId: phys2.id,
          specialtyId: otherRoom.specialtyId,
          roomId: otherRoom.id,
          startLocal: '11:00',
          endLocal: '12:00',
          capacity: 1,
        })
        .expect(201)
    ).body;
    await f.admission
      .send('post', `/admin/scheduling/schedules/${draft2.id}/publish`, {
        expectedVersion: draft2.version,
        reasonCode: 'SCHEDULE_CORRECTION',
      })
      .expect(200);
    const refSlot = await f.db.prisma.availabilitySlot.findFirstOrThrow({
      where: { scheduleId: draft2.id },
    });

    const originId = randomUUID();
    const refInconsistentId = randomUUID();
    const revId = randomUUID();
    const refApptId = randomUUID();
    const refAssignId = randomUUID();
    const refTicketId = randomUUID();

    await client.query('BEGIN');
    await client.query(
      `INSERT INTO referral_origins (id, code, label) VALUES ($1, 'SYN-ORIG-OBS16', 'Origen OBS16')`,
      [originId],
    );
    await client.query(
      `INSERT INTO referrals (id, origin_id, folio, establishment_id, patient_id, origin_label_at_receipt, received_at, current_revision_id, version, state)
       VALUES ($1, $2, 'REF-OBS16-INCOMP', $3, $4, 'Origen OBS16', '2026-12-01T11:30:00Z', $5, 1, 'RECEIVED')`,
      [refInconsistentId, originId, est.id, recId, revId],
    );
    await client.query(
      `INSERT INTO referral_revisions (id, referral_id, ordinal, recorded_by, recorded_at, issue_date, requested_specialty_id, source_ref, source_received_at)
       VALUES ($1, $2, 1, $3, '2026-12-01T11:30:00Z', '2026-12-01', $4, 'SRC-OBS16', '2026-12-01T11:30:00Z')`,
      [revId, refInconsistentId, f.admission.account.id, spec.id],
    );
    await client.query(
      `INSERT INTO referral_events (id, referral_id, sequence, revision_id, actor_account_id, to_state, action, occurred_at, correlation_id)
       VALUES ($1, $2, 1, $3, $4, 'RECEIVED', 'RECEIVE', '2026-12-01T11:30:00Z', $5)`,
      [randomUUID(), refInconsistentId, revId, f.admission.account.id, randomUUID()],
    );
    await client.query(`UPDATE referrals SET state = 'IN_REVIEW', version = 2 WHERE id = $1`, [
      refInconsistentId,
    ]);
    await client.query(`UPDATE referrals SET state = 'ACCEPTED', version = 3 WHERE id = $1`, [
      refInconsistentId,
    ]);
    await client.query(
      `INSERT INTO appointments (id, patient_id, state, version, modality, channel, referral_id)
       VALUES ($1, $2, 'CONFIRMED', 1, 'REFERRED', 'ASSISTED', $3)`,
      [refApptId, recId, refInconsistentId],
    );
    await client.query(
      `INSERT INTO appointment_assignments (id, appointment_id, slot_id, ordinal, specialty_id, local_date, starts_at, ends_at)
       VALUES ($1, $2, $3, 1, $4, '2026-12-01', $5, $6)`,
      [refAssignId, refApptId, refSlot.id, refSlot.specialtyId, refSlot.startsAt, refSlot.endsAt],
    );
    await client.query(
      `INSERT INTO appointment_occupancies (appointment_id, assignment_id, slot_id, patient_id, specialty_id, local_date, starts_at, ends_at)
       VALUES ($1, $2, $3, $4, $5, '2026-12-01', $6, $7)`,
      [
        refApptId,
        refAssignId,
        refSlot.id,
        recId,
        refSlot.specialtyId,
        refSlot.startsAt,
        refSlot.endsAt,
      ],
    );
    await client.query(
      `INSERT INTO appointment_tickets (id, assignment_id, establishment_name, specialty_name)
       VALUES ($1, $2, 'Hospital Regional de Ayacucho', 'Especialidad Sintetica')`,
      [refTicketId, refAssignId],
    );
    await client.query('COMMIT');
    expect(slot2.id).toBeTruthy();

    const res = await getSummary(f.app.app, holder).expect(200);
    // Referral MUST be PENDING_VERIFICATION with null appointment/ticket
    expect(res.body.activity.pendingVerificationReferralsCount).toBe(1);
    expect(res.body.activity.acceptedWithoutAppointmentCount).toBe(0);
    expect(res.body.activity.latestReferrals[0]).toMatchObject({
      folio: 'REF-OBS16-INCOMP',
      programming: 'PENDING_VERIFICATION',
      appointmentId: null,
      ticketId: null,
    });

    // Portal summary MUST NOT project the unverified referred appointment/ticket as confirmed
    expect(res.body.activity.totalAppointmentsCount).toBe(1);
    expect(res.body.activity.upcomingConfirmedAppointments).toHaveLength(1);
    expect(res.body.activity.upcomingConfirmedAppointments[0].appointmentId).toBe(
      sisBooked.body.appointmentId,
    );
    expect(JSON.stringify(res.body)).not.toContain(refApptId);
    expect(JSON.stringify(res.body)).not.toContain(refTicketId);

    // Consolidated physical rows MUST remain completely untouched/undeleted in PostgreSQL
    expect(
      await f.db.prisma.appointment.count({ where: { id: refApptId, state: 'CONFIRMED' } }),
    ).toBe(1);
    expect(await f.db.prisma.appointmentTicket.count({ where: { id: refTicketId } })).toBe(1);
  }, 20_000);

  it('proves real PostgreSQL REPEATABLE READ snapshot consistency, single bounded 40001 retry, re-authz on retry and no unlimited retries (OBS-006-18)', async () => {
    const holder = await schedulingActor(f.app, 'PACIENTE');
    const client = await f.connect();
    const recId = randomUUID();
    await client.query(
      `INSERT INTO hospital_records (id, synthetic_dni, hra_history_code, full_name, is_synthetic, data_source, created_by_account_id)
       VALUES ($1, '90006618', 'HRA-SYN-6618', 'Snapshot Inicial', true, 'MANUAL_HRA', $2)`,
      [recId, f.admission.account.id],
    );
    await f.db.prisma.accountHospitalLink.create({
      data: {
        accountId: holder.account.id,
        hospitalRecordId: recId,
        linkedByAccountId: f.admission.account.id,
        reason: 'Fixture OBS-006-18',
      },
    });

    const coordinator = await f.connect();
    const observer = await f.connect();
    const { pid } = await queryOne<{ pid: number }>(coordinator, 'SELECT pg_backend_pid() AS pid');
    const est = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    const spec = await f.db.prisma.specialty.findFirstOrThrow();
    const originId = randomUUID();
    await client.query(
      `INSERT INTO referral_origins (id, code, label) VALUES ($1, 'SYN-ORIG-OBS18', 'Origen OBS18')`,
      [originId],
    );

    // (a) Real REPEATABLE READ snapshot consistency:
    //     coordinator holds ACCESS EXCLUSIVE on referrals while getSummary has already read hospital_records ('Snapshot Inicial');
    //     coordinator then updates hospital_records + inserts a referral + commits.
    //     Under REPEATABLE READ, getSummary MUST see the consistent pre-commit snapshot (NOT torn)!
    await coordinator.query('BEGIN');
    await coordinator.query('LOCK TABLE referrals IN ACCESS EXCLUSIVE MODE');
    let snapshotPromise: Promise<request.Response>;
    try {
      snapshotPromise = getSummary(f.app.app, holder).then((r) => r);
      await waitForBlockedTransactions(observer, pid, 1);

      const newRefId = randomUUID();
      const newRevId = randomUUID();
      await coordinator.query(
        `UPDATE hospital_records SET full_name = 'Snapshot Despues', version = version + 1, updated_at = NOW() WHERE id = $1`,
        [recId],
      );
      await coordinator.query(
        `INSERT INTO referrals (id, origin_id, folio, establishment_id, patient_id, origin_label_at_receipt, received_at, current_revision_id, version, state)
         VALUES ($1, $2, 'REF-OBS18-CONC', $3, $4, 'Origen OBS18', '2026-12-01T12:00:00Z', $5, 1, 'RECEIVED')`,
        [newRefId, originId, est.id, recId, newRevId],
      );
      await coordinator.query(
        `INSERT INTO referral_revisions (id, referral_id, ordinal, recorded_by, recorded_at, issue_date, requested_specialty_id, source_ref, source_received_at)
         VALUES ($1, $2, 1, $3, '2026-12-01T12:00:00Z', '2026-12-01', $4, 'SRC-OBS18', '2026-12-01T12:00:00Z')`,
        [newRevId, newRefId, f.admission.account.id, spec.id],
      );
      await coordinator.query(
        `INSERT INTO referral_events (id, referral_id, sequence, revision_id, actor_account_id, to_state, action, occurred_at, correlation_id)
         VALUES ($1, $2, 1, $3, $4, 'RECEIVED', 'RECEIVE', '2026-12-01T12:00:00Z', $5)`,
        [randomUUID(), newRefId, newRevId, f.admission.account.id, randomUUID()],
      );
      await coordinator.query('COMMIT');
    } catch (error) {
      await coordinator.query('ROLLBACK');
      throw error;
    }
    const snapRes = await snapshotPromise;
    expect(snapRes.status).toBe(200);
    expect(snapRes.body.hospitalRecord.fullName).toBe('Snapshot Inicial');
    expect(snapRes.body.activity.activeReferralsCount).toBe(0);

    // (b) Real PostgreSQL 40001 serialization failure -> single bounded retry succeeds with fresh post-commit snapshot
    await coordinator.query('BEGIN');
    await coordinator.query(`UPDATE digital_accounts SET updated_at = NOW() WHERE id = $1`, [
      holder.account.id,
    ]);
    await coordinator.query(
      `UPDATE hospital_records SET full_name = 'Snapshot Post Retry', version = version + 1, updated_at = NOW() WHERE id = $1`,
      [recId],
    );
    let retryPromise: Promise<request.Response>;
    try {
      retryPromise = getSummary(f.app.app, holder).then((r) => r);
      await waitForBlockedTransactions(observer, pid, 1);
      await coordinator.query('COMMIT');
    } catch (error) {
      await coordinator.query('ROLLBACK');
      throw error;
    }
    const retryRes = await retryPromise;
    expect(retryRes.status).toBe(200);
    expect(retryRes.body.hospitalRecord.fullName).toBe('Snapshot Post Retry');
    expect(retryRes.body.activity.activeReferralsCount).toBe(1);

    // (c) Real PostgreSQL 40001 on BOTH attempt 0 and attempt 1 -> stops after 1 retry (no infinite loop -> 500)
    const coord2 = await f.connect();
    const { pid: pid2 } = await queryOne<{ pid: number }>(coord2, 'SELECT pg_backend_pid() AS pid');
    await coordinator.query('BEGIN');
    await coordinator.query(`UPDATE digital_accounts SET updated_at = NOW() WHERE id = $1`, [
      holder.account.id,
    ]);
    let exhaustedPromise: Promise<request.Response>;
    try {
      exhaustedPromise = getSummary(f.app.app, holder).then((r) => r);
      await waitForBlockedTransactions(observer, pid, 1);
      // Queue coord2 to acquire digital_accounts row lock immediately after coordinator commits!
      await coord2.query('BEGIN');
      const coord2Lock = coord2.query(
        `UPDATE digital_accounts SET updated_at = NOW() WHERE id = $1`,
        [holder.account.id],
      );
      await waitForBlockedTransactions(observer, pid, 2);
      await coordinator.query('COMMIT'); // Attempt 0 gets real PG 40001!
      await coord2Lock; // coord2 now holds digital_accounts row lock while Attempt 1 starts and blocks!
      await waitForBlockedTransactions(observer, pid2, 1);
      await coord2.query('COMMIT'); // Attempt 1 ALSO gets real PG 40001!
    } catch (error) {
      await coordinator.query('ROLLBACK').catch(() => undefined);
      await coord2.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
    const exhaustedRes = await exhaustedPromise;
    expect(exhaustedRes.status).toBe(500);

    // (d) Real PostgreSQL 40001 where coordinator revokes session before committing -> retry re-authorizes and fails closed 401
    await coordinator.query('BEGIN');
    await coordinator.query(`UPDATE digital_accounts SET updated_at = NOW() WHERE id = $1`, [
      holder.account.id,
    ]);
    await coordinator.query(
      `UPDATE sessions SET status = 'REVOKED', revoked_at = NOW() WHERE account_id = $1`,
      [holder.account.id],
    );
    let revokedRetryPromise: Promise<request.Response>;
    try {
      revokedRetryPromise = getSummary(f.app.app, holder).then((r) => r);
      await waitForBlockedTransactions(observer, pid, 1);
      await coordinator.query('COMMIT');
    } catch (error) {
      await coordinator.query('ROLLBACK');
      throw error;
    }
    const revokedRetryRes = await revokedRetryPromise;
    expect(revokedRetryRes.status).toBe(401);
  }, 25_000);

  it('measures summary latency over 50 synthetic referrals and preserves exact SPEC-005 counts (OBS-006-19)', async () => {
    const holder = await schedulingActor(f.app, 'PACIENTE');
    const client = await f.connect();
    const est = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    const spec = await f.db.prisma.specialty.findFirstOrThrow();
    const recId = randomUUID();
    const originId = randomUUID();

    await client.query('BEGIN');
    await client.query(
      `INSERT INTO hospital_records (id, synthetic_dni, hra_history_code, full_name, is_synthetic, data_source, created_by_account_id)
       VALUES ($1, '90006619', 'HRA-SYN-6619', 'Titular Historial 50 Referencias', true, 'MANUAL_HRA', $2)`,
      [recId, f.admission.account.id],
    );
    await client.query(
      `INSERT INTO account_hospital_links (id, account_id, hospital_record_id, linked_by_account_id, reason)
       VALUES ($1, $2, $3, $4, 'Fixture OBS-006-19')`,
      [randomUUID(), holder.account.id, recId, f.admission.account.id],
    );
    await client.query(
      `INSERT INTO referral_origins (id, code, label) VALUES ($1, 'SYN-ORIG-OBS19', 'Origen OBS19')`,
      [originId],
    );
    // Insert 50 synthetic referrals: 40 REJECTED (historical terminal) + 10 ACCEPTED without appointment
    for (let i = 0; i < 50; i++) {
      const refId = randomUUID();
      const revId = randomUUID();
      const receivedAt = new Date(Date.UTC(2026, 10, 1, 8, i, 0)).toISOString();
      await client.query(
        `INSERT INTO referrals (id, origin_id, folio, establishment_id, patient_id, origin_label_at_receipt, received_at, current_revision_id, version, state)
         VALUES ($1, $2, $3, $4, $5, 'Origen OBS19', $6, $7, 1, 'RECEIVED')`,
        [
          refId,
          originId,
          `REF-OBS19-${String(i).padStart(3, '0')}`,
          est.id,
          recId,
          receivedAt,
          revId,
        ],
      );
      await client.query(
        `INSERT INTO referral_revisions (id, referral_id, ordinal, recorded_by, recorded_at, issue_date, requested_specialty_id, source_ref, source_received_at)
         VALUES ($1, $2, 1, $3, $4, '2026-11-01', $5, $6, $4)`,
        [revId, refId, f.admission.account.id, receivedAt, spec.id, `SRC-OBS19-${i}`],
      );
      await client.query(
        `INSERT INTO referral_events (id, referral_id, sequence, revision_id, actor_account_id, to_state, action, occurred_at, correlation_id)
         VALUES ($1, $2, 1, $3, $4, 'RECEIVED', 'RECEIVE', $5, $6)`,
        [randomUUID(), refId, revId, f.admission.account.id, receivedAt, randomUUID()],
      );
      await client.query(`UPDATE referrals SET state = 'IN_REVIEW', version = 2 WHERE id = $1`, [
        refId,
      ]);
      if (i < 40) {
        await client.query(`UPDATE referrals SET state = 'REJECTED', version = 3 WHERE id = $1`, [
          refId,
        ]);
      } else {
        await client.query(`UPDATE referrals SET state = 'ACCEPTED', version = 3 WHERE id = $1`, [
          refId,
        ]);
      }
    }
    await client.query('COMMIT');

    const samplesMs: number[] = [];
    for (let run = 0; run < 10; run++) {
      const t0 = performance.now();
      const res = await getSummary(f.app.app, holder).expect(200);
      samplesMs.push(Number((performance.now() - t0).toFixed(2)));
      expect(res.body.activity.activeReferralsCount).toBe(10);
      expect(res.body.activity.acceptedWithoutAppointmentCount).toBe(10);
      expect(res.body.activity.pendingVerificationReferralsCount).toBe(0);
      expect(res.body.activity.latestReferrals).toHaveLength(3);
    }
    const sorted = [...samplesMs].sort((a, b) => a - b);
    console.log(
      'OBS-006-19 summary 50-referrals timing (N=10):',
      JSON.stringify({
        referrals: 50,
        p50Ms: sorted[Math.floor(sorted.length * 0.5)],
        p95Ms: sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)],
        maxMs: sorted.at(-1),
      }),
    );
  }, 20_000);
});
