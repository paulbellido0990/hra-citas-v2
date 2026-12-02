import { Router } from 'express';
import type { ReportScopeAction } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import {
  minimizeAuthorizationAudit,
  requireMfa,
  requireSession,
  type AuthenticatedRequest,
  type AuthzMiddlewareDependencies,
} from '../access-control/authz.middleware.js';
import { eligibleReportScope } from '../access-control/report-scopes.service.js';
import {
  authorizeReportSessionInTransaction,
  rethrowWithAccessAudit,
} from '../access-control/transactional-authz.js';

export function createReportCapabilitiesRouter(
  deps: AuthzMiddlewareDependencies,
  clock: () => Date,
) {
  const router = Router();
  router.get(
    '/admin/reports/capabilities',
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
          throw new HttpError(400, 'VALIDATION_ERROR', 'Consulta no válida.');
        const actions = await deps.prisma.$transaction(async (tx) => {
          const roles = await authorizeReportSessionInTransaction(tx, actor, clock);
          const grants = await tx.$queryRaw<{ action: ReportScopeAction }[]>`
            SELECT s.action FROM report_scopes s JOIN hra_establishment h ON h.id=s.establishment_id
            WHERE h.singleton_key=1 AND h.is_synthetic AND s.account_id=${actor.session.accountId}::uuid
              AND s.revoked_at IS NULL ORDER BY s.action FOR SHARE OF s
          `;
          await deps.auditRepository.recordSuccessInTransaction(tx, {
            action: 'REPORT_QUERIED',
            targetResource: 'reports',
            actorAccountId: actor.session.accountId,
            metadata: { scope: 'reports', reportVariant: 'CAPABILITIES' },
          });
          return grants
            .map(({ action }) => action)
            .filter((action) => eligibleReportScope(action, roles));
        });
        res.json({ actions });
      } catch (error) {
        await rethrowWithAccessAudit(
          deps.auditRepository,
          actor,
          'reports',
          error,
          'REPORT_QUERIED',
        );
      }
    },
  );
  return router;
}
