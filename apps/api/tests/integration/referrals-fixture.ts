import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import {
  seedSyntheticData,
  seedSyntheticReferralOrigins,
} from '../../prisma/seeds/synthetic.seed.js';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { createLogger } from '../../src/shared/observability/logger.js';
import { createAppointmentsTestDatabase, queryOne } from './appointments-fixture.js';
import { schedulingActor, schedulingOrigin } from './scheduling-http-fixture.js';

export const historicalReferralMigrations = [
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
] as const;

export async function createReferralsTestDatabase() {
  const fixture = await createAppointmentsTestDatabase();
  try {
    const client = await fixture.connect();
    const { name } = await queryOne<{ name: string }>(client, 'SELECT current_database() AS name');
    if (
      !/^hra_test_appointments_[a-f0-9]{32}$/.test(name) ||
      new URL(fixture.url).pathname !== '/' + name
    ) {
      throw new Error('Expected an isolated SPEC-005 test database created by the fixture.');
    }

    return {
      ...fixture,
      name,
      async deployHistoricalPrefix() {
        await fixture.deployLegacy(historicalReferralMigrations);
      },
      async grantReferralScope(accountId: string, actions: readonly string[]) {
        const account = await fixture.db.prisma.digitalAccount.findUniqueOrThrow({
          where: { id: accountId },
          select: { email: true },
        });
        if (!account.email.endsWith('@synthetic.hra.local')) {
          throw new Error('Referral fixtures require a synthetic account.');
        }
        const establishment = await fixture.db.prisma.hraEstablishment.findUniqueOrThrow({
          where: { singletonKey: 1 },
          select: { id: true },
        });
        await fixture.db.prisma.referralScope.createMany({
          data: actions.map((action) => ({ accountId, establishmentId: establishment.id, action })),
          skipDuplicates: true,
        });
      },
      async verifyHistoricalChecksums() {
        const applied = await client.query<{
          migration_name: string;
          checksum: string;
        }>(
          `SELECT migration_name, checksum FROM _prisma_migrations
           WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
           ORDER BY migration_name LIMIT $1`,
          [historicalReferralMigrations.length],
        );
        for (const [index, migration] of historicalReferralMigrations.entries()) {
          const source = readFileSync(
            new URL('../../prisma/migrations/' + migration + '/migration.sql', import.meta.url),
            'utf8',
          );
          // Prisma accepts migration checksums from either checkout line-ending convention.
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

export async function createReferralHttpFixture(logger = createLogger({ level: 'silent' })) {
  const database = await createReferralsTestDatabase();
  try {
    database.deploy();
    const prisma = database.db.prisma;
    const now = new Date();
    await seedSyntheticData(prisma);
    await seedSyntheticReferralOrigins(prisma);
    const app = createApp({
      db: database.db,
      clock: () => new Date(now),
      logger,
      env: parseEnv({
        ...process.env,
        DATABASE_URL: database.url,
        NODE_ENV: 'test',
        COOKIE_SECURE: 'false',
        WEB_BASE_URL: schedulingOrigin,
      }),
    });
    const origins = await prisma.referralOrigin.findMany({ orderBy: { code: 'asc' } });
    const patients = await prisma.hospitalRecord.findMany({ orderBy: { id: 'asc' } });
    const specialty = await prisma.specialty.findFirstOrThrow();
    return {
      ...database,
      app,
      origins,
      async holder(linkedByAccountId: string, index?: number) {
        const user = await schedulingActor(app, 'PACIENTE');
        const record = index === undefined ? undefined : patients[index];
        if (record) {
          await prisma.accountHospitalLink.create({
            data: {
              accountId: user.account.id,
              hospitalRecordId: record.id,
              linkedByAccountId,
              reason: 'Vínculo sintético para referencia',
            },
          });
        }
        return user;
      },
      async employee(actions: readonly string[]) {
        const employee = await schedulingActor(app, 'ADMISION_HRA');
        await database.grantReferralScope(employee.account.id, actions);
        return employee;
      },
      intake(folio: string, originId = origins[0]!.id, patientIndex = 0) {
        return {
          originId,
          folio,
          patientId: patients[patientIndex]!.id,
          requestedSpecialtyId: specialty.id,
          issueDate: now.toISOString().slice(0, 10),
          sourceRef: 'SYN-SOURCE-001',
          sourceReceivedAt: now.toISOString(),
        };
      },
    };
  } catch (error) {
    await database.dispose();
    throw error;
  }
}
