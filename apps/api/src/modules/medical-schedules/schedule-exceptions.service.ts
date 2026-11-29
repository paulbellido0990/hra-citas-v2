import type { Prisma, ScheduleException } from '../../generated/prisma/client.js';
import type { z } from 'zod';
import { civilDate, localInterval, localTime } from './scheduling-time.js';
import { invalid, missing, type exceptionInput } from './scheduling-validation.js';
import { suppressIneligibleSlots } from './availability.service.js';

type Tx = Prisma.TransactionClient;
function dto(row: ScheduleException) {
  const targetType = row.scheduleId ? 'SCHEDULE' : row.physicianId ? 'PHYSICIAN' : 'ROOM';
  return {
    id: row.id,
    targetType,
    targetId: (row.scheduleId ?? row.physicianId ?? row.roomId)!,
    date: civilDate(row.startsAt),
    startLocal: localTime(row.startsAt),
    endLocal: localTime(row.endsAt),
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    endedAt: row.endedAt?.toISOString() ?? null,
  };
}
export async function listScheduleExceptions(tx: Tx, limit: number, cursor?: string) {
  if (
    cursor &&
    !(await tx.scheduleException.findUnique({ where: { id: cursor }, select: { id: true } }))
  )
    invalid('Cursor inválido.');
  const rows = await tx.scheduleException.findMany({
    where: { id: cursor ? { gt: cursor } : undefined },
    orderBy: { id: 'asc' },
    take: limit + 1,
  });
  const items = rows.slice(0, limit).map(dto);
  return { items, nextCursor: rows.length > limit ? items.at(-1)!.id : null };
}
export async function createScheduleException(
  tx: Tx,
  establishmentId: string,
  now: Date,
  input: z.infer<typeof exceptionInput>,
) {
  const where = { id: input.targetId, establishmentId },
    select = { id: true };
  const selector =
    input.targetType === 'SCHEDULE'
      ? await tx.schedule.findFirst({ where, select })
      : input.targetType === 'PHYSICIAN'
        ? await tx.physician.findFirst({ where, select })
        : await tx.consultationRoom.findFirst({ where, select });
  if (!selector) return missing();
  const { startsAt, endsAt } = localInterval(input);
  if (endsAt <= now) invalid('El bloqueo debe afectar un tramo vigente o futuro.');
  const row = await tx.scheduleException.create({
    data: {
      establishmentId,
      startsAt,
      endsAt,
      reasonCode: input.reasonCode,
      scheduleId: input.targetType === 'SCHEDULE' ? input.targetId : null,
      physicianId: input.targetType === 'PHYSICIAN' ? input.targetId : null,
      roomId: input.targetType === 'ROOM' ? input.targetId : null,
    },
  });
  await suppressIneligibleSlots(tx, now, input.reasonCode);
  return { body: dto(row), targetId: row.id };
}
export async function endScheduleException(tx: Tx, id: string, now: Date) {
  const row = (await tx.scheduleException.findUnique({ where: { id } })) ?? missing();
  const updated = row.endedAt
    ? row
    : await tx.scheduleException.update({ where: { id }, data: { endedAt: now } });
  return { body: dto(updated), unchanged: !!row.endedAt };
}
