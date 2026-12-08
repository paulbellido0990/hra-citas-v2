import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import { createPhysician } from '../../src/modules/medical-schedules/physicians.service.js';
import {
  prepareSchedule,
  setPhysicianAvailability,
} from '../../src/modules/medical-schedules/schedule-preparation.service.js';
import { publishSchedule } from '../../src/modules/medical-schedules/schedule-publication.service.js';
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
  privilegedActors?: boolean;
  legalOfferSlotsTarget?: number;
}

export interface SeededPerformancePatient {
  actorOpaque: string;
  accountId: string;
  hospitalRecordId: string;
  email: string;
  password: string;
  passwordHashPrefix: string;
}

export interface SeededPrivilegedActor {
  actorOpaque: string;
  role: 'ADMIN_SEGURIDAD' | 'ADMISION_HRA';
  accountId: string;
  email: string;
  password: string;
  passwordHashPrefix: string;
  mfaStatus: 'REQUIRED_UNCONFIGURED';
}

export interface SeededLegalOfferSummary {
  totalSlots: number;
  amSlots: number;
  pmSlots: number;
  slotMinutes: number;
  sundaySlots: number;
  daysUsed: string[];
  physicianIds: string[];
  slotIds: string[];
}

export interface SharedArrayActorPartition {
  actorOpaque: string;
  slotIds: string[];
}

/** Chunked, parameterizable SPEC-009 performance seed (T082).
 * Uses real Argon2id password hashing (never fictitious hashes), keeps all database
 * triggers and constraints active, verifies 67+4 bootstrap, seeds 2 privileged actors
 * ready for real MFA enrollment/verification, generates legal synthetic offer
 * (Mon-Sat, AM=12 / PM=9, 20-min slots, 30-day Lima horizon), and produces disjoint
 * SharedArray partitions without claiming 2000/3000 capacity. */
export async function seedSpec009BoundedPerformanceFixture(
  connectionString: string,
  runId: string,
  options: BoundedPerformanceSeedOptions,
) {
  assertExclusiveTestDatabase(connectionString, runId);
  const patientCount = options.patientCount;
  const chunkSize = Math.max(1, Math.min(500, options.chunkSize ?? 50));
  const includePrivileged = options.privilegedActors ?? true;
  const legalOfferSlotsTarget = Math.max(0, Math.floor(options.legalOfferSlotsTarget ?? 0));
  if (!Number.isInteger(patientCount) || patientCount < 1 || patientCount > 3000) {
    throw new Error('SPEC009_SEED_PATIENT_COUNT_OUT_OF_RANGE');
  }

  const pool = new Pool({ connectionString, max: 2, connectionTimeoutMillis: 2000 });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  try {
    const [bootstrap] = await prisma.$queryRaw<Array<{ generations: number; guard_slots: number }>>`
      SELECT
        (SELECT count(*)::int FROM cache_generations) AS generations,
        (SELECT count(*)::int FROM report_admission_guard) AS guard_slots
    `;
    if (!bootstrap || bootstrap.generations !== 67 || bootstrap.guard_slots !== 4) {
      throw new Error(
        `SPEC009_BOOTSTRAP_67_4_REQUIRED:${bootstrap?.generations ?? 0}/${bootstrap?.guard_slots ?? 0}`,
      );
    }

    const hra = await prisma.hraEstablishment.findUnique({
      where: { singletonKey: 1 },
      select: { id: true },
    });
    if (!hra) {
      throw new Error('SPEC009_SEED_ESTABLISHMENT_REQUIRED');
    }

    const password = options.password ?? 'Synthetic-Spec009-Perf-2026!';
    const privileged: SeededPrivilegedActor[] = [];

    if (includePrivileged) {
      for (const spec of [
        { role: 'ADMIN_SEGURIDAD' as const, slug: 'admin-seg' },
        { role: 'ADMISION_HRA' as const, slug: 'admision' },
      ]) {
        const tag = `perf-${runId.slice(0, 8)}-${spec.slug}`;
        const email = `${tag}@synthetic.hra.local`;
        const passwordHash = await hashPassword(password);
        const account = await prisma.digitalAccount.create({
          data: {
            email,
            passwordHash,
            status: 'ACTIVE',
            contactVerifiedAt: new Date(),
            mfaStatus: 'REQUIRED_UNCONFIGURED',
            accountRoles: { create: { role: { connect: { code: spec.role } } } },
          },
        });
        if (spec.role === 'ADMISION_HRA') {
          await prisma.reportScope.createMany({
            data: (
              [
                'diagnostics_read',
                'appointments_read',
                'appointments_export',
                'referrals_read',
                'referrals_export',
              ] as const
            ).map((action) => ({
              accountId: account.id,
              establishmentId: hra.id,
              action,
              generation: randomUUID(),
              updatedAt: new Date(),
            })),
          });
          await prisma.referralScope.createMany({
            data: ['read_work', 'receive', 'schedule', 'record_return', 'close'].map((action) => ({
              accountId: account.id,
              establishmentId: hra.id,
              action,
            })),
          });
        }
        privileged.push({
          actorOpaque: tag,
          role: spec.role,
          accountId: account.id,
          email,
          password,
          passwordHashPrefix: passwordHash.slice(0, 10),
          mfaStatus: 'REQUIRED_UNCONFIGURED',
        });
      }
    }

    const linker =
      privileged.find((p) => p.role === 'ADMISION_HRA') ??
      (await prisma.digitalAccount.findFirst({
        where: { accountRoles: { some: { role: { code: 'ADMISION_HRA' } } } },
        select: { id: true },
      }));
    const linkerAccountId =
      linker && 'accountId' in linker ? linker.accountId : linker ? linker.id : undefined;
    if (!linkerAccountId) {
      throw new Error('SPEC009_SEED_LINKER_ACCOUNT_REQUIRED');
    }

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
            linkedByAccountId: linkerAccountId,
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

    const legalOffer: SeededLegalOfferSummary = {
      totalSlots: 0,
      amSlots: 0,
      pmSlots: 0,
      slotMinutes: 20,
      sundaySlots: 0,
      daysUsed: [],
      physicianIds: [],
      slotIds: [],
    };
    const slotMetadata: Array<{ slotId: string; date: string; specialtyId: string }> = [];

    if (legalOfferSlotsTarget > 0) {
      const [{ now }] = await prisma.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS now`;
      // Select future Monday-Saturday dates strictly within the 30-day America/Lima horizon
      const legalDays = await prisma.$queryRaw<Array<{ day: string; isodow: number }>>`
        WITH base AS (SELECT (clock_timestamp() AT TIME ZONE 'America/Lima')::date AS today),
        horizon AS (
          SELECT (b.today + g)::date AS d, extract(isodow FROM (b.today + g)::date)::int AS isodow
          FROM base b, generate_series(1, 29) AS g
        )
        SELECT d::text AS day, isodow FROM horizon WHERE isodow BETWEEN 1 AND 6 ORDER BY d
      `;
      const activeSpecialties = await prisma.specialty.findMany({
        where: { establishmentId: hra.id, isActive: true, deactivatedAt: null },
        orderBy: { codeNormalized: 'asc' },
      });
      if (!activeSpecialties.length) {
        throw new Error('SPEC009_SEED_ACTIVE_SPECIALTY_REQUIRED');
      }

      const maxSlotsPerPhysician = legalDays.length * 21;
      const physiciansNeeded = Math.max(1, Math.ceil(legalOfferSlotsTarget / maxSlotsPerPhysician));
      let remaining = legalOfferSlotsTarget;

      // Ensure enough active rooms (one room per parallel physician to guarantee zero room overlap)
      const existingRooms = await prisma.consultationRoom.findMany({
        where: { establishmentId: hra.id, isActive: true, deactivatedAt: null },
        orderBy: { codeNormalized: 'asc' },
      });
      const rooms: Array<{ id: string; specialtyId: string }> = existingRooms.map((r) => ({
        id: r.id,
        specialtyId: r.specialtyId,
      }));
      while (rooms.length < physiciansNeeded) {
        const idx = rooms.length + 1;
        const spec = activeSpecialties[rooms.length % activeSpecialties.length]!;
        const code = `CPERF-${runId.slice(0, 4).toUpperCase()}-${idx}`;
        const createdRoom = await prisma.consultationRoom.create({
          data: {
            establishmentId: hra.id,
            code,
            codeNormalized: code.toLowerCase(),
            name: `Consultorio Sintetico Perf ${idx}`,
            nameNormalized: `consultorio sintetico perf ${idx}`,
            specialtyId: spec.id,
            internalLocation: `Piso 2 Ala Perf ${idx}`,
          },
        });
        rooms.push({ id: createdRoom.id, specialtyId: createdRoom.specialtyId });
      }

      const daysUsedSet = new Set<string>();
      for (let pIdx = 0; pIdx < physiciansNeeded && remaining > 0; pIdx++) {
        const room = rooms[pIdx]!;
        const daysForPhysician: Array<{ day: string; amCap: number; pmCap: number }> = [];
        for (const d of legalDays) {
          if (remaining <= 0) break;
          const amCap = Math.min(12, remaining);
          remaining -= amCap;
          const pmCap = remaining > 0 ? Math.min(9, remaining) : 0;
          remaining -= pmCap;
          daysForPhysician.push({ day: d.day, amCap, pmCap });
          daysUsedSet.add(d.day);
        }

        const physicianResult = await prisma.$transaction(async (tx) => {
          const code = `MED-P${runId.slice(0, 4).toUpperCase()}-${pIdx + 1}`;
          const created = await createPhysician(tx, hra.id, {
            code,
            displayName: `Medico Rendimiento ${pIdx + 1}`,
            specialtyIds: [room.specialtyId],
          });
          const windows = daysForPhysician.flatMap((entry) => {
            const list: Array<{ date: string; startLocal: string; endLocal: string }> = [];
            if (entry.amCap > 0) {
              list.push({ date: entry.day, startLocal: '08:00', endLocal: '12:00' });
            }
            if (entry.pmCap > 0) {
              list.push({ date: entry.day, startLocal: '14:00', endLocal: '17:00' });
            }
            return list;
          });
          await setPhysicianAvailability(tx, created.id, hra.id, now, {
            expectedVersion: created.version,
            reasonCode: 'SCHEDULE_CORRECTION',
            windows,
          });

          const scheduleIds: string[] = [];
          let amCount = 0;
          let pmCount = 0;
          for (const entry of daysForPhysician) {
            if (entry.amCap > 0) {
              const endMins = 8 * 60 + entry.amCap * 20;
              const endLocal = `${String(Math.floor(endMins / 60)).padStart(2, '0')}:${String(endMins % 60).padStart(2, '0')}`;
              const draft = await prepareSchedule(tx, hra.id, now, {
                date: entry.day,
                shiftCode: 'AM',
                physicianId: created.id,
                specialtyId: room.specialtyId,
                roomId: room.id,
                startLocal: '08:00',
                endLocal,
                capacity: entry.amCap,
              });
              await publishSchedule(tx, draft.id, hra.id, now, draft.version);
              scheduleIds.push(draft.id);
              amCount += entry.amCap;
            }
            if (entry.pmCap > 0) {
              const endMins = 14 * 60 + entry.pmCap * 20;
              const endLocal = `${String(Math.floor(endMins / 60)).padStart(2, '0')}:${String(endMins % 60).padStart(2, '0')}`;
              const draft = await prepareSchedule(tx, hra.id, now, {
                date: entry.day,
                shiftCode: 'PM',
                physicianId: created.id,
                specialtyId: room.specialtyId,
                roomId: room.id,
                startLocal: '14:00',
                endLocal,
                capacity: entry.pmCap,
              });
              await publishSchedule(tx, draft.id, hra.id, now, draft.version);
              scheduleIds.push(draft.id);
              pmCount += entry.pmCap;
            }
          }
          const createdSlots = await tx.availabilitySlot.findMany({
            where: { scheduleId: { in: scheduleIds } },
            orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
            select: { id: true, specialtyId: true, startsAt: true },
          });
          return { physicianId: created.id, amCount, pmCount, createdSlots };
        });

        legalOffer.physicianIds.push(physicianResult.physicianId);
        legalOffer.amSlots += physicianResult.amCount;
        legalOffer.pmSlots += physicianResult.pmCount;
        for (const s of physicianResult.createdSlots) {
          const limaDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(
            s.startsAt,
          );
          legalOffer.slotIds.push(s.id);
          slotMetadata.push({ slotId: s.id, date: limaDay, specialtyId: s.specialtyId });
        }
      }
      legalOffer.totalSlots = legalOffer.slotIds.length;
      legalOffer.daysUsed = Array.from(daysUsedSet).sort();
    }

    // Build deterministic disjoint SharedArray partitions per patient (zero overlapping slot IDs)
    const partitions: SharedArrayActorPartition[] = patients.map((p) => ({
      actorOpaque: p.actorOpaque,
      slotIds: [],
    }));
    for (let idx = 0; idx < slotMetadata.length; idx++) {
      partitions[idx % partitions.length]!.slotIds.push(slotMetadata[idx]!.slotId);
    }

    return {
      runId,
      patientCount: patients.length,
      chunkSize,
      bootstrapGenerations: bootstrap.generations,
      bootstrapGuardSlots: bootstrap.guard_slots,
      patients,
      privileged,
      legalOffer,
      partitions,
    };
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}
