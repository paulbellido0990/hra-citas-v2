import { createHash, createHmac } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  AiAdapterClient,
  INTERNAL_RESPONSE_VERSION,
} from '../../src/modules/chatbot/ai-adapter.client.js';
import { ChatbotQuotaRepository } from '../../src/modules/chatbot/chatbot-quota.repository.js';
import { startSpec012AiLab, LAB_AI_INTERNAL_SECRET } from '../support/spec012-ai-lab.js';

it('EST-012-01 preserves the original SQL lease for every authenticated but insufficient rejection', async () => {
  const lab = await startSpec012AiLab();
  try {
    const quota = new ChatbotQuotaRepository(lab.db.prisma);
    const lease = await quota.reserveBeforeDispatch({
      dailyLimit: 20,
      rpmLimit: 5,
      tpmLimit: 20000,
      maxConcurrency: 2,
      reservedTokens: 5120,
      holderReplica: 'est012-original',
      deadlineMs: 10000,
    });
    expect(lease.admitted).toBe(true);
    if (!lease.admitted) throw new Error('Original admission missing');
    for (const code of [
      'INTERNAL_REPLAY_DETECTED',
      'INTERNAL_CLOCK_ANOMALY',
      'INTERNAL_STARTUP_QUARANTINE',
      'INTERNAL_DEADLINE_INVALID',
      'INTERNAL_VALIDATION_ERROR',
    ]) {
      const client = new AiAdapterClient({
        baseUrl: 'http://127.0.0.1:8012',
        internalSecret: LAB_AI_INTERNAL_SECRET,
        maxHttpTimeoutMs: 10000,
        fetchImpl: async (url, init) => {
          if (String(url).endsWith('/health')) return new Response('{}');
          const headers = init!.headers as Record<string, string>;
          const raw = JSON.stringify({
            code,
            message: 'Rejection is not original completion',
            dispatchStatus: 'NOT_DISPATCHED',
          });
          const signature = createHmac('sha256', LAB_AI_INTERNAL_SECRET)
            .update(
              [
                INTERNAL_RESPONSE_VERSION,
                '503',
                headers['x-correlation-id'],
                headers['x-hra-internal-nonce'],
                'NOT_DISPATCHED',
                createHash('sha256').update(raw).digest('hex'),
                createHash('sha256')
                  .update(init!.body as Buffer)
                  .digest('hex'),
              ].join('\n'),
            )
            .digest('hex');
          return new Response(raw, {
            status: 503,
            headers: { 'x-hra-internal-response-signature': signature },
          });
        },
      });
      const result = await client.invokeTurn({
        payload: {
          locale: 'es',
          reconstructedQuery: {
            administrativeTopic: 'FAQ',
            normalizedTerms: ['citas'],
            validatedParams: {},
          },
          allowedTools: ['get_help_article'],
          allowedOpaqueHandles: [],
        },
        correlationId: 'est012-original-lease',
        remainingTurnBudgetMs: 12000,
      });
      expect(result.dispatchStatus, code).toBe('DISPATCH_UNCERTAIN');
      await quota.finalizeLease({
        slotNo: lease.slotNo,
        leaseId: lease.leaseId,
        dispatchLogId: lease.dispatchLogId,
        authenticated: result.authenticated,
        dispatchStatus: result.dispatchStatus,
      });
      const row = await lab.db.prisma.chatbotConcurrencyLease.findUniqueOrThrow({
        where: { slotNo: lease.slotNo },
      });
      expect(row.state, code).toBe('UNCERTAIN');
      expect(row.leaseId, code).toBe(lease.leaseId);
    }
  } finally {
    await lab.cleanup();
  }
}, 60000);
