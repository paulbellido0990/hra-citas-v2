import { Router } from 'express';
import {
  requireMfa,
  requirePermission,
  requireSession,
  type AuthenticatedRequest,
  type AuthzMiddlewareDependencies,
} from '../access-control/authz.middleware.js';
import { HOSPITAL_DNI_ADAPTER_LOOKUP } from '../access-control/rbac-policy.js';
import type { DniLookupService } from './dni-lookup.service.js';

export function createDniLookupRouter(
  service: DniLookupService,
  deps: AuthzMiddlewareDependencies,
): Router {
  const router = Router();

  // Guarantee Cache-Control: no-store on ALL DNI lookup responses (both success and error)
  router.use('/admin/hospital-records/dni-lookup', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.post(
    '/admin/hospital-records/dni-lookup',
    requireSession(deps),
    requirePermission(
      deps,
      HOSPITAL_DNI_ADAPTER_LOOKUP.resource,
      HOSPITAL_DNI_ADAPTER_LOOKUP.action,
    ),
    requireMfa(deps),
    async (req, res) => {
      const authReq = req as AuthenticatedRequest;
      const actor = { session: authReq.authSession!, ipAddress: req.ip };
      const controller = new AbortController();
      req.once('close', () => {
        if (!res.writableEnded) controller.abort();
      });
      const result = await service.lookup(
        actor,
        req.body,
        req.header('x-correlation-id') ?? undefined,
        controller.signal,
      );
      res.set('Cache-Control', 'no-store').status(200).json(result);
    },
  );

  router.post(
    '/admin/hospital-records/dni-lookup/invalidate',
    requireSession(deps),
    requirePermission(
      deps,
      HOSPITAL_DNI_ADAPTER_LOOKUP.resource,
      HOSPITAL_DNI_ADAPTER_LOOKUP.action,
    ),
    requireMfa(deps),
    async (req, res) => {
      const authReq = req as AuthenticatedRequest;
      const actor = { session: authReq.authSession!, ipAddress: req.ip };
      await service.invalidateSessionAttestations(actor);
      res.set('Cache-Control', 'no-store').status(204).end();
    },
  );

  return router;
}
