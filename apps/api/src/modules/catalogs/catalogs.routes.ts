import {
  acquireEligibilityBarrier,
  type EligibilityBarrier,
} from '../../shared/notifications/eligibility-barrier.js';
import type { NotificationSourceCapturePort } from '../../shared/notifications/source-capture.port.js';
import {
  currentAttendableAppointments,
  registerAppointmentImpacts,
} from '../appointments/appointment-impact.service.js';
import { suppressIneligibleSlots } from '../medical-schedules/availability.service.js';
import { beginSchedulingWrite } from '../medical-schedules/scheduling-transaction.js';
import { Router, type Request, type Response } from 'express';
import type { AuditAction, Prisma } from '../../generated/prisma/client.js';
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
import {
  CATALOG_MANAGE,
  CATALOG_READ_ACTIVE,
  ESTABLISHMENT_MANAGE,
  ESTABLISHMENT_READ,
  type PermissionPair,
} from '../access-control/rbac-policy.js';
import {
  authorizeInTransaction,
  rethrowWithAccessAudit,
  type AccessActor,
} from '../access-control/transactional-authz.js';
import {
  activeRoomsQuerySchema,
  activeSpecialtiesQuerySchema,
  adminRoomsQuerySchema,
  adminSpecialtiesQuerySchema,
  catalogUuidSchema,
  createConsultationRoomSchema,
  createSpecialtySchema,
  parseCatalogInput,
  updateConsultationRoomSchema,
  updateEstablishmentSchema,
  updateSpecialtySchema,
} from './catalog-validation.js';
import type { ConsultationRoomService } from './consultation-room.service.js';
import type { EstablishmentService } from './establishment.service.js';
import type { SpecialtyService } from './specialty.service.js';

export interface CatalogsRouterDependencies {
  authzDeps: AuthzMiddlewareDependencies;
  establishmentService: EstablishmentService;
  specialtyService: SpecialtyService;
  consultationRoomService: ConsultationRoomService;
  clock: () => Date;
  notificationSource?: NotificationSourceCapturePort;
}

export function createCatalogsRouter(deps: CatalogsRouterDependencies): Router {
  const {
    authzDeps,
    establishmentService,
    specialtyService,
    consultationRoomService,
    clock,
    notificationSource,
  } = deps;
  const router = Router();

  function adminMutation(options: {
    operation: string;
    permission: PermissionPair;
    auditAction: AuditAction;
    status: 200 | 201;
    getTargetId?: (req: Request) => string;
    execute: (
      tx: Prisma.TransactionClient,
      actor: AccessActor,
      req: Request,
    ) => Promise<Prisma.InputJsonObject>;
  }) {
    return [
      requireSession(authzDeps, { touchActivity: false }),
      requirePermission(authzDeps, options.permission.resource, options.permission.action),
      requireMfa(authzDeps),
      idempotencyMiddleware({
        prisma: authzDeps.prisma,
        operation: options.operation,
        clock,
      }),
      async (req: Request, res: Response): Promise<void> => {
        const idemReq = req as IdempotentRequest;
        const actor: AccessActor = { session: idemReq.authSession!, ipAddress: req.ip };
        let targetId: string | undefined;
        try {
          targetId = options.getTargetId?.(req);
          let barrier: EligibilityBarrier | undefined;
          const result = await idemReq.idempotency!.executeAtomic<Prisma.InputJsonObject>(
            async (tx) => {
              const context = await beginSchedulingWrite(tx, actor, [options.permission], clock);
              const prior = await currentAttendableAppointments(tx, context.now);
              const body = await options.execute(tx, actor, req);
              await suppressIneligibleSlots(tx, context.now, 'RESOURCE_UNAVAILABLE');
              await registerAppointmentImpacts(tx, authzDeps.auditRepository, prior, {
                now: context.now,
                actorAccountId: actor.session.accountId,
                cause: 'CATALOGO',
                key: options.operation,
                barrier: barrier!,
                sourceCapture: notificationSource,
              });
              return { status: options.status, body };
            },
            async (tx) => {
              await authorizeInTransaction(tx, actor, options.permission, clock, {
                requireMfa: true,
              });
            },
            async (tx) => {
              barrier = await acquireEligibilityBarrier(tx, 'SHARED');
            },
          );
          res.set('Cache-Control', 'no-store').status(result.status).json(result.body);
        } catch (error) {
          await rethrowWithAccessAudit(
            authzDeps.auditRepository,
            actor,
            options.permission.resource,
            error,
            options.auditAction,
            targetId,
          );
        }
      },
    ];
  }

  const denyProhibitedMutation =
    (resource: string, reasonCode: string, message: string) =>
    async (req: Request, res: Response): Promise<void> => {
      const authReq = req as AuthenticatedRequest;
      const target = catalogUuidSchema.safeParse(req.params.specialtyId ?? req.params.roomId);
      await authzDeps.auditRepository.recordNonSuccessIndependent({
        action: 'AUTHORIZATION_DENIED',
        targetResource: resource,
        targetId: target.success ? target.data : null,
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

  router.get(
    '/catalogs/specialties',
    requireSession(authzDeps),
    requirePermission(authzDeps, CATALOG_READ_ACTIVE.resource, CATALOG_READ_ACTIVE.action),
    async (req, res) => {
      const actor: AccessActor = {
        session: (req as AuthenticatedRequest).authSession!,
        ipAddress: req.ip,
      };
      try {
        const query = parseCatalogInput(activeSpecialtiesQuerySchema, req.query);
        const page = await specialtyService.listActive(actor, query);
        res.set('Cache-Control', 'no-store').status(200).json(page);
      } catch (error) {
        await rethrowWithAccessAudit(
          authzDeps.auditRepository,
          actor,
          CATALOG_READ_ACTIVE.resource,
          error,
        );
      }
    },
  );

  router.get(
    '/catalogs/consultation-rooms',
    requireSession(authzDeps),
    requirePermission(authzDeps, CATALOG_READ_ACTIVE.resource, CATALOG_READ_ACTIVE.action),
    async (req, res) => {
      const actor: AccessActor = {
        session: (req as AuthenticatedRequest).authSession!,
        ipAddress: req.ip,
      };
      try {
        const query = parseCatalogInput(activeRoomsQuerySchema, req.query);
        const page = await consultationRoomService.listActive(actor, query);
        res.set('Cache-Control', 'no-store').status(200).json(page);
      } catch (error) {
        await rethrowWithAccessAudit(
          authzDeps.auditRepository,
          actor,
          CATALOG_READ_ACTIVE.resource,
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

  router.get(
    '/admin/specialties',
    requireSession(authzDeps),
    requirePermission(authzDeps, CATALOG_MANAGE.resource, CATALOG_MANAGE.action),
    requireMfa(authzDeps),
    async (req, res) => {
      const actor: AccessActor = {
        session: (req as AuthenticatedRequest).authSession!,
        ipAddress: req.ip,
      };
      try {
        const query = parseCatalogInput(adminSpecialtiesQuerySchema, req.query);
        const page = await specialtyService.listAdmin(actor, query);
        res.set('Cache-Control', 'no-store').status(200).json(page);
      } catch (error) {
        await rethrowWithAccessAudit(
          authzDeps.auditRepository,
          actor,
          CATALOG_MANAGE.resource,
          error,
        );
      }
    },
  );

  router.post(
    '/admin/specialties',
    ...adminMutation({
      operation: 'createSpecialty',
      permission: CATALOG_MANAGE,
      auditAction: 'SPECIALTY_CREATED',
      status: 201,
      execute: async (tx, actor, req) => {
        const input = parseCatalogInput(createSpecialtySchema, req.body);
        const created = await specialtyService.create(tx, actor, input);
        return created as unknown as Prisma.InputJsonObject;
      },
    }),
  );

  router.patch(
    '/admin/specialties/:specialtyId',
    ...adminMutation({
      operation: 'updateSpecialty',
      permission: CATALOG_MANAGE,
      auditAction: 'SPECIALTY_UPDATED',
      status: 200,
      getTargetId: (req) => parseCatalogInput(catalogUuidSchema, req.params.specialtyId),
      execute: async (tx, actor, req) => {
        const specialtyId = parseCatalogInput(catalogUuidSchema, req.params.specialtyId);
        const input = parseCatalogInput(updateSpecialtySchema, req.body);
        const updated = await specialtyService.update(tx, actor, specialtyId, input);
        return updated as unknown as Prisma.InputJsonObject;
      },
    }),
  );

  router.post(
    '/admin/specialties/:specialtyId/deactivate',
    ...adminMutation({
      operation: 'deactivateSpecialty',
      permission: CATALOG_MANAGE,
      auditAction: 'SPECIALTY_DEACTIVATED',
      status: 200,
      getTargetId: (req) => parseCatalogInput(catalogUuidSchema, req.params.specialtyId),
      execute: async (tx, actor, req) => {
        const specialtyId = parseCatalogInput(catalogUuidSchema, req.params.specialtyId);
        const updated = await specialtyService.deactivate(tx, actor, specialtyId);
        return updated as unknown as Prisma.InputJsonObject;
      },
    }),
  );

  router.post(
    '/admin/specialties/:specialtyId/reactivate',
    ...adminMutation({
      operation: 'reactivateSpecialty',
      permission: CATALOG_MANAGE,
      auditAction: 'SPECIALTY_REACTIVATED',
      status: 200,
      getTargetId: (req) => parseCatalogInput(catalogUuidSchema, req.params.specialtyId),
      execute: async (tx, actor, req) => {
        const specialtyId = parseCatalogInput(catalogUuidSchema, req.params.specialtyId);
        const updated = await specialtyService.reactivate(tx, actor, specialtyId);
        return updated as unknown as Prisma.InputJsonObject;
      },
    }),
  );

  router.delete(
    '/admin/specialties/:specialtyId',
    requireSession(authzDeps, { touchActivity: false }),
    denyProhibitedMutation(
      CATALOG_MANAGE.resource,
      'SPECIALTY_PHYSICAL_DELETE_FORBIDDEN',
      'Las especialidades solo admiten desactivación lógica.',
    ),
  );

  router.get(
    '/admin/consultation-rooms',
    requireSession(authzDeps),
    requirePermission(authzDeps, CATALOG_MANAGE.resource, CATALOG_MANAGE.action),
    requireMfa(authzDeps),
    async (req, res) => {
      const actor: AccessActor = {
        session: (req as AuthenticatedRequest).authSession!,
        ipAddress: req.ip,
      };
      try {
        const query = parseCatalogInput(adminRoomsQuerySchema, req.query);
        const page = await consultationRoomService.listAdmin(actor, query);
        res.set('Cache-Control', 'no-store').status(200).json(page);
      } catch (error) {
        await rethrowWithAccessAudit(
          authzDeps.auditRepository,
          actor,
          CATALOG_MANAGE.resource,
          error,
        );
      }
    },
  );

  router.post(
    '/admin/consultation-rooms',
    ...adminMutation({
      operation: 'createConsultationRoom',
      permission: CATALOG_MANAGE,
      auditAction: 'CONSULTATION_ROOM_CREATED',
      status: 201,
      execute: async (tx, actor, req) => {
        const input = parseCatalogInput(createConsultationRoomSchema, req.body);
        const created = await consultationRoomService.create(tx, actor, input);
        return created as unknown as Prisma.InputJsonObject;
      },
    }),
  );

  router.patch(
    '/admin/consultation-rooms/:roomId',
    ...adminMutation({
      operation: 'updateConsultationRoom',
      permission: CATALOG_MANAGE,
      auditAction: 'CONSULTATION_ROOM_UPDATED',
      status: 200,
      getTargetId: (req) => parseCatalogInput(catalogUuidSchema, req.params.roomId),
      execute: async (tx, actor, req) => {
        const roomId = parseCatalogInput(catalogUuidSchema, req.params.roomId);
        const input = parseCatalogInput(updateConsultationRoomSchema, req.body);
        const updated = await consultationRoomService.update(tx, actor, roomId, input);
        return updated as unknown as Prisma.InputJsonObject;
      },
    }),
  );

  router.post(
    '/admin/consultation-rooms/:roomId/deactivate',
    ...adminMutation({
      operation: 'deactivateConsultationRoom',
      permission: CATALOG_MANAGE,
      auditAction: 'CONSULTATION_ROOM_DEACTIVATED',
      status: 200,
      getTargetId: (req) => parseCatalogInput(catalogUuidSchema, req.params.roomId),
      execute: async (tx, actor, req) => {
        const roomId = parseCatalogInput(catalogUuidSchema, req.params.roomId);
        const updated = await consultationRoomService.deactivate(tx, actor, roomId);
        return updated as unknown as Prisma.InputJsonObject;
      },
    }),
  );

  router.post(
    '/admin/consultation-rooms/:roomId/reactivate',
    ...adminMutation({
      operation: 'reactivateConsultationRoom',
      permission: CATALOG_MANAGE,
      auditAction: 'CONSULTATION_ROOM_REACTIVATED',
      status: 200,
      getTargetId: (req) => parseCatalogInput(catalogUuidSchema, req.params.roomId),
      execute: async (tx, actor, req) => {
        const roomId = parseCatalogInput(catalogUuidSchema, req.params.roomId);
        const updated = await consultationRoomService.reactivate(tx, actor, roomId);
        return updated as unknown as Prisma.InputJsonObject;
      },
    }),
  );

  router.delete(
    '/admin/consultation-rooms/:roomId',
    requireSession(authzDeps, { touchActivity: false }),
    denyProhibitedMutation(
      CATALOG_MANAGE.resource,
      'CONSULTATION_ROOM_PHYSICAL_DELETE_FORBIDDEN',
      'Los consultorios solo admiten desactivación lógica.',
    ),
  );

  return router;
}
