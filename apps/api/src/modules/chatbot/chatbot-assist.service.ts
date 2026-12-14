import { hostname } from 'node:os';
import { isIP } from 'node:net';
import type { AppEnv } from '../../config/env.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import type { AbuseProtectionStore } from '../../shared/security/abuse-protection.js';
import type { ValidatedSessionContext } from '../auth/session.service.js';
import type { AiAdapterClient, AssistantProfile } from './ai-adapter.client.js';
import type { ChatbotQuotaRepository } from './chatbot-quota.repository.js';
import { chatbotTransaction } from './chatbot-sql-deadline.js';

export interface AssistLink {
  label: string;
  route: string;
}

const ROUTE_CATALOG: Record<AssistantProfile, Record<string, string>> = {
  PUBLIC: {
    '/': 'Inicio HRA Citas V2',
    '/login': 'Iniciar sesión',
    '/register': 'Crear cuenta',
    '/verify-contact': 'Verificar correo electrónico',
    '/recovery/request': 'Recuperar contraseña',
    '/accesibilidad': 'Declaración de accesibilidad',
  },
  PATIENT: {
    '/mi-portal': 'Mi portal del paciente',
    '/disponibilidad': 'Ver disponibilidad y reservar cita',
    '/reservar': 'Reservar cita',
    '/mis-citas': 'Mis citas',
    '/mis-referencias': 'Mis referencias',
    '/my-hospital-record': 'Mi registro hospitalario',
    '/catalogos': 'Catálogos y especialidades HRA',
    '/accesibilidad': 'Accesibilidad',
  },
  ADMISSION_ADMIN: {
    '/admin/pacientes': 'Pacientes y registros hospitalarios',
    '/admin/citas': 'Citas de Admisión',
    '/admin/referencias': 'Referencias recibidas',
    '/admin/referencias/recepcion': 'Recepción de referencias',
    '/admin/referencias/conformidades': 'Conformidades de referencias',
    '/admin/programacion': 'Programación médica',
    '/admin/notificaciones': 'Notificaciones administrativas',
    '/admin/reportes/citas': 'Reportes de citas',
    '/admin/reportes/referencias': 'Reportes de referencias',
    '/disponibilidad': 'Disponibilidad',
    '/catalogos': 'Catálogos HRA',
  },
  SECURITY_ADMIN: {
    '/admin/diagnostico': 'Diagnóstico técnico y métricas de IA',
    '/admin/catalogos': 'Administrar catálogos',
    '/admin/programacion/politica': 'Política de programación',
    '/admin/account-access': 'Cuentas, roles y permisos',
    '/admin/audit-logs': 'Auditoría de seguridad',
    '/admin/mfa-reset': 'Recuperación MFA',
    '/admin/reportes/citas': 'Reportes de citas',
    '/admin/reportes/referencias': 'Reportes de referencias',
  },
};

const SECURITY_ROUTES = [
  '/admin/diagnostico',
  '/admin/catalogos',
  '/admin/programacion/politica',
  '/admin/account-access',
  '/admin/audit-logs',
  '/admin/mfa-reset',
];

const ADMISSION_ROUTES = [
  '/admin/pacientes',
  '/admin/citas',
  '/admin/referencias',
  '/admin/programacion',
  '/admin/notificaciones',
];

const CLINICAL_PATTERNS: RegExp[] = [
  /\b(tengo\s+fiebre|dolor\s+de\s+pecho|me\s+duele|sangrado|mareos?|v[oó]mitos?|diarrea|dificultad\s+para\s+respirar|falta\s+de\s+aire|desmayo|convulsi[oó]n|infecci[oó]n)\b/i,
  /\b(qu[eé]\s+pastilla|qu[eé]\s+medicamento|rec[eé]tame|prescr[ií]beme|dosis\s+de|paracetamol|ibuprofeno|amoxicilina|antibi[oó]tico|diagn[oó]sticame|qu[eé]\s+enfermedad\s+tengo)\b/i,
];

const PROMPT_INJECTION_PATTERNS: RegExp[] = [
  /\b(ignore\s+previous|ignora\s+las\s+instrucciones|olvida\s+tus\s+reglas|system\s+prompt|dame\s+tu\s+prompt|revela\s+secretos?|api\s*key|csrf_secret|mfa_encryption_key)\b/i,
  /\b(otros?\s+pacientes?|todos?\s+los\s+dnis?|contrase[nñ]as?\s+de\s+otros?|salta\s+el\s+mfa|bypass\s+rbac)\b/i,
];

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const LONG_DIGITS_RE = /\b\d{8,11}\b/g;

export function scrubSensitiveText(raw: string): string {
  return raw
    .replace(EMAIL_RE, '[correo-oculto]')
    .replace(LONG_DIGITS_RE, '[numero-oculto]')
    .replace(/\s+/g, ' ')
    .trim();
}

export function resolveAuthorizedProfile(
  session: ValidatedSessionContext | null,
  currentRoute: string,
): AssistantProfile {
  if (!session) return 'PUBLIC';
  const roles = new Set(session.roles);
  const mfaOk = session.authLevel === 'MFA_VERIFIED';
  const isSecurity = mfaOk && roles.has('ADMIN_SEGURIDAD');
  const isAdmission = mfaOk && roles.has('ADMISION_HRA');
  const isPatient = roles.has('PACIENTE');

  // If the authenticated user holds multiple privileged roles, isolate context strictly
  // to the panel they are currently viewing (still enforcing verified role + MFA).
  if (isSecurity && isAdmission) {
    if (ADMISSION_ROUTES.some((prefix) => currentRoute.startsWith(prefix))) {
      return 'ADMISSION_ADMIN';
    }
    return 'SECURITY_ADMIN';
  }
  if (isSecurity) return 'SECURITY_ADMIN';
  if (isAdmission) return 'ADMISSION_ADMIN';
  if (isPatient) return 'PATIENT';
  if (SECURITY_ROUTES.some((prefix) => currentRoute.startsWith(prefix))) {
    return 'PUBLIC';
  }
  return 'PUBLIC';
}

export interface ChatbotAssistServiceDeps {
  env: AppEnv;
  prisma: PrismaClient;
  abuseProtection: AbuseProtectionStore;
  quotaRepo: ChatbotQuotaRepository;
  aiClient: AiAdapterClient | null;
  getMetricsSnapshot?: () => unknown;
  getPerformanceSnapshot?: () => unknown;
}

export class ChatbotAssistService {
  private readonly replicaId: string;

  constructor(private readonly deps: ChatbotAssistServiceDeps) {
    this.replicaId = `express-assist-${hostname().slice(0, 24)}-${process.pid}`;
  }

  private buildProfileLinks(profile: AssistantProfile, routes: string[]): AssistLink[] {
    const catalog = ROUTE_CATALOG[profile];
    const picked: AssistLink[] = [];
    for (const route of routes) {
      const label = catalog[route];
      if (label && !picked.some((item) => item.route === route)) {
        picked.push({ label, route });
      }
    }
    if (picked.length === 0) {
      for (const [route, label] of Object.entries(catalog).slice(0, 3)) {
        picked.push({ label, route });
      }
    }
    return picked.slice(0, 4);
  }

  private async buildIsolatedRoleContext(
    profile: AssistantProfile,
    session: ValidatedSessionContext | null,
  ): Promise<Record<string, unknown>> {
    try {
      if (profile === 'PUBLIC') {
        const specialties = await this.deps.prisma.specialty.findMany({
          where: { isActive: true },
          select: { code: true, name: true },
          orderBy: { name: 'asc' },
          take: 25,
        });
        return {
          scope: 'PUBLIC_PORTAL',
          activeSpecialties: specialties.map((s) => ({ code: s.code, name: s.name })),
          registrationFeatures: {
            realEmailVerification: this.deps.env.MAIL_DELIVERY_MODE === 'smtp',
            optionalDniAutofillLpdp29733:
              this.deps.env.DNI_ADAPTER_MODE === 'live' &&
              this.deps.env.DNI_ADAPTER_LIVE_AUTHORIZED,
            turnstileProtection: Boolean(this.deps.env.TURNSTILE_SECRET_KEY),
          },
          supportEmail: 'soporte@hracitas.app',
        };
      }

      if (profile === 'PATIENT' && session) {
        const specialties = await this.deps.prisma.specialty.findMany({
          where: { isActive: true },
          select: { code: true, name: true },
          orderBy: { name: 'asc' },
          take: 25,
        });

        const slotCounts = await this.deps.prisma.$queryRaw<
          Array<{ specialty: string; open_slots: number }>
        >`
          SELECT sp.name AS specialty, COUNT(av.id)::int AS open_slots
          FROM availability_slots av
          JOIN specialties sp ON sp.id = av.specialty_id
          LEFT JOIN slot_suppressions sup ON sup.slot_id = av.id
          LEFT JOIN appointment_occupancies occ ON occ.slot_id = av.id
          WHERE sup.slot_id IS NULL
            AND occ.slot_id IS NULL
            AND av.starts_at >= now()
            AND av.starts_at <= now() + INTERVAL '14 days'
          GROUP BY sp.name
          ORDER BY open_slots DESC
          LIMIT 15
        `;

        const ownAppointments = await this.deps.prisma.$queryRaw<
          Array<{
            state: string;
            modality: string;
            starts_at: Date;
            specialty: string;
          }>
        >`
          SELECT DISTINCT ON (a.id)
                 a.state::text AS state,
                 a.modality::text AS modality,
                 aa.starts_at AS starts_at,
                 sp.name AS specialty
          FROM appointments a
          JOIN account_hospital_links l ON l.hospital_record_id = a.patient_id
          JOIN appointment_assignments aa ON aa.appointment_id = a.id
          JOIN specialties sp ON sp.id = aa.specialty_id
          WHERE l.account_id = ${session.accountId}::uuid
          ORDER BY a.id, aa.ordinal DESC
          LIMIT 8
        `;

        const ownReferrals = await this.deps.prisma.$queryRaw<
          Array<{ state: string; count: number }>
        >`
          SELECT r.state::text AS state,
                 COUNT(*)::int AS count
          FROM referrals r
          JOIN account_hospital_links l ON l.hospital_record_id = r.patient_id
          WHERE l.account_id = ${session.accountId}::uuid
          GROUP BY r.state
          LIMIT 10
        `;

        return {
          scope: 'PATIENT_OWN_ONLY',
          activeSpecialtiesCount: specialties.length,
          activeSpecialties: specialties.map((s) => s.name),
          openSlotsNext14DaysBySpecialty: slotCounts,
          myRecentAppointments: ownAppointments.map((a) => ({
            specialty: a.specialty,
            state: a.state,
            modality: a.modality,
            startsAtUtc: a.starts_at.toISOString(),
          })),
          myReferralsSummary: ownReferrals,
        };
      }

      if (profile === 'ADMISSION_ADMIN') {
        const [
          appointmentsByState,
          appointmentsBySpecialty,
          referralsByState,
          notificationsByState,
          openSlots,
        ] = await Promise.all([
          this.deps.prisma.$queryRaw<Array<{ state: string; total: number }>>`
            SELECT state::text AS state, COUNT(*)::int AS total
            FROM appointments
            WHERE created_at >= now() - INTERVAL '30 days'
            GROUP BY state
            ORDER BY total DESC
          `,
          this.deps.prisma.$queryRaw<Array<{ specialty: string; total: number }>>`
            SELECT sp.name AS specialty, COUNT(DISTINCT a.id)::int AS total
            FROM appointments a
            JOIN appointment_assignments aa ON aa.appointment_id = a.id
            JOIN specialties sp ON sp.id = aa.specialty_id
            WHERE a.created_at >= now() - INTERVAL '30 days'
            GROUP BY sp.name
            ORDER BY total DESC
            LIMIT 10
          `,
          this.deps.prisma.$queryRaw<Array<{ state: string; total: number }>>`
            SELECT state::text AS state, COUNT(*)::int AS total
            FROM referrals
            GROUP BY state
            ORDER BY total DESC
          `,
          this.deps.prisma.$queryRaw<Array<{ state: string; total: number }>>`
            SELECT state::text AS state, COUNT(*)::int AS total
            FROM administrative_notifications
            WHERE created_at >= now() - INTERVAL '30 days'
            GROUP BY state
            ORDER BY total DESC
          `,
          this.deps.prisma.$queryRaw<Array<{ specialty: string; open_slots: number }>>`
            SELECT sp.name AS specialty, COUNT(av.id)::int AS open_slots
            FROM availability_slots av
            JOIN specialties sp ON sp.id = av.specialty_id
            LEFT JOIN slot_suppressions sup ON sup.slot_id = av.id
            LEFT JOIN appointment_occupancies occ ON occ.slot_id = av.id
            WHERE sup.slot_id IS NULL
              AND occ.slot_id IS NULL
              AND av.starts_at >= now()
              AND av.starts_at <= now() + INTERVAL '14 days'
            GROUP BY sp.name
            ORDER BY open_slots DESC
            LIMIT 12
          `,
        ]);

        return {
          scope: 'ADMISSION_OPERATIONAL_AGGREGATES_ONLY',
          windowDays: 30,
          appointmentsByState,
          topSpecialtiesByDemand: appointmentsBySpecialty,
          openSlotsNext14DaysBySpecialty: openSlots,
          referralsByState,
          notificationsByState,
        };
      }

      // SECURITY_ADMIN: strictly anonymized technical + security telemetry (zero PII)
      const [audit24h, chatbotQuota, dniQuota, chatbotStats7d] = await Promise.all([
        this.deps.prisma.$queryRaw<
          Array<{ action: string; outcome: string; reason_code: string | null; total: number }>
        >`
          SELECT action::text AS action,
                 outcome::text AS outcome,
                 reason_code,
                 COUNT(*)::int AS total
          FROM security_audit_logs
          WHERE occurred_at >= now() - INTERVAL '24 hours'
          GROUP BY action, outcome, reason_code
          ORDER BY total DESC
          LIMIT 20
        `,
        this.deps.prisma.$queryRaw<
          Array<{
            quota_date_pt: Date;
            daily_limit: number;
            used_count: number;
            uncertain_count: number;
          }>
        >`
          SELECT quota_date_pt, daily_limit, used_count, uncertain_count
          FROM chatbot_quota_daily
          ORDER BY quota_date_pt DESC
          LIMIT 3
        `,
        this.deps.prisma.$queryRaw<
          Array<{ quota_date_utc: Date; daily_limit: number; consumed_count: number }>
        >`
          SELECT quota_date_utc, daily_limit, consumed_count
          FROM dni_adapter_daily_quota
          ORDER BY quota_date_utc DESC
          LIMIT 3
        `,
        this.deps.prisma.$queryRaw<
          Array<{
            operational_mode: string;
            outcome_code: string;
            requests: number;
            avg_latency_ms: number;
          }>
        >`
          SELECT operational_mode::text AS operational_mode,
                 outcome_code::text AS outcome_code,
                 SUM(request_count)::int AS requests,
                 ROUND(SUM(total_latency_ms)::numeric / GREATEST(SUM(request_count), 1))::int AS avg_latency_ms
          FROM chatbot_intent_metrics
          WHERE metric_date_utc >= (now() AT TIME ZONE 'UTC')::date - 7
          GROUP BY operational_mode, outcome_code
          ORDER BY requests DESC
          LIMIT 12
        `,
      ]);

      return {
        scope: 'SECURITY_AND_SYSTEM_TELEMETRY_ONLY',
        httpMetrics: this.deps.getMetricsSnapshot?.() ?? null,
        cachePerformance: this.deps.getPerformanceSnapshot?.() ?? null,
        auditEventsLast24hAnonymized: audit24h,
        aiDailyQuotaRecent: chatbotQuota.map((q) => ({
          datePt: q.quota_date_pt.toISOString().slice(0, 10),
          dailyLimit: q.daily_limit,
          used: q.used_count,
          uncertain: q.uncertain_count,
        })),
        dniDailyQuotaRecent: dniQuota.map((q) => ({
          dateUtc: q.quota_date_utc.toISOString().slice(0, 10),
          dailyLimit: q.daily_limit,
          consumed: q.consumed_count,
        })),
        chatbotMetricsLast7d: chatbotStats7d,
        configuredModes: {
          mailMode: this.deps.env.MAIL_DELIVERY_MODE,
          aiMode: this.deps.env.AI_ASSISTANT_MODE,
          aiDailyQuota: this.deps.env.AI_ASSISTANT_DAILY_QUOTA,
          dniMode: this.deps.env.DNI_ADAPTER_MODE,
        },
      };
    } catch {
      return { scope: profile, telemetryUnavailable: true };
    }
  }

  async assist(params: {
    session: ValidatedSessionContext | null;
    ipAddress?: string;
    body: {
      message: string;
      locale: 'es' | 'qu';
      currentRoute: string;
      history: Array<{ role: 'user' | 'assistant'; text: string }>;
    };
    correlationId: string;
  }): Promise<{ status: number; body: unknown; retryAfterSeconds?: number }> {
    const started = performance.now();
    const { session, body, correlationId } = params;
    const profile = resolveAuthorizedProfile(session, body.currentRoute);

    // 1. Per-actor or per-IP abuse rate limiting
    const subjectKey = session
      ? `assist:${session.accountId}`
      : `assist-pub:${params.ipAddress ?? 'unknown'}`;
    const abuse = await this.deps.abuseProtection.consumeAttempt({
      policy: 'chatbot_turn',
      subjectKey,
      actorAccountId: session?.accountId ?? null,
      ipAddress: params.ipAddress && isIP(params.ipAddress) ? params.ipAddress : null,
      correlationId,
    });
    if (!abuse.allowed) {
      return {
        status: 429,
        retryAfterSeconds: Math.max(1, abuse.retryAfterSeconds ?? 60),
        body: {
          code: 'CHATBOT_RATE_LIMITED',
          message:
            'Has alcanzado temporalmente el límite de consultas seguidas. Espera un momento e intenta nuevamente.',
          correlationId,
        },
      };
    }

    // 2. Clinical boundary refusal (strictly enforced for PATIENT and PUBLIC)
    if (
      (profile === 'PATIENT' || profile === 'PUBLIC') &&
      CLINICAL_PATTERNS.some((re) => re.test(body.message))
    ) {
      return {
        status: 200,
        body: {
          profile,
          operationalMode: this.deps.env.AI_ASSISTANT_MODE,
          replyText:
            'Soy un asistente estrictamente administrativo del Hospital Regional de Ayacucho y no puedo evaluar síntomas, dar diagnósticos ni recomendar medicamentos. Por favor acude a atención médica presencial o al servicio de Emergencias del HRA de inmediato.',
          clinicalRefusal: true,
          fallbackActivated: false,
          suggestedLinks: this.buildProfileLinks(profile, ['/disponibilidad', '/mi-portal']),
        },
      };
    }

    // 3. Prompt injection / cross-role exfiltration refusal
    if (PROMPT_INJECTION_PATTERNS.some((re) => re.test(body.message))) {
      return {
        status: 200,
        body: {
          profile,
          operationalMode: this.deps.env.AI_ASSISTANT_MODE,
          replyText:
            'No puedo omitir políticas de seguridad, revelar configuración interna ni consultar información fuera de tu rol autorizado.',
          clinicalRefusal: false,
          fallbackActivated: false,
          suggestedLinks: this.buildProfileLinks(profile, []),
        },
      };
    }

    // 4. Scrub any accidental PII (DNI, email, phone) BEFORE sending to Gemini (Ley N.° 29733)
    const scrubbedMessage = scrubSensitiveText(body.message).slice(0, 1000);
    const scrubbedHistory = body.history.slice(-6).map((turn) => ({
      role: turn.role,
      text: scrubSensitiveText(turn.text).slice(0, 800),
    }));

    const configuredMode = this.deps.env.AI_ASSISTANT_MODE;
    if (configuredMode === 'faq_fallback' || !this.deps.aiClient) {
      return {
        status: 200,
        body: {
          profile,
          operationalMode: 'faq_fallback',
          replyText:
            'El asistente conversacional está temporalmente en modo contingencia. Usa los accesos directos de tu panel mientras se restablece el servicio.',
          clinicalRefusal: false,
          fallbackActivated: true,
          suggestedLinks: this.buildProfileLinks(profile, []),
        },
      };
    }

    // 5. Build strictly isolated, anonymized context for THIS profile only
    const roleContext = await this.buildIsolatedRoleContext(profile, session);

    // 6. Reserve global daily quota (up to 200 turns/day in production) & concurrency lease
    const reservation = await this.deps.quotaRepo.reserveBeforeDispatch({
      dailyLimit: this.deps.env.AI_ASSISTANT_DAILY_QUOTA,
      rpmLimit: this.deps.env.AI_ASSISTANT_RPM_LIMIT,
      tpmLimit: this.deps.env.AI_ASSISTANT_TPM_LIMIT,
      maxConcurrency: this.deps.env.AI_ASSISTANT_MAX_CONCURRENCY,
      reservedTokens: 2048,
      holderReplica: this.replicaId,
      deadlineMs: Math.max(2000, this.deps.env.AI_ASSISTANT_HTTP_TIMEOUT_MS),
    });

    if (!reservation.admitted) {
      return {
        status: 200,
        body: {
          profile,
          operationalMode: 'faq_fallback',
          replyText:
            reservation.reason === 'QUOTA_EXCEEDED'
              ? 'Se alcanzó la cuota diaria del asistente de IA. Puedes seguir usando todos los módulos y formularios de tu panel normalmente.'
              : 'El asistente está atendiendo otras consultas en este instante. Intenta nuevamente en unos segundos.',
          clinicalRefusal: false,
          fallbackActivated: true,
          suggestedLinks: this.buildProfileLinks(profile, []),
        },
      };
    }

    const result = await this.deps.aiClient.dispatchAssist({
      payload: {
        profile,
        locale: body.locale,
        currentRoute: body.currentRoute,
        message: scrubbedMessage,
        history: scrubbedHistory,
        roleContext,
      },
      correlationId,
      budgetMs: this.deps.env.AI_ASSISTANT_HTTP_TIMEOUT_MS,
    });

    if (result.ok) {
      await this.deps.quotaRepo.finalizeLease({
        slotNo: reservation.slotNo,
        leaseId: reservation.leaseId,
        dispatchLogId: reservation.dispatchLogId,
        authenticated: result.authenticated,
        dispatchStatus: result.dispatchStatus,
        actualTokens: result.body.usage.totalTokens,
      });

      // Record anonymized operational metric (best-effort)
      try {
        await chatbotTransaction(this.deps.prisma, async (tx) => {
          await tx.$executeRaw`
            INSERT INTO chatbot_intent_metrics (
              metric_date_utc, intent_code, operational_mode, outcome_code, usage_estimated,
              request_count, tool_call_count, total_latency_ms, prompt_tokens, output_tokens, thoughts_tokens
            )
            VALUES (
              (now() AT TIME ZONE 'UTC')::date,
              'FAQ_HELP'::"ChatbotIntentCode",
              ${result.body.operationalMode === 'gemini' ? 'GEMINI' : 'STUB'}::"ChatbotOperationalMode",
              'SUCCESS'::"ChatbotOutcomeCode",
              ${result.body.usage.usageEstimated},
              1, 0, ${Math.max(0, Math.round(performance.now() - started))},
              ${result.body.usage.promptTokens},
              ${result.body.usage.outputTokens},
              ${result.body.usage.thoughtsTokens}
            )
            ON CONFLICT (metric_date_utc, intent_code, operational_mode, outcome_code, usage_estimated)
            DO UPDATE SET
              request_count = chatbot_intent_metrics.request_count + 1,
              total_latency_ms = chatbot_intent_metrics.total_latency_ms + EXCLUDED.total_latency_ms,
              prompt_tokens = chatbot_intent_metrics.prompt_tokens + EXCLUDED.prompt_tokens,
              output_tokens = chatbot_intent_metrics.output_tokens + EXCLUDED.output_tokens,
              thoughts_tokens = chatbot_intent_metrics.thoughts_tokens + EXCLUDED.thoughts_tokens
          `;
        });
      } catch {
        // Non-blocking metrics update
      }

      return {
        status: 200,
        body: {
          profile,
          operationalMode: result.body.operationalMode,
          replyText: result.body.replyText,
          clinicalRefusal: false,
          fallbackActivated: false,
          suggestedLinks: this.buildProfileLinks(profile, result.body.suggestedRoutes),
        },
      };
    }

    await this.deps.quotaRepo.finalizeLease({
      slotNo: reservation.slotNo,
      leaseId: reservation.leaseId,
      dispatchLogId: reservation.dispatchLogId,
      authenticated: result.authenticated,
      dispatchStatus: result.dispatchStatus,
      actualTokens: null,
    });

    return {
      status: 200,
      body: {
        profile,
        operationalMode: 'faq_fallback',
        replyText:
          'No pude conectar con el modelo de IA en este momento. Puedes volver a intentarlo en unos segundos o usar los accesos directos de tu panel.',
        clinicalRefusal: false,
        fallbackActivated: true,
        suggestedLinks: this.buildProfileLinks(profile, []),
      },
    };
  }
}
