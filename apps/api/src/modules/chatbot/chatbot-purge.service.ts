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
    const expiredHandlesDeleted = await this.prisma.$executeRaw`
      DELETE FROM chatbot_opaque_handles
      WHERE expires_at <= now()
    `;

    const expiredDraftsPurged = await this.prisma.$executeRaw`
      UPDATE chatbot_action_drafts
      SET status = 'EXPIRED'::"ChatbotDraftStatus",
          params_json = NULL
      WHERE status = 'PENDING'::"ChatbotDraftStatus"
        AND expires_at <= now()
    `;

    const oldDispatchLogsDeleted = await this.prisma.$executeRaw`
      DELETE FROM chatbot_quota_dispatch_log
      WHERE dispatched_at < now() - INTERVAL '24 hours'
    `;

    return {
      expiredHandlesDeleted,
      expiredDraftsPurged,
      oldDispatchLogsDeleted,
    };
  }
}
