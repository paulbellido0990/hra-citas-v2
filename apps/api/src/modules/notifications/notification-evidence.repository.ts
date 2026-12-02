import { randomUUID } from 'node:crypto';
import type { Client, PoolClient } from 'pg';
import { z } from 'zod';
import type {
  NotificationAcceptanceCertainty,
  NotificationReason,
  NotificationState,
  Prisma,
} from '../../generated/prisma/client.js';
import type { AuditRepository } from '../audit/audit.repository.js';

const actionSchema = z.enum([
  'NOTIFICATION_PREPARED',
  'NOTIFICATION_CAPTURE_ACCEPTED',
  'NOTIFICATION_SUPPRESSED',
  'NOTIFICATION_OUTCOME_UNKNOWN',
  'NOTIFICATION_RECOVERY_REQUESTED',
  'NOTIFICATION_RECOVERY_RESOLVED',
]);
const metadataSchema = z.strictObject({
  budgetUsed: z.number().int().min(0).max(3).optional(),
  ordinal: z.number().int().min(1).max(3).optional(),
  digestFormat: z.literal('spec007/revalidation/v1').optional(),
  keyGeneration: z
    .string()
    .regex(/^[a-f0-9]{16}$/)
    .optional(),
  sourceDecision: z.enum(['ELIGIBLE', 'INELIGIBLE']).optional(),
});
type EvidenceInput = {
  notificationId?: string | null;
  attemptId?: string | null;
  action: z.infer<typeof actionSchema>;
  actorAccountId?: string | null;
  correlationId: string;
  reason: NotificationReason;
  previousState?: NotificationState | null;
  newState?: NotificationState | null;
  certainty: NotificationAcceptanceCertainty;
  metadata?: Record<string, unknown>;
};

function normalized(input: EvidenceInput) {
  const action = actionSchema.parse(input.action);
  const correlationId = z.uuid().parse(input.correlationId);
  if (action === 'NOTIFICATION_PREPARED' && input.actorAccountId)
    throw new Error('Preparation audit actor must be system/null.');
  return {
    id: randomUUID(),
    notificationId: input.notificationId ?? null,
    attemptId: input.attemptId ?? null,
    action,
    actorAccountId: input.actorAccountId ?? null,
    correlationId,
    normalizedReason: input.reason,
    previousState: input.previousState ?? null,
    newState: input.newState ?? null,
    certainty: input.certainty,
    safeMetadata: metadataSchema.parse(input.metadata ?? {}),
  };
}

/** Append-only evidence and audit share the transaction; failures propagate and prevent commit. */
export class NotificationEvidenceRepository {
  constructor(private readonly audit: AuditRepository) {}

  async record(tx: Prisma.TransactionClient, input: EvidenceInput) {
    const data = normalized(input);
    await tx.notificationEvidence.create({ data });
    await this.audit.recordSuccessInTransaction(tx, {
      action: data.action,
      actorAccountId: data.actorAccountId,
      targetResource: 'administrative_notification',
      targetId: data.notificationId,
      correlationId: data.correlationId,
      reasonCode: data.normalizedReason,
      metadata: { scope: 'notifications' },
    });
    return data.id;
  }

  async recordPg(tx: Client | PoolClient, input: EvidenceInput) {
    const d = normalized(input);
    await tx.query(
      `INSERT INTO notification_evidence
      (id,notification_id,attempt_id,action,actor_account_id,occurred_at,correlation_id,normalized_reason,previous_state,new_state,certainty,safe_metadata)
      VALUES($1,$2,$3,$4,$5,clock_timestamp(),$6,$7,$8,$9,$10,$11::jsonb)`,
      [
        d.id,
        d.notificationId,
        d.attemptId,
        d.action,
        d.actorAccountId,
        d.correlationId,
        d.normalizedReason,
        d.previousState,
        d.newState,
        d.certainty,
        JSON.stringify(d.safeMetadata),
      ],
    );
    await this.audit.recordPgSuccessInTransaction(tx, {
      action: d.action,
      actorAccountId: d.actorAccountId,
      targetResource: 'administrative_notification',
      targetId: d.notificationId,
      correlationId: d.correlationId,
      reasonCode: d.normalizedReason,
      metadata: { scope: 'notifications' },
    });
    return d.id;
  }
}
