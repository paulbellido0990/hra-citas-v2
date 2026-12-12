import { chatbotTransaction, withChatbotDeadline } from './chatbot-sql-deadline.js';
import type { PrismaClient } from '../../generated/prisma/client.js';

export interface ChatbotPurgeResult {
  expiredHandlesDeleted: number;
  expiredDraftsPurged: number;
  oldDispatchLogsDeleted: number;
}

/**
 * Purges ephemeral SPEC-012 operational rows without destroying minimal idempotency
 * evidence on CONSUMED drafts (`params_json` is already NULL on terminal states).
 */
export class ChatbotPurgeService {
  constructor(private readonly prisma: PrismaClient) {}

  async purgeExpiredOperationalData(): Promise<ChatbotPurgeResult> {
    return withChatbotDeadline(performance.now() + 1000, () =>
      chatbotTransaction(this.prisma, async (tx) => {
        const expiredHandlesDeleted = await tx.$executeRaw`
      WITH expired AS (SELECT handle_token FROM chatbot_opaque_handles
        WHERE expires_at <= clock_timestamp() ORDER BY expires_at LIMIT 500 FOR UPDATE SKIP LOCKED)
      DELETE FROM chatbot_opaque_handles WHERE handle_token IN (SELECT handle_token FROM expired)
    `;

        const expiredDraftsPurged = await tx.$executeRaw`
      WITH expired AS (SELECT id FROM chatbot_action_drafts
        WHERE status='PENDING'::"ChatbotDraftStatus" AND expires_at <= clock_timestamp()
        ORDER BY expires_at LIMIT 500 FOR UPDATE SKIP LOCKED)
      UPDATE chatbot_action_drafts
      SET status = 'EXPIRED'::"ChatbotDraftStatus",
          params_json = NULL
      WHERE id IN (SELECT id FROM expired)
    `;

        const oldDispatchLogsDeleted = await tx.$executeRaw`
      WITH expired AS (SELECT d.id FROM chatbot_quota_dispatch_log d
        WHERE COALESCE(d.dispatched_at,d.reserved_at) < clock_timestamp() - INTERVAL '24 hours'
          AND NOT EXISTS (SELECT 1 FROM chatbot_concurrency_leases l WHERE l.lease_id=d.lease_id AND l.state<>'AVAILABLE')
        ORDER BY d.reserved_at LIMIT 500 FOR UPDATE SKIP LOCKED)
      DELETE FROM chatbot_quota_dispatch_log WHERE id IN (SELECT id FROM expired)
    `;

        return {
          expiredHandlesDeleted,
          expiredDraftsPurged,
          oldDispatchLogsDeleted,
        };
      }),
    );
  }
}
