import type { Prisma } from '../../generated/prisma/client.js';
import { suppressIneligibleSlots, schedulingEligibility } from './availability.service.js';
import {
  checkVersion,
  currentSchedule,
  holdOccupancy,
  scheduleDto,
  setScheduleState,
  validateSchedule,
} from './schedule-preparation.service.js';
import { conflict } from './scheduling-validation.js';

type Tx = Prisma.TransactionClient;

export async function publishSchedule(
  tx: Tx,
  id: string,
  establishmentId: string,
  now: Date,
  expectedVersion: number,
) {
  const row = await currentSchedule(tx, id);
  checkVersion(row.version, expectedVersion);
  if (row.state === 'PUBLISHED') conflict('ALREADY_PUBLISHED', 'La agenda ya está publicada.');
  const data = scheduleDto(row);
  const validated = await validateSchedule(tx, establishmentId, now, data, id);
  const slots = await tx.scheduleRevisionSlot.findMany({
    where: { revisionId: row.currentRevision.id },
    orderBy: { ordinal: 'asc' },
    include: { slot: true },
  });
  const duration = validated.policy.slotMinutes * 60_000;
  if (
    slots.length !== data.capacity ||
    slots.some(
      ({ slot }, i) =>
        slot.startsAt.getTime() !== validated.interval.startsAt.getTime() + i * duration ||
        slot.endsAt.getTime() !== validated.interval.startsAt.getTime() + (i + 1) * duration ||
        slot.physicianId !== data.physicianId ||
        slot.roomId !== data.roomId ||
        slot.specialtyId !== data.specialtyId,
    )
  )
    conflict(
      'REVISION_REQUIRED',
      'La política vigente requiere revisar los cupos antes de publicar.',
    );
  await holdOccupancy(tx, id, { ...data, ...validated.interval });
  const body = await setScheduleState(tx, id, 'PUBLISHED');
  await suppressIneligibleSlots(tx, now, 'REVIEW_REQUIRED');
  return body;
}
export async function withdrawSchedule(tx: Tx, id: string, expectedVersion: number) {
  const row = await currentSchedule(tx, id);
  checkVersion(row.version, expectedVersion);
  if (row.state === 'WITHDRAWN') conflict('ALREADY_WITHDRAWN', 'La agenda ya está retirada.');
  await tx.scheduleOccupancy.deleteMany({ where: { scheduleId: id } });
  return setScheduleState(tx, id, 'WITHDRAWN');
}
export async function resumeSchedule(tx: Tx, id: string, now: Date, expectedVersion: number) {
  const row = await currentSchedule(tx, id);
  checkVersion(row.version, expectedVersion);
  if (row.state !== 'PUBLISHED')
    conflict('NOT_PUBLISHED', 'Publica la agenda antes de reanudar los cupos revisados.');
  const restored = await tx.$executeRaw`
    ${schedulingEligibility(now)}
    DELETE FROM slot_suppressions hidden
    USING candidates candidate, schedule_revision_slots mapped
    WHERE hidden.slot_id=candidate.id AND candidate.valid
      AND mapped.revision_id=${row.currentRevision.id}::uuid AND mapped.slot_id=hidden.slot_id
  `;
  if (!restored) conflict('NO_ELIGIBLE_SLOTS', 'No hay cupos suprimidos que puedan reanudarse.');
  return setScheduleState(tx, id, 'PUBLISHED');
}
