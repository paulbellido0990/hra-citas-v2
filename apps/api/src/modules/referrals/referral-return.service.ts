import type { AppointmentState, Prisma, Referral } from '../../generated/prisma/client.js';
import { projectReturn } from './referral-identity.js';
import { HttpError } from '../../shared/http/errors.js';
import { referralTransition } from './referral-intake.service.js';
import { assertReferralVersion } from './referral-review.service.js';
import { evidenceError, inspectReferralScheduling } from './referral-scheduling.service.js';

type Tx = Prisma.TransactionClient;
type ReturnOutcome = Extract<AppointmentState, 'ATTENDED' | 'NO_SHOW'>;
export const closureReason = 'ADMINISTRATIVE_FOLLOWUP_COMPLETED';

function invalidReturn() {
  return new HttpError(
    409,
    'REFERRAL_STATE_CONFLICT',
    'La referencia requiere un resultado de cita registrado y un retorno válido.',
  );
}

export async function terminalAppointmentForReturn(tx: Tx, referralId: string) {
  const history = await inspectReferralScheduling(tx, referralId);
  if (history.inconsistent) throw evidenceError();
  if (history.pending)
    throw new HttpError(
      409,
      'REFERRAL_SCHEDULING_PENDING',
      'Hay una programación pendiente de comprobación.',
    );
  const appointment = history.appointments.find(({ state }) => state !== 'CANCELLED');
  if (!appointment || !['ATTENDED', 'NO_SHOW'].includes(appointment.state)) throw invalidReturn();
  const outcome = appointment.state as ReturnOutcome;
  if (
    !(await tx.appointmentEvent.findFirst({
      where: { appointmentId: appointment.id, kind: outcome },
      select: { id: true },
    }))
  ) {
    throw evidenceError();
  }
  return { id: appointment.id, outcome };
}

async function writeEvent(
  tx: Tx,
  referral: Referral,
  now: Date,
  actorAccountId: string,
  correlationId: string,
  close: boolean,
) {
  const state = close ? 'CLOSED' : 'ACCEPTED';
  const updated = await tx.referral.update({
    where: { id: referral.id },
    data: { state, version: { increment: 1 } },
  });
  await tx.referralEvent.create({
    data: {
      referralId: referral.id,
      sequence: updated.version,
      revisionId: referral.currentRevisionId,
      actorAccountId,
      fromState: 'ACCEPTED',
      toState: state,
      action: close ? 'CLOSE' : 'RECORD_RETURN',
      occurredAt: now,
      correlationId,
      reasonCode: close ? closureReason : undefined,
    },
  });
  return updated;
}

export async function recordReferralReturn(
  tx: Tx,
  referral: Referral,
  expectedVersion: number,
  now: Date,
  actor: string,
  correlationId: string,
) {
  assertReferralVersion(referral, expectedVersion, 'ACCEPTED');
  const appointment = await terminalAppointmentForReturn(tx, referral.id);
  if (await tx.referralReturn.findUnique({ where: { referralId: referral.id } }))
    throw invalidReturn();
  const returned = await tx.referralReturn.create({
    data: {
      referralId: referral.id,
      appointmentId: appointment.id,
      outcome: appointment.outcome,
      recordedBy: actor,
      recordedAt: now,
    },
  });
  const updated = await writeEvent(tx, referral, now, actor, correlationId, false);
  return {
    status: 201 as const,
    body: projectReturn(returned, updated.version),
    targetId: referral.id,
  };
}

export async function closeReferral(
  tx: Tx,
  referral: Referral,
  expectedVersion: number,
  now: Date,
  actor: string,
  correlationId: string,
) {
  assertReferralVersion(referral, expectedVersion, 'ACCEPTED');
  const appointment = await terminalAppointmentForReturn(tx, referral.id);
  const returned = await tx.referralReturn.findUnique({ where: { referralId: referral.id } });
  if (
    !returned ||
    returned.appointmentId !== appointment.id ||
    returned.outcome !== appointment.outcome ||
    !(await tx.referralEvent.findFirst({
      where: { referralId: referral.id, action: 'RECORD_RETURN' },
      select: { id: true },
    }))
  ) {
    throw invalidReturn();
  }
  const updated = await writeEvent(tx, referral, now, actor, correlationId, true);
  return {
    status: 200 as const,
    body: referralTransition(updated),
    reasonCode: closureReason,
    targetId: referral.id,
  };
}
