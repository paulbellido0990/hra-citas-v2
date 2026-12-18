import type { Prisma } from '../../generated/prisma/client.js';
import { dateText } from './scheduling-time.js';
import { conflict, missing, invalid } from './scheduling-validation.js';

export const physicianInclude = {
  specialties: { where: { isActive: true }, orderBy: { specialtyId: 'asc' as const } },
  availability: { where: { isActive: true }, orderBy: { startsAt: 'asc' as const } },
} satisfies Prisma.PhysicianInclude;
type PhysicianDetails = Prisma.PhysicianGetPayload<{ include: typeof physicianInclude }>;
type PhysicianInput = { code: string; displayName: string; specialtyIds: string[] };

export function physicianDto(row: PhysicianDetails) {
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Lima',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  return {
    id: row.id,
    version: row.version,
    code: row.codeNormalized,
    displayName: row.displayName,
    isActive: row.isActive,
    specialtyIds: row.specialties.map(({ specialtyId }) => specialtyId),
    availability: row.availability.map((w) => ({
      date: dateText(w.localDate),
      startLocal: time.format(w.startsAt),
      endLocal: time.format(w.endsAt),
    })),
  };
}

export async function physicianPage(tx: Prisma.TransactionClient, limit: number, cursor?: string) {
  if (cursor && !(await tx.physician.findUnique({ where: { id: cursor }, select: { id: true } })))
    invalid('Cursor inválido.');
  const rows = await tx.physician.findMany({
    where: { id: cursor ? { gt: cursor } : undefined },
    include: physicianInclude,
    orderBy: { id: 'asc' },
    take: limit + 1,
  });
  const items = rows.slice(0, limit).map(physicianDto);
  return { items, nextCursor: rows.length > limit ? items.at(-1)!.id : null };
}

export async function lockRevisionVersion(actual: number, expected: number) {
  if (actual !== expected)
    conflict('STALE_VERSION', 'Consulta la versión vigente antes de guardar cambios.');
}

async function verifySpecialties(
  tx: Prisma.TransactionClient,
  establishmentId: string,
  ids: string[],
  active: boolean,
) {
  const rows = await tx.specialty.findMany({
    where: { id: { in: ids }, establishmentId },
    select: { isActive: true },
  });
  if (rows.length !== ids.length || (active && rows.some(({ isActive }) => !isActive))) {
    conflict(
      'INCOMPATIBLE_SPECIALTY',
      'La especialidad indicada no está activa en el catálogo del HRA.',
    );
  }
}
export async function createPhysician(
  tx: Prisma.TransactionClient,
  establishmentId: string,
  input: PhysicianInput,
) {
  await verifySpecialties(tx, establishmentId, input.specialtyIds, true);
  if (
    await tx.physician.findUnique({
      where: { establishmentId_codeNormalized: { establishmentId, codeNormalized: input.code } },
    })
  ) {
    conflict('DUPLICATE_PHYSICIAN_CODE', 'Ya existe un médico con ese código.');
  }
  return physicianDto(
    await tx.physician.create({
      data: {
        establishmentId,
        codeNormalized: input.code,
        displayName: input.displayName,
        specialties: { create: input.specialtyIds.map((specialtyId) => ({ specialtyId })) },
      },
      include: physicianInclude,
    }),
  );
}

export async function updatePhysician(
  tx: Prisma.TransactionClient,
  id: string,
  establishmentId: string,
  input: PhysicianInput & { isActive: boolean; expectedVersion: number },
  now: Date,
) {
  const row = await tx.physician.findUnique({ where: { id } });
  if (!row || row.establishmentId !== establishmentId) return missing();
  await lockRevisionVersion(row.version, input.expectedVersion);
  await verifySpecialties(tx, establishmentId, input.specialtyIds, input.isActive);
  if (!row.isActive && input.isActive && !input.specialtyIds.length) {
    conflict(
      'INCOMPATIBLE_SPECIALTY',
      'Selecciona una especialidad activa para reactivar al médico.',
    );
  }
  if (
    await tx.physician.findFirst({
      where: { establishmentId, codeNormalized: input.code, id: { not: id } },
      select: { id: true },
    })
  ) {
    conflict('DUPLICATE_PHYSICIAN_CODE', 'Ya existe un médico con ese código.');
  }
  await tx.physicianSpecialty.updateMany({
    where: { physicianId: id, specialtyId: { notIn: input.specialtyIds } },
    data: { isActive: false },
  });
  for (const specialtyId of input.specialtyIds) {
    await tx.physicianSpecialty.upsert({
      where: { physicianId_specialtyId: { physicianId: id, specialtyId } },
      update: { isActive: true },
      create: { physicianId: id, specialtyId },
    });
  }
  await tx.$executeRaw`
    INSERT INTO slot_suppressions(slot_id,suppressed_at,reason_code)
    SELECT slot.id,${now},'RESOURCE_UNAVAILABLE' FROM availability_slots slot
    JOIN schedules s ON s.id=slot.schedule_id
    JOIN schedule_revision_slots rs ON rs.slot_id=slot.id AND rs.revision_id=s.current_revision_id
    WHERE slot.physician_id=${id}::uuid AND slot.starts_at > ${now}
      AND (NOT ${input.isActive} OR NOT EXISTS (
        SELECT 1 FROM physician_specialties ps WHERE ps.physician_id=slot.physician_id
          AND ps.specialty_id=slot.specialty_id AND ps.is_active
      )) ON CONFLICT DO NOTHING
  `;
  return physicianDto(
    await tx.physician.update({
      where: { id },
      data: {
        codeNormalized: input.code,
        displayName: input.displayName,
        isActive: input.isActive,
        version: { increment: 1 },
      },
      include: physicianInclude,
    }),
  );
}

export async function publicPhysicianDirectory(tx: Prisma.TransactionClient, specialtyId?: string) {
  const rows = await tx.physician.findMany({
    where: {
      isActive: true,
      ...(specialtyId
        ? { specialties: { some: { specialtyId, isActive: true, specialty: { isActive: true } } } }
        : {}),
    },
    include: {
      specialties: {
        where: { isActive: true, specialty: { isActive: true } },
        include: {
          specialty: {
            select: {
              id: true,
              code: true,
              name: true,
              description: true,
              consultationRooms: {
                where: { isActive: true },
                select: { id: true, code: true, name: true, internalLocation: true },
                orderBy: { code: 'asc' },
              },
            },
          },
        },
        orderBy: { specialty: { name: 'asc' } },
      },
    },
    orderBy: { displayName: 'asc' },
  });

  const items = rows.map((row) => ({
    id: row.id,
    code: row.codeNormalized,
    displayName: row.displayName,
    specialties: row.specialties.map(({ specialty }) => ({
      id: specialty.id,
      code: specialty.code,
      name: specialty.name,
      description: specialty.description ?? '',
      rooms: specialty.consultationRooms.map((room) => ({
        id: room.id,
        code: room.code,
        name: room.name,
        internalLocation: room.internalLocation,
      })),
    })),
  }));

  return { items, total: items.length };
}
