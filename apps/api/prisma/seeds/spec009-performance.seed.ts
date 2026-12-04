import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import { hashPassword } from '../../src/shared/security/password.js';

export interface LegalOfferMatrixInput {
  targetUsers: number;
  activeDurationSeconds: number;
  plannedOfferSlots: number;
  slotMinutes: number;
  amSlotsPerShift: number;
  pmSlotsPerShift: number;
  horizonDays: number;
  mondayToSaturdayOnly: boolean;
  patientSpecialtyDayUnique: boolean;
}

/** Sizing formula from quickstart §3:
 * minimum = ceil(V * D * (2/30) * 1.25); for V >= 3000 floor is 1,000,000 legal slots. */
export function computeMinimumLegalOfferSlots(
  targetUsers: number,
  activeDurationSeconds: number,
): number {
  if (!Number.isFinite(targetUsers) || targetUsers < 1) {
    throw new Error('SPEC009_SEED_INVALID_USER_COUNT');
  }
  if (!Number.isFinite(activeDurationSeconds) || activeDurationSeconds < 1) {
    throw new Error('SPEC009_SEED_INVALID_DURATION');
  }
  const formula = Math.ceil(targetUsers * activeDurationSeconds * (2 / 30) * 1.25);
  return targetUsers >= 3000 ? Math.max(1_000_000, formula) : formula;
}

export function validateLegalOfferMatrix(input: LegalOfferMatrixInput) {
  const reasons: string[] = [];
  if (input.slotMinutes !== 20) reasons.push('SLOT_MINUTES_MUST_BE_20');
  if (input.amSlotsPerShift !== 12) reasons.push('AM_SHIFT_MUST_BE_12');
  if (input.pmSlotsPerShift !== 9) reasons.push('PM_SHIFT_MUST_BE_9');
  if (input.horizonDays !== 30) reasons.push('HORIZON_MUST_BE_30_DAYS');
  if (!input.mondayToSaturdayOnly) reasons.push('MONDAY_TO_SATURDAY_REQUIRED');
  if (!input.patientSpecialtyDayUnique) reasons.push('PATIENT_SPECIALTY_DAY_UNIQUE_REQUIRED');
  const requiredSlots = computeMinimumLegalOfferSlots(
    input.targetUsers,
    input.activeDurationSeconds,
  );
  if (input.plannedOfferSlots < requiredSlots) reasons.push('INSUFFICIENT_LEGAL_OFFER');
  return { valid: reasons.length === 0, requiredSlots, reasons };
}

function assertExclusiveTestDatabase(connectionString: string, runId: string) {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('SPEC009_SEED_TEST_ENV_REQUIRED');
  }
  const url = new URL(connectionString);
  const expectedDb = `/hra_test_spec009_${runId.replaceAll('-', '').toLowerCase()}`;
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    url.pathname !== expectedDb ||
    Number(url.port) < 49152 ||
    Number(url.port) > 65535
  ) {
    throw new Error('SPEC009_SEED_EXCLUSIVE_DB_REQUIRED');
  }
}

export interface BoundedPerformanceSeedOptions {
  patientCount: number;
  chunkSize?: number;
  password?: string;
}

export interface SeededPerformancePatient {
  actorOpaque: string;
  accountId: string;
  hospitalRecordId: string;
  email: string;
  password: string;
  passwordHashPrefix: string;
}

/** Chunked, parameterizable SPEC-009 performance seed (T082).
 * Uses real Argon2id password hashing (never fictitious hashes), keeps all database
 * triggers and constraints active, verifies 67+4 bootstrap, and supports bounded
 * TEST validation without claiming 2000/3000 capacity. */
export async function seedSpec009BoundedPerformanceFixture(
  connectionString: string,
  runId: string,
  options: BoundedPerformanceSeedOptions,
) {
  assertExclusiveTestDatabase(connectionString, runId);
  const patientCount = options.patientCount;
  const chunkSize = Math.max(1, Math.min(500, options.chunkSize ?? 50));
  if (!Number.isInteger(patientCount) || patientCount < 1 || patientCount > 3000) {
    throw new Error('SPEC009_SEED_PATIENT_COUNT_OUT_OF_RANGE');
  }

  const pool = new Pool({ connectionString, max: 2, connectionTimeoutMillis: 2000 });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  try {
    const [bootstrap] = await prisma.$queryRaw<
      Array<{ generations: number; guard_slots: number }>
    >`
      SELECT
        (SELECT count(*)::int FROM cache_generations) AS generations,
        (SELECT count(*)::int FROM report_admission_guard) AS guard_slots
    `;
    if (!bootstrap || bootstrap.generations !== 67 || bootstrap.guard_slots !== 4) {
      throw new Error(
        `SPEC009_BOOTSTRAP_67_4_REQUIRED:${bootstrap?.generations ?? 0}/${bootstrap?.guard_slots ?? 0}`,
      );
    }

    const linker = await prisma.digitalAccount.findFirst({
      where: { accountRoles: { some: { role: { code: 'ADMISION_HRA' } } } },
      select: { id: true },
    });
    if (!linker) {
      throw new Error('SPEC009_SEED_LINKER_ACCOUNT_REQUIRED');
    }

    const password = options.password ?? 'Synthetic-Spec009-Perf-2026!';
    const patients: SeededPerformancePatient[] = [];

    for (let start = 0; start < patientCount; start += chunkSize) {
      const end = Math.min(patientCount, start + chunkSize);
      for (let idx = start; idx < end; idx++) {
        const tag = `perf-${runId.slice(0, 8)}-${String(idx + 1).padStart(4, '0')}`;
        const email = `${tag}@synthetic.hra.local`;
        const passwordHash = await hashPassword(password);
        const account = await prisma.digitalAccount.create({
          data: {
            email,
            passwordHash,
            status: 'ACTIVE',
            contactVerifiedAt: new Date(),
            mfaStatus: 'NOT_REQUIRED',
            accountRoles: { create: { role: { connect: { code: 'PACIENTE' } } } },
          },
        });
        const dniNumeric = String(70000000 + idx).padStart(8, '0');
        const record = await prisma.hospitalRecord.create({
          data: {
            syntheticDni: dniNumeric,
            hraHistoryCode: `HRA-PERF-${runId.slice(0, 6)}-${idx + 1}`,
            fullName: `Paciente Rendimiento ${idx + 1}`,
            isSynthetic: true,
            dataSource: 'DEMO_SEED',
          },
        });
        await prisma.accountHospitalLink.create({
          data: {
            accountId: account.id,
            hospitalRecordId: record.id,
            linkedByAccountId: linker.id,
            reason: 'Seed rendimiento SPEC-009 sintetico',
          },
        });
        await prisma.$executeRaw`
          INSERT INTO appointment_demo_eligibility(id, patient_id, modality, decision, valid_from, fixture_ref)
          VALUES (gen_random_uuid(), ${record.id}::uuid, 'SIS', 'ELIGIBLE', clock_timestamp() - interval '1 day', 'SPEC009_PERF_SEED')
        `;
        patients.push({
          actorOpaque: tag,
          accountId: account.id,
          hospitalRecordId: record.id,
          email,
          password,
          passwordHashPrefix: passwordHash.slice(0, 10),
        });
      }
    }

    return {
      runId,
      patientCount: patients.length,
      chunkSize,
      bootstrapGenerations: bootstrap.generations,
      bootstrapGuardSlots: bootstrap.guard_slots,
      patients,
    };
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}
