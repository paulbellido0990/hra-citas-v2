import type { Request, RequestHandler, Response } from 'express';
import { HttpError } from '../../shared/http/errors.js';
import { resolveCorrelationId } from '../../shared/observability/correlation.js';
import { hashOpaqueToken } from '../../shared/security/tokens.js';
import {
  readCookieValue,
  type AuthenticatedRequest,
  type AuthzMiddlewareDependencies,
} from '../access-control/authz.middleware.js';
import { prefilterReportSession, type ReportActor } from '../access-control/transactional-authz.js';
import { reportDeadline, type createReportTransaction } from './report-transaction.js';

type Action = 'REPORT_QUERIED' | 'REPORT_EXPORTED';
type Transactions = ReturnType<typeof createReportTransaction>;

interface ReportRequest {
  action: Action;
  signal: AbortSignal;
  deadline: number;
  correlationId: string;
  session?: Awaited<ReturnType<typeof prefilterReportSession>>;
}

const requests = new WeakMap<Response, ReportRequest>();

export function reportRequestBudget(res: Response) {
  const context = requests.get(res);
  return context ? { deadline: context.deadline, signal: context.signal } : undefined;
}

async function recordFailure(
  auditRepository: AuthzMiddlewareDependencies['auditRepository'],
  transactions: Transactions,
  context: ReportRequest,
  error: unknown,
  actorAccountId: string | null | undefined = context.session?.accountId,
) {
  await transactions.recordFailure(error, context.deadline, (sql, outcome, reasonCode) =>
    auditRepository.recordPgNonSuccessInTransaction(sql, {
      action:
        error instanceof HttpError && (error.statusCode === 401 || error.statusCode === 403)
          ? 'AUTHORIZATION_DENIED'
          : context.action,
      actorAccountId,
      targetResource: 'reports',
      correlationId: context.correlationId,
      outcome,
      reasonCode,
      metadata: { scope: 'reports' },
    }),
  );
}

function reportAction(req: Request): Action | undefined {
  if (req.method === 'POST' && /^\/admin\/reports\/[^/]+\/export\/?$/i.test(req.path))
    return 'REPORT_EXPORTED';
  if (
    (req.method === 'GET' || req.method === 'HEAD') &&
    /^\/admin\/reports\/(?:(appointments|referrals|analytics)|[^/]+\/filters\/[^/]+)\/?$/i.test(
      req.path,
    )
  )
    return 'REPORT_QUERIED';
}

export const startReportRequest: RequestHandler = (req, res, next) => {
  const action = reportAction(req);
  if (action) {
    const controller = new AbortController();
    const context: ReportRequest = {
      action,
      signal: controller.signal,
      deadline: reportDeadline(),
      correlationId: resolveCorrelationId(),
    };
    requests.set(res, context);
    const abort = () => controller.abort();
    res.once('close', abort);
    res.once('finish', () => res.removeListener('close', abort));
  }
  next();
};

export function auditEarlyReportExportFailure(
  auditRepository: AuthzMiddlewareDependencies['auditRepository'],
  transactions: Transactions,
) {
  return async (res: Response, error: HttpError) => {
    const context = requests.get(res);
    if (context?.action === 'REPORT_EXPORTED') {
      const actorAccountId = context.session?.live ? context.session.accountId : null;
      await recordFailure(auditRepository, transactions, context, error, actorAccountId);
    }
  };
}

export function withReportSessionPrefilter(
  deps: AuthzMiddlewareDependencies,
  transactions: Transactions,
  otherwise: RequestHandler,
): RequestHandler {
  return async (req, res, next) => {
    const context = requests.get(res);
    if (!context) return otherwise(req, res, next);
    try {
      const token = readCookieValue(req, deps.sessionCookieName)?.trim();
      if (token) {
        context.session = await transactions.prefilter(context.signal, context.deadline, (sql) =>
          prefilterReportSession(sql, hashOpaqueToken(token)),
        );
        if (context.session?.live)
          (req as AuthenticatedRequest).activeCsrfSessionId = context.session.sessionId;
      }
    } catch (error) {
      await recordFailure(deps.auditRepository, transactions, context, error);
      if (!context.signal.aborted) throw error;
      return;
    }
    if (!context.signal.aborted) next();
  };
}

export function withReportRequest(
  deps: AuthzMiddlewareDependencies,
  transactions: Transactions,
  operation: (
    req: Request,
    res: Response,
    actor: ReportActor,
    context: ReportRequest,
  ) => Promise<void>,
): RequestHandler {
  return async (req, res) => {
    const context = requests.get(res);
    if (!context) throw new Error('Missing protected report request context.');
    try {
      if (!context.session?.live)
        throw new HttpError(401, 'UNAUTHENTICATED', 'Autenticación requerida.');
      if (!context.session.mfa)
        throw new HttpError(401, 'MFA_REQUIRED', 'Se requiere una sesión con MFA vigente.');
      await operation(req, res, { session: context.session }, context);
    } catch (error) {
      await recordFailure(deps.auditRepository, transactions, context, error);
      if (!context.signal.aborted) throw error;
    }
  };
}
