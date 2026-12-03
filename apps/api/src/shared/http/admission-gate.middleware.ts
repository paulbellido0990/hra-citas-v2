import type { RequestHandler, Request, Response } from 'express';
import type { Logger } from 'pino';
import {
  ResourceBusy,
  type ResourceAdmission,
  type HttpWorkToken,
} from '../db/resource-admission.js';
import { capacityUnavailable, sendApiError } from './errors.js';
import type { AuditRepository } from '../../modules/audit/audit.repository.js';
import type { AuditAction } from '../../generated/prisma/client.js';
import { reportRequestBudget } from '../../modules/reports/report-request.js';
import { resolveCorrelationId } from '../observability/correlation.js';

const authentication: Readonly<
  Record<
    string,
    {
      action: AuditAction;
      scope: 'register' | 'verify_contact' | 'login' | 'session' | 'mfa' | 'recovery';
    }
  >
> = {
  '/api/v1/auth/register': { action: 'ACCOUNT_REGISTERED', scope: 'register' },
  '/api/v1/auth/verify-contact': { action: 'CONTACT_VERIFICATION_FAILED', scope: 'verify_contact' },
  '/api/v1/auth/verify-contact/resend': {
    action: 'CONTACT_VERIFICATION_SENT',
    scope: 'verify_contact',
  },
  '/api/v1/auth/login': { action: 'LOGIN_FAILED', scope: 'login' },
  '/api/v1/auth/logout': { action: 'SESSION_LOGGED_OUT', scope: 'session' },
  '/api/v1/auth/mfa/enroll/start': { action: 'MFA_ENROLLMENT_STARTED', scope: 'mfa' },
  '/api/v1/auth/mfa/enroll/confirm': { action: 'MFA_ENROLLED', scope: 'mfa' },
  '/api/v1/auth/mfa/verify': { action: 'MFA_VERIFICATION_FAILED', scope: 'mfa' },
  '/api/v1/auth/recovery/request': { action: 'RECOVERY_REQUESTED', scope: 'recovery' },
  '/api/v1/auth/recovery/confirm': { action: 'RECOVERY_FAILED', scope: 'recovery' },
};
function rejectionAudit(
  method: string,
  path: string,
): Parameters<AuditRepository['recordNonSuccessIndependent']>[0] | undefined {
  const base = { outcome: 'BLOCKED' as const, actorAccountId: null, ipAddress: null };
  if (/^\/api\/v1\/admin\/reports(?:\/|$)/i.test(path)) {
    const variant = path.toLowerCase().endsWith('/capabilities')
      ? ('CAPABILITIES' as const)
      : /\/filters\//i.test(path)
        ? ('FILTER_OPTIONS' as const)
        : ('REPORT' as const);
    return {
      ...base,
      action:
        method === 'POST' && /\/export\/?$/i.test(path) ? 'REPORT_EXPORTED' : 'REPORT_QUERIED',
      targetResource: 'reports',
      metadata: { scope: 'reports', reportVariant: variant },
    };
  }
  if (/^\/api\/v1\/admin\/observability(?:\/|$)/i.test(path))
    return {
      ...base,
      action: 'OBSERVABILITY_QUERIED',
      targetResource: 'observability',
      metadata: { scope: 'reports' },
    };
  if (/^\/api\/v1\/admin\/audit-logs\/actions\/?$/i.test(path))
    return {
      ...base,
      action: 'AUDIT_LOG_QUERIED',
      targetResource: 'security_audit',
      metadata: { scope: 'reports', reportVariant: 'ACTION_CATALOG' },
    };
  const auth =
    method === 'POST' ? authentication[path.toLowerCase().replace(/\/$/, '')] : undefined;
  if (auth)
    return {
      ...base,
      action: auth.action,
      targetResource: auth.scope === 'session' ? 'session' : 'digital_account',
      metadata: { scope: auth.scope },
    };
}

/** G is capacity only. It never reads a body or validates an asserted session. */
export function createAdmissionGate(options: {
  resources?: ResourceAdmission;
  audit: AuditRepository;
  logger: Logger;
  markRejected: (req: Request, res: Response) => void;
}): RequestHandler {
  const { resources } = options;
  if (!resources) return (_req, _res, next) => next();
  return async (req, res, next) => {
    const controller = new AbortController();
    let token: HttpWorkToken | undefined;
    const closed = () => {
      controller.abort();
      token?.finish();
    };
    res.once('close', closed);
    res.once('finish', () => {
      res.removeListener('close', closed);
      token?.finish();
    });
    const budget = reportRequestBudget(res);
    try {
      token = await resources.acquireHttp({
        signal: controller.signal,
        deadline: budget?.deadline,
      });
    } catch (error) {
      if (controller.signal.aborted || res.destroyed) return;
      if (!(error instanceof ResourceBusy)) {
        next(error);
        return;
      }
      options.markRejected(req, res);
      const failure = capacityUnavailable(req),
        correlationId = resolveCorrelationId();
      const audit = rejectionAudit(req.method, req.originalUrl.split('?')[0]!);
      if (audit) {
        const deadline = Math.min(performance.now() + 1000, budget?.deadline ?? Infinity);
        try {
          if (performance.now() >= deadline) throw new ResourceBusy();
          await resources.scope(
            'foreground',
            () =>
              options.audit.recordNonSuccessIndependent({
                ...audit,
                reasonCode: failure.code,
                correlationId,
              }),
            { deadline, detached: true },
          );
        } catch {
          options.logger.warn(
            { event: 'admission_audit_unavailable', correlationId, persisted: false },
            'No fue posible persistir la auditoria del rechazo de capacidad.',
          );
        }
      }
      if (!res.destroyed) sendApiError(res, failure.statusCode, failure.code, failure.message, 1);
      return;
    }
    if (controller.signal.aborted || res.destroyed) {
      token.finish();
      return;
    }
    resources.withHttp(token, () => next(), {
      signal: controller.signal,
      deadline: budget?.deadline,
    });
  };
}
