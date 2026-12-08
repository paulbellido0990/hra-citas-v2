import { Router } from 'express';
import { HttpError } from '../../shared/http/errors.js';
import {
  DIAGNOSTICS_VENDOR_MEDIA_TYPE,
  extractRawAcceptHeader,
  negotiateDiagnosticsAccept,
} from '../../shared/http/accept-negotiation.js';
import type { CachePerformanceSnapshot } from '../../shared/observability/cache-performance.js';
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
  performanceSnapshot?: () => CachePerformanceSnapshot,
) {
  const router = Router();
  router.get(
    '/admin/observability/metrics',
    (_req, res, next) => {
      res.set('Cache-Control', 'no-store');
      res.vary('Accept');
      next();
    },
    minimizeAuthorizationAudit,
    requireSession(deps, { touchActivity: false }),
    requireMfa(deps),
    async (req, res) => {
      const actor = { session: (req as AuthenticatedRequest).authSession! };
      try {
        const rawAccept = extractRawAcceptHeader(req.rawHeaders, req.headers.accept);
        const negotiated = await deps.prisma.$transaction(async (tx) => {
          const roles = await authorizeReportSessionInTransaction(tx, actor, clock);
          const grants = await tx.$queryRaw<{ generation: string }[]>`
            SELECT s.generation FROM report_scopes s JOIN hra_establishment h ON h.id=s.establishment_id
            WHERE h.singleton_key=1 AND h.is_synthetic AND s.account_id=${actor.session.accountId}::uuid
              AND s.action='diagnostics_read' AND s.revoked_at IS NULL FOR SHARE OF s
          `;
          if (!grants.length || !eligibleReportScope('diagnostics_read', roles))
            throw forbiddenAccess();
          if (Object.keys(req.query).length)
            throw new HttpError(400, 'VALIDATION_ERROR', 'Consulta no valida.');
          const decision = negotiateDiagnosticsAccept(rawAccept);
          if (!decision.ok) {
            if (decision.status === 400)
              throw new HttpError(400, 'VALIDATION_ERROR', 'Encabezado Accept no válido.');
            throw new HttpError(406, 'NOT_ACCEPTABLE', 'Representación no aceptable.');
          }
          if (decision.variant === 'vendor' && performanceSnapshot) {
            const perf = performanceSnapshot();
            await deps.auditRepository.recordSuccessInTransaction(tx, {
              action: 'OBSERVABILITY_QUERIED',
              targetResource: 'observability',
              actorAccountId: actor.session.accountId,
              metadata: { scope: 'reports', reportCount: perf.operations.length },
            });
            return { variant: 'vendor' as const, body: perf };
          }
          const data = snapshot();
          await deps.auditRepository.recordSuccessInTransaction(tx, {
            action: 'OBSERVABILITY_QUERIED',
            targetResource: 'observability',
            actorAccountId: actor.session.accountId,
            metadata: { scope: 'reports', reportCount: data.series.length },
          });
          return { variant: 'json' as const, body: data };
        });
        if (negotiated.variant === 'vendor') {
          res
            .set('Content-Type', `${DIAGNOSTICS_VENDOR_MEDIA_TYPE}; charset=utf-8`)
            .send(JSON.stringify(negotiated.body));
        } else {
          res.json(negotiated.body);
        }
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
