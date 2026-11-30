import { Prisma } from '../../generated/prisma/client.js';
import { ownTicket } from './booking.service.js';
import { ownedAppointment } from './lifecycle.service.js';

type Tx = Prisma.TransactionClient;

export async function appointmentDetail(tx: Tx, patient: string, id: string, now: Date) {
  const a = await ownedAppointment(tx, patient, id);
  const t = await ownTicket(tx, patient, a.id, a.ticketId, now);
  const history = await tx.appointmentEvent.findMany({
    where: { appointmentId: a.id },
    orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
    select: { kind: true, recordedAt: true, fromAssignmentId: true, toAssignmentId: true },
  });
  const impacts = await tx.$queryRaw<{ id: string; effectiveAt: Date; resolvedAt: Date | null }[]>`
    SELECT id,effective_at AS "effectiveAt",resolved_at AS "resolvedAt"
    FROM appointment_impacts WHERE appointment_id=${a.id}::uuid ORDER BY effective_at,id
  `;
  return {
    appointment: {
      appointmentId: a.id,
      assignmentId: t.assignmentId,
      slotId: t.slotId,
      startsAt: t.startsAt,
      endsAt: t.endsAt,
      localDate: t.localDate,
      specialty: t.specialty,
      establishment: t.establishment,
      version: a.version,
      modality: a.modality,
      state: a.state,
      channel: a.channel,
      ticketId: t.id,
      impactPending: t.validity === 'AFFECTED',
    },
    history,
    impacts,
  };
}

export async function ownAppointmentPage(
  tx: Tx,
  patient: string,
  now: Date,
  limit: number,
  cursor?: string,
) {
  const anchor = cursor ? await ownedAppointment(tx, patient, cursor) : undefined;
  const items = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM appointments WHERE patient_id=${patient}::uuid
    ${anchor ? Prisma.sql`AND (created_at,id)<(${anchor.createdAt},${anchor.id}::uuid)` : Prisma.empty}
    ORDER BY created_at DESC,id DESC LIMIT ${limit + 1}
  `;
  const page = await Promise.all(
    items
      .slice(0, limit)
      .map(async ({ id }) => (await appointmentDetail(tx, patient, id, now)).appointment),
  );
  return { items: page, nextCursor: items.length > limit ? page.at(-1)!.appointmentId : null };
}
