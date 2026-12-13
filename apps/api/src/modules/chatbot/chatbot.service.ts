import {
  chatbotTransaction,
  withChatbotDeadline,
  ChatbotDeadlineExceeded,
} from './chatbot-sql-deadline.js';
import { authorizeSessionInTransaction } from '../access-control/transactional-authz.js';
import { HttpError } from '../../shared/http/errors.js';
import { hostname } from 'node:os';
import type { AppEnv } from '../../config/env.js';
import {
  AuditAction,
  AuditOutcome,
  type ChatbotIntentCode,
  type ChatbotOperationalMode,
  type ChatbotOutcomeCode,
  type PrismaClient,
} from '../../generated/prisma/client.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import type { SessionService, ValidatedSessionContext } from '../auth/session.service.js';
import type { AbuseProtectionStore } from '../../shared/security/abuse-protection.js';
import type { AiAdapterClient, AllowedInternalTool } from './ai-adapter.client.js';
import type { ChatbotEpochHandleRepository } from './chatbot-epoch-handle.repository.js';
import { evaluatePrivacyAndReconstruct } from './chatbot-privacy-gate.js';
import type { ChatbotQuotaRepository } from './chatbot-quota.repository.js';
import type { ChatbotToolsExecutor, AppointmentModality } from './chatbot-tools.executor.js';
import type { FaqCatalogService, FaqCategory, FaqLocale } from './faq-catalog.service.js';

const TRADITIONAL_LINKS = [
  { label: 'Solicitar cita (Formulario tradicional)', route: '/disponibilidad' },
  { label: 'Portal del Paciente (Mis citas y referencias)', route: '/mi-portal' },
];

const EMERGENCY_LINKS = [
  { label: 'Guía de Emergencias HRA', route: '/mi-portal' },
  { label: 'Formulario tradicional de citas', route: '/disponibilidad' },
];

export interface ChatbotServiceDeps {
  env: AppEnv;
  prisma: PrismaClient;
  auditRepository: AuditRepository;
  abuseProtection: AbuseProtectionStore;
  sessionService: SessionService;
  faqService: FaqCatalogService;
  epochHandleRepo: ChatbotEpochHandleRepository;
  quotaRepo: ChatbotQuotaRepository;
  toolsExecutor: ChatbotToolsExecutor;
  aiClient: AiAdapterClient | null;
  sessionCookieName: string;
  createBookingDraft?: (input: {
    session: ValidatedSessionContext;
    sessionEpoch: bigint;
    slotOpaqueHandle: string;
    modality: AppointmentModality;
  }) => Promise<Record<string, unknown> | null>;
}

export class ChatbotService {
  private readonly replicaId: string;

  constructor(private readonly deps: ChatbotServiceDeps) {
    this.replicaId = `express-${hostname().slice(0, 32)}-${process.pid}`;
  }

  async listFaq(input: { locale: FaqLocale; category?: FaqCategory; q?: string }) {
    const body = this.deps.faqService.listArticles({
      locale: input.locale,
      category: input.category,
      query: input.q,
    });
    return { status: 200, body };
  }

  private async recordDecisionAudit(
    input: Parameters<AuditRepository['recordNonSuccessForDecision']>[0],
  ): Promise<void> {
    await chatbotTransaction(this.deps.prisma, async (tx) => {
      await this.deps.auditRepository.recordNonSuccessInTransaction(tx, input);
    });
  }

  private async recordAnonymizedMetric(params: {
    intentCode: ChatbotIntentCode;
    operationalMode: ChatbotOperationalMode;
    outcomeCode: ChatbotOutcomeCode;
    usageEstimated: boolean;
    toolCalls: number;
    latencyMs: number;
    promptTokens?: number;
    outputTokens?: number;
    thoughtsTokens?: number;
  }): Promise<void> {
    try {
      await chatbotTransaction(this.deps.prisma, async (tx) => {
        await tx.$executeRaw`
        INSERT INTO chatbot_intent_metrics (
          metric_date_utc,
          intent_code,
          operational_mode,
          outcome_code,
          usage_estimated,
          request_count,
          tool_call_count,
          total_latency_ms,
          prompt_tokens,
          output_tokens,
          thoughts_tokens
        )
        VALUES (
          (now() AT TIME ZONE 'UTC')::date,
          ${params.intentCode}::"ChatbotIntentCode",
          ${params.operationalMode}::"ChatbotOperationalMode",
          ${params.outcomeCode}::"ChatbotOutcomeCode",
          ${params.usageEstimated},
          1,
          ${params.toolCalls},
          ${Math.max(0, Math.round(params.latencyMs))},
          ${params.promptTokens ?? 0},
          ${params.outputTokens ?? 0},
          ${params.thoughtsTokens ?? 0}
        )
        ON CONFLICT (metric_date_utc, intent_code, operational_mode, outcome_code, usage_estimated)
        DO UPDATE SET
          request_count = chatbot_intent_metrics.request_count + 1,
          tool_call_count = chatbot_intent_metrics.tool_call_count + EXCLUDED.tool_call_count,
          total_latency_ms = chatbot_intent_metrics.total_latency_ms + EXCLUDED.total_latency_ms,
          prompt_tokens = chatbot_intent_metrics.prompt_tokens + EXCLUDED.prompt_tokens,
          output_tokens = chatbot_intent_metrics.output_tokens + EXCLUDED.output_tokens,
          thoughts_tokens = chatbot_intent_metrics.thoughts_tokens + EXCLUDED.thoughts_tokens
      `;
      });
    } catch (error) {
      if (error instanceof ChatbotDeadlineExceeded) throw error;
      // Never leak metrics storage failure as PII or block fallback
    }
  }

  private buildFallbackResponse(params: {
    outcomeCode:
      | 'FALLBACK_QUOTA'
      | 'FALLBACK_CONCURRENCY'
      | 'FALLBACK_TIMEOUT'
      | 'FALLBACK_ERROR'
      | 'FALLBACK_DISABLED';
    locale: FaqLocale;
    message: string;
  }) {
    const faq = this.deps.faqService.listArticles({ locale: params.locale });
    return {
      operationalMode: 'faq_fallback' as const,
      intentCode: 'FAQ_HELP' as const,
      outcomeCode: params.outcomeCode,
      message: params.message,
      administrativeNotice:
        'Modo de contingencia FAQ activo (sin llamadas externas). Puede continuar usando los formularios tradicionales del portal HRA.',
      fallbackActivated: true as const,
      clinicalRefusal: false as const,
      procedureSource: faq.items[0]?.procedureSource ?? null,
      traditionalFormLinks: TRADITIONAL_LINKS,
      authoritativeResult:
        faq.items.length > 0 ? { kind: 'FAQ_ARTICLES' as const, items: faq.items } : null,
      pendingDraft: null,
    };
  }

  async processTurn(
    params: Parameters<ChatbotService['processTurnWork']>[0],
  ): Promise<{ status: number; body: unknown; retryAfterSeconds?: number }> {
    const deadline = performance.now() + this.deps.env.AI_ASSISTANT_TURN_TIMEOUT_MS;
    try {
      return await withChatbotDeadline(deadline, () => this.processTurnWork(params, deadline));
    } catch (error) {
      if (error instanceof HttpError && [401, 403, 404, 409, 422].includes(error.statusCode))
        throw error;
      return {
        status: 200,
        body: this.buildFallbackResponse({
          outcomeCode:
            error instanceof ChatbotDeadlineExceeded || performance.now() >= deadline
              ? 'FALLBACK_TIMEOUT'
              : 'FALLBACK_ERROR',
          locale: params.body.locale,
          message:
            'El turno no tiene un resultado vigente verificado. Puede usar los formularios tradicionales.',
        }),
      };
    }
  }

  private async processTurnWork(
    params: {
      session: ValidatedSessionContext;
      rawSessionCookie: string | undefined;
      ipAddress?: string | null;
      body: {
        message: string;
        locale: FaqLocale;
        externalProviderOptIn: boolean;
        selectedOpaqueHandles?: string[];
      };
      correlationId: string;
    },
    deadline: number,
  ): Promise<{ status: number; body: unknown; retryAfterSeconds?: number }> {
    const startedMono = deadline - this.deps.env.AI_ASSISTANT_TURN_TIMEOUT_MS;
    const { session, body, correlationId } = params;
    const configuredMode = this.deps.env.AI_ASSISTANT_MODE;
    const metricMode: ChatbotOperationalMode =
      configuredMode === 'faq_fallback'
        ? 'FAQ_FALLBACK'
        : configuredMode === 'gemini'
          ? 'GEMINI'
          : 'STUB';

    // 1. Per-actor rate limit (5 req / 5 min via AbuseProtectionStore)
    const abuse = await this.deps.abuseProtection.consumeAttempt({
      policy: 'chatbot_turn',
      subjectKey: session.accountId,
      actorAccountId: session.accountId,
      ipAddress: params.ipAddress,
      correlationId,
    });
    if (!abuse.allowed) {
      return {
        status: 429,
        retryAfterSeconds: Math.max(1, abuse.retryAfterSeconds ?? 60),
        body: {
          code: 'CHATBOT_RATE_LIMITED',
          message: 'Límite de 5 consultas cada 5 minutos alcanzado. Intente nuevamente más tarde.',
          correlationId,
        },
      };
    }

    // 2. Capture session epoch BEFORE any external I/O
    const sessionEpoch = await this.deps.epochHandleRepo.getCurrentEpoch(session.sessionId);

    // 3. Positive privacy & clinical/security boundary gate (0 bytes sent externally on refusal)
    const knownSpecialties = await this.deps.toolsExecutor.loadActiveSpecialtyMap();
    const gate = evaluatePrivacyAndReconstruct({
      message: body.message,
      selectedOpaqueHandles: body.selectedOpaqueHandles,
      knownSpecialtyCodes: knownSpecialties,
      operationalMode: configuredMode,
      verifiableTokenBoundProven: this.deps.env.AI_ASSISTANT_GEMINI_AUTHORIZED,
    });

    if (gate.kind === 'CLINICAL_REFUSAL') {
      await this.recordDecisionAudit({
        action: AuditAction.CHATBOT_CLINICAL_REFUSAL,
        outcome: AuditOutcome.DENIED,
        targetResource: 'chatbot',
        actorAccountId: session.accountId,
        reasonCode: 'CLINICAL_OUT_OF_SCOPE',
        ipAddress: params.ipAddress,
        correlationId,
        metadata: { scope: 'patient_portal' },
      });
      await this.recordAnonymizedMetric({
        intentCode: 'CLINICAL_OUT_OF_SCOPE',
        operationalMode: metricMode,
        outcomeCode: 'REFUSED_CLINICAL',
        usageEstimated: false,
        toolCalls: 0,
        latencyMs: performance.now() - startedMono,
      });
      return {
        status: 200,
        body: {
          operationalMode: configuredMode,
          intentCode: 'CLINICAL_OUT_OF_SCOPE',
          outcomeCode: 'REFUSED_CLINICAL',
          message:
            'El Asistente Virtual del HRA es estrictamente administrativo y no puede evaluar síntomas, emitir diagnósticos ni indicar medicamentos. Por favor, acuda a atención médica presencial o al servicio de Emergencias del Hospital Regional de Ayacucho.',
          administrativeNotice:
            'Asistencia administrativa automatizada — frontera clínica inviolable (RF-052).',
          fallbackActivated: false,
          clinicalRefusal: true,
          procedureSource: 'Guía Administrativa del Prototipo HRA — Frontera Clínica (RF-052)',
          traditionalFormLinks: EMERGENCY_LINKS,
          authoritativeResult: null,
          pendingDraft: null,
        },
      };
    }

    if (gate.kind === 'SECURITY_REFUSAL') {
      await this.recordDecisionAudit({
        action: AuditAction.CHATBOT_SECURITY_REFUSAL,
        outcome: AuditOutcome.DENIED,
        targetResource: 'chatbot',
        actorAccountId: session.accountId,
        reasonCode: 'SECURITY_REJECTED',
        ipAddress: params.ipAddress,
        correlationId,
        metadata: { scope: 'patient_portal' },
      });
      await this.recordAnonymizedMetric({
        intentCode: 'SECURITY_REJECTED',
        operationalMode: metricMode,
        outcomeCode: 'REFUSED_SECURITY',
        usageEstimated: false,
        toolCalls: 0,
        latencyMs: performance.now() - startedMono,
      });
      return {
        status: 200,
        body: {
          operationalMode: configuredMode,
          intentCode: 'SECURITY_REJECTED',
          outcomeCode: 'REFUSED_SECURITY',
          message:
            'No es posible procesar instrucciones para omitir políticas, revelar configuración interna ni acceder a datos de otros pacientes.',
          administrativeNotice: 'Protección de seguridad y mínimo privilegio activa.',
          fallbackActivated: false,
          clinicalRefusal: false,
          procedureSource: null,
          traditionalFormLinks: TRADITIONAL_LINKS,
          authoritativeResult: null,
          pendingDraft: null,
        },
      };
    }

    if (gate.kind === 'UNSUPPORTED_OPERATION' || gate.kind === 'PRIVACY_REFORMULATION') {
      await this.recordAnonymizedMetric({
        intentCode: gate.intentCode,
        operationalMode: metricMode,
        outcomeCode: 'REFUSED_PRIVACY',
        usageEstimated: false,
        toolCalls: 0,
        latencyMs: performance.now() - startedMono,
      });
      return {
        status: 200,
        body: {
          operationalMode: configuredMode,
          intentCode: gate.intentCode,
          outcomeCode: 'REFUSED_PRIVACY',
          message:
            gate.kind === 'UNSUPPORTED_OPERATION'
              ? 'Esta operación (reprogramación, modificación de paciente, gestión de terceros o cambios de referencias) se realiza exclusivamente en los formularios tradicionales del portal HRA.'
              : 'Por privacidad, reformule su consulta administrativa usando únicamente especialidad, fechas o tipo de trámite sin incluir DNI, teléfonos, correos ni nombres personales.',
          administrativeNotice:
            'Asistencia administrativa con minimización positiva de datos (Q2).',
          fallbackActivated: false,
          clinicalRefusal: false,
          procedureSource: null,
          traditionalFormLinks: TRADITIONAL_LINKS,
          authoritativeResult: null,
          pendingDraft: null,
        },
      };
    }

    // 4. Fallback if mode is faq_fallback, client unconfigured, or token bound unproven
    if (configuredMode === 'faq_fallback' || !this.deps.aiClient || !gate.tokenBoundVerified) {
      await this.recordAnonymizedMetric({
        intentCode: 'FAQ_HELP',
        operationalMode: 'FAQ_FALLBACK',
        outcomeCode: 'FALLBACK_DISABLED',
        usageEstimated: false,
        toolCalls: 0,
        latencyMs: performance.now() - startedMono,
      });
      return {
        status: 200,
        body: this.buildFallbackResponse({
          outcomeCode: 'FALLBACK_DISABLED',
          locale: body.locale,
          message:
            'El adaptador de IA se encuentra en modo de contingencia FAQ. Aquí tiene la orientación administrativa disponible:',
        }),
      };
    }

    // 5. Reserve global quota (RPD PT, rolling 60s RPM/TPM) + concurrency lease BEFORE dispatch
    const remainingTurnMs =
      this.deps.env.AI_ASSISTANT_TURN_TIMEOUT_MS - (performance.now() - startedMono);
    const reservation = await this.deps.quotaRepo.reserveBeforeDispatch({
      dailyLimit: this.deps.env.AI_ASSISTANT_DAILY_QUOTA,
      rpmLimit: this.deps.env.AI_ASSISTANT_RPM_LIMIT,
      tpmLimit: this.deps.env.AI_ASSISTANT_TPM_LIMIT,
      maxConcurrency: this.deps.env.AI_ASSISTANT_MAX_CONCURRENCY,
      reservedTokens: gate.reservedTokens,
      holderReplica: this.replicaId,
      deadlineMs: Math.max(1500, Math.floor(remainingTurnMs)),
    });

    if (!reservation.admitted) {
      const outcome: ChatbotOutcomeCode =
        reservation.reason === 'CONCURRENCY_EXCEEDED'
          ? 'FALLBACK_CONCURRENCY'
          : reservation.reason === 'QUOTA_EXCEEDED'
            ? 'FALLBACK_QUOTA'
            : 'FALLBACK_ERROR';
      await this.recordDecisionAudit({
        action:
          reservation.reason === 'QUOTA_EXCEEDED'
            ? AuditAction.CHATBOT_QUOTA_EXCEEDED
            : AuditAction.CHATBOT_FALLBACK_ACTIVATED,
        outcome: AuditOutcome.BLOCKED,
        targetResource: 'chatbot',
        actorAccountId: session.accountId,
        reasonCode: reservation.reason,
        ipAddress: params.ipAddress,
        correlationId,
        metadata: { scope: 'patient_portal' },
      });
      await this.recordAnonymizedMetric({
        intentCode: 'FAQ_HELP',
        operationalMode: 'FAQ_FALLBACK',
        outcomeCode: outcome,
        usageEstimated: false,
        toolCalls: 0,
        latencyMs: performance.now() - startedMono,
      });
      return {
        status: 200,
        body: this.buildFallbackResponse({
          outcomeCode: outcome,
          locale: body.locale,
          message: `${reservation.message} Mostrando orientación FAQ de contingencia:`,
        }),
      };
    }

    // 6. Dispatch to FastAPI WITHOUT holding any SQL transaction open (FR-017)
    const allowedTools: AllowedInternalTool[] = [
      'get_help_article',
      'search_specialties',
      'search_available_slots',
      'get_my_appointments',
      'get_my_referrals',
      'draft_appointment',
    ];

    const callResult = await this.deps.aiClient.invokeTurn({
      payload: {
        locale: body.locale,
        reconstructedQuery: gate.reconstructedQuery,
        allowedOpaqueHandles: body.selectedOpaqueHandles ?? [],
        allowedTools,
      },
      correlationId,
      turnDeadlineMono: startedMono + this.deps.env.AI_ASSISTANT_TURN_TIMEOUT_MS,
      remainingTurnBudgetMs:
        this.deps.env.AI_ASSISTANT_TURN_TIMEOUT_MS - (performance.now() - startedMono),
    });

    // 7. Finalize lease strictly based on authenticated dispatchStatus (NEVER release on 504/unauthenticated)
    const leaseOutcome = await this.deps.quotaRepo.finalizeLease({
      slotNo: reservation.slotNo,
      leaseId: reservation.leaseId,
      dispatchLogId: reservation.dispatchLogId,
      authenticated: callResult.authenticated,
      dispatchStatus: callResult.dispatchStatus,
      actualTokens: callResult.ok ? callResult.body.usage.totalTokens : null,
    });

    if (leaseOutcome === 'UNCERTAIN') {
      await this.recordDecisionAudit({
        action: AuditAction.CHATBOT_LEASE_UNCERTAIN,
        outcome: AuditOutcome.FAILED,
        targetResource: 'chatbot',
        actorAccountId: session.accountId,
        reasonCode: 'DISPATCH_UNCERTAIN',
        ipAddress: params.ipAddress,
        correlationId,
        metadata: { scope: 'patient_portal' },
      });
    }

    if (!callResult.ok) {
      const outcome: ChatbotOutcomeCode =
        callResult.statusCode === 504
          ? 'FALLBACK_TIMEOUT'
          : callResult.statusCode === 429
            ? 'FALLBACK_QUOTA'
            : 'FALLBACK_ERROR';
      await this.recordAnonymizedMetric({
        intentCode: 'FAQ_HELP',
        operationalMode: 'FAQ_FALLBACK',
        outcomeCode: outcome,
        usageEstimated: false,
        toolCalls: 0,
        latencyMs: performance.now() - startedMono,
      });
      return {
        status: 200,
        body: this.buildFallbackResponse({
          outcomeCode: outcome,
          locale: body.locale,
          message:
            'El asistente auxiliar no respondió dentro del presupuesto seguro. Puede consultar la guía FAQ o usar los formularios tradicionales:',
        }),
      };
    }

    return chatbotTransaction(this.deps.prisma, async (tx) => {
      // 8. Execute proposed tool in Express (reauthorizing session on private reads/drafts)
      const adapterBody = callResult.body;
      const reauthorizeSession = async (): Promise<ValidatedSessionContext | null> => {
        const roles = await authorizeSessionInTransaction(tx, { session }, () => new Date());
        const currentEpoch = await this.deps.epochHandleRepo.lockAndGetEpoch(tx, session.sessionId);
        return currentEpoch === sessionEpoch ? { ...session, roles } : null;
      };
      if (!(await reauthorizeSession()))
        return {
          status: 401,
          body: {
            code: 'UNAUTHENTICATED',
            message: 'El contexto fue invalidado durante el turno.',
            correlationId,
          },
        };

      let authoritativeResult: Record<string, unknown> | null = null;
      let pendingDraft: Record<string, unknown> | null = null;
      let procedureSource: string | null = null;
      let toolCalls = 0;

      if (adapterBody.proposedToolCall) {
        toolCalls = 1;
        const exec = await this.deps.toolsExecutor.executeTool({
          toolName: adapterBody.proposedToolCall.name,
          args: adapterBody.proposedToolCall.arguments,
          session,
          sessionEpoch,
          locale: body.locale,
          reauthorizeSession,
          createBookingDraft: this.deps.createBookingDraft,
        });
        if (!exec.allowed) {
          await this.recordDecisionAudit({
            action: AuditAction.CHATBOT_TOOL_DENIED,
            outcome: AuditOutcome.DENIED,
            targetResource: 'chatbot',
            actorAccountId: session.accountId,
            reasonCode: exec.deniedCode ?? 'FORBIDDEN',
            ipAddress: params.ipAddress,
            correlationId,
            metadata: { scope: 'patient_portal' },
          });
          return {
            status: exec.deniedCode === 'UNAUTHENTICATED' ? 401 : 403,
            body: {
              code: exec.deniedCode ?? 'FORBIDDEN',
              message: 'Autorización revocada o permiso insuficiente para ejecutar la herramienta.',
              correlationId,
            },
          };
        }
        authoritativeResult = exec.authoritativeResult;
        pendingDraft = exec.pendingDraft ?? null;
        procedureSource = exec.procedureSource;
      }

      if (!(await reauthorizeSession()))
        return {
          status: 401,
          body: {
            code: 'UNAUTHENTICATED',
            message: 'Sesión invalidada durante el turno.',
            correlationId,
          },
        };
      if (adapterBody.intentCode === 'UNKNOWN' || (!authoritativeResult && !pendingDraft))
        return {
          status: 200,
          body: this.buildFallbackResponse({
            outcomeCode: 'FALLBACK_ERROR',
            locale: body.locale,
            message: 'No hay un resultado verificado. Puede usar los formularios tradicionales.',
          }),
        };

      await this.recordAnonymizedMetric({
        intentCode: adapterBody.intentCode,
        operationalMode: adapterBody.operationalMode === 'gemini' ? 'GEMINI' : 'STUB',
        outcomeCode: 'SUCCESS',
        usageEstimated: adapterBody.usage.usageEstimated,
        toolCalls,
        latencyMs: performance.now() - startedMono,
        promptTokens: adapterBody.usage.promptTokens,
        outputTokens: adapterBody.usage.outputTokens,
        thoughtsTokens: adapterBody.usage.thoughtsTokens,
      });

      if (!(await reauthorizeSession()))
        return {
          status: 401,
          body: {
            code: 'UNAUTHENTICATED',
            message: 'La sesion fue invalidada antes de entregar el resultado.',
            correlationId,
          },
        };

      return {
        status: 200,
        body: {
          operationalMode: adapterBody.operationalMode,
          intentCode: adapterBody.intentCode,
          outcomeCode: 'SUCCESS',
          message: pendingDraft
            ? 'Revise el resumen. La operación requiere su confirmación explícita.'
            : 'Consulta administrativa procesada con datos verificados de Express.',
          administrativeNotice:
            adapterBody.operationalMode === 'gemini'
              ? 'Asistencia administrativa automatizada (Gemini API; sin diagnósticos ni decisiones clínicas).'
              : 'Asistencia administrativa automatizada (modo stub determinista; datos sintéticos).',
          fallbackActivated: false,
          clinicalRefusal: false,
          procedureSource,
          traditionalFormLinks: TRADITIONAL_LINKS,
          authoritativeResult,
          pendingDraft,
        },
      };
    });
  }
}
