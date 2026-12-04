import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { createLogger } from '../../src/shared/observability/logger.js';
import { seedSyntheticData } from '../../prisma/seeds/synthetic.seed.js';
import {
  createAppointmentsTestDatabase,
  queryOne,
  schedulingClock,
  waitForBlock,
  waitForBlockedTransactions,
} from './appointments-fixture.js';
import { schedulingActor, schedulingOrigin } from './scheduling-http-fixture.js';

export { queryOne, schedulingClock, waitForBlock, waitForBlockedTransactions };

export const HISTORICAL_SPEC001_005_MIGRATIONS = [
  '0001_init_auth_roles',
  '0002_hra_catalogs',
  '0003_medical_schedules',
  '0004_scheduling_audit_actions',
  '0005_appointment_booking',
  '0006_appointment_audit_actions',
  '0007_appointment_demo_eligibility',
  '0008_appointment_assistance_impacts',
  '0009_appointment_impact_checkpoint',
  '0010_appointment_outcome_scope',
  '0011_referral_foundations',
  '0012_referral_audit_actions',
  '0013_appointment_referred_modality',
  '0014_referral_booking_integrity',
  '0015_referral_return',
] as const;

export const HISTORICAL_CUTS = {
  spec002: HISTORICAL_SPEC001_005_MIGRATIONS.slice(0, 2),
  spec003: HISTORICAL_SPEC001_005_MIGRATIONS.slice(0, 4),
  spec004: HISTORICAL_SPEC001_005_MIGRATIONS.slice(0, 10),
  spec005: HISTORICAL_SPEC001_005_MIGRATIONS,
} as const;

export type HospitalRecordScopeAction = 'create_manual' | 'lookup' | 'correct';

export async function createPatientPortalTestDatabase() {
  const fixture = await createAppointmentsTestDatabase();
  try {
    const client = await fixture.connect();
    const { name } = await queryOne<{ name: string }>(client, 'SELECT current_database() AS name');
    if (
      !/^hra_test_appointments_[a-f0-9]{32}$/.test(name) ||
      new URL(fixture.url).pathname !== '/' + name
    ) {
      throw new Error('Expected an isolated SPEC-006 TEST database created by the fixture.');
    }

    return {
      ...fixture,
      name,
      async deployCut(cut: keyof typeof HISTORICAL_CUTS) {
        await fixture.deployLegacy(HISTORICAL_CUTS[cut]);
      },
      async grantHospitalRecordScope(
        accountId: string,
        actions: readonly HospitalRecordScopeAction[],
      ) {
        const account = await fixture.db.prisma.digitalAccount.findUniqueOrThrow({
          where: { id: accountId },
          select: { email: true },
        });
        if (!account.email.endsWith('@synthetic.hra.local')) {
          throw new Error('HospitalRecordScope fixtures require a synthetic HRA account.');
        }
        const establishment = await fixture.db.prisma.hraEstablishment.findUniqueOrThrow({
          where: { singletonKey: 1 },
          select: { id: true },
        });
        // Non-destructive insert: never reactivates an existing row where revoked_at IS NOT NULL.
        for (const action of actions) {
          await fixture.db.prisma.$executeRaw`
            INSERT INTO hospital_record_scopes (account_id, establishment_id, action)
            VALUES (${accountId}::uuid, ${establishment.id}::uuid, ${action})
            ON CONFLICT (account_id, establishment_id, action) DO NOTHING
          `;
        }
      },
      async verifyHistoricalChecksums(count: number = HISTORICAL_SPEC001_005_MIGRATIONS.length) {
        const expected = HISTORICAL_SPEC001_005_MIGRATIONS.slice(0, count);
        const applied = await client.query<{ migration_name: string; checksum: string }>(
          `SELECT migration_name, checksum FROM _prisma_migrations
           WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
           ORDER BY migration_name LIMIT $1`,
          [expected.length],
        );
        for (const [index, migration] of expected.entries()) {
          const source = readFileSync(
            new URL('../../prisma/migrations/' + migration + '/migration.sql', import.meta.url),
            'utf8',
          );
          const normalized = source.replaceAll('\r\n', '\n');
          const hashes = [normalized, normalized.replaceAll('\n', '\r\n')].map((content) =>
            createHash('sha256').update(content).digest('hex'),
          );
          const row = applied.rows[index];
          if (row?.migration_name !== migration || !hashes.includes(row.checksum)) {
            throw new Error('Missing or altered historical migration: ' + migration);
          }
        }
        return applied.rows;
      },
    };
  } catch (error) {
    await fixture.dispose();
    throw error;
  }
}

export async function readMailpitMessageCount(
  mailpitBaseUrl = `http://127.0.0.1:${process.env.MAILPIT_UI_PORT ?? '8025'}`,
) {
  const response = await fetch(mailpitBaseUrl + '/api/v1/messages?limit=1');
  if (!response.ok) {
    throw new Error(`Mailpit unreachable at ${mailpitBaseUrl}: HTTP ${response.status}`);
  }
  const payload = (await response.json()) as { total?: number };
  return payload.total ?? 0;
}

export async function createPatientPortalHttpFixture(options?: {
  logger?: ReturnType<typeof createLogger>;
  initialTime?: string;
  abuseRegisterThreshold?: number;
}) {
  const database = await createPatientPortalTestDatabase();
  try {
    database.deploy();
    const clock = schedulingClock(options?.initialTime ?? '2026-12-01T12:00:00Z');
    await seedSyntheticData(database.db.prisma);
    const app = createApp({
      db: database.db,
      clock: clock.now,
      logger: options?.logger ?? createLogger({ level: 'silent' }),
      env: parseEnv({
        ...process.env,
        DATABASE_URL: database.url,
        NODE_ENV: 'test',
        COOKIE_SECURE: 'false',
        WEB_BASE_URL: schedulingOrigin,
        ...(options?.abuseRegisterThreshold
          ? { ABUSE_REGISTER_THRESHOLD: String(options.abuseRegisterThreshold) }
          : {}),
      }),
    });

    const pacienteA = await schedulingActor(app, 'PACIENTE');
    const pacienteB = await schedulingActor(app, 'PACIENTE');
    const unlinkedPatient = await schedulingActor(app, 'PACIENTE');
    const admission = await schedulingActor(app, 'ADMISION_HRA');
    const admissionUnscoped = await schedulingActor(app, 'ADMISION_HRA');
    const securityAdmin = await schedulingActor(app, 'ADMIN_SEGURIDAD');

    const seededRecords = await database.db.prisma.hospitalRecord.findMany({
      orderBy: { hraHistoryCode: 'asc' },
      select: { id: true, syntheticDni: true, hraHistoryCode: true, fullName: true },
    });
    const recordA = seededRecords[0];
    const recordB = seededRecords[1];
    if (!recordA || !recordB) {
      throw new Error('Expected at least two seeded synthetic hospital records.');
    }

    await database.db.prisma.accountHospitalLink.createMany({
      data: [
        {
          accountId: pacienteA.account.id,
          hospitalRecordId: recordA.id,
          linkedByAccountId: admission.account.id,
          reason: 'Vínculo sintético fixture pacienteA',
        },
        {
          accountId: pacienteB.account.id,
          hospitalRecordId: recordB.id,
          linkedByAccountId: admission.account.id,
          reason: 'Vínculo sintético fixture pacienteB',
        },
      ],
    });

    const client = await database.connect();
    await client.query(
      `INSERT INTO appointment_demo_eligibility (id, patient_id, modality, decision, valid_from, fixture_ref)
       VALUES ($1, $2, 'SIS', 'ELIGIBLE', '2026-11-30T00:00:00Z', 'PORTAL_FIXTURE_SIS')`,
      [randomUUID(), recordA.id],
    );
    await client.query(
      `INSERT INTO appointment_demo_eligibility (id, patient_id, modality, decision, valid_from, fixture_ref)
       VALUES ($1, $2, 'PARTICULAR', 'ELIGIBLE', '2026-11-30T00:00:00Z', 'PORTAL_FIXTURE_PART')`,
      [randomUUID(), recordB.id],
    );

    const hasScopesTable = await queryOne<{ exists: boolean }>(
      client,
      "SELECT to_regclass('public.hospital_record_scopes') IS NOT NULL AS exists",
    );
    if (hasScopesTable.exists) {
      await database.grantHospitalRecordScope(admission.account.id, [
        'create_manual',
        'lookup',
        'correct',
      ]);
    }

    return {
      ...database,
      clock,
      app,
      pacienteA,
      pacienteB,
      unlinkedPatient,
      admission,
      admissionUnscoped,
      securityAdmin,
      recordA,
      recordB,
    };
  } catch (error) {
    await database.dispose();
    throw error;
  }
}
