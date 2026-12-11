import type {
  ChatbotIntentCode,
  ChatbotOperationalMode,
  ChatbotOutcomeCode,
  Prisma,
  PrismaClient,
} from '../../generated/prisma/client.js';

export interface ChatbotMetricItem {
  metricDateUtc: string;
  intentCode: ChatbotIntentCode;
  operationalMode: ChatbotOperationalMode;
  outcomeCode: ChatbotOutcomeCode;
  usageEstimated: boolean;
  requestCount: number;
  toolCallCount: number;
  avgLatencyMs: number;
  promptTokens: number;
  outputTokens: number;
  thoughtsTokens: number;
}

/**
 * Queries anonymized aggregated chatbot intent metrics (RF-054).
 * Separates real telemetry (`usage_estimated = false`) from estimated telemetry (`true`),
 * bounded to <= 31 days and <= 100 items, with zero PII or clinical content.
 * Cites `data-model.md`: `chatbot_intent_metrics.*`.
 */
export class ChatbotMetricsService {
  constructor(private readonly prisma: PrismaClient) {}

  async queryMetrics(
    input: { fromDate: string; toDate: string; limit: number },
    tx: Prisma.TransactionClient = this.prisma,
  ): Promise<{
    status: number;
    body: { fromDate: string; toDate: string; items: ChatbotMetricItem[] };
  }> {
    const rows = await tx.chatbotIntentMetric.findMany({
      where: {
        metricDateUtc: {
          gte: new Date(`${input.fromDate}T00:00:00.000Z`),
          lte: new Date(`${input.toDate}T00:00:00.000Z`),
        },
      },
      orderBy: [{ metricDateUtc: 'desc' }, { requestCount: 'desc' }],
      take: Math.min(100, Math.max(1, input.limit)),
    });

    const items: ChatbotMetricItem[] = rows.map((r) => ({
      metricDateUtc: r.metricDateUtc.toISOString().slice(0, 10),
      intentCode: r.intentCode,
      operationalMode: r.operationalMode,
      outcomeCode: r.outcomeCode,
      usageEstimated: r.usageEstimated,
      requestCount: r.requestCount,
      toolCallCount: r.toolCallCount,
      avgLatencyMs:
        r.requestCount > 0 ? Number((Number(r.totalLatencyMs) / r.requestCount).toFixed(2)) : 0,
      promptTokens: Number(r.promptTokens),
      outputTokens: Number(r.outputTokens),
      thoughtsTokens: Number(r.thoughtsTokens),
    }));

    return {
      status: 200,
      body: {
        fromDate: input.fromDate,
        toDate: input.toDate,
        items,
      },
    };
  }
}
