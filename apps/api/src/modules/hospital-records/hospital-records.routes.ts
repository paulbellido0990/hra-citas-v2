import { Router } from 'express';
import { z } from 'zod';
import {
  requirePermission,
  requireSession,
  type AuthenticatedRequest,
  type AuthzMiddlewareDependencies,
} from '../access-control/authz.middleware.js';
import { forbiddenAccess, HOSPITAL_READ } from '../access-control/rbac-policy.js';
import { rethrowWithAccessAudit } from '../access-control/transactional-authz.js';
import type { HospitalRecordsService } from './hospital-records.service.js';

const recordUuid = z.uuid();

export function createHospitalRecordsRouter(
  service: HospitalRecordsService,
  deps: AuthzMiddlewareDependencies,
) {
  const router = Router();
  router.get(
    '/hospital-records/:recordId',
    requireSession(deps),
    requirePermission(deps, HOSPITAL_READ.resource, HOSPITAL_READ.action),
    async (req, res) => {
      const actor = { session: (req as AuthenticatedRequest).authSession!, ipAddress: req.ip };
      const recordId = recordUuid.safeParse(req.params.recordId);
      try {
        if (!recordId.success) throw forbiddenAccess();
        const summary = await service.readOwn(actor, recordId.data);
        res.set('Cache-Control', 'no-store').json(summary);
      } catch (error) {
        await rethrowWithAccessAudit(
          deps.auditRepository,
          actor,
          HOSPITAL_READ.resource,
          error,
          'AUTHORIZATION_DENIED',
          recordId.success ? recordId.data : undefined,
        );
      }
    },
  );
  return router;
}
