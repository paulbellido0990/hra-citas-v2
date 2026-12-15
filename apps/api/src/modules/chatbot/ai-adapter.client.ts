import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { AppEnv } from '../../config/env.js';
import { z } from 'zod';

const modality = z.enum(['SIS', 'PARTICULAR', 'REFERRED']);
const toolArguments = {
  get_help_article: z.strictObject({
    category: z.enum(['CITAS', 'REFERENCIAS', 'PORTAL', 'HORARIOS', 'EMERGENCIAS']).optional(),
    terms: z
      .array(z.string().regex(/^[a-z0-9_-]{1,32}$/))
      .min(1)
      .max(8),
    locale: z.enum(['es', 'qu']).optional(),
  }),
  search_specialties: z.strictObject({
    queryTerm: z
      .string()
      .regex(/^[a-z0-9_-]{1,32}$/)
      .optional(),
  }),
  search_available_slots: z
    .strictObject({
      specialtyCode: z.string().regex(/^[A-Z0-9_-]{2,32}$/),
      fromDate: z.iso.date(),
      toDate: z.iso.date().optional(),
      modality: modality.optional(),
    })
    .refine(
      (a) =>
        !a.toDate ||
        (a.toDate >= a.fromDate &&
          Date.parse(a.toDate) - Date.parse(a.fromDate) <= 14 * 86_400_000),
    ),
  get_my_appointments: z.strictObject({
    statusFilter: z.enum(['UPCOMING', 'ALL']).optional(),
    limit: z.number().int().min(1).max(10).optional(),
  }),
  get_my_referrals: z.strictObject({
    statusFilter: z.enum(['ACTIVE', 'ALL']).optional(),
    limit: z.number().int().min(1).max(10).optional(),
  }),
  draft_appointment: z.strictObject({
    slotOpaqueHandle: z.string().regex(/^slot_[0-9a-f]{8}$/),
    modality,
  }),
};
const toolIntent = {
  get_help_article: 'FAQ_HELP',
  search_specialties: 'SEARCH_SPECIALTIES',
  search_available_slots: 'SEARCH_SLOTS',
  get_my_appointments: 'MY_APPOINTMENTS',
  get_my_referrals: 'MY_REFERRALS',
  draft_appointment: 'DRAFT_BOOKING',
} as const;
const count = z.number().int().nonnegative();
const internalErrorSchema = z.strictObject({
  code: z.enum([
    'INTERNAL_VALIDATION_ERROR',
    'INTERNAL_DEADLINE_INVALID',
    'INTERNAL_AUTH_INVALID',
    'INTERNAL_REPLAY_DETECTED',
    'INTERNAL_PAYLOAD_TOO_LARGE',
    'INTERNAL_STARTUP_QUARANTINE',
    'INTERNAL_CLOCK_ANOMALY',
    'INTERNAL_REPLAY_GUARD_FULL',
    'PROVIDER_QUOTA_EXCEEDED',
    'PROVIDER_INVALID_RESPONSE',
    'PROVIDER_AUTH_ERROR',
    'PROVIDER_MULTIPLE_TOOL_CALLS',
    'PROVIDER_UNKNOWN_TOOL',
    'PROVIDER_UNAVAILABLE',
    'PROVIDER_TIMEOUT',
  ]),
  message: z.string().min(1).max(500),
  dispatchStatus: z.enum(['NOT_DISPATCHED', 'TERMINAL_PROVIDER_RESPONSE', 'DISPATCH_UNCERTAIN']),
});
const internalSuccessSchema = z
  .strictObject({
    dispatchStatus: z.enum(['NOT_DISPATCHED', 'TERMINAL_PROVIDER_RESPONSE']),
    operationalMode: z.enum(['stub', 'gemini']),
    modelId: z.string().min(1).max(120),
    intentCode: z.enum([
      'FAQ_HELP',
      'SEARCH_SPECIALTIES',
      'SEARCH_SLOTS',
      'MY_APPOINTMENTS',
      'MY_REFERRALS',
      'DRAFT_BOOKING',
      'UNKNOWN',
    ]),
    proposedToolCall: z
      .strictObject({
        name: z.enum([
          'get_help_article',
          'search_specialties',
          'search_available_slots',
          'get_my_appointments',
          'get_my_referrals',
          'draft_appointment',
        ]),
        arguments: z.record(z.string(), z.unknown()),
      })
      .nullable(),
    assistantText: z.string().max(1500).nullable(),
    finishReason: z.literal('STOP'),
    usage: z
      .strictObject({
        promptTokens: count.max(4096),
        outputTokens: count.max(1024),
        thoughtsTokens: count.max(1024),
        totalTokens: count.max(5120),
        usageEstimated: z.boolean(),
      })
      .refine(
        (u) =>
          u.outputTokens + u.thoughtsTokens <= 1024 &&
          u.totalTokens >= u.promptTokens + u.outputTokens + u.thoughtsTokens,
      ),
  })
  .superRefine((body, ctx) => {
    const call = body.proposedToolCall;
    if (
      (body.operationalMode === 'stub') !== (body.dispatchStatus === 'NOT_DISPATCHED') ||
      (call
        ? toolIntent[call.name] !== body.intentCode ||
          !toolArguments[call.name].safeParse(call.arguments).success
        : body.intentCode !== 'UNKNOWN')
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Incompatible tool, intent, arguments or dispatch evidence',
      });
  });

function matchesRequestedOperation(
  body: InternalTurnSuccessBody,
  payload: InternalTurnRequestPayload,
): boolean {
  const call = body.proposedToolCall;
  if (!call) return body.intentCode === 'UNKNOWN';
  const expected: Record<ReconstructedQueryPayload['administrativeTopic'], AllowedInternalTool> = {
    SLOTS: 'search_available_slots',
    SPECIALTIES: 'search_specialties',
    APPOINTMENTS: 'get_my_appointments',
    REFERRALS: 'get_my_referrals',
    BOOKING_DRAFT: 'draft_appointment',
    FAQ: 'get_help_article',
    GENERAL_ADMIN: 'get_help_article',
  };
  if (
    call.name !== expected[payload.reconstructedQuery.administrativeTopic] &&
    call.name !== 'get_help_article'
  )
    return false;
  const validated = payload.reconstructedQuery.validatedParams;
  if (call.name === 'search_available_slots') {
    for (const key of ['specialtyCode', 'fromDate', 'toDate', 'modality'] as const) {
      if (
        validated[key] !== undefined &&
        (call.arguments[key] ?? (key === 'modality' ? 'SIS' : undefined)) !== validated[key]
      )
        return false;
    }
  }
  if (
    call.name === 'draft_appointment' &&
    validated.modality &&
    call.arguments.modality !== validated.modality
  )
    return false;
  return true;
}

async function readBoundedResponse(response: Response): Promise<Buffer> {
  if (Number(response.headers.get('content-length') ?? 0) > 16 * 1024)
    throw new Error('INTERNAL_RESPONSE_TOO_LARGE');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('INTERNAL_RESPONSE_EMPTY');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 16 * 1024) throw new Error('INTERNAL_RESPONSE_TOO_LARGE');
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}

export const INTERNAL_CANONICAL_VERSION = 'HRA_AI_INTERNAL_V1' as const;
export const INTERNAL_RESPONSE_VERSION = 'HRA_AI_INTERNAL_RESP_V2' as const;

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

export type AssistantProfile = 'PATIENT' | 'ADMISSION_ADMIN' | 'SECURITY_ADMIN' | 'PUBLIC';

export interface InternalAssistRequestPayload {
  profile: AssistantProfile;
  locale: 'es' | 'qu';
  currentRoute: string;
  message: string;
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  roleContext: Record<string, unknown>;
}

const internalAssistSuccessSchema = z.strictObject({
  dispatchStatus: z.enum(['NOT_DISPATCHED', 'TERMINAL_PROVIDER_RESPONSE']),
  operationalMode: z.enum(['stub', 'gemini']),
  modelId: z.string().min(1).max(120),
  profile: z.enum(['PATIENT', 'ADMISSION_ADMIN', 'SECURITY_ADMIN', 'PUBLIC']),
  replyText: z.string().min(1).max(2500),
  suggestedRoutes: z.array(z.string().max(120)).max(4),
  usage: z.strictObject({
    promptTokens: count.max(8192),
    outputTokens: count.max(1024),
    thoughtsTokens: count.max(1024),
    totalTokens: count.max(9216),
    usageEstimated: z.boolean(),
  }),
});

export type InternalAssistSuccessBody = z.infer<typeof internalAssistSuccessSchema>;

export type InternalAssistResult =
  | {
      ok: true;
      authenticated: true;
      dispatchStatus: DispatchStatus;
      statusCode: 200;
      body: InternalAssistSuccessBody;
    }
  | {
      ok: false;
      authenticated: boolean;
      dispatchStatus: DispatchStatus;
      statusCode: number;
      errorCode: string;
      message: string;
    };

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
  requestSha256: string;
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
    params.requestSha256,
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
    turnDeadlineMono?: number;
  }): Promise<AiAdapterCallResult> {
    const invocationDeadline =
      Math.min(
        performance.now() + params.remainingTurnBudgetMs,
        params.turnDeadlineMono ?? Infinity,
      ) - 1000;
    let budgetMs = Math.floor(
      Math.min(this.maxHttpTimeoutMs, invocationDeadline - performance.now()),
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

    const anchorStarted = performance.now();
    const nonce = randomUUID();
    try {
      const anchor = await this.fetchImpl(`${this.baseUrl}/internal/v1/health`, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(Math.min(1000, budgetMs)),
        headers: {
          'x-hra-anchor-nonce': nonce,
          'x-hra-anchor-signature': createHmac('sha256', this.internalSecret)
            .update(`HRA_AI_ANCHOR_V1\n${nonce}`)
            .digest('hex'),
        },
      });
      await readBoundedResponse(anchor);
      if (!anchor.ok) throw new Error('ANCHOR_REJECTED');
    } catch {
      return {
        ok: false,
        authenticated: true,
        dispatchStatus: 'NOT_DISPATCHED',
        statusCode: 503,
        errorCode: 'INTERNAL_CLOCK_ANOMALY',
        message: 'No se pudo acreditar el presupuesto temporal causal.',
      };
    }
    budgetMs = Math.floor(
      Math.min(
        budgetMs - (performance.now() - anchorStarted),
        invocationDeadline - performance.now(),
      ),
    );
    if (budgetMs < 1500)
      return {
        ok: false,
        authenticated: true,
        dispatchStatus: 'NOT_DISPATCHED',
        statusCode: 504,
        errorCode: 'TURN_BUDGET_EXHAUSTED',
        message: 'Presupuesto temporal agotado antes del turno.',
      };
    const tsMs = this.nowMs();
    const ts = String(Math.floor(tsMs / 1000));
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

      const respBuf = await readBoundedResponse(response);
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
          requestSha256: createHash('sha256').update(rawBody).digest('hex'),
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
        const validated = internalSuccessSchema.safeParse(parsed);
        if (
          !validated.success ||
          !matchesRequestedOperation(validated.data, params.payload) ||
          (validated.data.proposedToolCall &&
            (!params.payload.allowedTools.includes(validated.data.proposedToolCall.name) ||
              (validated.data.proposedToolCall.name === 'draft_appointment' &&
                !params.payload.allowedOpaqueHandles.includes(
                  String(validated.data.proposedToolCall.arguments.slotOpaqueHandle),
                ))))
        ) {
          return {
            ok: false,
            authenticated: true,
            dispatchStatus: 'DISPATCH_UNCERTAIN',
            statusCode: 502,
            errorCode: 'INTERNAL_RESPONSE_INVALID',
            message: 'Respuesta interna incompatible con el contrato.',
          };
        }
        return {
          ok: true,
          authenticated: true,
          dispatchStatus,
          statusCode: 200,
          body: validated.data,
        };
      }

      const errorBody = internalErrorSchema.safeParse(parsed);
      if (!errorBody.success)
        return {
          ok: false,
          authenticated: true,
          dispatchStatus: 'DISPATCH_UNCERTAIN',
          statusCode: 502,
          errorCode: 'INTERNAL_RESPONSE_INVALID',
          message: 'Respuesta interna incompatible con el contrato.',
        };
      return {
        ok: false,
        authenticated: true,
        // A signed rejection describes this delivery attempt, not the lifetime of a
        // prior admission with the same nonce (including after restart or eviction).
        // Only local proof that no POST was sent or a successful terminal response
        // can close the original invocation. Error codes are not termination evidence.
        dispatchStatus: 'DISPATCH_UNCERTAIN',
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

  async dispatchAssist(params: {
    payload: InternalAssistRequestPayload;
    correlationId: string;
    budgetMs: number;
    nowMs?: number;
  }): Promise<InternalAssistResult> {
    let budgetMs = Math.max(1_500, Math.min(this.maxHttpTimeoutMs, Math.floor(params.budgetMs)));
    const rawBody = Buffer.from(JSON.stringify(params.payload), 'utf8');
    if (rawBody.byteLength > 16 * 1024) {
      return {
        ok: false,
        authenticated: true,
        dispatchStatus: 'NOT_DISPATCHED',
        statusCode: 413,
        errorCode: 'INTERNAL_PAYLOAD_TOO_LARGE',
        message: 'Solicitud de asistencia excede el límite interno de 16 KiB.',
      };
    }

    const anchorStarted = performance.now();
    const nonce = randomUUID();
    try {
      const anchor = await this.fetchImpl(`${this.baseUrl}/internal/v1/health`, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(Math.min(1000, budgetMs)),
        headers: {
          'x-hra-anchor-nonce': nonce,
          'x-hra-anchor-signature': createHmac('sha256', this.internalSecret)
            .update(`HRA_AI_ANCHOR_V1\n${nonce}`)
            .digest('hex'),
        },
      });
      await readBoundedResponse(anchor);
      if (!anchor.ok) throw new Error('ANCHOR_REJECTED');
    } catch {
      return {
        ok: false,
        authenticated: true,
        dispatchStatus: 'NOT_DISPATCHED',
        statusCode: 503,
        errorCode: 'INTERNAL_CLOCK_ANOMALY',
        message: 'No se pudo acreditar el presupuesto temporal causal.',
      };
    }
    budgetMs = Math.floor(budgetMs - (performance.now() - anchorStarted));
    if (budgetMs < 1_500) {
      return {
        ok: false,
        authenticated: true,
        dispatchStatus: 'NOT_DISPATCHED',
        statusCode: 504,
        errorCode: 'TURN_BUDGET_EXHAUSTED',
        message: 'Presupuesto temporal agotado antes de la asistencia.',
      };
    }

    const tsMs = params.nowMs ?? this.nowMs();
    const ts = String(Math.floor(tsMs / 1000));
    const deadlineEpochMs = String(tsMs + budgetMs);
    const budgetStr = String(budgetMs);
    const path = '/internal/v1/ai/assist';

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

      const respBuf = await readBoundedResponse(response);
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
          requestSha256: createHash('sha256').update(rawBody).digest('hex'),
          receivedSignature: respSig,
        });

      if (!sigOk) {
        return {
          ok: false,
          authenticated: false,
          dispatchStatus: 'DISPATCH_UNCERTAIN',
          statusCode: response.status,
          errorCode: 'INTERNAL_RESPONSE_UNAUTHENTICATED',
          message: 'Respuesta interna sin autenticación válida.',
        };
      }

      const dispatchStatus = rawDispatch as DispatchStatus;
      if (response.status === 200 && parsed) {
        const validated = internalAssistSuccessSchema.safeParse(parsed);
        if (!validated.success || validated.data.profile !== params.payload.profile) {
          return {
            ok: false,
            authenticated: true,
            dispatchStatus: 'DISPATCH_UNCERTAIN',
            statusCode: 502,
            errorCode: 'INTERNAL_RESPONSE_INVALID',
            message: 'Respuesta interna incompatible con el perfil autorizado.',
          };
        }
        return {
          ok: true,
          authenticated: true,
          dispatchStatus,
          statusCode: 200,
          body: validated.data,
        };
      }

      return {
        ok: false,
        authenticated: true,
        dispatchStatus: 'DISPATCH_UNCERTAIN',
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
