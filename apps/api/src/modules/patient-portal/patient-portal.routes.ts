import { Router } from 'express';
import {
  requirePermission,
  requireSession,
  type AuthenticatedRequest,
  type AuthzMiddlewareDependencies,
} from '../access-control/authz.middleware.js';
import {
  NOTIFICATION_CONSENT_MANAGE_OWN,
  NOTIFICATION_CONSENT_READ_OWN,
} from '../access-control/rbac-policy.js';
import type { NotificationConsentService } from './notification-consent.service.js';
import type { PatientPortalSummaryService } from './patient-portal-summary.service.js';

export function createPatientPortalRouter(
  consentService: NotificationConsentService,
  summaryService: PatientPortalSummaryService,
  deps: AuthzMiddlewareDependencies,
) {
  const router = Router();

  router.get(
    '/patient-portal/summary',
    requireSession(deps),
    requirePermission(deps, 'digital_account', 'read_own'),
    async (req, res) => {
      const actor = { session: (req as AuthenticatedRequest).authSession!, ipAddress: req.ip };
      const body = await summaryService.getSummary(actor);
      res.set('Cache-Control', 'no-store').status(200).json(body);
    },
  );

  router.get(
    '/patient-portal/notification-consent',
    requireSession(deps),
    requirePermission(
      deps,
      NOTIFICATION_CONSENT_READ_OWN.resource,
      NOTIFICATION_CONSENT_READ_OWN.action,
    ),
    async (req, res) => {
      const actor = { session: (req as AuthenticatedRequest).authSession!, ipAddress: req.ip };
      const body = await consentService.getOwn(actor);
      res.set('Cache-Control', 'no-store').status(200).json(body);
    },
  );

  router.put(
    '/patient-portal/notification-consent',
    requireSession(deps),
    requirePermission(
      deps,
      NOTIFICATION_CONSENT_MANAGE_OWN.resource,
      NOTIFICATION_CONSENT_MANAGE_OWN.action,
    ),
    async (req, res) => {
      const actor = { session: (req as AuthenticatedRequest).authSession!, ipAddress: req.ip };
      const result = await consentService.updateOwn(
        actor,
        req.body,
        req.header('idempotency-key') ?? undefined,
      );
      res.set('Cache-Control', 'no-store');
      if (result.replayed) res.set('Idempotency-Replayed', 'true');
      res.status(result.status).json(result.body);
    },
  );

  return router;
}
