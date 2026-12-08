import { admissionForPrisma } from '../../shared/db/prisma.js';
import { acquireEligibilityBarrier } from '../../shared/notifications/eligibility-barrier.js';
import {
  captureNotificationSource,
  type NotificationSourceCapturePort,
} from '../../shared/notifications/source-capture.port.js';
import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import { lockSchedulingEstablishment } from '../medical-schedules/scheduling-transaction.js';

type Tx = Prisma.TransactionClient;
const batch = 50;

const gapPredicate = Prisma.sql`
  p.effective_until IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM scheduling_policy_revisions q
    WHERE q.establishment_id=p.establishment_id
      AND q.effective_from<=p.effective_until
      AND (q.effective_until IS NULL OR q.effective_until>p.effective_until)
  )
`;

export async function hasPendingExpiryReconciliation(
  tx: Tx,
  recordedAt: Date,
  startsAt: Date,
  now: Date,
) {
  const [row] = await tx.$queryRaw<{ pending: boolean }[]>`
    SELECT EXISTS(
      SELECT 1 FROM scheduling_policy_revisions p CROSS JOIN appointment_impact_checkpoints c
      WHERE c.scope='HRA' AND ${gapPredicate} AND p.effective_until<=${now}
        AND p.effective_until>=${recordedAt} AND p.effective_until<${startsAt}
        AND (p.effective_until>c.scanned_through OR p.id=c.boundary_revision_id)
    ) AS pending
  `;
  return row?.pending === true;
}

export async function requireExpiryReconciliation(
  tx: Tx,
  recordedAt: Date,
  startsAt: Date,
  now: Date,
) {
  if (await hasPendingExpiryReconciliation(tx, recordedAt, startsAt, now)) {
    throw new HttpError(
      409,
      'IMPACT_RECONCILIATION_PENDING',
      'Está pendiente la revisión de una afectación.',
    );
  }
}

export async function sweepAppointmentImpacts(
  prisma: PrismaClient,
  audit: AuditRepository,
  clock?: () => Date,
  sourceCapture?: NotificationSourceCapturePort,
) {
  const resources = admissionForPrisma(prisma)?.resources;
  const work = () =>
    prisma.$transaction(async (tx) => {
      const barrier = await acquireEligibilityBarrier(tx, 'SHARED');
      await lockSchedulingEstablishment(tx);
      const now =
        clock?.() ?? (await tx.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS now`)[0].now;
      const [state] = await tx.$queryRaw<
        [
          {
            scannedThrough: Date;
            boundaryRevisionId: string | null;
            afterAppointmentId: string | null;
          },
        ]
      >`
      SELECT scanned_through AS "scannedThrough",boundary_revision_id AS "boundaryRevisionId",
        after_appointment_id AS "afterAppointmentId" FROM appointment_impact_checkpoints WHERE scope='HRA'
    `;
      const [boundary] = await tx.$queryRaw<{ id: string; at: Date }[]>`
      SELECT p.id,p.effective_until AS at FROM scheduling_policy_revisions p
      WHERE ${gapPredicate} AND p.effective_until<=${now}
        AND (${state.boundaryRevisionId}::uuid IS NULL AND p.effective_until>${state.scannedThrough}
          OR p.id=${state.boundaryRevisionId}::uuid)
      ORDER BY p.effective_until,p.id LIMIT 1
    `;
      if (!boundary) {
        await tx.$executeRaw`UPDATE appointment_impact_checkpoints SET scanned_through=GREATEST(scanned_through,${now}) WHERE scope='HRA'`;
        return;
      }

      const affected = await tx.$queryRaw<
        { appointmentId: string; assignmentId: string; resolvedAt: Date | null }[]
      >`
      SELECT a.id AS "appointmentId", assignment.id AS "assignmentId", closure.at AS "resolvedAt"
      FROM appointments a
      CROSS JOIN LATERAL (
        SELECT id, starts_at FROM appointment_assignments
        WHERE appointment_id=a.id AND recorded_at<=${boundary.at} ORDER BY ordinal DESC LIMIT 1
      ) assignment
      CROSS JOIN LATERAL (
        SELECT min(recorded_at) AS at FROM appointment_events e
        WHERE e.appointment_id=a.id
          AND (e.kind IN ('CANCELLED','ATTENDED','NO_SHOW')
            OR (e.kind='RESCHEDULED' AND e.from_assignment_id=assignment.id))
      ) closure
      WHERE a.created_at<=${boundary.at} AND assignment.starts_at>${boundary.at}
        AND (closure.at IS NULL OR closure.at>${boundary.at})
        AND (${state.afterAppointmentId}::uuid IS NULL OR a.id>${state.afterAppointmentId}::uuid)
      ORDER BY a.id LIMIT ${batch + 1}
    `;
      const correlationId = randomUUID();
      const page = affected.slice(0, batch);
      for (const row of page) {
        const written = await tx.$executeRaw`
        INSERT INTO appointment_impacts(id,appointment_id,assignment_id,cause_kind,cause_key,effective_at,detected_at,resolved_at)
        VALUES(${randomUUID()}::uuid,${row.appointmentId}::uuid,${row.assignmentId}::uuid,
          'VENCIMIENTO',${boundary.id},${boundary.at},${now},${row.resolvedAt})
        ON CONFLICT DO NOTHING
      `;
        if (!written) continue;
        const eventId = randomUUID();
        await tx.appointmentEvent.create({
          data: {
            id: eventId,
            appointmentId: row.appointmentId,
            kind: 'IMPACT_OPENED',
            fromAssignmentId: row.assignmentId,
            reasonCode: 'SCHEDULE_IMPACT',
            recordedAt: now,
            correlationId,
          },
        });
        await captureNotificationSource({ tx, barrier }, sourceCapture, eventId);
        await audit.recordSuccessInTransaction(tx, {
          action: 'APPOINTMENT_IMPACT_OPENED',
          targetResource: 'appointment',
          targetId: row.appointmentId,
          reasonCode: 'SCHEDULE_IMPACT',
          correlationId,
          metadata: { scope: 'appointments' },
        });
      }
      const next = affected.length > batch ? page.at(-1)!.appointmentId : null;
      await tx.$executeRaw`UPDATE appointment_impact_checkpoints
      SET scanned_through=${next ? state.scannedThrough : boundary.at},
          boundary_revision_id=${next ? boundary.id : null}::uuid,
          after_appointment_id=${next}::uuid
      WHERE scope='HRA'`;
    });
  return resources ? resources.scope('background', work) : work();
}
