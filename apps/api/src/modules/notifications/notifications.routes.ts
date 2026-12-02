import { Router } from 'express';
import {
  requireMfa,
  requirePermission,
  requireSession,
  type AuthenticatedRequest,
  type AuthzMiddlewareDependencies,
} from '../access-control/authz.middleware.js';
import type { NotificationOperationsService } from './notification-operations.service.js';
import { notificationPermission } from './notification-permissions.js';

function actorFromRequest(req: AuthenticatedRequest) {
  return {
    session: req.authSession!,
    ipAddress: req.ip,
  };
}

export function createNotificationsRouter(
  service: NotificationOperationsService,
  authzDeps: AuthzMiddlewareDependencies,
): Router {
  const router = Router();

  router.get(
    '/admin/notifications',
    requireSession(authzDeps),
    requirePermission(
      authzDeps,
      notificationPermission.readWork.resource,
      notificationPermission.readWork.action,
    ),
    requireMfa(authzDeps),
    async (req, res, next) => {
      try {
        const page = await service.list(actorFromRequest(req as AuthenticatedRequest), req.query);
        res.set('Cache-Control', 'no-store');
        res.status(200).json(page);
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    '/admin/notifications/:notificationId',
    requireSession(authzDeps),
    requirePermission(
      authzDeps,
      notificationPermission.readWork.resource,
      notificationPermission.readWork.action,
    ),
    requireMfa(authzDeps),
    async (req, res, next) => {
      try {
        const view = await service.get(
          actorFromRequest(req as AuthenticatedRequest),
          String(req.params.notificationId ?? ''),
        );
        res.set('Cache-Control', 'no-store');
        res.status(200).json(view);
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    '/admin/notifications/:notificationId/recover',
    requireSession(authzDeps),
    requirePermission(
      authzDeps,
      notificationPermission.recover.resource,
      notificationPermission.recover.action,
    ),
    requireMfa(authzDeps),
    async (req, res, next) => {
      try {
        const keyHeader = req.headers['idempotency-key'];
        const suppliedKey = Array.isArray(keyHeader) ? keyHeader[0] : keyHeader;
        const result = await service.requestRecovery(
          actorFromRequest(req as AuthenticatedRequest),
          String(req.params.notificationId ?? ''),
          req.body,
          suppliedKey,
        );
        res.set('Cache-Control', 'no-store');
        if (result.replayed) res.set('Idempotency-Replayed', 'true');
        res.status(result.status).json(result.body);
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
