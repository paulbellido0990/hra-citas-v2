import type { Prisma } from '../../generated/prisma/client.js';
import type { NotificationType } from '../../generated/prisma/client.js';
import type { EligibilityBarrier } from './eligibility-barrier.js';
import { assertEligibilityBarrier } from './eligibility-barrier.js';
import { HttpError } from '../http/errors.js';

export interface SourceCaptureContext {
  tx: Prisma.TransactionClient;
  barrier: EligibilityBarrier;
}

/** Domain owns event identity/time. Implementation is composed at the application boundary. */
export interface NotificationSourceCapturePort {
  capture(context: SourceCaptureContext, sourceEventId: string): Promise<void>;
}

export async function captureNotificationSource(
  context: SourceCaptureContext,
  port: NotificationSourceCapturePort | undefined,
  eventId: string,
) {
  assertEligibilityBarrier(context.tx, context.barrier);
  if (port) {
    await port.capture(context, eventId);
    return;
  }
  const [schema] = await context.tx.$queryRaw<
    { available: boolean }[]
  >`SELECT to_regclass('public.notification_mechanism_states') IS NOT NULL AS available`;
  if (schema?.available) {
    const active = await context.tx.notificationMechanismState.findUnique({
      where: { id: 1 },
      select: { enabled: true },
    });
    if (active?.enabled)
      throw new HttpError(
        503,
        'NOTIFICATION_SOURCE_UNAVAILABLE',
        'No se pudo conservar la evidencia administrativa del evento.',
      );
  }
}

export type NotificationPertinenceInput = {
  type: NotificationType;
  appointmentId: string;
  assignmentId: string;
  referralId: string | null;
  schedulingAttemptId?: string | null;
  referralCoherence?: Prisma.Sql;
  at: Prisma.Sql;
};
export type NotificationPertinenceSql = (input: NotificationPertinenceInput) => Prisma.Sql;
