import { randomUUID } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import type { EligibilityBarrier } from '../../shared/notifications/eligibility-barrier.js';
import {
  captureNotificationSource,
  type NotificationSourceCapturePort,
} from '../../shared/notifications/source-capture.port.js';
import { resolveCorrelationId } from '../../shared/observability/correlation.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import { schedulingEligibility } from '../medical-schedules/availability.service.js';

type Tx = Prisma.TransactionClient;
type Impacted = { appointmentId: string; assignmentId: string };

export async function currentAttendableAppointments(tx: Tx, now: Date): Promise<Impacted[]> {
  return tx.$queryRaw<Impacted[]>`
    ${schedulingEligibility(now, 'care')}
    SELECT o.appointment_id AS "appointmentId", o.assignment_id AS "assignmentId"
    FROM appointment_occupancies o JOIN candidates c ON c.id = o.slot_id
    WHERE c.valid AND o.starts_at > ${now}
  `;
}

export async function registerAppointmentImpacts(
  tx: Tx,
  audit: AuditRepository,
  before: Impacted[],
  options: {
    now: Date;
    actorAccountId: string;
    cause: 'AGENDA' | 'CATALOGO' | 'CAPACIDAD' | 'POLITICA';
    key: string;
    barrier: EligibilityBarrier;
    sourceCapture?: NotificationSourceCapturePort;
  },
) {
  if (!before.length) return;
  const after = new Set(
    (await currentAttendableAppointments(tx, options.now)).map((row) => row.assignmentId),
  );
  const correlationId = resolveCorrelationId();
  for (const row of before.filter(({ assignmentId }) => !after.has(assignmentId))) {
    const inserted = await tx.$executeRaw`
      INSERT INTO appointment_impacts (id,appointment_id,assignment_id,cause_kind,cause_key,effective_at,detected_at)
      VALUES (${randomUUID()}::uuid,${row.appointmentId}::uuid,${row.assignmentId}::uuid,
        ${options.cause}::"AppointmentImpactCause",${options.key},${options.now},${options.now})
      ON CONFLICT DO NOTHING
    `;
    if (!inserted) continue;
    const eventId = randomUUID();
    await tx.appointmentEvent.create({
      data: {
        id: eventId,
        appointmentId: row.appointmentId,
        kind: 'IMPACT_OPENED',
        fromAssignmentId: row.assignmentId,
        actorAccountId: options.actorAccountId,
        reasonCode: 'SCHEDULE_IMPACT',
        recordedAt: options.now,
        correlationId,
      },
    });
    await captureNotificationSource(
      { tx, barrier: options.barrier },
      options.sourceCapture,
      eventId,
    );
    await audit.recordSuccessInTransaction(tx, {
      action: 'APPOINTMENT_IMPACT_OPENED',
      targetResource: 'appointment',
      targetId: row.appointmentId,
      actorAccountId: options.actorAccountId,
      reasonCode: 'SCHEDULE_IMPACT',
      correlationId,
      metadata: { scope: 'appointments' },
    });
  }
}
