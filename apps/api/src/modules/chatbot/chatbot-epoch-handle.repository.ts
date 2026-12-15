import { chatbotDb, chatbotTransaction } from './chatbot-sql-deadline.js';
import { randomBytes } from 'node:crypto';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import type { ChatbotHandleResourceType } from '../../generated/prisma/client.js';

export type DbClient = PrismaClient | Prisma.TransactionClient;

const HANDLE_PREFIX: Record<ChatbotHandleResourceType, string> = {
  SLOT: 'slot',
  APPOINTMENT: 'appt',
  REFERRAL: 'ref',
};

export const OPAQUE_HANDLE_TTL_SECONDS = 300;
const MAX_HANDLE_COLLISION_RETRIES = 5;

export interface ResolvedOpaqueHandle {
  handleToken: string;
  resourceType: ChatbotHandleResourceType;
  resourceId: string;
  sessionEpoch: bigint;
  expiresAt: Date;
}

/**
 * Coordinates `chatbot_session_epochs` (FOR UPDATE anti-race serialization) and
 * `chatbot_opaque_handles` (non-authorizing multi-replica handles, TTL 300s).
 * Cites `data-model.md`: `chatbot_session_epochs.{session_id,epoch,updated_at}` and
 * `chatbot_opaque_handles.{handle_token,actor_account_id,session_id,session_epoch,resource_type,resource_id,created_at,expires_at}`.
 */
export class ChatbotEpochHandleRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async lockAndGetEpoch(tx: Prisma.TransactionClient, sessionId: string): Promise<bigint> {
    await tx.$executeRaw`
      INSERT INTO chatbot_session_epochs (session_id, epoch, updated_at)
      VALUES (${sessionId}::uuid, 1, now())
      ON CONFLICT (session_id) DO NOTHING
    `;
    const rows = await tx.$queryRaw<Array<{ epoch: bigint }>>`
      SELECT epoch
      FROM chatbot_session_epochs
      WHERE session_id = ${sessionId}::uuid
      FOR UPDATE
    `;
    return rows[0]?.epoch ?? 1n;
  }

  async getCurrentEpoch(sessionId: string): Promise<bigint> {
    const row = await chatbotTransaction(this.prisma, (tx) =>
      tx.chatbotSessionEpoch.findUnique({
        where: { sessionId },
        select: { epoch: true },
      }),
    );
    return row?.epoch ?? 1n;
  }

  /**
   * Atomically increments `chatbot_session_epochs.epoch`, invalidates all `PENDING` drafts
   * (purging `params_json = NULL`), and deletes all opaque handles for the session.
   */
  async incrementEpochAndClearSession(sessionId: string): Promise<bigint> {
    return chatbotTransaction(this.prisma, async (tx) => {
      const current = await this.lockAndGetEpoch(tx, sessionId);
      const next = current + 1n;
      await tx.$executeRaw`
        UPDATE chatbot_session_epochs
        SET epoch = ${next}, updated_at = now()
        WHERE session_id = ${sessionId}::uuid
      `;
      await tx.$executeRaw`
        UPDATE chatbot_action_drafts
        SET status = 'INVALIDATED'::"ChatbotDraftStatus",
            params_json = NULL,
            invalidated_at = now()
        WHERE session_id = ${sessionId}::uuid
          AND status = 'PENDING'::"ChatbotDraftStatus"
      `;
      await tx.$executeRaw`
        DELETE FROM chatbot_opaque_handles
        WHERE session_id = ${sessionId}::uuid
      `;
      return next;
    });
  }

  async issueHandle(params: {
    actorAccountId: string;
    sessionId: string;
    expectedEpoch: bigint;
    resourceType: ChatbotHandleResourceType;
    resourceId: string;
  }): Promise<string | null> {
    return chatbotTransaction(this.prisma, async (tx) => {
      const currentEpoch = await this.lockAndGetEpoch(tx, params.sessionId);
      if (currentEpoch !== params.expectedEpoch) {
        return null;
      }
      const prefix = HANDLE_PREFIX[params.resourceType];
      for (let attempt = 0; attempt < MAX_HANDLE_COLLISION_RETRIES; attempt++) {
        const token = `${prefix}_${randomBytes(4).toString('hex')}`;
        const inserted = await tx.$executeRaw`
          INSERT INTO chatbot_opaque_handles (
            handle_token,
            actor_account_id,
            session_id,
            session_epoch,
            resource_type,
            resource_id,
            created_at,
            expires_at
          )
          VALUES (
            ${token},
            ${params.actorAccountId}::uuid,
            ${params.sessionId}::uuid,
            ${currentEpoch},
            ${params.resourceType}::"ChatbotHandleResourceType",
            ${params.resourceId}::uuid,
            now(),
            now() + INTERVAL '5 minutes'
          )
          ON CONFLICT (handle_token) DO NOTHING
        `;
        if (inserted === 1) {
          return token;
        }
      }
      throw new Error('CHATBOT_HANDLE_COLLISION_EXHAUSTED');
    });
  }

  async resolveHandle(params: {
    handleToken: string;
    actorAccountId: string;
    sessionId: string;
    resourceType?: ChatbotHandleResourceType;
  }): Promise<ResolvedOpaqueHandle | null> {
    if (!/^(slot|appt|ref)_[0-9a-f]{8}$/.test(params.handleToken)) {
      return null;
    }
    const rows = await chatbotDb(this.prisma).$queryRaw<
      Array<{
        handle_token: string;
        resource_type: ChatbotHandleResourceType;
        resource_id: string;
        session_epoch: bigint;
        expires_at: Date;
      }>
    >`
      SELECT h.handle_token, h.resource_type, h.resource_id, h.session_epoch, h.expires_at
      FROM chatbot_opaque_handles h
      INNER JOIN chatbot_session_epochs e ON e.session_id = h.session_id
      WHERE h.handle_token = ${params.handleToken}
        AND h.actor_account_id = ${params.actorAccountId}::uuid
        AND h.session_id = ${params.sessionId}::uuid
        AND h.session_epoch = e.epoch
        AND h.expires_at > now()
      LIMIT 1
    `;
    const row = rows[0];
    if (!row) return null;
    if (params.resourceType && row.resource_type !== params.resourceType) {
      return null;
    }
    return {
      handleToken: row.handle_token,
      resourceType: row.resource_type,
      resourceId: row.resource_id,
      sessionEpoch: row.session_epoch,
      expiresAt: row.expires_at,
    };
  }
}
