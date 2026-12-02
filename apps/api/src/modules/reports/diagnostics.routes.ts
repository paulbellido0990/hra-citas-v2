import { Router } from 'express';
import { HttpError } from '../../shared/http/errors.js';
import type { createMetrics } from '../../shared/observability/metrics.js';
import {
  minimizeAuthorizationAudit,
  requireMfa,
  requireSession,
  type AuthenticatedRequest,
  type AuthzMiddlewareDependencies,
} from '../access-control/authz.middleware.js';
import { forbiddenAccess } from '../access-control/rbac-policy.js';
import { eligibleReportScope } from '../access-control/report-scopes.service.js';
import {
  authorizeReportSessionInTransaction,
  rethrowWithAccessAudit,
} from '../access-control/transactional-authz.js';

export function createDiagnosticsRouter(
  deps: AuthzMiddlewareDependencies,
  clock: () => Date,
  snapshot: ReturnType<typeof createMetrics>['snapshot'],
) {
  const router = Router();
  router.get(
    '/admin/observability/metrics',
    (_req, res, next) => {
      res.set('Cache-Control', 'no-store');
      next();
    },
    minimizeAuthorizationAudit,
    requireSession(deps, { touchActivity: false }),
    requireMfa(deps),
    async (req, res) => {
      const actor = { session: (req as AuthenticatedRequest).authSession! };
      try {
        if (Object.keys(req.query).length)
          throw new HttpError(400, 'VALIDATION_ERROR', 'Consulta no valida.');
        const result = await deps.prisma.$transaction(async (tx) => {
          const roles = await authorizeReportSessionInTransaction(tx, actor, clock);
          const grants = await tx.$queryRaw<{ generation: string }[]>`
            SELECT s.generation FROM report_scopes s JOIN hra_establishment h ON h.id=s.establishment_id
            WHERE h.singleton_key=1 AND h.is_synthetic AND s.account_id=${actor.session.accountId}::uuid
              AND s.action='diagnostics_read' AND s.revoked_at IS NULL FOR SHARE OF s
          `;
          if (!grants.length || !eligibleReportScope('diagnostics_read', roles))
            throw forbiddenAccess();
          const data = snapshot();
          await deps.auditRepository.recordSuccessInTransaction(tx, {
            action: 'OBSERVABILITY_QUERIED',
            targetResource: 'observability',
            actorAccountId: actor.session.accountId,
            metadata: { scope: 'reports', reportCount: data.series.length },
          });
          return data;
        });
        res.json(result);
      } catch (error) {
        await rethrowWithAccessAudit(
          deps.auditRepository,
          actor,
          'observability',
          error,
          'OBSERVABILITY_QUERIED',
        );
      }
    },
  );
  return router;
}
