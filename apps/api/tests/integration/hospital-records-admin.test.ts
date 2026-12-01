import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deriveAdvisoryLockKey } from '../../src/shared/http/idempotency.middleware.js';
import { createPatientPortalHttpFixture, queryOne } from './patient-portal-fixture.js';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
  waitForBlockedTransactions,
} from './appointments-fixture.js';
import { schedulingActor, schedulingOrigin } from './scheduling-http-fixture.js';

type Fixture = Awaited<ReturnType<typeof createPatientPortalHttpFixture>>;

function adminCall(
  app: Fixture['app']['app'],
  actor: Fixture['admission'],
  method: 'get' | 'post' | 'patch',
  route: string,
  body?: object,
  idemKey?: string,
) {
  const creds = actor.syntheticHttpCredentials();
  const req = request(app)
    [method]('/api/v1' + route)
    .set('Cookie', creds.cookies)
    .set('Origin', schedulingOrigin)
    .set('X-Correlation-Id', randomUUID());
  if (method !== 'get') req.set('X-CSRF-Token', creds.csrf);
  if (idemKey) req.set('Idempotency-Key', idemKey);
  return body ? req.send(body) : req;
}

describe('Admin Hospital Records manual intake, controlled correction and SIS concurrency (T014)', () => {
  let f: Fixture;

  beforeAll(async () => {
    f = await createPatientPortalHttpFixture({ abuseRegisterThreshold: 50 });
  }, 60_000);

  afterAll(async () => {
    await f?.dispose();
  });

  it('creates synthetic record once under concurrent race without creating digital accounts or links', async () => {
    const accountsBefore = await f.db.prisma.digitalAccount.count();
    const linksBefore = await f.db.prisma.accountHospitalLink.count();

    const payload = {
      syntheticDni: '90005101',
      hraHistoryCode: 'HRA-SYN-5101',
      fullName: 'Concurrencia Alta Manual',
    };
    const [r1, r2] = await Promise.all([
      adminCall(
        f.app.app,
        f.admission,
        'post',
        '/admin/hospital-records',
        payload,
        'k1-' + randomUUID(),
      ),
      adminCall(
        f.app.app,
        f.admission,
        'post',
        '/admin/hospital-records',
        payload,
        'k2-' + randomUUID(),
      ),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);

    const winner = r1.status === 201 ? r1 : r2;
    const loser = r1.status === 409 ? r1 : r2;
    expect(winner.body.dataSource).toBe('MANUAL_HRA');
    expect(winner.body.sisCoverage.status).toBe('SIS_UNVERIFIED');
    expect(JSON.stringify(loser.body)).not.toContain('Concurrencia Alta Manual');
    expect(JSON.stringify(loser.body)).not.toContain('90005101');

    expect(await f.db.prisma.digitalAccount.count()).toBe(accountsBefore);
    expect(await f.db.prisma.accountHospitalLink.count()).toBe(linksBefore);

    // Same key with different payload -> 409 IDEMPOTENCY_CONFLICT
    const key = 'idem-conflict-' + randomUUID();
    await adminCall(
      f.app.app,
      f.admission,
      'post',
      '/admin/hospital-records',
      { syntheticDni: '90005102', hraHistoryCode: 'HRA-SYN-5102', fullName: 'Nombre Original' },
      key,
    ).expect(201);
    const conflict = await adminCall(
      f.app.app,
      f.admission,
      'post',
      '/admin/hospital-records',
      { syntheticDni: '90005103', hraHistoryCode: 'HRA-SYN-5103', fullName: 'Payload Distinto' },
      key,
    ).expect(409);
    expect(conflict.body.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('enforces controlled correction rules, temporal SIS conflicts, PARTICULAR preservation and non-synthetic 404', async () => {
    const client = await f.connect();

    // Non-synthetic legacy negative fixture -> 404 with zero mutations
    const nonSynId = randomUUID();
    await client.query(
      `INSERT INTO hospital_records (id, synthetic_dni, hra_history_code, full_name, is_synthetic, data_source)
       VALUES ($1, '90000999', 'HRA-SYN-999', 'Negativo No Sintetico', false, 'LEGACY_PRE_SPEC006')`,
      [nonSynId],
    );
    await adminCall(
      f.app.app,
      f.admission,
      'patch',
      `/admin/hospital-records/${nonSynId}`,
      {
        expectedVersion: 1,
        reasonCode: 'NAME_TYPO_CORRECTION',
        fullName: 'Intento Mutar No Sintetico',
      },
      'idem-nonsyn-' + randomUUID(),
    ).expect(404);
    const nonSynAfter = await queryOne<{ full_name: string; version: number }>(
      client,
      'SELECT full_name, version FROM hospital_records WHERE id = $1',
      [nonSynId],
    );
    expect(nonSynAfter).toEqual({ full_name: 'Negativo No Sintetico', version: 1 });

    // Create record with SIS_SIMULATED_ELIGIBLE at t0 = 12:00:00Z
    f.clock.set('2026-12-01T12:00:00Z');
    const created = await adminCall(
      f.app.app,
      f.admission,
      'post',
      '/admin/hospital-records',
      {
        syntheticDni: '90005201',
        hraHistoryCode: 'HRA-SYN-5201',
        fullName: 'Paciente SIS Reglas',
        sisCoverageStatus: 'SIS_SIMULATED_ELIGIBLE',
      },
      'idem-sis-' + randomUUID(),
    ).expect(201);
    const recId = created.body.id as string;

    // Add PARTICULAR eligibility row to ensure it is NEVER modified by SIS transitions
    const partId = randomUUID();
    await client.query(
      `INSERT INTO appointment_demo_eligibility (id, patient_id, modality, decision, valid_from, fixture_ref)
       VALUES ($1, $2, 'PARTICULAR', 'ELIGIBLE', '2026-11-30T00:00:00Z', 'PART_PRESERVE')`,
      [partId, recId],
    );

    // No-op -> 400 NO_EFFECTIVE_CHANGE
    const noop = await adminCall(
      f.app.app,
      f.admission,
      'patch',
      `/admin/hospital-records/${recId}`,
      {
        expectedVersion: 1,
        reasonCode: 'NAME_TYPO_CORRECTION',
        fullName: 'Paciente SIS Reglas',
      },
      'idem-noop-' + randomUUID(),
    ).expect(400);
    expect(noop.body.code).toBe('NO_EFFECTIVE_CHANGE');

    // Same-instant SIS transition (valid_from = now) -> 409 COVERAGE_PERIOD_CONFLICT
    const sameClock = await adminCall(
      f.app.app,
      f.admission,
      'patch',
      `/admin/hospital-records/${recId}`,
      {
        expectedVersion: 1,
        reasonCode: 'SIS_COVERAGE_VERIFICATION_UPDATE',
        sisCoverageStatus: 'SIS_SIMULATED_INELIGIBLE',
      },
      'idem-sameclock-' + randomUUID(),
    ).expect(409);
    expect(sameClock.body.code).toBe('COVERAGE_PERIOD_CONFLICT');

    // Advance clock to t1 = 12:10:00Z -> valid transition closes valid_until without in-place decision update
    f.clock.set('2026-12-01T12:10:00Z');
    const updated = await adminCall(
      f.app.app,
      f.admission,
      'patch',
      `/admin/hospital-records/${recId}`,
      {
        expectedVersion: 1,
        reasonCode: 'SIS_COVERAGE_VERIFICATION_UPDATE',
        fullName: 'Paciente SIS Reglas Corregido',
        sisCoverageStatus: 'SIS_SIMULATED_INELIGIBLE',
      },
      'idem-valid-' + randomUUID(),
    ).expect(200);
    expect(updated.body.version).toBe(2);
    expect(updated.body.dataSource).toBe('MANUAL_HRA');
    expect(updated.body.lastCorrectionSource).toBe('MANUAL_HRA');
    expect(updated.body.sisCoverage.status).toBe('SIS_SIMULATED_INELIGIBLE');

    // Verify 2 SIS rows exist (history preserved, zero DELETE, zero in-place decision mutation) + PARTICULAR untouched
    const { rows: sisRows } = await client.query<{
      decision: string;
      valid_until: Date | null;
    }>(
      `SELECT decision::text, valid_until FROM appointment_demo_eligibility
       WHERE patient_id = $1 AND modality = 'SIS' ORDER BY valid_from ASC`,
      [recId],
    );
    expect(sisRows).toHaveLength(2);
    expect(sisRows[0]?.decision).toBe('ELIGIBLE');
    expect(sisRows[0]?.valid_until?.toISOString()).toBe('2026-12-01T12:10:00.000Z');
    expect(sisRows[1]?.decision).toBe('INELIGIBLE');
    expect(sisRows[1]?.valid_until).toBeNull();

    const partRow = await queryOne<{ decision: string; valid_until: Date | null }>(
      client,
      `SELECT decision::text, valid_until FROM appointment_demo_eligibility WHERE id = $1`,
      [partId],
    );
    expect(partRow).toEqual({ decision: 'ELIGIBLE', valid_until: null });

    // Stale expectedVersion -> 409 VERSION_CONFLICT
    const stale = await adminCall(
      f.app.app,
      f.admission,
      'patch',
      `/admin/hospital-records/${recId}`,
      {
        expectedVersion: 1,
        reasonCode: 'NAME_TYPO_CORRECTION',
        fullName: 'Version Vieja',
      },
      'idem-stale-' + randomUUID(),
    ).expect(409);
    expect(stale.body.code).toBe('VERSION_CONFLICT');

    // Future SIS row -> 409 COVERAGE_PERIOD_CONFLICT
    f.clock.set('2026-12-01T12:20:00Z');
    await client.query(
      `UPDATE appointment_demo_eligibility SET valid_until = '2026-12-01T13:00:00Z'
       WHERE patient_id = $1 AND modality = 'SIS' AND valid_until IS NULL`,
      [recId],
    );
    await client.query(
      `INSERT INTO appointment_demo_eligibility (id, patient_id, modality, decision, valid_from, fixture_ref)
       VALUES ($1, $2, 'SIS', 'ELIGIBLE', '2026-12-01T13:00:00Z', 'FUTURE_SIS')`,
      [randomUUID(), recId],
    );
    const futureConflict = await adminCall(
      f.app.app,
      f.admission,
      'patch',
      `/admin/hospital-records/${recId}`,
      {
        expectedVersion: 2,
        reasonCode: 'SIS_COVERAGE_VERIFICATION_UPDATE',
        sisCoverageStatus: 'SIS_UNVERIFIED',
      },
      'idem-future-' + randomUUID(),
    ).expect(409);
    expect(futureConflict.body.code).toBe('COVERAGE_PERIOD_CONFLICT');
  });

  it('serializes both deterministic PostgreSQL lock-barrier interleavings between SIS booking and SIS coverage update (OBS-006-14)', async () => {
    // Order A: booking acquires hra_establishment FOR UPDATE first -> 201 CONFIRMED + ticket,
    // then queued SIS update acquires the lock -> 200 SIS_UNVERIFIED without mutating consolidated appointment/ticket.
    const fA = await createAppointmentsTestDatabase();
    try {
      const setup = await publishedAppointmentFixture(fA, 2);
      const coordinator = await fA.connect();
      const observer = await fA.connect();
      const est = await queryOne<{ id: string }>(observer, 'SELECT id FROM hra_establishment');
      await observer.query(
        `INSERT INTO hospital_record_scopes (account_id, establishment_id, action)
         VALUES ($1, $2, 'correct') ON CONFLICT DO NOTHING`,
        [setup.admission.account.id, est.id],
      );
      const link = await fA.db.prisma.accountHospitalLink.findUniqueOrThrow({
        where: { accountId: setup.patient.account.id },
      });
      const slots = (await setup.patient.get(setup.path).expect(200)).body.items as {
        id: string;
      }[];
      setup.clock.set('2026-12-01T12:05:00Z');
      const { pid } = await queryOne<{ pid: number }>(
        coordinator,
        'SELECT pg_backend_pid() AS pid',
      );

      await coordinator.query('BEGIN');
      await coordinator.query(
        'SELECT id FROM hra_establishment WHERE singleton_key = 1 FOR UPDATE',
      );
      let bookPromise: Promise<request.Response>;
      let patchPromise: Promise<request.Response>;
      try {
        bookPromise = setup.patient
          .send(
            'post',
            '/appointments',
            { targetSlotId: slots[0]!.id, modality: 'SIS', confirmed: true },
            'book-order-a-' + randomUUID(),
          )
          .then((r) => r);
        await waitForBlockedTransactions(observer, pid, 1);

        patchPromise = adminCall(
          setup.app.app,
          setup.admission,
          'patch',
          `/admin/hospital-records/${link.hospitalRecordId}`,
          {
            expectedVersion: 1,
            reasonCode: 'SIS_COVERAGE_VERIFICATION_UPDATE',
            sisCoverageStatus: 'SIS_UNVERIFIED',
          },
          'sis-order-a-' + randomUUID(),
        ).then((r) => r);
        await waitForBlockedTransactions(observer, pid, 2);
      } finally {
        await coordinator.query('ROLLBACK');
      }

      const [booked, patched] = await Promise.all([bookPromise, patchPromise]);
      expect(booked.status).toBe(201);
      expect(patched.status).toBe(200);
      expect(patched.body.sisCoverage.status).toBe('SIS_UNVERIFIED');

      const appt = await fA.db.prisma.appointment.findUniqueOrThrow({
        where: { id: booked.body.appointmentId },
      });
      const ticket = await fA.db.prisma.appointmentTicket.findUniqueOrThrow({
        where: { id: booked.body.ticketId },
      });
      expect(appt.state).toBe('CONFIRMED');
      expect(ticket.id).toBe(booked.body.ticketId);
      expect(
        await fA.db.prisma.securityAuditLog.count({
          where: {
            action: 'APPOINTMENT_CONFIRMED',
            correlationId: booked.headers['x-correlation-id'],
            outcome: 'SUCCESS',
          },
        }),
      ).toBe(1);
      expect(
        await fA.db.prisma.securityAuditLog.count({
          where: {
            action: 'SIS_COVERAGE_UPDATED',
            targetId: link.hospitalRecordId,
            outcome: 'SUCCESS',
          },
        }),
      ).toBe(1);
    } finally {
      await fA.dispose();
    }

    // Order B: SIS update acquires hra_establishment FOR UPDATE first -> 200 SIS_UNVERIFIED,
    // then queued SIS booking acquires the lock -> 403 DEMO_ELIGIBILITY_REQUIRED with 0 appointments/tickets created.
    const fB = await createAppointmentsTestDatabase();
    try {
      const setup = await publishedAppointmentFixture(fB, 2);
      const coordinator = await fB.connect();
      const observer = await fB.connect();
      const est = await queryOne<{ id: string }>(observer, 'SELECT id FROM hra_establishment');
      await observer.query(
        `INSERT INTO hospital_record_scopes (account_id, establishment_id, action)
         VALUES ($1, $2, 'correct') ON CONFLICT DO NOTHING`,
        [setup.admission.account.id, est.id],
      );
      const link = await fB.db.prisma.accountHospitalLink.findUniqueOrThrow({
        where: { accountId: setup.patient.account.id },
      });
      const slots = (await setup.patient.get(setup.path).expect(200)).body.items as {
        id: string;
      }[];
      setup.clock.set('2026-12-01T12:05:00Z');
      const { pid } = await queryOne<{ pid: number }>(
        coordinator,
        'SELECT pg_backend_pid() AS pid',
      );

      await coordinator.query('BEGIN');
      await coordinator.query(
        'SELECT id FROM hra_establishment WHERE singleton_key = 1 FOR UPDATE',
      );
      let patchPromise: Promise<request.Response>;
      let bookPromise: Promise<request.Response>;
      try {
        patchPromise = adminCall(
          setup.app.app,
          setup.admission,
          'patch',
          `/admin/hospital-records/${link.hospitalRecordId}`,
          {
            expectedVersion: 1,
            reasonCode: 'SIS_COVERAGE_VERIFICATION_UPDATE',
            sisCoverageStatus: 'SIS_UNVERIFIED',
          },
          'sis-order-b-' + randomUUID(),
        ).then((r) => r);
        await waitForBlockedTransactions(observer, pid, 1);

        bookPromise = setup.patient
          .send(
            'post',
            '/appointments',
            { targetSlotId: slots[0]!.id, modality: 'SIS', confirmed: true },
            'book-order-b-' + randomUUID(),
          )
          .then((r) => r);
        await waitForBlockedTransactions(observer, pid, 2);
      } finally {
        await coordinator.query('ROLLBACK');
      }

      const [patched, booked] = await Promise.all([patchPromise, bookPromise]);
      expect(patched.status).toBe(200);
      expect(patched.body.sisCoverage.status).toBe('SIS_UNVERIFIED');
      expect(booked.status).toBe(403);
      expect(booked.body.code).toBe('DEMO_ELIGIBILITY_REQUIRED');

      expect(await fB.db.prisma.appointment.count()).toBe(0);
      expect(await fB.db.prisma.appointmentTicket.count()).toBe(0);
      expect(
        await fB.db.prisma.securityAuditLog.count({
          where: {
            action: 'SIS_COVERAGE_UPDATED',
            targetId: link.hospitalRecordId,
            outcome: 'SUCCESS',
          },
        }),
      ).toBe(1);
    } finally {
      await fB.dispose();
    }
  }, 60_000);

  it('proves audit-failure rollback, concurrent expectedVersion conflict, authorized/revoked replays, post-lock revalidation and synthetic boundary on replay (OBS-006-15)', async () => {
    const client = await f.connect();
    f.clock.set('2026-12-01T12:30:00Z');

    // 1. Audit failure rollback during manual intake (POST /admin/hospital-records)
    await client.query(`
      CREATE OR REPLACE FUNCTION reject_spec006_audit_test() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action::text IN ('HOSPITAL_RECORD_CREATED', 'HOSPITAL_RECORD_CORRECTED', 'SIS_COVERAGE_UPDATED')
           AND NEW.outcome::text = 'SUCCESS' THEN
          RAISE EXCEPTION 'synthetic audit write failure';
        END IF;
        RETURN NEW;
      END $$;
      DROP TRIGGER IF EXISTS reject_spec006_audit_trigger ON security_audit_logs;
      CREATE TRIGGER reject_spec006_audit_trigger
        BEFORE INSERT ON security_audit_logs
        FOR EACH ROW EXECUTE FUNCTION reject_spec006_audit_test();
    `);

    const rollbackCreateKey = 'rb-create-' + randomUUID();
    try {
      await adminCall(
        f.app.app,
        f.admission,
        'post',
        '/admin/hospital-records',
        {
          syntheticDni: '90005901',
          hraHistoryCode: 'HRA-SYN-5901',
          fullName: 'Rollback Alta Manual',
          sisCoverageStatus: 'SIS_SIMULATED_ELIGIBLE',
        },
        rollbackCreateKey,
      ).expect(500);

      expect(await f.db.prisma.hospitalRecord.count({ where: { syntheticDni: '90005901' } })).toBe(
        0,
      );
      expect(
        await f.db.prisma.idempotencyRecord.count({ where: { idempotencyKey: rollbackCreateKey } }),
      ).toBe(0);
    } finally {
      await client.query(`
        DROP TRIGGER IF EXISTS reject_spec006_audit_trigger ON security_audit_logs;
        DROP FUNCTION IF EXISTS reject_spec006_audit_test();
      `);
    }

    // Create record cleanly (with same key since rolled back -> proves no ghost receipt!)
    const createKey = 'replay-create-' + randomUUID();
    const createPayload = {
      syntheticDni: '90005902',
      hraHistoryCode: 'HRA-SYN-5902',
      fullName: 'Paciente Replay Y Rollback',
      sisCoverageStatus: 'SIS_SIMULATED_ELIGIBLE' as const,
    };
    const created = await adminCall(
      f.app.app,
      f.admission,
      'post',
      '/admin/hospital-records',
      createPayload,
      createKey,
    ).expect(201);
    const recId = created.body.id as string;

    // 2. Authorized replay of createManual -> 201 + Idempotency-Replayed: true
    const createReplay = await adminCall(
      f.app.app,
      f.admission,
      'post',
      '/admin/hospital-records',
      createPayload,
      createKey,
    ).expect(201);
    expect(createReplay.headers['idempotency-replayed']).toBe('true');
    expect(createReplay.body.id).toBe(recId);

    // 3. Audit failure rollback during controlled correction (name + SIS)
    f.clock.set('2026-12-01T12:35:00Z');
    await client.query(`
      CREATE OR REPLACE FUNCTION reject_spec006_patch_audit_test() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action::text IN ('HOSPITAL_RECORD_CORRECTED', 'SIS_COVERAGE_UPDATED')
           AND NEW.outcome::text = 'SUCCESS' THEN
          RAISE EXCEPTION 'synthetic correction audit failure';
        END IF;
        RETURN NEW;
      END $$;
      DROP TRIGGER IF EXISTS reject_spec006_patch_audit_trigger ON security_audit_logs;
      CREATE TRIGGER reject_spec006_patch_audit_trigger
        BEFORE INSERT ON security_audit_logs
        FOR EACH ROW EXECUTE FUNCTION reject_spec006_patch_audit_test();
    `);

    const rollbackPatchKey = 'rb-patch-' + randomUUID();
    try {
      await adminCall(
        f.app.app,
        f.admission,
        'patch',
        `/admin/hospital-records/${recId}`,
        {
          expectedVersion: 1,
          reasonCode: 'SIS_COVERAGE_VERIFICATION_UPDATE',
          fullName: 'Debe Revertirse',
          sisCoverageStatus: 'SIS_SIMULATED_INELIGIBLE',
        },
        rollbackPatchKey,
      ).expect(500);

      const recAfterRb = await queryOne<{ full_name: string; version: number }>(
        client,
        'SELECT full_name, version FROM hospital_records WHERE id = $1',
        [recId],
      );
      expect(recAfterRb).toEqual({ full_name: 'Paciente Replay Y Rollback', version: 1 });
      expect(
        await f.db.prisma.hospitalRecordCorrection.count({ where: { hospitalRecordId: recId } }),
      ).toBe(0);
      expect(
        await f.db.prisma.demoEligibility.count({ where: { patientId: recId, modality: 'SIS' } }),
      ).toBe(1);
      expect(
        await f.db.prisma.idempotencyRecord.count({ where: { idempotencyKey: rollbackPatchKey } }),
      ).toBe(0);
    } finally {
      await client.query(`
        DROP TRIGGER IF EXISTS reject_spec006_patch_audit_trigger ON security_audit_logs;
        DROP FUNCTION IF EXISTS reject_spec006_patch_audit_test();
      `);
    }

    // 4. Concurrent corrections with identical expectedVersion = 1 -> exact [200, 409 VERSION_CONFLICT]
    const patchKey1 = 'conc-patch-1-' + randomUUID();
    const patchKey2 = 'conc-patch-2-' + randomUUID();
    const [cp1, cp2] = await Promise.all([
      adminCall(
        f.app.app,
        f.admission,
        'patch',
        `/admin/hospital-records/${recId}`,
        { expectedVersion: 1, reasonCode: 'NAME_TYPO_CORRECTION', fullName: 'Ganador Uno' },
        patchKey1,
      ),
      adminCall(
        f.app.app,
        f.admission,
        'patch',
        `/admin/hospital-records/${recId}`,
        { expectedVersion: 1, reasonCode: 'NAME_TYPO_CORRECTION', fullName: 'Ganador Dos' },
        patchKey2,
      ),
    ]);
    expect([cp1.status, cp2.status].sort()).toEqual([200, 409]);
    const patchWinner = cp1.status === 200 ? cp1 : cp2;
    const patchWinnerKey = cp1.status === 200 ? patchKey1 : patchKey2;
    const patchWinnerName = cp1.status === 200 ? 'Ganador Uno' : 'Ganador Dos';
    const patchLoser = cp1.status === 409 ? cp1 : cp2;
    expect(patchLoser.body.code).toBe('VERSION_CONFLICT');
    expect(
      await f.db.prisma.hospitalRecordCorrection.count({ where: { hospitalRecordId: recId } }),
    ).toBe(1);

    // 5. Authorized replay of PATCH -> 200 + Idempotency-Replayed: true; incompatible payload -> 409 IDEMPOTENCY_CONFLICT
    const patchReplay = await adminCall(
      f.app.app,
      f.admission,
      'patch',
      `/admin/hospital-records/${recId}`,
      { expectedVersion: 1, reasonCode: 'NAME_TYPO_CORRECTION', fullName: patchWinnerName },
      patchWinnerKey,
    ).expect(200);
    expect(patchReplay.headers['idempotency-replayed']).toBe('true');
    expect(patchReplay.body.version).toBe(patchWinner.body.version);

    const patchConflict = await adminCall(
      f.app.app,
      f.admission,
      'patch',
      `/admin/hospital-records/${recId}`,
      { expectedVersion: 1, reasonCode: 'NAME_TYPO_CORRECTION', fullName: 'Payload Incompatible' },
      patchWinnerKey,
    ).expect(409);
    expect(patchConflict.body.code).toBe('IDEMPOTENCY_CONFLICT');

    // 6. Post-lock revalidation after waiting on advisory lock + replay denial on lost scope/permission/session
    const tempClerk = await schedulingActor(f.app, 'ADMISION_HRA');
    await f.grantHospitalRecordScope(tempClerk.account.id, ['create_manual', 'correct']);
    const clerkCreateKey = 'clerk-create-' + randomUUID();
    const clerkCreateBody = {
      syntheticDni: '90005903',
      hraHistoryCode: 'HRA-SYN-5903',
      fullName: 'Post Lock Clerk',
    };
    const clerkCreated = await adminCall(
      f.app.app,
      tempClerk,
      'post',
      '/admin/hospital-records',
      clerkCreateBody,
      clerkCreateKey,
    ).expect(201);

    const coordinator = await f.connect();
    const observer = await f.connect();
    const { pid } = await queryOne<{ pid: number }>(coordinator, 'SELECT pg_backend_pid() AS pid');
    const lockKey = deriveAdvisoryLockKey(
      tempClerk.account.id,
      'createSyntheticHospitalRecord',
      clerkCreateKey,
    );
    await coordinator.query('BEGIN');
    await coordinator.query('SELECT pg_advisory_xact_lock($1::bigint)', [lockKey.toString()]);
    let blockedReplay: Promise<request.Response>;
    try {
      blockedReplay = adminCall(
        f.app.app,
        tempClerk,
        'post',
        '/admin/hospital-records',
        clerkCreateBody,
        clerkCreateKey,
      ).then((r) => r);
      await waitForBlockedTransactions(observer, pid, 1);
      // Revoke create_manual scope while replay is blocked waiting on advisory lock!
      await observer.query(
        `UPDATE hospital_record_scopes SET revoked_at = NOW()
         WHERE account_id = $1 AND action = 'create_manual'`,
        [tempClerk.account.id],
      );
    } finally {
      await coordinator.query('ROLLBACK');
    }
    const afterLockRes = await blockedReplay;
    expect(afterLockRes.status).toBe(403);

    // Revoked session while waiting on advisory lock denies PATCH replay post-lock with 401
    const clerkPatchKey = 'clerk-patch-' + randomUUID();
    const clerkPatchBody = {
      expectedVersion: 1,
      reasonCode: 'NAME_TYPO_CORRECTION' as const,
      fullName: 'Post Lock Patch',
    };
    await adminCall(
      f.app.app,
      tempClerk,
      'patch',
      `/admin/hospital-records/${clerkCreated.body.id}`,
      clerkPatchBody,
      clerkPatchKey,
    ).expect(200);

    const patchLockKey = deriveAdvisoryLockKey(
      tempClerk.account.id,
      'correctSyntheticHospitalRecord',
      clerkPatchKey,
    );
    await coordinator.query('BEGIN');
    await coordinator.query('SELECT pg_advisory_xact_lock($1::bigint)', [patchLockKey.toString()]);
    let blockedSessionReplay: Promise<request.Response>;
    try {
      blockedSessionReplay = adminCall(
        f.app.app,
        tempClerk,
        'patch',
        `/admin/hospital-records/${clerkCreated.body.id}`,
        clerkPatchBody,
        clerkPatchKey,
      ).then((r) => r);
      await waitForBlockedTransactions(observer, pid, 1);
      await observer.query(
        `UPDATE sessions SET status = 'REVOKED', revoked_at = NOW() WHERE account_id = $1`,
        [tempClerk.account.id],
      );
    } finally {
      await coordinator.query('ROLLBACK');
    }
    expect((await blockedSessionReplay).status).toBe(401);

    // 7. Synthetic boundary preserved explicitly on createManual replay:
    //    negative fixture where an idempotency record points to a non-synthetic legacy row MUST NOT replay 201!
    const nonSynReplayId = randomUUID();
    await client.query(
      `INSERT INTO hospital_records (id, synthetic_dni, hra_history_code, full_name, is_synthetic, data_source)
       VALUES ($1, '90005999', 'HRA-SYN-5999', 'Legacy Replay Negativo', false, 'LEGACY_PRE_SPEC006')`,
      [nonSynReplayId],
    );
    const { computeIdempotencyRequestHash } =
      await import('../../src/shared/http/idempotency.middleware.js');
    const negKey = 'neg-replay-nonsyn-' + randomUUID();
    const negPayload = {
      syntheticDni: '90005999',
      hraHistoryCode: 'HRA-SYN-5999',
      fullName: 'Legacy Replay Negativo',
      sisCoverageStatus: 'SIS_UNVERIFIED' as const,
    };
    await f.db.prisma.idempotencyRecord.create({
      data: {
        idempotencyKey: negKey,
        actorAccountId: f.admission.account.id,
        operation: 'createSyntheticHospitalRecord',
        requestHash: computeIdempotencyRequestHash({
          operation: 'createSyntheticHospitalRecord',
          body: negPayload,
        }),
        responseStatus: 201,
        responseBody: { ...created.body, id: nonSynReplayId },
        expiresAt: new Date('2026-12-02T12:30:00Z'),
      },
    });
    await adminCall(
      f.app.app,
      f.admission,
      'post',
      '/admin/hospital-records',
      negPayload,
      negKey,
    ).expect(404);
  }, 45_000);
});
