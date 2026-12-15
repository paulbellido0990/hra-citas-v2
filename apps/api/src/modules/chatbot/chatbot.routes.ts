import type { Prisma } from '../../generated/prisma/client.js';
import { authorizeReportSessionInTransaction } from '../access-control/transactional-authz.js';
import { forbiddenAccess } from '../access-control/rbac-policy.js';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  requireMfa,
  requireSession,
  type AuthenticatedRequest,
  type AuthzMiddlewareDependencies,
} from '../access-control/authz.middleware.js';
import { eligibleReportScope } from '../access-control/report-scopes.service.js';
import { resolveCorrelationId } from '../../shared/observability/correlation.js';
import type { ChatbotEpochHandleRepository } from './chatbot-epoch-handle.repository.js';

export const CHATBOT_MAX_REQUEST_BYTES = 16 * 1024;

const faqQuerySchema = z
  .object({
    locale: z.enum(['es', 'qu']).default('es'),
    category: z.enum(['CITAS', 'REFERENCIAS', 'PORTAL', 'HORARIOS', 'EMERGENCIAS']).optional(),
    q: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

const turnBodySchema = z
  .object({
    message: z.string().trim().min(1).max(1000),
    locale: z.enum(['es', 'qu']).default('es'),
    externalProviderOptIn: z.boolean().default(false),
    selectedOpaqueHandles: z
      .array(z.string().regex(/^(slot|appt|ref)_[0-9a-f]{8}$/))
      .max(4)
      .optional(),
  })
  .strict();

const cancelDraftBodySchema = z
  .object({
    appointmentOpaqueHandle: z.string().regex(/^appt_[0-9a-f]{8}$/),
  })
  .strict();

const confirmDraftBodySchema = z
  .object({
    humanConfirmed: z.literal(true),
    paramsSha256: z.string().regex(/^[0-9a-f]{64}$/),
    summarySha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();

const metricsQuerySchema = z
  .object({
    fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

const assistBodySchema = z
  .object({
    message: z.string().trim().min(1).max(1000),
    locale: z.enum(['es', 'qu']).default('es'),
    currentRoute: z
      .string()
      .trim()
      .max(120)
      .regex(/^\/[^\s]*$/)
      .default('/'),
    history: z
      .array(
        z.strictObject({
          role: z.enum(['user', 'assistant']),
          text: z.string().trim().min(1).max(800),
        }),
      )
      .max(6)
      .default([]),
  })
  .strict();

export interface ChatbotRouteHandlers {
  listFaq?: (input: z.infer<typeof faqQuerySchema>) => Promise<{ status: number; body: unknown }>;
  assist?: (input: {
    req: Request;
    session: import('../auth/session.service.js').ValidatedSessionContext | null;
    body: z.infer<typeof assistBodySchema>;
    correlationId: string;
  }) => Promise<{ status: number; body: unknown; retryAfterSeconds?: number }>;
  processTurn?: (input: {
    req: AuthenticatedRequest;
    body: z.infer<typeof turnBodySchema>;
    correlationId: string;
  }) => Promise<{ status: number; body: unknown; retryAfterSeconds?: number }>;
  createCancellationDraft?: (input: {
    req: AuthenticatedRequest;
    appointmentOpaqueHandle: string;
    correlationId: string;
  }) => Promise<{ status: number; body: unknown }>;
  confirmDraft?: (input: {
    req: AuthenticatedRequest;
    draftId: string;
    idempotencyKey: string;
    body: z.infer<typeof confirmDraftBodySchema>;
    correlationId: string;
  }) => Promise<{ status: number; body: unknown; idempotencyReplayed?: boolean }>;
  queryMetrics?: (
    input: {
      fromDate: string;
      toDate: string;
      limit: number;
    },
    tx: Prisma.TransactionClient,
  ) => Promise<{ status: number; body: unknown }>;
}

export interface ChatbotRouterDeps {
  authzDeps: AuthzMiddlewareDependencies;
  epochHandleRepo: ChatbotEpochHandleRepository;
  handlers?: ChatbotRouteHandlers;
}

function sendNoStoreJson(
  res: Response,
  status: number,
  body: unknown,
  correlationId: string,
  extraHeaders?: Record<string, string>,
): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Correlation-Id', correlationId);
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      res.setHeader(k, v);
    }
  }
  res.status(status).json(body);
}

function enforceChatbotPayloadLimit(req: Request, res: Response, next: NextFunction): void {
  const correlationId = resolveCorrelationId(req.header('x-correlation-id'));
  const contentLength = Number(req.headers['content-length'] ?? 0);
  const approxBody = req.body ? Buffer.byteLength(JSON.stringify(req.body), 'utf8') : 0;
  if (contentLength > CHATBOT_MAX_REQUEST_BYTES || approxBody > CHATBOT_MAX_REQUEST_BYTES) {
    sendNoStoreJson(
      res,
      413,
      {
        code: 'PAYLOAD_TOO_LARGE',
        message: 'La carga útil excede el límite permitido para el asistente.',
        correlationId,
      },
      correlationId,
    );
    return;
  }
  next();
}

export function createChatbotRouter(deps: ChatbotRouterDeps): Router {
  const router = Router();
  const requireAuth = requireSession(deps.authzDeps);
  const requireMfaMw = requireMfa(deps.authzDeps);
  const handlers = deps.handlers ?? {};

  // 1. Public safe GET FAQ endpoint (only endpoint accessible to anonymous visitors)
  router.get('/chatbot/faq', async (req: Request, res: Response, next: NextFunction) => {
    const correlationId = resolveCorrelationId(req.header('x-correlation-id'));
    try {
      const parsed = faqQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        sendNoStoreJson(
          res,
          400,
          { code: 'VALIDATION_ERROR', message: 'Parámetros de FAQ inválidos.', correlationId },
          correlationId,
        );
        return;
      }
      if (!handlers.listFaq) {
        sendNoStoreJson(
          res,
          200,
          {
            locale: parsed.data.locale,
            pilotLanguageAvailable: false,
            prototypeDisclaimer:
              'Contenido curado del prototipo académico HRA; no constituye normativa oficial validada.',
            items: [],
          },
          correlationId,
        );
        return;
      }
      const result = await handlers.listFaq(parsed.data);
      sendNoStoreJson(res, result.status, result.body, correlationId);
    } catch (err) {
      next(err);
    }
  });

  // 1b. Free-form role-isolated conversational assistant (server derives profile from verified session)
  router.post(
    '/chatbot/assist',
    enforceChatbotPayloadLimit,
    async (req: Request, res: Response, next: NextFunction) => {
      const correlationId = resolveCorrelationId(req.header('x-correlation-id'));
      try {
        const parsed = assistBodySchema.safeParse(req.body);
        if (!parsed.success) {
          sendNoStoreJson(
            res,
            400,
            {
              code: 'VALIDATION_ERROR',
              message: 'Solicitud del asistente inválida.',
              correlationId,
            },
            correlationId,
          );
          return;
        }
        if (!handlers.assist) {
          sendNoStoreJson(
            res,
            503,
            {
              code: 'CHATBOT_QUOTA_UNAVAILABLE',
              message: 'Servicio del asistente aún no inicializado.',
              correlationId,
            },
            correlationId,
          );
          return;
        }
        const rawCookie =
          typeof req.cookies?.[deps.authzDeps.sessionCookieName] === 'string'
            ? (req.cookies[deps.authzDeps.sessionCookieName] as string)
            : undefined;
        let session: import('../auth/session.service.js').ValidatedSessionContext | null = null;
        if (rawCookie) {
          const validated = await deps.authzDeps.sessionService.validateSession({
            rawToken: rawCookie,
            touchActivity: true,
            ipAddress: req.ip ?? null,
            correlationId,
          });
          if (validated.valid) session = validated.session;
        }
        const result = await handlers.assist({
          req,
          session,
          body: parsed.data,
          correlationId,
        });
        if (result.retryAfterSeconds) {
          res.setHeader('Retry-After', String(result.retryAfterSeconds));
        }
        sendNoStoreJson(res, result.status, result.body, correlationId);
      } catch (err) {
        next(err);
      }
    },
  );

  // 2. Authenticated administrative turn (session + CSRF, never downgrades to anonymous)
  router.post(
    '/chatbot/turns',
    requireAuth,
    enforceChatbotPayloadLimit,
    async (req: Request, res: Response, next: NextFunction) => {
      const correlationId = resolveCorrelationId(req.header('x-correlation-id'));
      try {
        const parsed = turnBodySchema.safeParse(req.body);
        if (!parsed.success) {
          sendNoStoreJson(
            res,
            400,
            {
              code: 'VALIDATION_ERROR',
              message: 'Solicitud de turno del asistente inválida.',
              correlationId,
            },
            correlationId,
          );
          return;
        }
        if (!handlers.processTurn) {
          sendNoStoreJson(
            res,
            503,
            {
              code: 'CHATBOT_QUOTA_UNAVAILABLE',
              message: 'Servicio del asistente aún no inicializado.',
              correlationId,
            },
            correlationId,
          );
          return;
        }
        const result = await handlers.processTurn({
          req: req as AuthenticatedRequest,
          body: parsed.data,
          correlationId,
        });
        const extra =
          result.retryAfterSeconds !== undefined
            ? { 'Retry-After': String(result.retryAfterSeconds) }
            : undefined;
        sendNoStoreJson(res, result.status, result.body, correlationId, extra);
      } catch (err) {
        next(err);
      }
    },
  );

  // 3. UI-initiated cancellation draft (never callable by Gemini)
  router.post(
    '/chatbot/drafts/cancel-appointment',
    requireAuth,
    enforceChatbotPayloadLimit,
    async (req: Request, res: Response, next: NextFunction) => {
      const correlationId = resolveCorrelationId(req.header('x-correlation-id'));
      try {
        const parsed = cancelDraftBodySchema.safeParse(req.body);
        if (!parsed.success) {
          sendNoStoreJson(
            res,
            400,
            {
              code: 'VALIDATION_ERROR',
              message: 'Identificador de borrador de cancelación inválido.',
              correlationId,
            },
            correlationId,
          );
          return;
        }
        if (!handlers.createCancellationDraft) {
          sendNoStoreJson(
            res,
            503,
            {
              code: 'CHATBOT_QUOTA_UNAVAILABLE',
              message: 'Preparación de cancelación aún no inicializada.',
              correlationId,
            },
            correlationId,
          );
          return;
        }
        const result = await handlers.createCancellationDraft({
          req: req as AuthenticatedRequest,
          appointmentOpaqueHandle: parsed.data.appointmentOpaqueHandle,
          correlationId,
        });
        sendNoStoreJson(res, result.status, result.body, correlationId);
      } catch (err) {
        next(err);
      }
    },
  );

  // 4. Human-confirmed ACID execution (201 booking / 200 cancellation)
  router.post(
    '/chatbot/confirmations/:draftId',
    requireAuth,
    enforceChatbotPayloadLimit,
    async (req: Request, res: Response, next: NextFunction) => {
      const correlationId = resolveCorrelationId(req.header('x-correlation-id'));
      try {
        const draftId = String(req.params.draftId ?? '');
        if (!z.string().uuid().safeParse(draftId).success) {
          sendNoStoreJson(
            res,
            400,
            { code: 'VALIDATION_ERROR', message: 'draftId inválido.', correlationId },
            correlationId,
          );
          return;
        }
        const idempotencyKey = String(req.headers['idempotency-key'] ?? '').trim();
        if (idempotencyKey.length < 16 || idempotencyKey.length > 128) {
          sendNoStoreJson(
            res,
            400,
            {
              code: 'VALIDATION_ERROR',
              message: 'Cabecera Idempotency-Key obligatoria (16..128 caracteres).',
              correlationId,
            },
            correlationId,
          );
          return;
        }
        const parsed = confirmDraftBodySchema.safeParse(req.body);
        if (!parsed.success) {
          sendNoStoreJson(
            res,
            400,
            {
              code: 'VALIDATION_ERROR',
              message: 'Confirmación humana o huellas SHA-256 inválidas.',
              correlationId,
            },
            correlationId,
          );
          return;
        }
        if (!handlers.confirmDraft) {
          sendNoStoreJson(
            res,
            503,
            {
              code: 'CHATBOT_QUOTA_UNAVAILABLE',
              message: 'Servicio de confirmación aún no inicializado.',
              correlationId,
            },
            correlationId,
          );
          return;
        }
        const result = await handlers.confirmDraft({
          req: req as AuthenticatedRequest,
          draftId,
          idempotencyKey,
          body: parsed.data,
          correlationId,
        });
        const extra = result.idempotencyReplayed ? { 'Idempotency-Replayed': 'true' } : undefined;
        sendNoStoreJson(res, result.status, result.body, correlationId, extra);
      } catch (err) {
        next(err);
      }
    },
  );

  // 5. Clear chatbot session state (increment sessionEpoch + invalidate PENDING drafts & handles)
  router.post(
    '/chatbot/session/clear',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      const correlationId = resolveCorrelationId(req.header('x-correlation-id'));
      try {
        const authReq = req as AuthenticatedRequest;
        const sessionId = authReq.authSession?.sessionId;
        if (!sessionId) {
          sendNoStoreJson(
            res,
            401,
            { code: 'UNAUTHENTICATED', message: 'Sesión requerida.', correlationId },
            correlationId,
          );
          return;
        }
        await deps.epochHandleRepo.incrementEpochAndClearSession(sessionId);
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Correlation-Id', correlationId);
        res.status(204).end();
      } catch (err) {
        next(err);
      }
    },
  );

  // 6. Anonymized intent metrics (SPEC-008 requireMfa + diagnostics_read scope)
  router.get(
    '/admin/chatbot/metrics',
    requireAuth,
    requireMfaMw,
    async (req: Request, res: Response, next: NextFunction) => {
      const correlationId = resolveCorrelationId(req.header('x-correlation-id'));
      try {
        const authReq = req as AuthenticatedRequest;
        const parsed = metricsQuerySchema.safeParse(req.query);
        if (!parsed.success) {
          sendNoStoreJson(
            res,
            400,
            {
              code: 'VALIDATION_ERROR',
              message: 'Parámetros de métricas inválidos.',
              correlationId,
            },
            correlationId,
          );
          return;
        }
        const from = new Date(`${parsed.data.fromDate}T00:00:00.000Z`);
        const to = new Date(`${parsed.data.toDate}T00:00:00.000Z`);
        const diffDays = (to.getTime() - from.getTime()) / (24 * 60 * 60 * 1000);
        if (Number.isNaN(diffDays) || diffDays < 0) {
          sendNoStoreJson(
            res,
            400,
            { code: 'VALIDATION_ERROR', message: 'Rango de fechas inválido.', correlationId },
            correlationId,
          );
          return;
        }
        if (diffDays > 31) {
          sendNoStoreJson(
            res,
            422,
            {
              code: 'REPORT_LIMIT_EXCEEDED',
              message: 'El rango máximo permitido es de 31 días.',
              correlationId,
            },
            correlationId,
          );
          return;
        }
        const query = handlers.queryMetrics;
        const result = await deps.authzDeps.prisma.$transaction(async (tx) => {
          const actor = { session: authReq.authSession! };
          const roles = await authorizeReportSessionInTransaction(tx, actor, () => new Date());
          const grants = await tx.$queryRaw<{ generation: string }[]>`
            SELECT s.generation FROM report_scopes s JOIN hra_establishment h ON h.id=s.establishment_id
            WHERE h.singleton_key=1 AND h.is_synthetic AND s.account_id=${actor.session.accountId}::uuid
              AND s.action='diagnostics_read' AND s.revoked_at IS NULL FOR SHARE OF s
          `;
          if (!grants.length || !eligibleReportScope('diagnostics_read', roles))
            throw forbiddenAccess();
          return query
            ? query(parsed.data, tx)
            : {
                status: 200,
                body: { fromDate: parsed.data.fromDate, toDate: parsed.data.toDate, items: [] },
              };
        });
        sendNoStoreJson(res, result.status, result.body, correlationId);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
