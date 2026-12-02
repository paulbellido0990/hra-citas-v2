import { randomUUID } from 'node:crypto';
import type { AppointmentReason, Prisma } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import { captureNotificationSource } from '../../shared/notifications/source-capture.port.js';
import { resolveCorrelationId } from '../../shared/observability/correlation.js';
import { loadBookableSlot } from './appointment-eligibility.js';
import type { AppointmentTransactionContext } from './appointment-transaction.js';
import { addAssignment, missingAppointment } from './booking.service.js';

type Tx = Prisma.TransactionClient;

export async function ownedAppointment(tx: Tx, patientId: string, id: string) {
  const appointment = await tx.appointment.findFirst({
    where: { id, patientId },
    include: {
      assignments: { orderBy: { ordinal: 'desc' }, take: 1, include: { ticket: true } },
    },
  });
  if (!appointment || !appointment.assignments[0]?.ticket) throw missingAppointment();
  const current = appointment.assignments[0];
  return { ...appointment, current, ticketId: current.ticket!.id };
}

export function checkAppointmentVersion(
  appointment: { version: number; state: string },
  expectedVersion: number,
) {
  if (appointment.version !== expectedVersion) {
    throw new HttpError(409, 'VERSION_CONFLICT', 'La cita cambió. Consulte su estado actual.');
  }
  if (appointment.state !== 'CONFIRMED') {
    throw new HttpError(409, 'APPOINTMENT_NOT_CONFIRMED', 'La cita ya no está confirmada.');
  }
}

type OwnedAppointment = Awaited<ReturnType<typeof ownedAppointment>>;

export async function changeOwnAppointment(
  context: AppointmentTransactionContext,
  appointment: OwnedAppointment,
  actorAccountId: string,
  expectedVersion: number,
  move?: { targetSlotId: string; reasonCode: AppointmentReason },
) {
  const { tx, now } = context;
  const { id, current, patientId } = appointment;
  checkAppointmentVersion(appointment, expectedVersion);
  if (now >= current.startsAt) {
    throw new HttpError(
      409,
      'APPOINTMENT_ALREADY_STARTED',
      'Solo puede cambiar la cita antes de su inicio.',
    );
  }
  const target = move ? await loadBookableSlot(tx, move.targetSlotId, now) : undefined;
  if (target && appointment.referralId) {
    const linked = await tx.referral.findFirst({
      where: {
        id: appointment.referralId,
        patientId,
        establishmentId: context.establishmentId,
        state: 'ACCEPTED',
        currentRevision: { requestedSpecialtyId: target.specialtyId },
      },
      select: { id: true },
    });
    if (!linked) {
      throw new HttpError(
        409,
        'SLOT_UNAVAILABLE',
        'El cupo no corresponde a la especialidad de la referencia.',
      );
    }
  }
  if (target) {
    const conflicts = await tx.$queryRaw<{ sameDay: boolean }[]>`
      SELECT (specialty_id=${target.specialtyId}::uuid AND local_date=${target.localDate}::date) AS "sameDay"
      FROM appointment_occupancies WHERE patient_id=${patientId}::uuid AND appointment_id<>${id}::uuid
      AND ((specialty_id=${target.specialtyId}::uuid AND local_date=${target.localDate}::date)
        OR (starts_at<${target.endsAt} AND ${target.startsAt}<ends_at))
    `;
    if (conflicts.length) {
      throw new HttpError(
        409,
        conflicts.some((r) => r.sameDay)
          ? 'PATIENT_SPECIALTY_DATE_CONFLICT'
          : 'PATIENT_TIME_CONFLICT',
        'La cita coincide con otra reserva activa del titular.',
      );
    }
  }
  const assignment = target ? await addAssignment(context, id, current.ordinal + 1, target) : null;
  if (assignment) {
    const { id: assignmentId, slotId, specialtyId, localDate, startsAt, endsAt } = assignment;
    await tx.appointmentOccupancy.update({
      where: { appointmentId: id },
      data: { assignmentId, slotId, specialtyId, localDate, startsAt, endsAt },
    });
  } else {
    await tx.appointmentOccupancy.delete({ where: { appointmentId: id } });
  }
  await tx.$executeRaw`UPDATE appointment_impacts SET resolved_at=${now}
    WHERE appointment_id=${id}::uuid AND assignment_id=${current.id}::uuid AND resolved_at IS NULL`;
  const outcome = assignment ? 'RESCHEDULED' : 'CANCELLED';
  const version = appointment.version + 1;
  await tx.appointment.update({
    where: { id },
    data: { version, state: assignment ? 'CONFIRMED' : 'CANCELLED' },
  });
  const sourceEvent = await tx.appointmentEvent.create({
    data: {
      id: randomUUID(),
      appointmentId: id,
      kind: outcome,
      fromAssignmentId: current.id,
      toAssignmentId: assignment?.id,
      actorAccountId,
      reasonCode: move?.reasonCode,
      correlationId: resolveCorrelationId(),
      recordedAt: now,
    },
  });
  await captureNotificationSource(context, context.sourceCapture, sourceEvent.id);
  return {
    appointmentId: id,
    assignmentId: assignment?.id ?? current.id,
    ticketId: assignment?.ticket.id ?? appointment.ticketId,
    version,
    outcome,
  } as const;
}
