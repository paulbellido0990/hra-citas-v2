import { Prisma, type AppointmentModality } from '../../generated/prisma/client.js';
import type { NotificationPertinenceSql } from '../../shared/notifications/source-capture.port.js';
import { HttpError } from '../../shared/http/errors.js';
import { demoEligibilityQuery } from './demo-eligibility.js';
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

export async function loadBookableSlot(
  tx: Prisma.TransactionClient,
  slotId: string,
  now: Date,
  demo?: { patientId: string; modality: Exclude<AppointmentModality, 'REFERRED'> },
) {
  // Occupancy alone makes bookableOffer false. Reject this necessary SQL
  // predicate before planning the full eligibility relation for a known loser.
  // The caller has already authorized and locked HRA; this never confirms a
  // booking and the full canonical predicate still decides every candidate.
  const [existing] = await tx.$queryRaw<{ eligible: boolean; occupied: boolean }[]>`
    ${demo ? Prisma.sql`WITH eligibility AS MATERIALIZED (${demoEligibilityQuery(demo.patientId, demo.modality, now)})` : Prisma.empty}
    SELECT ${demo ? Prisma.sql`coalesce((SELECT eligible FROM eligibility),false)` : Prisma.sql`true`} AS eligible,
      EXISTS (SELECT 1 FROM appointment_occupancies WHERE slot_id=${slotId}::uuid) AS occupied
  `;
  if (!existing?.eligible)
    throw new HttpError(
      403,
      'DEMO_ELIGIBILITY_REQUIRED',
      'La modalidad no est? habilitada para este tr?mite.',
    );
  if (existing?.occupied) throw unavailableSlot();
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

/** Domain-owned projection injected into notification admission; evaluated with its resource clock. */
export const notificationPertinenceSql: NotificationPertinenceSql = (input) => {
  if (input.referralId && !input.referralCoherence) return Prisma.sql`false`;
  const coherent = input.referralId ? input.referralCoherence! : Prisma.sql`true`;
  if (input.type === 'CANCELLED')
    return Prisma.sql`(${coherent}) AND EXISTS (
    SELECT 1 FROM appointments p JOIN appointment_assignments a ON a.appointment_id=p.id
    WHERE p.id=${input.appointmentId}::uuid AND p.state='CANCELLED' AND a.id=${input.assignmentId}::uuid
      AND a.ordinal=(SELECT max(latest.ordinal) FROM appointment_assignments latest WHERE latest.appointment_id=p.id))`;
  const current = Prisma.sql`EXISTS(SELECT 1 FROM appointments p JOIN appointment_occupancies o ON o.appointment_id=p.id
    WHERE p.id=${input.appointmentId}::uuid AND p.state='CONFIRMED' AND o.assignment_id=${input.assignmentId}::uuid)`;
  const impacted = Prisma.sql`EXISTS(SELECT 1 FROM appointment_impacts i WHERE i.assignment_id=${input.assignmentId}::uuid AND i.resolved_at IS NULL)`;
  if (input.type === 'IMPACT') return Prisma.sql`(${coherent}) AND (${current}) AND (${impacted})`;
  const slot = Prisma.sql`(SELECT a.slot_id FROM appointment_assignments a WHERE a.id=${input.assignmentId}::uuid)`;
  return Prisma.sql`(${coherent}) AND (${current}) AND NOT (${impacted}) AND EXISTS (
    ${schedulingEligibility(input.at, 'care', slot)} SELECT 1 FROM candidates WHERE id=${slot} AND valid)`;
};
