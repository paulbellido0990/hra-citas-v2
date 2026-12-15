import { readFileSync } from 'node:fs';
import { CacheAside } from './shared/cache/cache-aside.js';
import { RedisRuntime } from './shared/cache/redis-runtime.js';
import { parseSpec009Configuration } from './config/env.js';
import { createAdmissionGate } from './shared/http/admission-gate.middleware.js';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { Router, type ErrorRequestHandler, type Express } from 'express';
import helmet from 'helmet';
import type { Logger } from 'pino';
import { NotificationSourceRepository } from './modules/notifications/notification-source.repository.js';
import { NotificationEvidenceRepository } from './modules/notifications/notification-evidence.repository.js';
import { NotificationOperationsService } from './modules/notifications/notification-operations.service.js';
import { createNotificationsRouter } from './modules/notifications/notifications.routes.js';
import { NotificationMechanismService } from './modules/notifications/notification-mechanism.service.js';
import { NotificationIntentService } from './modules/notifications/notification-intent.service.js';
import { NotificationAttemptService } from './modules/notifications/notification-attempt.service.js';
import { DemoMailCaptureRepository } from './modules/notifications/demo-mail-capture.repository.js';
import { NotificationRecoveryService } from './modules/notifications/notification-recovery.service.js';
import { NotificationDispatchService } from './modules/notifications/notification-dispatch.service.js';
import { NotificationWorker } from './modules/notifications/notification-worker.js';
import {
  inspectReferralScheduling,
  referredNotificationPertinenceSql,
} from './modules/referrals/referral-scheduling.service.js';
import { notificationPertinenceSql } from './modules/appointments/appointment-eligibility.js';
import type {
  NotificationSourceCapturePort,
  NotificationPertinenceSql,
} from './shared/notifications/source-capture.port.js';
import type { AppEnv } from './config/env.js';
import {
  createActiveSessionContextMiddleware,
  type AuthenticatedRequest,
  type AuthzMiddlewareDependencies,
} from './modules/access-control/authz.middleware.js';
import { createAdminAccountsRouter } from './modules/access-control/admin-accounts.routes.js';
import { AccountAdminService } from './modules/access-control/account-admin.service.js';
import { createReadinessProbe } from './shared/observability/readiness.js';
import { createReportCapabilitiesRouter } from './modules/reports/report-capabilities.routes.js';
import { createHospitalRecordAdminRouter } from './modules/hospital-records/hospital-record-admin.routes.js';
import { HospitalRecordAdminService } from './modules/hospital-records/hospital-record-admin.service.js';
import { createHospitalRecordsRouter } from './modules/hospital-records/hospital-records.routes.js';
import { DniAdapterClient } from './modules/hospital-records/dni-adapter.client.js';
import { DniAttestationRepository } from './modules/hospital-records/dni-attestation.repository.js';
import { createDniLookupRouter } from './modules/hospital-records/dni-lookup.routes.js';
import { DniLookupService } from './modules/hospital-records/dni-lookup.service.js';
import { DniProvenanceService } from './modules/hospital-records/dni-provenance.service.js';
import { DniQuotaRepository } from './modules/hospital-records/dni-quota.repository.js';
import { AiAdapterClient } from './modules/chatbot/ai-adapter.client.js';
import { ChatbotConfirmationService } from './modules/chatbot/chatbot-confirmation.service.js';
import { ChatbotDraftRepository } from './modules/chatbot/chatbot-draft.repository.js';
import { ChatbotEpochHandleRepository } from './modules/chatbot/chatbot-epoch-handle.repository.js';
import { ChatbotMetricsService } from './modules/chatbot/chatbot-metrics.service.js';
import { ChatbotQuotaRepository } from './modules/chatbot/chatbot-quota.repository.js';
import { ChatbotToolsExecutor } from './modules/chatbot/chatbot-tools.executor.js';
import { ChatbotAssistService } from './modules/chatbot/chatbot-assist.service.js';
import { ChatbotService } from './modules/chatbot/chatbot.service.js';
import { createChatbotRouter } from './modules/chatbot/chatbot.routes.js';
import { FaqCatalogService } from './modules/chatbot/faq-catalog.service.js';
import { NotificationConsentService } from './modules/patient-portal/notification-consent.service.js';
import { PatientPortalSummaryService } from './modules/patient-portal/patient-portal-summary.service.js';
import { createPatientPortalRouter } from './modules/patient-portal/patient-portal.routes.js';
import { HospitalRecordsService } from './modules/hospital-records/hospital-records.service.js';
import { createCatalogsRouter } from './modules/catalogs/catalogs.routes.js';
import { ConsultationRoomService } from './modules/catalogs/consultation-room.service.js';
import { EstablishmentService } from './modules/catalogs/establishment.service.js';
import { SpecialtyService } from './modules/catalogs/specialty.service.js';
import { createAdminMfaRouter } from './modules/access-control/admin-mfa.routes.js';
import { createMfaRouter } from './modules/auth/mfa.routes.js';
import { MfaService } from './modules/auth/mfa.service.js';
import { appointmentsRouter } from './modules/appointments/appointments.routes.js';
import { referralsRouter } from './modules/referrals/referrals.routes.js';
import { schedulingRouter } from './modules/medical-schedules/scheduling.routes.js';
import { AuditQueryService } from './modules/audit/audit-query.service.js';
import { createAuditRouter } from './modules/audit/audit.routes.js';
import { AuditRepository } from './modules/audit/audit.repository.js';
import {
  auditMalformedRegistrationJson,
  createRegistrationRouter,
} from './modules/auth/registration.routes.js';
import { RegistrationService } from './modules/auth/registration.service.js';
import { LoginService } from './modules/auth/login.service.js';
import { auditMalformedLoginJson, createSessionRouter } from './modules/auth/session.routes.js';
import {
  auditMalformedRecoveryJson,
  createRecoveryRouter,
} from './modules/auth/recovery.routes.js';
import { RecoveryService } from './modules/auth/recovery.service.js';
import { DeferredContactWork } from './shared/delivery/deferred-contact-work.js';
import { createCsrfRouter } from './modules/auth/csrf.routes.js';
import { createSessionService, type SessionService } from './modules/auth/session.service.js';
import type { DatabaseContext } from './shared/db/prisma.js';
import {
  createContactDeliveryPort,
  type ContactDeliveryPort,
} from './shared/delivery/contact-delivery.js';
import {
  createErrorHandler,
  createNotFoundHandler,
  jsonBodyTooLarge,
} from './shared/http/errors.js';
import {
  CORRELATION_ID_HEADER,
  correlationMiddleware,
} from './shared/observability/correlation.js';
import { createHttpLogger, createLogger } from './shared/observability/logger.js';
import { createMetrics } from './shared/observability/metrics.js';
import { createCachePerformanceTracker } from './shared/observability/cache-performance.js';
import { createOperationRegistry } from './shared/observability/operation-registry.js';
import { createDiagnosticsRouter } from './modules/reports/diagnostics.routes.js';
import { createReportsRouter, reportPersistenceErrors } from './modules/reports/reports.routes.js';
import { createReportTransaction } from './modules/reports/report-transaction.js';
import {
  auditEarlyReportExportFailure,
  startReportRequest,
  withReportSessionPrefilter,
} from './modules/reports/report-request.js';
import {
  createReportExportRouter,
  installReportExportBodyParser,
} from './modules/reports/report-export.routes.js';
import { requireReportSealConfiguration } from './config/env.js';
import {
  createPostgresAbuseProtectionStore,
  type AbuseProtectionStore,
} from './shared/security/abuse-protection.js';
import {
  CSRF_HEADER_NAME,
  createCsrfProtection,
  type CsrfProtectionBundle,
} from './shared/security/csrf.js';

export interface AppServices {
  notificationSource: NotificationSourceCapturePort;
  notificationPertinence: NotificationPertinenceSql;
  notificationMechanism: NotificationMechanismService;
  notificationWorker: NotificationWorker;
  env: AppEnv;
  db: DatabaseContext;
  logger: Logger;
  auditRepository: AuditRepository;
  sessionService: SessionService;
  abuseProtection: AbuseProtectionStore;
  contactDelivery: ContactDeliveryPort;
  csrf: CsrfProtectionBundle;
  authzDeps: AuthzMiddlewareDependencies;
}

export interface CreateAppOptions {
  env: AppEnv;
  db: DatabaseContext;
  logger?: Logger;
  clock?: () => Date;
  chatbotQuotaClock?: () => Date | undefined;
  mountApiRoutes?: (apiRouter: Router, services: AppServices) => void;
}

export interface CreatedApp {
  metrics: ReturnType<typeof createMetrics>;
  app: Express;
  services: AppServices;
  drainBackgroundWork: () => Promise<void>;
}

function normalizeOrigin(rawUrl: string): string {
  return new URL(rawUrl).origin;
}

export function createApp(options: CreateAppOptions): CreatedApp {
  const { env, db } = options;
  requireReportSealConfiguration(env);
  const logger = options.logger ?? createLogger();
  const auditRepository = new AuditRepository(db.prisma);
  const allowRealEmails = env.MAIL_DELIVERY_MODE === 'smtp';
  const notificationSource = new NotificationSourceRepository(
    async (tx, referralId, appointmentId) => {
      const history = await inspectReferralScheduling(tx, referralId);
      return (
        !history.inconsistent &&
        [...history.projections.values()].some((value) => value.appointmentId === appointmentId)
      );
    },
    allowRealEmails,
  );
  const notificationPertinence: NotificationPertinenceSql = (input) =>
    notificationPertinenceSql({
      ...input,
      referralCoherence: referredNotificationPertinenceSql(input),
    });
  const notificationEvidence = new NotificationEvidenceRepository(auditRepository);
  const notificationMechanism = new NotificationMechanismService(db.prisma);
  const notificationIntents = new NotificationIntentService(
    db.prisma,
    notificationEvidence,
    allowRealEmails,
  );
  const notificationAttempts = new NotificationAttemptService(
    env.DATABASE_URL,
    notificationEvidence,
    undefined,
    db.resources,
  );
  const notificationCaptures = new DemoMailCaptureRepository(
    env.CSRF_SECRET,
    notificationEvidence,
    notificationPertinence,
    undefined,
    allowRealEmails,
  );
  const notificationRecovery = new NotificationRecoveryService(
    env.DATABASE_URL,
    notificationEvidence,
    undefined,
    db.resources,
    allowRealEmails,
  );
  const sessionService = createSessionService(env, db.prisma, auditRepository, options.clock);
  const abuseProtection = createPostgresAbuseProtectionStore(env, db.pool, auditRepository);
  const contactDelivery = createContactDeliveryPort(env, db.prisma, logger);
  const notificationDispatch = new NotificationDispatchService(
    db.prisma,
    notificationAttempts,
    notificationCaptures,
    notificationRecovery,
    env.WEB_BASE_URL,
    undefined,
    notificationEvidence,
    env.MAIL_DELIVERY_MODE === 'smtp'
      ? { mode: 'smtp', fromAddress: env.MAIL_FROM, port: contactDelivery }
      : undefined,
  );
  const notificationWorker = new NotificationWorker(
    db.prisma,
    notificationMechanism,
    notificationIntents,
    notificationDispatch,
    undefined,
    25,
    () => {
      logger.error('No fue posible procesar el ciclo de notificaciones administrativas.');
    },
  );

  const allowedOrigin = normalizeOrigin(env.WEB_BASE_URL);

  const reportTransactions = createReportTransaction(db.pool);
  const auditExportRejection = auditEarlyReportExportFailure(auditRepository, reportTransactions);
  const csrf = createCsrfProtection({
    csrfSecret: env.CSRF_SECRET,
    cookieSecure: env.COOKIE_SECURE,
    allowedOrigins: [allowedOrigin],
    auditRejection: auditExportRejection,
    // Vincula CSRF exclusivamente a la sesión validada en PostgreSQL (nunca a cookies revocadas/forjadas).
    resolveSessionCookie: (req) => (req as AuthenticatedRequest).activeCsrfSessionId,
  });

  const authzDeps: AuthzMiddlewareDependencies = {
    prisma: db.prisma,
    sessionService,
    auditRepository,
    sessionCookieName: csrf.cookieNames.sessionCookieName,
  };

  const services: AppServices = {
    notificationSource,
    notificationPertinence,
    notificationMechanism,
    notificationWorker,
    env,
    db,
    logger,
    auditRepository,
    sessionService,
    abuseProtection,
    contactDelivery,
    csrf,
    authzDeps,
  };

  const app = express();
  app.use((req, res, next) => metrics.middleware(req, res, next));
  app.use((req, res, next) => performanceTracker.middleware(req, res, next));
  app.use(correlationMiddleware);
  app.use((req, res, next) => httpLogger(req, res, next));
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
      frameguard: { action: 'deny' },
      referrerPolicy: { policy: 'no-referrer' },
    }),
  );

  app.use(
    cors({
      origin: (requestOrigin, callback) => {
        if (!requestOrigin) {
          callback(null, false);
          return;
        }
        try {
          const normalized = normalizeOrigin(requestOrigin);
          callback(null, normalized === allowedOrigin);
        } catch {
          callback(null, false);
        }
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', CSRF_HEADER_NAME, CORRELATION_ID_HEADER, 'Idempotency-Key'],
      exposedHeaders: [
        CORRELATION_ID_HEADER,
        'Retry-After',
        'Idempotency-Replayed',
        'Content-Length',
        'Content-Digest',
        'Content-Disposition',
      ],
    }),
  );

  app.use(cookieParser());
  const protectedReports = [
    '/api/v1/admin/reports',
    '/api/v1/admin/observability',
    '/api/v1/admin/audit-logs/actions',
  ];
  app.use(protectedReports, (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  const contactWork = new DeferredContactWork(logger);
  const registration = new RegistrationService(
    env,
    db.prisma,
    auditRepository,
    abuseProtection,
    contactDelivery,
    contactWork,
  );
  const recovery = new RecoveryService(
    env,
    db.prisma,
    auditRepository,
    sessionService,
    abuseProtection,
    contactDelivery,
    contactWork,
  );
  const login = new LoginService(db.prisma, sessionService, auditRepository, abuseProtection);
  app.use('/api/v1', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use('/api/v1', startReportRequest);
  app.use(
    '/api/v1',
    createAdmissionGate({
      resources: db.resources,
      audit: auditRepository,
      logger,
      markRejected: (req, res) => {
        registry.markAdmissionRejected(req, res);
        performanceTracker.markOverloadRejected(res);
      },
    }),
  );
  installReportExportBodyParser(app, auditExportRejection);
  app.use(express.json({ limit: '64kb' }));
  const reportScopeBodyErrors: ErrorRequestHandler = (error: unknown, req, res, next) => {
    const rejection = jsonBodyTooLarge(error, 'La solicitud de concesión excede el límite.');
    if (rejection && req.method === 'PUT' && req.path === '/') {
      res.set('Cache-Control', 'no-store');
      next(rejection);
      return;
    }
    next(error);
  };
  app.use('/api/v1/admin/accounts/:accountId/report-scopes/:action', reportScopeBodyErrors);
  app.use(auditMalformedRegistrationJson(registration));
  app.use(auditMalformedLoginJson(login));
  app.use(auditMalformedRecoveryJson(recovery));

  const readiness = createReadinessProbe(db.pool);
  app.get('/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      service: 'hra-citas-v2-api',
    });
  });
  app.get('/ready', async (_req, res) => {
    const signal = new AbortController();
    const cancel = () => signal.abort();
    res.once('close', cancel);
    try {
      const available = await readiness.check(signal.signal);
      if (!signal.signal.aborted) {
        res
          .set('Cache-Control', 'no-store')
          .status(available ? 200 : 503)
          .json({ status: available ? 'ready' : 'not_ready' });
      }
    } finally {
      res.removeListener('close', cancel);
    }
  });

  // Resuelve contexto de sesión vigente en PostgreSQL antes de emitir/validar CSRF en /api/v1.
  const activeSessionContext = withReportSessionPrefilter(
    authzDeps,
    reportTransactions,
    createActiveSessionContextMiddleware(authzDeps),
  );
  app.use('/api/v1', (req, res, next) =>
    db.resources
      ? db.resources.scope('foreground', () => activeSessionContext(req, res, next))
      : activeSessionContext(req, res, next),
  );

  const apiRouter = Router();
  const clock = options.clock ?? (() => new Date());
  const cacheConfiguration =
    db.resources && process.env.CACHE_MODE === 'shared'
      ? parseSpec009Configuration(process.env)
      : undefined;
  const cache = cacheConfiguration
    ? new CacheAside(
        db,
        new RedisRuntime({
          url: cacheConfiguration.REDIS_URL,
          runId: cacheConfiguration.SPEC009_RUN_ID,
          owner: db.resources!.options.instanceId,
        }),
        cacheConfiguration.SPEC009_RUN_ID,
        readFileSync(new URL('./shared/cache/cache-quota.lua', import.meta.url), 'utf8'),
        db.observer,
        {
          recordCache: (family, field) => performanceTracker.recordCache(family, field),
          recordRedisLatency: (family, durationMs) =>
            performanceTracker.recordRedisLatency(family, durationMs),
        },
      )
    : undefined;

  const auditQuery = new AuditQueryService(db.prisma, auditRepository, clock);
  apiRouter.use(createAuditRouter(auditQuery, authzDeps));
  apiRouter.use(createCsrfRouter(csrf));
  // Protección CSRF centralizada para toda ruta mutadora bajo /api/v1 (métodos seguros exentos).
  apiRouter.use(
    [
      '/appointments',
      '/admin/appointments',
      '/referrals',
      '/admin/referrals',
      '/patient-portal',
      '/admin/hospital-records',
      '/admin/notifications',
      '/admin/accounts/:accountId/report-scopes',
    ],
    (_req, res, next) => {
      res.set('Cache-Control', 'no-store');
      next();
    },
  );
  apiRouter.use(csrf.csrfProtectionMiddleware);
  apiRouter.use(schedulingRouter(authzDeps, options.clock, notificationSource, cache));
  apiRouter.use(appointmentsRouter(authzDeps, options.clock, notificationSource));
  apiRouter.use(
    referralsRouter(authzDeps, abuseProtection, env.CSRF_SECRET, options.clock, notificationSource),
  );

  const dniQuotaRepository = new DniQuotaRepository(db.prisma);
  const dniAttestationRepository = new DniAttestationRepository(db.prisma);
  const dniProvenanceService = env.DNI_PROVENANCE_SEAL_KEY
    ? new DniProvenanceService(env.DNI_PROVENANCE_SEAL_KEY)
    : null;
  const dniAdapterClient = env.DNI_ADAPTER_INTERNAL_SECRET
    ? new DniAdapterClient({
        baseUrl: env.DNI_ADAPTER_BASE_URL,
        internalSecret: env.DNI_ADAPTER_INTERNAL_SECRET,
        timeoutMs: env.DNI_ADAPTER_TIMEOUT_MS,
        maxConcurrency: env.DNI_ADAPTER_MAX_CONCURRENCY,
        expectedMode: env.DNI_ADAPTER_MODE,
      })
    : null;

  apiRouter.use(
    createRegistrationRouter(registration, env.SYNTHETIC_EMAIL_DOMAIN, {
      allowRealEmails: env.MAIL_DELIVERY_MODE === 'smtp',
      turnstileSiteKey: env.TURNSTILE_SITE_KEY,
      turnstileSecretKey: env.TURNSTILE_SECRET_KEY,
      dniAutofill:
        env.DNI_ADAPTER_MODE === 'live' &&
        env.DNI_ADAPTER_LIVE_AUTHORIZED &&
        dniAdapterClient !== null
          ? {
              enabled: true,
              adapterClient: dniAdapterClient,
              quotaRepository: dniQuotaRepository,
              dailyQuota: env.DNI_ADAPTER_DAILY_QUOTA,
              abuseProtection,
            }
          : undefined,
    }),
  );

  apiRouter.use(createSessionRouter(login, authzDeps, csrf.cookieNames, env));
  apiRouter.use(
    createRecoveryRouter(recovery, { allowRealEmails: env.MAIL_DELIVERY_MODE === 'smtp' }),
  );
  const mfa = new MfaService(
    db.prisma,
    sessionService,
    auditRepository,
    env,
    abuseProtection,
    options.clock,
  );
  apiRouter.use(createMfaRouter(mfa, authzDeps, csrf.cookieNames, env.COOKIE_SECURE));
  apiRouter.use(createAdminMfaRouter(mfa, authzDeps));
  const hospitalRecords = new HospitalRecordsService(db.prisma, auditRepository, clock);
  const hospitalRecordAdmin = new HospitalRecordAdminService(
    db.prisma,
    auditRepository,
    abuseProtection,
    env.CSRF_SECRET,
    options.clock,
    dniProvenanceService,
    dniAttestationRepository,
    env.DNI_ADAPTER_MODE === 'live',
  );
  const accounts = new AccountAdminService(auditRepository, sessionService);
  apiRouter.use(createHospitalRecordsRouter(hospitalRecords, authzDeps));
  apiRouter.use(createHospitalRecordAdminRouter(hospitalRecordAdmin, authzDeps));
  const dniLookupService = new DniLookupService({
    prisma: db.prisma,
    env,
    auditRepository,
    abuseProtection,
    quotaRepository: dniQuotaRepository,
    attestationRepository: dniAttestationRepository,
    provenanceService: dniProvenanceService,
    adapterClient: dniAdapterClient,
    clock: options.clock,
  });
  apiRouter.use(createDniLookupRouter(dniLookupService, authzDeps));
  const notificationOperations = new NotificationOperationsService(
    db.prisma,
    auditRepository,
    notificationEvidence,
    abuseProtection,
    env.CSRF_SECRET,
    options.clock,
  );
  apiRouter.use(createNotificationsRouter(notificationOperations, authzDeps));
  const notificationConsentService = new NotificationConsentService(
    db.prisma,
    auditRepository,
    options.clock,
  );
  const patientPortalSummaryService = new PatientPortalSummaryService(
    db.prisma,
    auditRepository,
    options.clock,
  );
  apiRouter.use(
    createPatientPortalRouter(notificationConsentService, patientPortalSummaryService, authzDeps),
  );
  apiRouter.use(createAdminAccountsRouter(authzDeps, accounts, hospitalRecords, clock));
  apiRouter.use(createReportCapabilitiesRouter(authzDeps, clock));
  apiRouter.use(
    createDiagnosticsRouter(
      authzDeps,
      clock,
      () => metrics.snapshot(),
      () => performanceTracker.snapshot(),
    ),
  );
  apiRouter.use(createReportsRouter(authzDeps, reportTransactions, env.REPORT_SEAL_KEY));
  apiRouter.use(createReportExportRouter(authzDeps, reportTransactions, env.REPORT_SEAL_KEY));
  const establishmentService = new EstablishmentService(db.prisma, auditRepository, clock);
  const specialtyService = new SpecialtyService(db.prisma, auditRepository, clock, cache);
  const consultationRoomService = new ConsultationRoomService(
    db.prisma,
    auditRepository,
    clock,
    cache,
  );
  apiRouter.use(
    createCatalogsRouter({
      authzDeps,
      establishmentService,
      specialtyService,
      consultationRoomService,
      clock,
      notificationSource,
    }),
  );
  const chatbotEpochHandleRepo = new ChatbotEpochHandleRepository(db.prisma);
  const chatbotDraftRepo = new ChatbotDraftRepository(db.prisma, chatbotEpochHandleRepo);
  const chatbotConfirmationService = new ChatbotConfirmationService({
    prisma: db.prisma,
    auditRepository,
    epochHandleRepo: chatbotEpochHandleRepo,
    draftRepo: chatbotDraftRepo,
    notificationSource,
    clock: options.clock,
  });
  const chatbotFaqService = new FaqCatalogService();
  const chatbotQuotaRepo = new ChatbotQuotaRepository(db.prisma, options.chatbotQuotaClock);
  const chatbotToolsExecutor = new ChatbotToolsExecutor(
    db.prisma,
    chatbotFaqService,
    chatbotEpochHandleRepo,
    specialtyService,
  );
  const chatbotAiClient = AiAdapterClient.fromEnv(env);
  const chatbotService = new ChatbotService({
    env,
    prisma: db.prisma,
    auditRepository,
    abuseProtection,
    sessionService,
    faqService: chatbotFaqService,
    epochHandleRepo: chatbotEpochHandleRepo,
    quotaRepo: chatbotQuotaRepo,
    toolsExecutor: chatbotToolsExecutor,
    aiClient: chatbotAiClient,
    sessionCookieName: csrf.cookieNames.sessionCookieName,
    createBookingDraft: (input) => chatbotConfirmationService.createBookingDraft(input),
  });
  const chatbotAssistService = new ChatbotAssistService({
    env,
    prisma: db.prisma,
    abuseProtection,
    quotaRepo: chatbotQuotaRepo,
    aiClient: chatbotAiClient,
    getMetricsSnapshot: () => metrics.snapshot(),
    getPerformanceSnapshot: () => performanceTracker.snapshot(),
  });
  const chatbotMetricsService = new ChatbotMetricsService(db.prisma);
  apiRouter.use(
    createChatbotRouter({
      authzDeps,
      epochHandleRepo: chatbotEpochHandleRepo,
      handlers: {
        listFaq: (input) => chatbotService.listFaq(input),
        assist: ({ req, session, body, correlationId }) =>
          chatbotAssistService.assist({
            session,
            ipAddress: req.ip,
            body,
            correlationId,
          }),
        processTurn: ({ req, body, correlationId }) => {
          const work = () =>
            chatbotService.processTurn({
              session: req.authSession!,
              rawSessionCookie:
                typeof req.cookies?.[csrf.cookieNames.sessionCookieName] === 'string'
                  ? (req.cookies[csrf.cookieNames.sessionCookieName] as string)
                  : undefined,
              ipAddress: req.ip,
              body,
              correlationId,
            });
          return db.resources
            ? db.resources.scope('foreground', work, {
                deadline: performance.now() + env.AI_ASSISTANT_TURN_TIMEOUT_MS,
              })
            : work();
        },
        createCancellationDraft: ({ req, appointmentOpaqueHandle, correlationId }) =>
          chatbotConfirmationService.createCancellationDraft({
            session: req.authSession!,
            appointmentOpaqueHandle,
            correlationId,
          }),
        confirmDraft: ({ req, draftId, idempotencyKey, body, correlationId }) =>
          chatbotConfirmationService.confirmDraft({
            session: req.authSession!,
            draftId,
            idempotencyKey,
            body,
            ipAddress: req.ip,
            correlationId,
          }),
        queryMetrics: (input, tx) => chatbotMetricsService.queryMetrics(input, tx),
      },
    }),
  );
  const prefix = '/api/v1';
  app.use(prefix, apiRouter);
  const registry = createOperationRegistry([
    { router: app.router, prefix: '' },
    { router: apiRouter, prefix },
  ]);
  // Synthetic guard probes share PRE_ROUTING and cannot add production metric series.
  // Freeze the real operation registry before the test-only injection hook.
  if (options.mountApiRoutes) {
    if (env.NODE_ENV !== 'test')
      throw new Error('Synthetic route injection requires NODE_ENV=test');
    options.mountApiRoutes(apiRouter, services);
  }
  const metrics = createMetrics(registry);
  const performanceTracker = createCachePerformanceTracker({
    instance: metrics.snapshot().instance,
    clock: () => clock().getTime(),
    registry,
    readState: () => cache?.snapshotResources().health.state ?? 'CLOSED',
    readResources: () => {
      const cacheSnap = cache?.snapshotResources();
      const resSnap = db.resources?.snapshot();
      return {
        poolTotal: db.pool.totalCount,
        poolIdle: db.pool.idleCount,
        poolWaiting: db.pool.waitingCount,
        dedicated: resSnap ? resSnap.notifications.pair + resSnap.notifications.recovery : 0,
        redisClients: cacheSnap?.redis.ready ?? 0,
        inFlight: resSnap?.http.active ?? 0,
        admissionWaiting: resSnap?.http.waiting ?? 0,
        refreshInFlight: cacheSnap?.origin.active ?? 0,
        refreshQueued: cacheSnap?.publication.queued ?? 0,
      };
    },
  });
  const httpLogger = createHttpLogger(logger, registry.resolve);

  app.use((_req, res, next) => {
    registry.markUnmatched(res);
    next();
  });
  app.use(createNotFoundHandler());
  app.use(csrf.csrfErrorHandler);
  app.use(protectedReports, reportPersistenceErrors);
  app.use(
    createErrorHandler(db.resources, (req, res) => {
      registry.markAdmissionRejected(req, res);
      performanceTracker.markOverloadRejected(res);
    }),
  );

  return {
    app,
    services,
    metrics,
    drainBackgroundWork: async () => {
      await readiness.close();
      await notificationWorker.stop();
      await cache?.close();
      await contactWork.drain();
      await reportTransactions.close();
    },
  };
}
