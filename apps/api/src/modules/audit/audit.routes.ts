import { Router } from 'express';
import { z } from 'zod';
import { AuditAction, AuditOutcome } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import {
  minimizeAuthorizationAudit,
  requireMfa,
  requirePermission,
  requireSession,
  type AuthenticatedRequest,
  type AuthzMiddlewareDependencies,
} from '../access-control/authz.middleware.js';
import { rethrowWithAccessAudit } from '../access-control/transactional-authz.js';
import { READ_SECURITY_AUDIT, type AuditQueryService } from './audit-query.service.js';

const auditDate = z.iso
  .datetime({ offset: true })
  .refine((input) => /T\d{2}:\d{2}:\d{2}/.test(input));
const auditFilters = z.strictObject({
  from: auditDate.optional(),
  to: auditDate.optional(),
  actorAccountId: z.uuid().optional(),
  action: z.enum(AuditAction).optional(),
  outcome: z.enum(AuditOutcome).optional(),
  correlationId: z.uuid().optional(),
  cursor: z.uuid().optional(),
  limit: z
    .string()
    .regex(/^(?:[1-9]\d?|100)$/)
    .transform(Number)
    .optional(),
});

const route = '/admin/audit-logs';
const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS']);

export function createAuditRouter(service: AuditQueryService, deps: AuthzMiddlewareDependencies) {
  const router = Router();
  const { resource, action } = READ_SECURITY_AUDIT;
  router.get(
    route + '/actions',
    (_req, res, next) => {
      res.set('Cache-Control', 'no-store');
      next();
    },
    minimizeAuthorizationAudit,
    requireSession(deps, { touchActivity: false }),
    requirePermission(deps, resource, action),
    requireMfa(deps),
    async (req, res) => {
      const actor = { session: (req as AuthenticatedRequest).authSession! };
      try {
        if (Object.keys(req.query).length)
          throw new HttpError(400, 'VALIDATION_ERROR', 'Revisa los parámetros de auditoría.');
        res.json(await service.actionCatalog(actor));
      } catch (error) {
        await rethrowWithAccessAudit(
          deps.auditRepository,
          actor,
          resource,
          error,
          'AUDIT_LOG_QUERIED',
        );
      }
    },
  );
  router.get(
    route,
    requireSession(deps),
    requirePermission(deps, resource, action),
    requireMfa(deps),
    async (req, res) => {
      const actor = { session: (req as AuthenticatedRequest).authSession!, ipAddress: req.ip };
      try {
        const parsed = auditFilters.safeParse(req.query);
        if (!parsed.success)
          throw new HttpError(400, 'VALIDATION_ERROR', 'Revisa los filtros de auditoría.');
        const result = await service.query(actor, parsed.data);
        res.set('Cache-Control', 'no-store').json(result);
      } catch (error) {
        await rethrowWithAccessAudit(
          deps.auditRepository,
          actor,
          resource,
          error,
          'AUDIT_LOG_QUERIED',
        );
      }
    },
  );

  // Terminal denial only. Mount before CSRF so rejected writes are audited even without a token.
  router.all([route, route + '/:entryId'], async (req, res, next) => {
    if (safeMethods.has(req.method)) return next();
    const sessionId = (req as AuthenticatedRequest).activeCsrfSessionId;
    const actor = sessionId
      ? await deps.prisma.session.findUnique({
          where: { id: sessionId },
          select: { accountId: true },
        })
      : undefined;
    const entryId = z.uuid().safeParse(req.params.entryId);
    await deps.auditRepository.recordNonSuccessForDecision({
      actorAccountId: actor?.accountId,
      ipAddress: req.ip,
      action: 'AUTHORIZATION_DENIED',
      targetResource: resource,
      targetId: entryId.success ? entryId.data : null,
      outcome: 'DENIED',
      reasonCode: 'AUDIT_MUTATION_DENIED',
      metadata: { scope: 'audit' },
    });
    res.set('Cache-Control', 'no-store');
    throw new HttpError(403, 'FORBIDDEN', 'Las entradas de auditoría son inmutables.');
  });
  return router;
}
