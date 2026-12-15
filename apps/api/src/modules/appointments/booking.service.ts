import { randomUUID } from 'node:crypto';
import { captureNotificationSource } from '../../shared/notifications/source-capture.port.js';
import type { AppointmentModality, Prisma } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import { resolveCorrelationId } from '../../shared/observability/correlation.js';
import { isSlotAttendable, loadBookableSlot } from './appointment-eligibility.js';
import type {
  AppointmentTransactionContext,
  AppointmentReceiptRead,
  AppointmentReceiptSelector,
} from './appointment-transaction.js';
import { hasPendingExpiryReconciliation } from './appointment-impact-sweep.js';

type Tx = Prisma.TransactionClient;

export function missingAppointment() {
  return new HttpError(404, 'NOT_FOUND', 'El trámite no está disponible.');
}

export async function linkedPatient(tx: Tx, accountId: string) {
  const [row] = await tx.$queryRaw<{ id: string; isSynthetic: boolean }[]>`
    SELECT h.id,h.is_synthetic AS "isSynthetic"
    FROM account_hospital_links l JOIN hospital_records h ON h.id=l.hospital_record_id
    WHERE l.account_id=${accountId}::uuid
  `;
  return requireLinkedPatient(row);
}

function requireLinkedPatient(row: { id: string; isSynthetic: boolean } | undefined) {
  if (!row?.isSynthetic) {
    throw new HttpError(
      403,
      'PATIENT_LINK_REQUIRED',
      'Tu cuenta aún no tiene un registro hospitalario vinculado.',
    );
  }
  return row.id;
}

/** The original actor/key advisory lock and final authorization precede this
 * read. Validate the link before interpreting the owned receipt, including replay. */
export async function linkedPatientAndReceipt(
  tx: Tx,
  accountId: string,
  selector: AppointmentReceiptSelector,
) {
  if (selector.actorAccountId !== accountId) throw new Error('BOOKING_RECEIPT_ACTOR_MISMATCH');
  const [row] = await tx.$queryRaw<
    {
      id: string;
      isSynthetic: boolean;
      prior: AppointmentReceiptRead | null;
    }[]
  >`
    SELECT h.id,h.is_synthetic AS "isSynthetic",
      CASE WHEN r.actor_account_id IS NULL THEN NULL ELSE jsonb_build_object(
        'intentDigest',r.intent_digest,'resultStatus',r.result_status,
        'resultProjection',r.result_projection
      ) END AS prior
    FROM account_hospital_links l JOIN hospital_records h ON h.id=l.hospital_record_id
    LEFT JOIN appointment_receipts r ON r.actor_account_id=l.account_id
      AND r.operation=${selector.operation} AND r.key_digest=${selector.keyDigest}
    WHERE l.account_id=${accountId}::uuid
  `;
  const authorized = requireLinkedPatient(row);
  return { authorized, prior: row?.prior ?? null };
}

export async function addAssignment(
  { tx, now, establishmentId }: AppointmentTransactionContext,
  appointmentId: string,
  ordinal: number,
  slot: Awaited<ReturnType<typeof loadBookableSlot>>,
) {
  const establishment = await tx.hraEstablishment.findUniqueOrThrow({
    where: { id: establishmentId },
    select: { name: true },
  });
  const assignment = await tx.appointmentAssignment.create({
    data: {
      id: randomUUID(),
      appointmentId,
      slotId: slot.id,
      ordinal,
      specialtyId: slot.specialtyId,
      localDate: slot.localDate,
      startsAt: slot.startsAt,
      endsAt: slot.endsAt,
      recordedAt: now,
      ticket: {
        create: {
          id: randomUUID(),
          establishmentName: establishment.name,
          specialtyName: slot.specialtyName,
          issuedAt: now,
        },
      },
    },
    include: { ticket: true },
  });
  return { ...assignment, ticket: assignment.ticket! };
}

export async function confirmAppointment(
  context: AppointmentTransactionContext,
  request: {
    patientId: string;
    actorAccountId: string;
    slotId: string;
  } & (
    | {
        modality: Exclude<AppointmentModality, 'REFERRED'>;
        channel: 'OWN' | 'ASSISTED';
        referral?: never;
      }
    | { modality: 'REFERRED'; channel: 'ASSISTED'; referral: { id: string; specialtyId: string } }
  ),
) {
  const { tx, now } = context;
  const slot = await loadBookableSlot(
    tx,
    request.slotId,
    now,
    request.modality !== 'REFERRED'
      ? { patientId: request.patientId, modality: request.modality }
      : undefined,
  );

  if (request.referral && request.referral.specialtyId !== slot.specialtyId) {
    throw new HttpError(
      409,
      'REFERRAL_ELIGIBILITY_FAILED',
      'El cupo no corresponde a la referencia.',
    );
  }
  const conflicts = await tx.$queryRaw<{ same_specialty_day: boolean; overlap: boolean }[]>`
    SELECT (specialty_id = ${slot.specialtyId}::uuid AND local_date = ${slot.localDate}::date)
        AS same_specialty_day,
      (starts_at < ${slot.endsAt} AND ${slot.startsAt} < ends_at) AS overlap
    FROM appointment_occupancies WHERE patient_id = ${request.patientId}::uuid
      AND ((specialty_id = ${slot.specialtyId}::uuid AND local_date = ${slot.localDate}::date)
        OR (starts_at < ${slot.endsAt} AND ${slot.startsAt} < ends_at))
  `;
  if (conflicts.length) {
    throw new HttpError(
      409,
      conflicts.some((r) => r.same_specialty_day)
        ? 'PATIENT_SPECIALTY_DATE_CONFLICT'
        : 'PATIENT_TIME_CONFLICT',
      'La reserva se superpone con otra cita o supera el límite de la especialidad.',
    );
  }
  const appointmentId = randomUUID();
  await tx.appointment.create({
    data: {
      id: appointmentId,
      patientId: request.patientId,
      state: 'CONFIRMED',
      version: 1,
      modality: request.modality,
      channel: request.channel,
      createdAt: now,
      demoTermsAccepted: request.modality === 'PARTICULAR' ? true : null,
      referralId: request.referral?.id,
    },
  });
  const assignment = await addAssignment(context, appointmentId, 1, slot);
  await tx.appointmentOccupancy.create({
    data: {
      appointmentId,
      assignmentId: assignment.id,
      patientId: request.patientId,
      slotId: slot.id,
      specialtyId: slot.specialtyId,
      localDate: slot.localDate,
      startsAt: slot.startsAt,
      endsAt: slot.endsAt,
    },
  });
  const sourceEvent = await tx.appointmentEvent.create({
    data: {
      id: randomUUID(),
      appointmentId,
      kind: 'CONFIRMED',
      toAssignmentId: assignment.id,
      actorAccountId: request.actorAccountId,
      correlationId: resolveCorrelationId(),
      recordedAt: now,
    },
  });
  if (request.modality !== 'REFERRED')
    await captureNotificationSource(context, context.sourceCapture, sourceEvent.id);
  return {
    appointmentId,
    assignmentId: assignment.id,
    ticketId: assignment.ticket.id,
    version: 1,
    outcome: 'CONFIRMED',
  } as const;
}

export async function ownTicket(
  tx: Tx,
  patientId: string,
  appointmentId: string,
  ticketId: string,
  now: Date,
) {
  const ticket = await tx.appointmentTicket.findFirst({
    where: { id: ticketId, assignment: { appointmentId, appointment: { patientId } } },
    include: { assignment: { include: { occupancies: { select: { assignmentId: true } } } } },
  });
  if (!ticket) throw missingAppointment();
  const a = ticket.assignment;
  const active = a.occupancies.length > 0;
  const [impact] = active
    ? await tx.$queryRaw<{ pending: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM appointment_impacts
      WHERE appointment_id=${appointmentId}::uuid AND assignment_id=${a.id}::uuid AND resolved_at IS NULL) AS pending
  `
    : [];
  const attendable =
    active &&
    !impact?.pending &&
    !(await hasPendingExpiryReconciliation(tx, a.recordedAt, a.startsAt, now)) &&
    (await isSlotAttendable(tx, a.slotId, now));
  return {
    id: ticket.id,
    appointmentId,
    assignmentId: a.id,
    slotId: a.slotId,
    startsAt: a.startsAt.toISOString(),
    endsAt: a.endsAt.toISOString(),
    localDate: a.localDate.toISOString().slice(0, 10),
    specialty: ticket.specialtyName,
    establishment: ticket.establishmentName,
    issuedAt: ticket.issuedAt.toISOString(),
    validity: attendable ? 'CURRENT' : active ? 'AFFECTED' : 'HISTORICAL',
    canPresent: attendable,
  };
}
