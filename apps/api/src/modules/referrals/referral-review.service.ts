import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma, Referral, ReferralState } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import { forbiddenAccess } from '../access-control/rbac-policy.js';
import {
  checkReferralSource,
  dateAndSource,
  makeReferralCursor,
  parseReferralCursor,
  projectReferralRevision,
  referralTransition,
} from './referral-intake.service.js';

export function canReviewVersion(actorId: string, preparerIds: readonly string[]) {
  return !preparerIds.includes(actorId);
}

const expectedVersion = z.number().int().min(1);
export const reviewVersion = z.strictObject({ expectedVersion });
export const observationInput = reviewVersion.extend({
  reasonCode: z.enum(['ADMINISTRATIVE_INFORMATION_INCOMPLETE', 'IDENTITY_ERROR']),
});
export const correctionInput = reviewVersion.extend({
  ...dateAndSource,
  reasonCode: z.literal('ADMINISTRATIVE_INFORMATION_CORRECTED'),
});
export const decisionInput = z.discriminatedUnion('decision', [
  reviewVersion.extend({
    decision: z.literal('ACCEPT'),
    reasonCode: z.literal('ADMINISTRATIVE_REQUIREMENTS_MET'),
  }),
  reviewVersion.extend({
    decision: z.literal('REJECT'),
    reasonCode: z.literal('ADMINISTRATIVE_REQUIREMENTS_NOT_MET'),
  }),
]);

type Tx = Prisma.TransactionClient;
type Action = 'START_REVIEW' | 'OBSERVE' | 'CORRECT' | 'RESUBMIT' | 'DECIDE';
export type ReviewInput =
  | z.infer<typeof reviewVersion>
  | z.infer<typeof observationInput>
  | z.infer<typeof correctionInput>
  | z.infer<typeof decisionInput>;

export async function authorizeReviewer(tx: Tx, referral: Referral, actorId: string) {
  const received = await tx.referralRevision.findUniqueOrThrow({
    where: { referralId_ordinal: { referralId: referral.id, ordinal: 1 } },
    select: { recordedBy: true },
  });
  const corrected = await tx.referralEvent.findFirst({
    where: { referralId: referral.id, revisionId: referral.currentRevisionId, action: 'CORRECT' },
    select: { sequence: true },
  });
  let preparation = [received.recordedBy];
  if (corrected) {
    const observed = await tx.referralEvent.findFirst({
      where: { referralId: referral.id, action: 'OBSERVE', sequence: { lt: corrected.sequence } },
      orderBy: { sequence: 'desc' },
      select: { sequence: true },
    });
    const preparers = await tx.referralEvent.findMany({
      where: {
        referralId: referral.id,
        action: 'CORRECT',
        sequence: { gt: observed?.sequence ?? 1, lte: corrected.sequence },
      },
      select: { actorAccountId: true },
    });
    preparation = [...preparation, ...preparers.map(({ actorAccountId }) => actorAccountId)];
  }
  if (!canReviewVersion(actorId, preparation)) throw forbiddenAccess();
}

export function assertReferralVersion(referral: Referral, version: number, state: ReferralState) {
  if (referral.version !== version) {
    throw new HttpError(
      409,
      'VERSION_CONFLICT',
      'La referencia cambió. Consulta su versión actual.',
    );
  }
  if (referral.state !== state) {
    throw new HttpError(
      409,
      'REFERRAL_STATE_CONFLICT',
      'El estado actual no permite esta operación.',
    );
  }
}

const requiredState = {
  START_REVIEW: 'RECEIVED',
  OBSERVE: 'IN_REVIEW',
  CORRECT: 'OBSERVED',
  RESUBMIT: 'OBSERVED',
  DECIDE: 'IN_REVIEW',
} as const;

export async function reviewReferral(
  tx: Tx,
  referral: Referral,
  action: Action,
  input: ReviewInput,
  actorId: string,
  now: Date,
  correlationId: string,
) {
  assertReferralVersion(referral, input.expectedVersion, requiredState[action]);
  let toState: ReferralState = referral.state;
  let revisionId = referral.currentRevisionId;
  let identityError = referral.identityError;
  const reasonCode = 'reasonCode' in input ? input.reasonCode : undefined;
  if (action === 'START_REVIEW') toState = 'IN_REVIEW';
  if (action === 'OBSERVE') {
    toState = 'OBSERVED';
    identityError ||= reasonCode === 'IDENTITY_ERROR';
  }
  if (action === 'CORRECT' && 'requestedSpecialtyId' in input) {
    const source = await checkReferralSource(tx, input, referral.establishmentId, now);
    const current = await tx.referralRevision.findUniqueOrThrow({ where: { id: revisionId } });
    revisionId = randomUUID();
    await tx.referralRevision.create({
      data: {
        id: revisionId,
        referralId: referral.id,
        ordinal: current.ordinal + 1,
        recordedBy: actorId,
        recordedAt: now,
        correctionReason: reasonCode,
        ...source,
      },
    });
  }
  if (action === 'RESUBMIT') {
    if (identityError) {
      throw new HttpError(
        409,
        'REFERRAL_IDENTITY_ERROR',
        'El error de identidad impide el reenvío.',
      );
    }
    const observation = await tx.referralEvent.findFirst({
      where: { referralId: referral.id, action: 'OBSERVE' },
      orderBy: { sequence: 'desc' },
      select: { revisionId: true },
    });
    if (!observation || observation.revisionId === revisionId) {
      throw new HttpError(
        409,
        'REFERRAL_STATE_CONFLICT',
        'Registra una corrección antes de reenviar.',
      );
    }
    toState = 'IN_REVIEW';
  }
  const event = 'decision' in input ? input.decision : action;
  if (event === 'ACCEPT' || event === 'REJECT')
    toState = event === 'ACCEPT' ? 'ACCEPTED' : 'REJECTED';
  const record = await tx.referral.update({
    where: { id: referral.id },
    data: {
      state: toState,
      version: { increment: 1 },
      currentRevisionId: revisionId,
      identityError,
    },
  });
  await tx.referralEvent.create({
    data: {
      referralId: record.id,
      sequence: record.version,
      revisionId,
      actorAccountId: actorId,
      fromState: referral.state,
      toState,
      action: event,
      reasonCode,
      occurredAt: now,
      correlationId,
    },
  });
  return {
    status: 200 as const,
    body: referralTransition(record),
    targetId: record.id,
    reasonCode,
  };
}

export async function loadReferralHistory(
  tx: Tx,
  id: string,
  establishmentId: string,
  actorId: string,
  key: string,
  options: { cursor?: string; limit: number },
) {
  const record = await tx.referral.findFirst({
    where: { id, establishmentId },
    select: { id: true },
  });
  if (!record) throw new HttpError(404, 'NOT_FOUND', 'Referencia no encontrada.');
  const binding = ['history', actorId, establishmentId, id];
  const anchor = options.cursor ? parseReferralCursor(options.cursor, binding, key) : undefined;
  if (anchor !== undefined && typeof anchor !== 'number') {
    throw new HttpError(400, 'INVALID_CURSOR', 'El cursor no corresponde a la consulta.');
  }
  const rows = await tx.referralEvent.findMany({
    where: { referralId: id, sequence: anchor === undefined ? undefined : { lt: anchor } },
    orderBy: { sequence: 'desc' },
    include: { revision: true },
    take: options.limit + 1,
  });
  const items = rows.slice(0, options.limit).map((row) => ({
    sequence: row.sequence,
    action: row.action,
    occurredAt: row.occurredAt.toISOString(),
    actorAccountId: row.actorAccountId,
    fromState: row.fromState,
    toState: row.toState,
    reasonCode: row.reasonCode,
    revision: projectReferralRevision(row.revision),
  }));
  return {
    items,
    nextCursor:
      rows.length > options.limit
        ? makeReferralCursor(items[options.limit - 1]!.sequence, binding, key)
        : null,
  };
}
