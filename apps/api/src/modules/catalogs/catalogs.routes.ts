import { Router, type Request, type Response } from 'express';
import type { Prisma } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import {
  idempotencyMiddleware,
  type IdempotentRequest,
} from '../../shared/http/idempotency.middleware.js';
import {
  requireMfa,
  requirePermission,
  requireSession,
  type AuthenticatedRequest,
  type AuthzMiddlewareDependencies,
} from '../access-control/authz.middleware.js';
import { ESTABLISHMENT_MANAGE, ESTABLISHMENT_READ } from '../access-control/rbac-policy.js';
import {
  authorizeInTransaction,
  rethrowWithAccessAudit,
  type AccessActor,
} from '../access-control/transactional-authz.js';
import { parseCatalogInput, updateEstablishmentSchema } from './catalog-validation.js';
import type { EstablishmentService } from './establishment.service.js';

export interface CatalogsRouterDependencies {
  authzDeps: AuthzMiddlewareDependencies;
  establishmentService: EstablishmentService;
  clock: () => Date;
}

export function createCatalogsRouter(deps: CatalogsRouterDependencies): Router {
  const { authzDeps, establishmentService, clock } = deps;
  const router = Router();

  const denyProhibitedMutation =
    (resource: string, reasonCode: string, message: string) =>
    async (req: Request, res: Response): Promise<void> => {
      const authReq = req as AuthenticatedRequest;
      await authzDeps.auditRepository.recordNonSuccessIndependent({
        action: 'AUTHORIZATION_DENIED',
        targetResource: resource,
        targetId:
          typeof req.params.specialtyId === 'string'
            ? req.params.specialtyId
            : typeof req.params.roomId === 'string'
              ? req.params.roomId
              : null,
        actorAccountId: authReq.authSession?.accountId ?? null,
        outcome: 'DENIED',
        reasonCode,
        ipAddress: req.ip ?? null,
        metadata: { scope: 'catalog' },
      });
      res.set('Cache-Control', 'no-store');
      throw new HttpError(403, 'FORBIDDEN', message);
    };

  router.get(
    '/establishment',
    requireSession(authzDeps),
    requirePermission(authzDeps, ESTABLISHMENT_READ.resource, ESTABLISHMENT_READ.action),
    async (req, res) => {
      const actor: AccessActor = {
        session: (req as AuthenticatedRequest).authSession!,
        ipAddress: req.ip,
      };
      try {
        const establishment = await establishmentService.getEstablishment(actor);
        res.set('Cache-Control', 'no-store').status(200).json(establishment);
      } catch (error) {
        await rethrowWithAccessAudit(
          authzDeps.auditRepository,
          actor,
          ESTABLISHMENT_READ.resource,
          error,
        );
      }
    },
  );

  router.put(
    '/admin/establishment',
    requireSession(authzDeps, { touchActivity: false }),
    requirePermission(authzDeps, ESTABLISHMENT_MANAGE.resource, ESTABLISHMENT_MANAGE.action),
    requireMfa(authzDeps),
    idempotencyMiddleware({
      prisma: authzDeps.prisma,
      operation: 'updateHraEstablishment',
      clock,
    }),
    async (req, res) => {
      const idemReq = req as IdempotentRequest;
      const actor: AccessActor = { session: idemReq.authSession!, ipAddress: req.ip };
      try {
        const input = parseCatalogInput(updateEstablishmentSchema, req.body);
        const result = await idemReq.idempotency!.executeAtomic<Prisma.InputJsonObject>(
          async (tx) => {
            const updated = await establishmentService.updateEstablishment(tx, actor, input);
            return { status: 200, body: updated as unknown as Prisma.InputJsonObject };
          },
          async (tx) => {
            await authorizeInTransaction(tx, actor, ESTABLISHMENT_MANAGE, clock, {
              requireMfa: true,
            });
          },
        );
        res.set('Cache-Control', 'no-store').status(result.status).json(result.body);
      } catch (error) {
        await rethrowWithAccessAudit(
          authzDeps.auditRepository,
          actor,
          ESTABLISHMENT_MANAGE.resource,
          error,
          'ESTABLISHMENT_UPDATED',
        );
      }
    },
  );

  router.post(
    '/admin/establishment',
    requireSession(authzDeps, { touchActivity: false }),
    denyProhibitedMutation(
      ESTABLISHMENT_MANAGE.resource,
      'ESTABLISHMENT_MULTISITE_FORBIDDEN',
      'El sistema opera exclusivamente sobre el establecimiento único HRA.',
    ),
  );

  router.delete(
    '/admin/establishment',
    requireSession(authzDeps, { touchActivity: false }),
    denyProhibitedMutation(
      ESTABLISHMENT_MANAGE.resource,
      'ESTABLISHMENT_DELETE_FORBIDDEN',
      'El establecimiento único HRA no puede eliminarse.',
    ),
  );

  return router;
}
