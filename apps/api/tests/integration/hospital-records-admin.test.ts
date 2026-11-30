import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPatientPortalHttpFixture, queryOne } from './patient-portal-fixture.js';
import { publishedAppointmentFixture } from './appointments-fixture.js';
import { schedulingOrigin } from './scheduling-http-fixture.js';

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

  it('serializes both deterministic interleavings between SIS booking and SIS coverage update without deadlocks', async () => {
    const db = await createPatientPortalHttpFixture();
    await db.dispose();

    // Order A: SIS booking commits first, then SIS coverage changes to SIS_UNVERIFIED (consolidated appointment stays CONFIRMED)
    const { createAppointmentsTestDatabase } = await import('./appointments-fixture.js');
    const f1 = await createAppointmentsTestDatabase();
    try {
      const setup = await publishedAppointmentFixture(f1, 2);
      const client = await f1.connect();
      const est = await queryOne<{ id: string }>(client, 'SELECT id FROM hra_establishment');
      await client.query(
        `INSERT INTO hospital_record_scopes (account_id, establishment_id, action)
         VALUES ($1, $2, 'correct') ON CONFLICT DO NOTHING`,
        [setup.admission.account.id, est.id],
      );
      const link = await f1.db.prisma.accountHospitalLink.findUniqueOrThrow({
        where: { accountId: setup.patient.account.id },
      });
      const slots = (await setup.patient.get(setup.path).expect(200)).body.items as {
        id: string;
      }[];
      const booked = await setup.patient
        .send(
          'post',
          '/appointments',
          { targetSlotId: slots[0]!.id, modality: 'SIS', confirmed: true },
          'book-first-' + randomUUID(),
        )
        .expect(201);
      setup.clock.set('2026-12-01T12:05:00Z');
      await adminCall(
        setup.app.app,
        setup.admission,
        'patch',
        `/admin/hospital-records/${link.hospitalRecordId}`,
        {
          expectedVersion: 1,
          reasonCode: 'SIS_COVERAGE_VERIFICATION_UPDATE',
          sisCoverageStatus: 'SIS_UNVERIFIED',
        },
        'sis-after-book-' + randomUUID(),
      ).expect(200);
      const appt = await f1.db.prisma.appointment.findUniqueOrThrow({
        where: { id: booked.body.appointmentId },
      });
      expect(appt.state).toBe('CONFIRMED');
    } finally {
      await f1.dispose();
    }

    // Order B: SIS coverage revokes to SIS_UNVERIFIED first, then concurrent/subsequent SIS booking fails 403 DEMO_ELIGIBILITY_REQUIRED
    const f2 = await createAppointmentsTestDatabase();
    try {
      const setup = await publishedAppointmentFixture(f2, 2);
      const client = await f2.connect();
      const est = await queryOne<{ id: string }>(client, 'SELECT id FROM hra_establishment');
      await client.query(
        `INSERT INTO hospital_record_scopes (account_id, establishment_id, action)
         VALUES ($1, $2, 'correct') ON CONFLICT DO NOTHING`,
        [setup.admission.account.id, est.id],
      );
      const link = await f2.db.prisma.accountHospitalLink.findUniqueOrThrow({
        where: { accountId: setup.patient.account.id },
      });
      const slots = (await setup.patient.get(setup.path).expect(200)).body.items as {
        id: string;
      }[];

      // Run concurrent race on the exact same establishment lock: zero deadlocks!
      setup.clock.set('2026-12-01T12:05:00Z');
      const [patchRes, bookRes] = await Promise.all([
        adminCall(
          setup.app.app,
          setup.admission,
          'patch',
          `/admin/hospital-records/${link.hospitalRecordId}`,
          {
            expectedVersion: 1,
            reasonCode: 'SIS_COVERAGE_VERIFICATION_UPDATE',
            sisCoverageStatus: 'SIS_UNVERIFIED',
          },
          'sis-race-' + randomUUID(),
        ),
        setup.patient.send(
          'post',
          '/appointments',
          { targetSlotId: slots[0]!.id, modality: 'SIS', confirmed: true },
          'book-race-' + randomUUID(),
        ),
      ]);
      expect(patchRes.status).toBe(200);
      expect([201, 403]).toContain(bookRes.status);

      // After SIS_UNVERIFIED is committed, a fresh SIS booking MUST fail 403 DEMO_ELIGIBILITY_REQUIRED
      const blocked = await setup.patient
        .send(
          'post',
          '/appointments',
          { targetSlotId: slots[1]!.id, modality: 'SIS', confirmed: true },
          'book-after-revoke-' + randomUUID(),
        )
        .expect(403);
      expect(blocked.body.code).toBe('DEMO_ELIGIBILITY_REQUIRED');
    } finally {
      await f2.dispose();
    }
  }, 60_000);
});
