import { randomUUID } from 'node:crypto';
import { type Prisma, type ScheduleState } from '../../generated/prisma/client.js';
import type { z } from 'zod';
import { activePolicy, applicableShift } from './scheduling-policy.service.js';
import { covers, dateText, dbDate, localInterval, localTime } from './scheduling-time.js';
import {
  conflict,
  invalid,
  missing,
  type scheduleInput,
  type scheduleEdit,
  type availabilityInput,
} from './scheduling-validation.js';
import { physicianDto, physicianInclude } from './physicians.service.js';
import { suppressIneligibleSlots } from './availability.service.js';

type Tx = Prisma.TransactionClient;
type Input = z.infer<typeof scheduleInput>;
export const scheduleInclude = {
  currentRevision: { include: { shift: true } },
} satisfies Prisma.ScheduleInclude;
type Current = Prisma.ScheduleGetPayload<{ include: typeof scheduleInclude }>;

export function scheduleDto(row: Current) {
  const r = row.currentRevision;
  return {
    id: row.id,
    version: row.version,
    revision: r.revision,
    policyId: r.policyId,
    state: row.state,
    physicianId: r.physicianId,
    specialtyId: r.specialtyId,
    roomId: r.roomId,
    shiftCode: r.shift.code,
    date: dateText(r.localDate),
    startLocal: localTime(r.startsAt),
    endLocal: localTime(r.endsAt),
    startsAt: r.startsAt.toISOString(),
    endsAt: r.endsAt.toISOString(),
    capacity: r.capacity,
  };
}
export async function currentSchedule(tx: Tx, id: string) {
  return (await tx.schedule.findUnique({ where: { id }, include: scheduleInclude })) ?? missing();
}
export function checkVersion(actual: number, expected: number) {
  if (actual !== expected)
    conflict('STALE_VERSION', 'Consulta la versión vigente antes de guardar cambios.');
}
export async function listSchedules(tx: Tx, limit: number, cursor?: string, date?: string) {
  const selected = date ? { localDate: dbDate(date) } : {};
  if (
    cursor &&
    !(await tx.schedule.findFirst({
      where: { id: cursor, currentRevision: selected },
      select: { id: true },
    }))
  )
    invalid('Cursor inválido.');
  const rows = await tx.schedule.findMany({
    where: { id: cursor ? { gt: cursor } : undefined, currentRevision: selected },
    include: scheduleInclude,
    orderBy: { id: 'asc' },
    take: limit + 1,
  });
  const items = rows.slice(0, limit).map(scheduleDto);
  return { items, nextCursor: rows.length > limit ? items.at(-1)!.id : null };
}

export async function setPhysicianAvailability(
  tx: Tx,
  id: string,
  establishmentId: string,
  now: Date,
  input: z.infer<typeof availabilityInput>,
) {
  const physician = await tx.physician.findUnique({ where: { id } });
  if (!physician || physician.establishmentId !== establishmentId) return missing();
  checkVersion(physician.version, input.expectedVersion);
  const windows = input.windows
    .map((w) => ({ ...localInterval(w), localDate: dbDate(w.date) }))
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  if (windows.some((w, i) => w.endsAt <= now || (i > 0 && w.startsAt < windows[i - 1]!.endsAt)))
    invalid('La disponibilidad debe usar tramos vigentes sin solapamiento.');
  await tx.physicianAvailability.updateMany({
    where: { physicianId: id, isActive: true },
    data: { isActive: false },
  });
  await tx.physicianAvailability.createMany({
    data: windows.map((w) => ({ physicianId: id, ...w })),
  });
  await suppressIneligibleSlots(tx, now, 'RESOURCE_UNAVAILABLE');
  return physicianDto(
    await tx.physician.update({
      where: { id },
      data: { version: { increment: 1 } },
      include: physicianInclude,
    }),
  );
}

export async function validateSchedule(
  tx: Tx,
  establishmentId: string,
  now: Date,
  input: Input,
  id?: string,
) {
  const policy = await activePolicy(tx, now);
  const shift = applicableShift(policy, input, now);
  const interval = localInterval(input);
  if (interval.startsAt <= now) conflict('OUTSIDE_POLICY', 'El horario de inicio debe ser futuro.');
  const link = await tx.physicianSpecialty.findUnique({
    where: {
      physicianId_specialtyId: { physicianId: input.physicianId, specialtyId: input.specialtyId },
    },
    include: { physician: true, specialty: true },
  });
  const room = await tx.consultationRoom.findUnique({ where: { id: input.roomId } });
  if (
    !link?.isActive ||
    !link.physician.isActive ||
    !link.specialty.isActive ||
    !room?.isActive ||
    [link.physician.establishmentId, link.specialty.establishmentId, room.establishmentId].some(
      (key) => key !== establishmentId,
    ) ||
    room.specialtyId !== input.specialtyId
  ) {
    conflict(
      'INVALID_ASSIGNMENT',
      'Selecciona médico, especialidad y consultorio activos y compatibles.',
    );
  }
  const windows = await tx.physicianAvailability.findMany({
    where: { physicianId: input.physicianId, localDate: dbDate(input.date), isActive: true },
  });
  if (!covers(windows, interval.startsAt, interval.endsAt))
    conflict('OUTSIDE_AVAILABILITY', 'El médico no tiene cobertura continua para ese horario.');
  if (
    input.capacity >
    Math.floor(
      (interval.endsAt.getTime() - interval.startsAt.getTime()) / (policy.slotMinutes * 60_000),
    )
  ) {
    conflict('CAPACITY_EXCEEDED', 'La capacidad supera los intervalos que caben en la agenda.');
  }
  const previous = await tx.scheduleRevision.aggregate({
    where: {
      physicianId: input.physicianId,
      localDate: dbDate(input.date),
      shift: { code: input.shiftCode },
      scheduleId: id ? { not: id } : undefined,
      currentFor: { is: { occupancy: { isNot: null } } },
    },
    _sum: { capacity: true },
  });
  if ((previous._sum.capacity ?? 0) + input.capacity > shift.maxCapacity) {
    conflict('CAPACITY_EXCEEDED', 'La capacidad acumulada del médico supera el tope del turno.');
  }
  const collision = await tx.scheduleOccupancy.findFirst({
    where: {
      scheduleId: id ? { not: id } : undefined,
      startsAt: { lt: interval.endsAt },
      endsAt: { gt: interval.startsAt },
      OR: [{ physicianId: input.physicianId }, { roomId: input.roomId }],
    },
    select: { scheduleId: true },
  });
  if (collision)
    conflict('SCHEDULE_OVERLAP', 'El médico o consultorio ya está asignado en el intervalo.');
  return { policy, shift, interval };
}

async function saveRevision(
  tx: Tx,
  scheduleId: string,
  revisionId: string,
  revision: number,
  now: Date,
  input: Input,
  validated: Awaited<ReturnType<typeof validateSchedule>>,
) {
  const { policy, shift, interval } = validated;
  const { physicianId, specialtyId, roomId, capacity } = input;
  await tx.scheduleRevision.create({
    data: {
      id: revisionId,
      scheduleId,
      revision,
      policyId: policy.id,
      shiftId: shift.id,
      physicianId,
      specialtyId,
      roomId,
      localDate: dbDate(input.date),
      capacity,
      ...interval,
    },
  });
  const duration = policy.slotMinutes * 60_000;
  const slots = Array.from({ length: capacity }, (_, ordinal) => ({
    scheduleId,
    physicianId,
    specialtyId,
    roomId,
    startsAt: new Date(interval.startsAt.getTime() + ordinal * duration),
    endsAt: new Date(interval.startsAt.getTime() + (ordinal + 1) * duration),
  }));
  await tx.availabilitySlot.createMany({ data: slots, skipDuplicates: true });
  const units = await tx.availabilitySlot.findMany({
    where: {
      scheduleId,
      physicianId,
      specialtyId,
      roomId,
      startsAt: {
        gte: interval.startsAt,
        lt: new Date(interval.startsAt.getTime() + capacity * duration),
      },
    },
    orderBy: { startsAt: 'asc' },
  });
  const matched = units.filter((unit) =>
    slots.some(
      (slot) =>
        slot.startsAt.getTime() === unit.startsAt.getTime() &&
        slot.endsAt.getTime() === unit.endsAt.getTime(),
    ),
  );
  if (matched.length !== capacity) throw new Error('Schedule capacity materialization failed.');
  await tx.scheduleRevisionSlot.createMany({
    data: matched.map((unit, ordinal) => ({ scheduleId, revisionId, slotId: unit.id, ordinal })),
  });
  await tx.$executeRaw`
    INSERT INTO slot_suppressions(slot_id,suppressed_at,reason_code)
    SELECT curr.id,${now},'REVIEW_REQUIRED'
    FROM schedule_revision_slots mapped JOIN availability_slots curr ON curr.id=mapped.slot_id
    WHERE mapped.revision_id=${revisionId}::uuid AND EXISTS (
      SELECT 1 FROM availability_slots prior JOIN slot_suppressions sp ON sp.slot_id=prior.id
      WHERE prior.schedule_id=curr.schedule_id AND prior.id<>curr.id
        AND prior.starts_at<curr.ends_at AND curr.starts_at<prior.ends_at
    )
    ON CONFLICT DO NOTHING
  `;
}
export async function holdOccupancy(
  tx: Tx,
  scheduleId: string,
  input: { physicianId: string; roomId: string; startsAt: Date; endsAt: Date },
) {
  const { physicianId, roomId, startsAt, endsAt } = input;
  await tx.scheduleOccupancy.upsert({
    where: { scheduleId },
    create: { scheduleId, physicianId, roomId, startsAt, endsAt },
    update: { physicianId, roomId, startsAt, endsAt },
  });
}
export async function prepareSchedule(tx: Tx, establishmentId: string, now: Date, input: Input) {
  const validated = await validateSchedule(tx, establishmentId, now, input);
  const id = randomUUID(),
    revisionId = randomUUID();
  await tx.schedule.create({ data: { id, establishmentId, currentRevisionId: revisionId } });
  await saveRevision(tx, id, revisionId, 1, now, input, validated);
  await holdOccupancy(tx, id, { ...input, ...validated.interval });
  return scheduleDto(await currentSchedule(tx, id));
}
export async function editSchedule(
  tx: Tx,
  id: string,
  establishmentId: string,
  now: Date,
  input: z.infer<typeof scheduleEdit>,
) {
  const previous = await currentSchedule(tx, id);
  checkVersion(previous.version, input.expectedVersion);
  if (previous.state === 'PUBLISHED')
    conflict('WITHDRAW_FIRST', 'Retira la agenda antes de editarla.');
  const before = previous.currentRevision.capacity;
  const after = input.capacity ?? before;
  const planned = { ...input, capacity: after };
  const validated = await validateSchedule(tx, establishmentId, now, planned, id);
  const revisionId = randomUUID();
  await saveRevision(
    tx,
    id,
    revisionId,
    previous.currentRevision.revision + 1,
    now,
    planned,
    validated,
  );
  await tx.schedule.update({
    where: { id },
    data: { currentRevisionId: revisionId, version: { increment: 1 } },
  });
  if (previous.state === 'PREPARED')
    await holdOccupancy(tx, id, { ...planned, ...validated.interval });
  return { body: scheduleDto(await currentSchedule(tx, id)), before, after };
}
export async function setScheduleState(tx: Tx, id: string, state: ScheduleState) {
  return scheduleDto(
    await tx.schedule.update({
      where: { id },
      data: { state, version: { increment: 1 } },
      include: scheduleInclude,
    }),
  );
}
