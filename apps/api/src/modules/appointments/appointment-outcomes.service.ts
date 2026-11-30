import { randomUUID } from 'node:crypto';
import { Prisma, type AppointmentReason } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import { resolveCorrelationId } from '../../shared/observability/correlation.js';
import { requireExpiryReconciliation } from './appointment-impact-sweep.js';
import { isSlotAttendable } from './appointment-eligibility.js';
import type { AppointmentTransactionContext } from './appointment-transaction.js';
import { missingAppointment } from './booking.service.js';
import { checkAppointmentVersion, ownedAppointment } from './lifecycle.service.js';

export async function scopedAppointment(
  tx: Prisma.TransactionClient,
  employeeId: string,
  id: string,
) {
  const [scope] = await tx.$queryRaw<{ patientId: string }[]>`
    SELECT a.patient_id AS "patientId" FROM appointments a
    JOIN LATERAL (
      SELECT slot_id FROM appointment_assignments WHERE appointment_id=a.id ORDER BY ordinal DESC LIMIT 1
    ) assignment ON TRUE
    JOIN availability_slots slot ON slot.id=assignment.slot_id
    JOIN appointment_outcome_scope scope ON scope.schedule_id=slot.schedule_id
    WHERE scope.employee_account_id=${employeeId}::uuid AND a.id=${id}::uuid
    FOR SHARE OF scope
  `;
  if (!scope) throw missingAppointment();
  return ownedAppointment(tx, scope.patientId, id);
}

export async function admissionPage(
  tx: Prisma.TransactionClient,
  employeeId: string,
  limit: number,
  cursor?: string,
) {
  if (cursor) await scopedAppointment(tx, employeeId, cursor);
  const entries = await tx.$queryRaw<
    {
      appointmentId: string;
      version: number;
      slotId: string;
      startsAt: Date;
      endsAt: Date;
      specialty: string;
      impactPending: boolean;
    }[]
  >`
    SELECT a.id AS "appointmentId", a.version, o.slot_id AS "slotId",
      o.starts_at AS "startsAt", o.ends_at AS "endsAt", t.specialty_name AS specialty,
      EXISTS (SELECT 1 FROM appointment_impacts i
        WHERE i.appointment_id=a.id AND i.assignment_id=o.assignment_id AND i.resolved_at IS NULL) AS "impactPending"
    FROM appointment_occupancies o JOIN appointments a ON a.id=o.appointment_id
    JOIN appointment_tickets t ON t.assignment_id=o.assignment_id
    JOIN availability_slots s ON s.id=o.slot_id
    JOIN appointment_outcome_scope g ON g.schedule_id=s.schedule_id
    WHERE g.employee_account_id=${employeeId}::uuid
      ${cursor ? Prisma.sql`AND a.id > ${cursor}::uuid` : Prisma.empty}
    ORDER BY a.id LIMIT ${limit + 1}
  `;
  const items = entries.slice(0, limit);
  return { items, nextCursor: entries.length > limit ? items.at(-1)!.appointmentId : null };
}

export async function recordOutcome(
  context: AppointmentTransactionContext,
  appointment: Awaited<ReturnType<typeof scopedAppointment>>,
  employeeId: string,
  input: { expectedVersion: number; result: 'ATTENDED' | 'NO_SHOW'; reasonCode: AppointmentReason },
) {
  const { tx, now } = context;
  const { id, current } = appointment;
  checkAppointmentVersion(appointment, input.expectedVersion);
  const boundary = input.result === 'ATTENDED' ? current.startsAt : current.endsAt;
  if (now < boundary) {
    throw new HttpError(
      409,
      'OUTCOME_NOT_YET_ALLOWED',
      'Todavía no corresponde registrar este resultado.',
    );
  }
  await requireExpiryReconciliation(tx, current.recordedAt, current.startsAt, now);
  const [row] = await tx.$queryRaw<{ pending: boolean }[]>`
    SELECT EXISTS(SELECT 1 FROM appointment_impacts WHERE appointment_id=${id}::uuid
      AND assignment_id=${current.id}::uuid AND resolved_at IS NULL) AS pending
  `;
  if (row?.pending || !(await isSlotAttendable(tx, current.slotId, now))) {
    throw new HttpError(
      409,
      'APPOINTMENT_NOT_ATTENDABLE',
      'La cita tiene una afectación pendiente.',
    );
  }
  const version = appointment.version + 1;
  await tx.appointmentOccupancy.delete({ where: { appointmentId: id } });
  await tx.appointment.update({ where: { id }, data: { state: input.result, version } });
  await tx.appointmentEvent.create({
    data: {
      id: randomUUID(),
      appointmentId: id,
      fromAssignmentId: current.id,
      kind: input.result,
      actorAccountId: employeeId,
      reasonCode: input.reasonCode,
      recordedAt: now,
      correlationId: resolveCorrelationId(),
    },
  });
  return {
    appointmentId: id,
    assignmentId: current.id,
    ticketId: appointment.ticketId,
    version,
    outcome: input.result,
  };
}
