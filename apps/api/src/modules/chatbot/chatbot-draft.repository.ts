import { chatbotTransaction } from './chatbot-sql-deadline.js';
import { createHash, randomUUID } from 'node:crypto';
import type {
  ChatbotDraftOperation,
  ChatbotDraftStatus,
  Prisma,
  PrismaClient,
} from '../../generated/prisma/client.js';
import type { ChatbotEpochHandleRepository } from './chatbot-epoch-handle.repository.js';
import type { ValidatedSessionContext } from '../auth/session.service.js';
import { authorizeInTransaction } from '../access-control/transactional-authz.js';
import { appointmentPermission } from '../appointments/appointment-authz.js';

export function sha256CanonicalJson(value: unknown): string {
  const canonical = canonicalize(value);
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalize(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(obj[k])}`).join(',')}}`;
}

export interface CreatedDraftRecord {
  draftId: string;
  operationType: ChatbotDraftOperation;
  paramsSha256: string;
  summarySha256: string;
  expiresAt: Date;
}

export interface LockedDraftRow {
  id: string;
  actor_account_id: string;
  session_id: string;
  session_epoch: bigint;
  operation_type: ChatbotDraftOperation;
  params_json: Record<string, unknown> | null;
  params_sha256: string;
  summary_sha256: string;
  status: ChatbotDraftStatus;
  created_at: Date;
  expires_at: Date;
  consumed_at: Date | null;
  invalidated_at: Date | null;
  idempotency_key: string | null;
  resulting_appointment_id: string | null;
}

/**
 * Manages `chatbot_action_drafts` with `chatbot_session_epochs FOR UPDATE` anti-race
 * serialization, 300s TTL, SHA-256 summary/params integrity, and terminal `params_json = NULL` purge.
 * Cites `data-model.md`: `chatbot_action_drafts.{id,actor_account_id,session_id,session_epoch,operation_type,params_json,params_sha256,summary_sha256,status,created_at,expires_at,consumed_at,invalidated_at,idempotency_key,resulting_appointment_id}`.
 */
export class ChatbotDraftRepository {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly epochHandleRepo: ChatbotEpochHandleRepository,
  ) {}

  async createDraft(params: {
    session: ValidatedSessionContext;
    actorAccountId: string;
    sessionId: string;
    expectedEpoch: bigint;
    operationType: ChatbotDraftOperation;
    normalizedParams: Record<string, unknown>;
    visibleSummary: Record<string, unknown>;
  }): Promise<CreatedDraftRecord | null> {
    const draftId = randomUUID();
    const paramsSha256 = sha256CanonicalJson(params.normalizedParams);
    const summarySha256 = sha256CanonicalJson(params.visibleSummary);

    return chatbotTransaction(this.prisma, async (tx) => {
      await authorizeInTransaction(
        tx,
        { session: params.session },
        params.operationType === 'CONFIRM_APPOINTMENT'
          ? appointmentPermission.bookOwn
          : appointmentPermission.cancelOwn,
        () => new Date(),
        { requireMfa: false },
      );
      const currentEpoch = await this.epochHandleRepo.lockAndGetEpoch(tx, params.sessionId);
      if (currentEpoch !== params.expectedEpoch) {
        return null;
      }

      const rows = await tx.$queryRaw<Array<{ expires_at: Date }>>`
        INSERT INTO chatbot_action_drafts (
          id,
          actor_account_id,
          session_id,
          session_epoch,
          operation_type,
          params_json,
          params_sha256,
          summary_sha256,
          status,
          created_at,
          expires_at
        )
        VALUES (
          ${draftId}::uuid,
          ${params.actorAccountId}::uuid,
          ${params.sessionId}::uuid,
          ${currentEpoch},
          ${params.operationType}::"ChatbotDraftOperation",
          ${JSON.stringify(params.normalizedParams)}::jsonb,
          ${paramsSha256},
          ${summarySha256},
          'PENDING'::"ChatbotDraftStatus",
          now(),
          now() + INTERVAL '5 minutes'
        )
        RETURNING expires_at
      `;

      return {
        draftId,
        operationType: params.operationType,
        paramsSha256,
        summarySha256,
        expiresAt: rows[0]!.expires_at,
      };
    });
  }

  async lockDraftForConfirmation(
    tx: Prisma.TransactionClient,
    draftId: string,
  ): Promise<LockedDraftRow | null> {
    const rows = await tx.$queryRaw<LockedDraftRow[]>`
      SELECT
        id,
        actor_account_id,
        session_id,
        session_epoch,
        operation_type,
        params_json,
        params_sha256,
        summary_sha256,
        status,
        created_at,
        expires_at,
        consumed_at,
        invalidated_at,
        idempotency_key,
        resulting_appointment_id
      FROM chatbot_action_drafts
      WHERE id = ${draftId}::uuid
      FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  async markDraftConsumed(
    tx: Prisma.TransactionClient,
    params: {
      draftId: string;
      idempotencyKey: string;
      resultingAppointmentId: string;
    },
  ): Promise<void> {
    await tx.$executeRaw`
      UPDATE chatbot_action_drafts
      SET status = 'CONSUMED'::"ChatbotDraftStatus",
          params_json = NULL,
          consumed_at = now(),
          idempotency_key = ${params.idempotencyKey},
          resulting_appointment_id = ${params.resultingAppointmentId}::uuid
      WHERE id = ${params.draftId}::uuid
        AND status = 'PENDING'::"ChatbotDraftStatus"
    `;
  }

  async markDraftExpired(tx: Prisma.TransactionClient, draftId: string): Promise<void> {
    await tx.$executeRaw`
      UPDATE chatbot_action_drafts
      SET status = 'EXPIRED'::"ChatbotDraftStatus",
          params_json = NULL
      WHERE id = ${draftId}::uuid
        AND status = 'PENDING'::"ChatbotDraftStatus"
    `;
  }
}
