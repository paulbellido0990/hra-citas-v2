import { Prisma } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import { bookableOffer, schedulingEligibility } from '../medical-schedules/availability.service.js';

export function unavailableSlot() {
  return new HttpError(
    409,
    'SLOT_UNAVAILABLE',
    'El cupo ya no está disponible. Consulte otros horarios.',
  );
}

type Slot = {
  id: string;
  specialtyId: string;
  localDate: Date;
  startsAt: Date;
  endsAt: Date;
  specialtyName: string;
};

export async function loadBookableSlot(tx: Prisma.TransactionClient, slotId: string, now: Date) {
  const [slot] = await tx.$queryRaw<Slot[]>`
    ${schedulingEligibility(now)}
    SELECT c.id, c.specialty_id AS "specialtyId", c.local_date AS "localDate",
           c.starts_at AS "startsAt", c.ends_at AS "endsAt", c.specialty_name AS "specialtyName"
    FROM candidates c WHERE c.id = ${slotId}::uuid AND ${bookableOffer}
  `;
  if (!slot) throw unavailableSlot();
  return slot;
}

export async function isSlotAttendable(
  tx: Prisma.TransactionClient,
  slotId: string,
  now: Date,
): Promise<boolean> {
  const [row] = await tx.$queryRaw<[{ valid: boolean }]>`
    ${schedulingEligibility(now, 'care', slotId)}
    SELECT EXISTS (SELECT 1 FROM candidates WHERE id = ${slotId}::uuid AND valid) AS valid
  `;
  return row.valid;
}
