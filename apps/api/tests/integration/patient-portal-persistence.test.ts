import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedSyntheticData } from '../../prisma/seeds/synthetic.seed.js';
import { createPatientPortalTestDatabase, queryOne } from './patient-portal-fixture.js';

type Fixture = Awaited<ReturnType<typeof createPatientPortalTestDatabase>>;

describe('SPEC-006 persistence, historical upgrades, non-destructive seed and SQL triggers (T003)', () => {
  let clean: Fixture;
  let upgrade0015: Fixture;

  beforeAll(async () => {
    clean = await createPatientPortalTestDatabase();
    clean.deploy();
    await seedSyntheticData(clean.db.prisma);

    upgrade0015 = await createPatientPortalTestDatabase();
    await upgrade0015.deployCut('spec005');
    await seedSyntheticData(upgrade0015.db.prisma);
  }, 120_000);

  afterAll(async () => {
    await Promise.all([clean?.dispose(), upgrade0015?.dispose()]);
  });

  it('deploys 0016 and 0017 cleanly preserving 0001-0015 checksums and zero global accounts/scopes', async () => {
    const client = await clean.connect();
    expect(await clean.verifyHistoricalChecksums(15)).toHaveLength(15);

    const { rows: applied } = await client.query<{ migration_name: string }>(
      `SELECT migration_name FROM _prisma_migrations
       WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
       ORDER BY migration_name`,
    );
    // Preserve the SPEC-006 cut exactly; later additive migrations belong to their own suites.
    expect(applied.map((row) => row.migration_name).slice(15, 17)).toEqual([
      '0016_patient_portal_audit_actions',
      '0017_patient_portal_records_and_consent',
    ]);

    const { rows: auditActions } = await client.query<{ enumlabel: string }>(
      `SELECT e.enumlabel
       FROM pg_enum e
       JOIN pg_type t ON t.oid = e.enumtypid
       WHERE t.typname = 'AuditAction'`,
    );
    const labels = new Set(auditActions.map((r) => r.enumlabel));
    for (const action of [
      'HOSPITAL_RECORD_CREATED',
      'HOSPITAL_RECORD_LOOKUP',
      'HOSPITAL_RECORD_CORRECTED',
      'SIS_COVERAGE_UPDATED',
      'NOTIFICATION_CONSENT_UPDATED',
    ]) {
      expect(labels.has(action)).toBe(true);
    }

    expect(await clean.db.prisma.digitalAccount.count()).toBe(0);
    const scopesCount = await queryOne<{ count: number }>(
      client,
      'SELECT count(*)::int AS count FROM hospital_record_scopes',
    );
    expect(scopesCount.count).toBe(0);
  });

  it('supports schema-aware seeding on historical cuts 0001-0002, 0001-0004 and 0001-0010 without touching 0017 columns', async () => {
    for (const [cut, expectedCount, options] of [
      ['spec002', 2, { historicalCatalogsOnly: true }],
      ['spec003', 4, {}],
      ['spec004', 10, {}],
    ] as const) {
      const db = await createPatientPortalTestDatabase();
      try {
        await db.deployCut(cut);
        await seedSyntheticData(db.db.prisma, options);
        const client = await db.connect();
        expect(await db.verifyHistoricalChecksums(expectedCount)).toHaveLength(expectedCount);
        const { rows: perms } = await client.query<{ pair: string }>(
          `SELECT resource || ':' || action AS pair FROM permissions`,
        );
        const permSet = new Set(perms.map((p) => p.pair));
        expect(permSet.has('hospital_record:read_own_linked')).toBe(true);
        expect(permSet.has('hospital_record:link_account')).toBe(true);
        expect(permSet.has('notification_consent:read_own')).toBe(false);
        expect(permSet.has('hospital_record:create_manual')).toBe(false);

        db.deploy();
        await seedSyntheticData(db.db.prisma);
        expect(await db.verifyHistoricalChecksums(15)).toHaveLength(15);
      } finally {
        await db.dispose();
      }
    }
  }, 120_000);

  it('backfills exact seeded pairs as DEMO_SEED and preserves inherited fixtures on populated 0001-0015 upgrade', async () => {
    const client = await upgrade0015.connect();
    const legacyId = randomUUID();
    const mixedId = randomUUID();
    const pageFixtureId = randomUUID();
    const k6FixtureId = randomUUID();
    const refLoadFixtureId = randomUUID();
    const nonSyntheticId = randomUUID();

    await client.query(
      `INSERT INTO hospital_records (id, synthetic_dni, hra_history_code, full_name, is_synthetic)
       VALUES
         ($1, '90009001', 'HRA-SYN-9001', 'Registro Previo Sintetico', true),
         ($2, '90009002', 'HRA-SYN-0099', 'Par Mixto Previo', true),
         ($3, '90009003', 'HRA-SYN-PAGE-01', 'Fixture Page', true),
         ($4, '90009004', 'HRA-SYN-K6-01', 'Fixture K6', true),
         ($5, '90009005', 'HRA-SYN-REFLOAD-01', 'Fixture RefLoad', true),
         ($6, '90000999', 'HRA-SYN-999', 'Prueba Negativa No Sintetica', false)`,
      [legacyId, mixedId, pageFixtureId, k6FixtureId, refLoadFixtureId, nonSyntheticId],
    );

    upgrade0015.deploy();
    expect(await upgrade0015.verifyHistoricalChecksums(15)).toHaveLength(15);

    const { rows } = await client.query<{
      synthetic_dni: string;
      hra_history_code: string;
      data_source: string;
      created_by_account_id: string | null;
      version: number;
    }>(
      `SELECT synthetic_dni, hra_history_code, data_source::text, created_by_account_id, version
       FROM hospital_records ORDER BY synthetic_dni`,
    );

    const byCode = new Map(rows.map((row) => [row.hra_history_code, row]));
    for (const code of ['HRA-SYN-0001', 'HRA-SYN-0002', 'HRA-SYN-0003']) {
      expect(byCode.get(code)?.data_source).toBe('DEMO_SEED');
      expect(byCode.get(code)?.created_by_account_id).toBeNull();
      expect(byCode.get(code)?.version).toBe(1);
    }
    for (const code of [
      'HRA-SYN-9001',
      'HRA-SYN-0099',
      'HRA-SYN-PAGE-01',
      'HRA-SYN-K6-01',
      'HRA-SYN-REFLOAD-01',
      'HRA-SYN-999',
    ]) {
      expect(byCode.get(code)?.data_source).toBe('LEGACY_PRE_SPEC006');
      expect(byCode.get(code)?.created_by_account_id).toBeNull();
    }

    // Strict CHECK on MANUAL_HRA rejects missing creator or non-synthetic pattern
    await expect(
      client.query(
        `INSERT INTO hospital_records
         (id, synthetic_dni, hra_history_code, full_name, is_synthetic, data_source)
         VALUES ($1, '90008888', 'HRA-SYN-8888', 'Sin Creador', true, 'MANUAL_HRA')`,
        [randomUUID()],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  }, 30_000);

  it('preserves administrative corrections, SIS coverage and revoked scopes across repeated seeds and fixture grants', async () => {
    const client = await clean.connect();
    const record = await queryOne<{ id: string }>(
      client,
      `SELECT id FROM hospital_records WHERE hra_history_code = 'HRA-SYN-0001'`,
    );
    await client.query(
      `UPDATE hospital_records
       SET full_name = 'Nombre Corregido Persistente',
           last_correction_source = 'MANUAL_HRA',
           last_corrected_at = NOW(),
           updated_at = NOW(),
           version = version + 1
       WHERE id = $1`,
      [record.id],
    );
    await client.query(
      `INSERT INTO appointment_demo_eligibility (id, patient_id, modality, decision, valid_from, fixture_ref)
       VALUES ($1, $2, 'SIS', 'ELIGIBLE', '2026-11-30T00:00:00Z', 'manual_hra_correction')`,
      [randomUUID(), record.id],
    );

    const actorId = randomUUID();
    await client.query(
      `INSERT INTO digital_accounts (id, email, password_hash, status, contact_verified_at, updated_at)
       VALUES ($1, 'admision-scope-test@synthetic.hra.local', 'fixture-hash', 'ACTIVE', NOW(), NOW())`,
      [actorId],
    );
    await clean.grantHospitalRecordScope(actorId, ['lookup', 'correct']);
    await client.query(
      `UPDATE hospital_record_scopes SET revoked_at = NOW() WHERE account_id = $1 AND action = 'correct'`,
      [actorId],
    );

    await seedSyntheticData(clean.db.prisma);
    await seedSyntheticData(clean.db.prisma);
    await clean.grantHospitalRecordScope(actorId, ['lookup', 'correct']);

    const afterRecord = await queryOne<{
      full_name: string;
      data_source: string;
      last_correction_source: string | null;
      version: number;
    }>(
      client,
      `SELECT full_name, data_source::text, last_correction_source::text, version
       FROM hospital_records WHERE id = $1`,
      [record.id],
    );
    expect(afterRecord).toEqual({
      full_name: 'Nombre Corregido Persistente',
      data_source: 'DEMO_SEED',
      last_correction_source: 'MANUAL_HRA',
      version: 2,
    });

    const afterScope = await queryOne<{ revoked_at: Date | null }>(
      client,
      `SELECT revoked_at FROM hospital_record_scopes WHERE account_id = $1 AND action = 'correct'`,
      [actorId],
    );
    expect(afterScope.revoked_at).not.toBeNull();
  });

  it('enforces physical immutability and append-only triggers across SPEC-006 tables', async () => {
    const client = await clean.connect();
    const record = await queryOne<{ id: string }>(
      client,
      `SELECT id FROM hospital_records WHERE hra_history_code = 'HRA-SYN-0002'`,
    );

    await expect(
      client.query(`UPDATE hospital_records SET synthetic_dni = '99999999' WHERE id = $1`, [
        record.id,
      ]),
    ).rejects.toMatchObject({ code: '23514' });

    await expect(
      client.query(`UPDATE hospital_records SET hra_history_code = 'HRA-SYN-9999' WHERE id = $1`, [
        record.id,
      ]),
    ).rejects.toMatchObject({ code: '23514' });

    await expect(
      client.query(`UPDATE hospital_records SET data_source = 'MANUAL_HRA' WHERE id = $1`, [
        record.id,
      ]),
    ).rejects.toMatchObject({ code: '23514' });

    await expect(
      client.query(`DELETE FROM hospital_records WHERE id = $1`, [record.id]),
    ).rejects.toMatchObject({ code: '23514' });

    const actorId = randomUUID();
    await client.query(
      `INSERT INTO digital_accounts (id, email, password_hash, status, contact_verified_at, updated_at)
       VALUES ($1, 'trigger-check@synthetic.hra.local', 'fixture-hash', 'ACTIVE', NOW(), NOW())`,
      [actorId],
    );
    const corrId = randomUUID();
    await client.query(
      `INSERT INTO hospital_record_corrections
       (id, hospital_record_id, sequence, actor_account_id, reason_code, changed_fields, data_source, correlation_id)
       VALUES ($1, $2, 1, $3, 'NAME_TYPO_CORRECTION', ARRAY['fullName']::text[], 'MANUAL_HRA', $4)`,
      [corrId, record.id, actorId, randomUUID()],
    );
    await expect(
      client.query(`UPDATE hospital_record_corrections SET sequence = 2 WHERE id = $1`, [corrId]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      client.query(`DELETE FROM hospital_record_corrections WHERE id = $1`, [corrId]),
    ).rejects.toMatchObject({ code: '23514' });

    await client.query(
      `INSERT INTO patient_notification_consents (account_id, granted, consent_version, version, granted_at)
       VALUES ($1, true, 'optin-v1', 1, NOW())`,
      [actorId],
    );
    await expect(
      client.query(`DELETE FROM patient_notification_consents WHERE account_id = $1`, [actorId]),
    ).rejects.toMatchObject({ code: '23514' });

    const evtId = randomUUID();
    await client.query(
      `INSERT INTO patient_notification_consent_events
       (id, account_id, sequence, granted, consent_version, channel, correlation_id)
       VALUES ($1, $2, 1, true, 'optin-v1', 'VERIFIED_ACCOUNT_EMAIL', $3)`,
      [evtId, actorId, randomUUID()],
    );
    await expect(
      client.query(`UPDATE patient_notification_consent_events SET granted = false WHERE id = $1`, [
        evtId,
      ]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      client.query(`DELETE FROM patient_notification_consent_events WHERE id = $1`, [evtId]),
    ).rejects.toMatchObject({ code: '23514' });
  });
});
