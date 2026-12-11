import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { AppEnv } from '../../config/env.js';

export const INTERNAL_CANONICAL_VERSION = 'HRA_AI_INTERNAL_V1' as const;
export const INTERNAL_RESPONSE_VERSION = 'HRA_AI_INTERNAL_RESP_V1' as const;

export type DispatchStatus = 'NOT_DISPATCHED' | 'TERMINAL_PROVIDER_RESPONSE' | 'DISPATCH_UNCERTAIN';

export type AllowedInternalTool =
  | 'get_help_article'
  | 'search_specialties'
  | 'search_available_slots'
  | 'get_my_appointments'
  | 'get_my_referrals'
  | 'draft_appointment';

export interface ReconstructedQueryPayload {
  administrativeTopic:
    | 'SLOTS'
    | 'SPECIALTIES'
    | 'APPOINTMENTS'
    | 'REFERRALS'
    | 'BOOKING_DRAFT'
    | 'FAQ'
    | 'GENERAL_ADMIN';
  normalizedTerms: string[];
  validatedParams: {
    specialtyCode?: string;
    fromDate?: string;
    toDate?: string;
    modality?: 'SIS' | 'PARTICULAR' | 'REFERRED';
    faqCategory?: 'CITAS' | 'REFERENCIAS' | 'PORTAL' | 'HORARIOS' | 'EMERGENCIAS';
    opaqueHandle?: string;
  };
}

export interface InternalTurnRequestPayload {
  locale: 'es' | 'qu';
  reconstructedQuery: ReconstructedQueryPayload;
  allowedOpaqueHandles: string[];
  allowedTools: AllowedInternalTool[];
}

export interface InternalTurnSuccessBody {
  dispatchStatus: DispatchStatus;
  operationalMode: 'stub' | 'gemini';
  modelId: string;
  intentCode:
    | 'FAQ_HELP'
    | 'SEARCH_SPECIALTIES'
    | 'SEARCH_SLOTS'
    | 'MY_APPOINTMENTS'
    | 'MY_REFERRALS'
    | 'DRAFT_BOOKING'
    | 'UNKNOWN';
  proposedToolCall: {
    name: AllowedInternalTool;
    arguments: Record<string, unknown>;
  } | null;
  assistantText: string | null;
  finishReason: 'STOP' | 'MAX_TOKENS' | 'SAFETY';
  usage: {
    promptTokens: number;
    outputTokens: number;
    thoughtsTokens: number;
    totalTokens: number;
    usageEstimated: boolean;
  };
}

export type AiAdapterCallResult =
  | {
      ok: true;
      authenticated: true;
      dispatchStatus: DispatchStatus;
      statusCode: 200;
      body: InternalTurnSuccessBody;
    }
  | {
      ok: false;
      authenticated: boolean;
      dispatchStatus: DispatchStatus;
      statusCode: number;
      errorCode: string;
      message: string;
    };

export function computeInternalRequestSignature(params: {
  secret: string;
  method: string;
  path: string;
  ts: string;
  nonce: string;
  correlationId: string;
  budgetMs: string;
  deadlineEpochMs: string;
  rawBody: Buffer;
}): string {
  const bodyHash = createHash('sha256').update(params.rawBody).digest('hex');
  const canonical = [
    INTERNAL_CANONICAL_VERSION,
    params.method.toUpperCase(),
    params.path,
    params.ts,
    params.nonce,
    params.correlationId,
    params.budgetMs,
    params.deadlineEpochMs,
    bodyHash,
  ].join('\n');
  return createHmac('sha256', params.secret).update(canonical, 'utf8').digest('hex');
}

export function verifyInternalResponseSignature(params: {
  secret: string;
  statusCode: number;
  correlationId: string;
  nonce: string;
  dispatchStatus: string;
  rawBody: Buffer;
  receivedSignature: string | null;
}): boolean {
  if (!params.receivedSignature || !/^[0-9a-f]{64}$/i.test(params.receivedSignature)) {
    return false;
  }
  const bodyHash = createHash('sha256').update(params.rawBody).digest('hex');
  const canonical = [
    INTERNAL_RESPONSE_VERSION,
    String(params.statusCode),
    params.correlationId,
    params.nonce,
    params.dispatchStatus,
    bodyHash,
  ].join('\n');
  const expected = createHmac('sha256', params.secret).update(canonical, 'utf8').digest('hex');
  return timingSafeEqual(
    Buffer.from(expected, 'hex'),
    Buffer.from(params.receivedSignature.toLowerCase(), 'hex'),
  );
}

export interface AiAdapterClientOptions {
  baseUrl: string;
  internalSecret: string;
  maxHttpTimeoutMs: number;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
}

export class AiAdapterClient {
  private readonly baseUrl: string;
  private readonly internalSecret: string;
  private readonly maxHttpTimeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly nowMs: () => number;

  constructor(options: AiAdapterClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.internalSecret = options.internalSecret;
    this.maxHttpTimeoutMs = Math.min(10_000, Math.max(1_500, options.maxHttpTimeoutMs));
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  static fromEnv(env: AppEnv, fetchImpl?: typeof fetch): AiAdapterClient | null {
    if (!env.AI_ASSISTANT_INTERNAL_SECRET) {
      return null;
    }
    return new AiAdapterClient({
      baseUrl: env.AI_ASSISTANT_BASE_URL,
      internalSecret: env.AI_ASSISTANT_INTERNAL_SECRET,
      maxHttpTimeoutMs: env.AI_ASSISTANT_HTTP_TIMEOUT_MS,
      fetchImpl,
    });
  }

  /**
   * Dispatch a single turn to FastAPI with authenticated absolute deadline,
   * zero retries, `redirect: 'error'`, and cryptographic verification of the response
   * binding status, correlationId, nonce, and `dispatchStatus`.
   */
  async invokeTurn(params: {
    payload: InternalTurnRequestPayload;
    correlationId: string;
    remainingTurnBudgetMs: number;
  }): Promise<AiAdapterCallResult> {
    const budgetMs = Math.floor(
      Math.min(this.maxHttpTimeoutMs, params.remainingTurnBudgetMs - 1_000),
    );
    if (budgetMs < 1_500) {
      return {
        ok: false,
        authenticated: true,
        dispatchStatus: 'NOT_DISPATCHED',
        statusCode: 504,
        errorCode: 'TURN_BUDGET_EXHAUSTED',
        message: 'Presupuesto del turno insuficiente antes del despacho.',
      };
    }

    const rawBody = Buffer.from(JSON.stringify(params.payload), 'utf8');
    if (rawBody.byteLength > 16 * 1024) {
      return {
        ok: false,
        authenticated: true,
        dispatchStatus: 'NOT_DISPATCHED',
        statusCode: 413,
        errorCode: 'INTERNAL_PAYLOAD_TOO_LARGE',
        message: 'Carga interna excede 16 KiB.',
      };
    }

    const tsMs = this.nowMs();
    const ts = String(Math.floor(tsMs / 1000));
    const nonce = randomUUID();
    const deadlineEpochMs = String(tsMs + budgetMs);
    const budgetStr = String(budgetMs);
    const path = '/internal/v1/ai/turn';

    const signature = computeInternalRequestSignature({
      secret: this.internalSecret,
      method: 'POST',
      path,
      ts,
      nonce,
      correlationId: params.correlationId,
      budgetMs: budgetStr,
      deadlineEpochMs,
      rawBody,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), budgetMs);
    try {
      const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: 'POST',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          'content-type': 'application/json',
          'x-hra-internal-ts': ts,
          'x-hra-internal-nonce': nonce,
          'x-correlation-id': params.correlationId,
          'x-hra-budget-ms': budgetStr,
          'x-hra-deadline-epoch-ms': deadlineEpochMs,
          'x-hra-internal-signature': signature,
        },
        body: rawBody,
      });

      const respBuf = Buffer.from(await response.arrayBuffer());
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = JSON.parse(respBuf.toString('utf8')) as Record<string, unknown>;
      } catch {
        parsed = null;
      }

      const rawDispatch =
        parsed && typeof parsed.dispatchStatus === 'string' ? parsed.dispatchStatus : '';
      const validDispatch =
        rawDispatch === 'NOT_DISPATCHED' ||
        rawDispatch === 'TERMINAL_PROVIDER_RESPONSE' ||
        rawDispatch === 'DISPATCH_UNCERTAIN';

      const respSig = response.headers.get('x-hra-internal-response-signature');
      const sigOk =
        validDispatch &&
        verifyInternalResponseSignature({
          secret: this.internalSecret,
          statusCode: response.status,
          correlationId: params.correlationId,
          nonce,
          dispatchStatus: rawDispatch,
          rawBody: respBuf,
          receivedSignature: respSig,
        });

      // Guarantee B: Never trust unauthenticated HTTP status or declarative dispatchStatus
      if (!sigOk) {
        return {
          ok: false,
          authenticated: false,
          dispatchStatus: 'DISPATCH_UNCERTAIN',
          statusCode: response.status,
          errorCode: 'INTERNAL_RESPONSE_UNAUTHENTICATED',
          message: 'Respuesta interna sin autenticación válida (tratada como DISPATCH_UNCERTAIN).',
        };
      }

      const dispatchStatus = rawDispatch as DispatchStatus;
      if (response.status === 200 && parsed) {
        return {
          ok: true,
          authenticated: true,
          dispatchStatus,
          statusCode: 200,
          body: parsed as unknown as InternalTurnSuccessBody,
        };
      }

      return {
        ok: false,
        authenticated: true,
        dispatchStatus: response.status === 504 ? 'DISPATCH_UNCERTAIN' : dispatchStatus,
        statusCode: response.status,
        errorCode:
          parsed && typeof parsed.code === 'string' ? parsed.code : 'INTERNAL_ADAPTER_ERROR',
        message:
          parsed && typeof parsed.message === 'string'
            ? parsed.message
            : 'Error del adaptador auxiliar de IA.',
      };
    } catch {
      return {
        ok: false,
        authenticated: false,
        dispatchStatus: 'DISPATCH_UNCERTAIN',
        statusCode: 504,
        errorCode: 'INTERNAL_TRANSPORT_ERROR',
        message: 'Timeout o fallo de transporte hacia el adaptador interno.',
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
