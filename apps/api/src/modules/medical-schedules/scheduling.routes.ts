import type { CacheAside } from '../../shared/cache/cache-aside.js';
import {
  acquireEligibilityBarrier,
  type EligibilityBarrier,
} from '../../shared/notifications/eligibility-barrier.js';
import type { NotificationSourceCapturePort } from '../../shared/notifications/source-capture.port.js';
import {
  offerQuery,
  transition,
  exceptionInput,
  exceptionEnd,
  missing,
} from './scheduling-validation.js';
import {
  currentAttendableAppointments,
  registerAppointmentImpacts,
} from '../appointments/appointment-impact.service.js';
import {
  listAvailability,
  listAvailabilitySnapshot,
  availabilityScope,
  type AvailabilitySnapshot,
  type OfferFilters,
} from './availability.service.js';
import {
  publishSchedule,
  withdrawSchedule,
  resumeSchedule,
} from './schedule-publication.service.js';
import {
  listScheduleExceptions,
  createScheduleException,
  endScheduleException,
} from './schedule-exceptions.service.js';
import {
  availabilityInput,
  policyQuery,
  policyInput,
  scheduleQuery,
  scheduleInput,
  scheduleEdit,
} from './scheduling-validation.js';
import {
  activePolicy,
  latestPolicy,
  policyDto,
  updatePolicy,
} from './scheduling-policy.service.js';
import {
  setPhysicianAvailability,
  listSchedules,
  prepareSchedule,
  editSchedule,
} from './schedule-preparation.service.js';
import { Router, type Request, type Response } from 'express';
import type { z } from 'zod';
import type { AuditAction, Prisma } from '../../generated/prisma/client.js';
import {
  idempotencyMiddleware,
  type IdempotentRequest,
} from '../../shared/http/idempotency.middleware.js';
import {
  requirePermission,
  requireSession,
  type AuthenticatedRequest,
  type AuthzMiddlewareDependencies,
} from '../access-control/authz.middleware.js';
import type { PermissionPair } from '../access-control/rbac-policy.js';
import {
  authorizeInTransaction,
  rethrowWithAccessAudit,
  type AccessActor,
} from '../access-control/transactional-authz.js';
import { schedulingPermission as p } from './scheduling-authz.js';
import { beginSchedulingWrite } from './scheduling-transaction.js';
import {
  invalid,
  listQuery,
  physicianChange,
  physicianInput,
  resourceId,
} from './scheduling-validation.js';
import {
  createPhysician,
  physicianPage,
  publicPhysicianDirectory,
  updatePhysician,
} from './physicians.service.js';

const base = '/admin/scheduling';
type Tx = Prisma.TransactionClient;
type MutationContext = {
  tx: Tx;
  actor: AccessActor;
  now: Date;
  establishmentId: string;
  targetId?: string;
};
type Change = {
  body: Prisma.InputJsonObject;
  targetId?: string;
  metadata?: Record<string, unknown>;
  action?: AuditAction;
  unchanged?: boolean;
};

function requestActor(req: Request): AccessActor {
  return { session: (req as AuthenticatedRequest).authSession!, ipAddress: req.ip };
}

export function schedulingRouter(
  deps: AuthzMiddlewareDependencies,
  testClock?: () => Date,
  notificationSource?: NotificationSourceCapturePort,
  cache?: CacheAside,
) {
  const router = Router();
  const clock = testClock ?? (() => new Date());

  function read(
    permission: PermissionPair | ((req: Request) => PermissionPair),
    run: (tx: Tx, req: Request) => Promise<object>,
    requireVerified = true,
    cached?: (req: Request, actor: AccessActor, pair: PermissionPair) => Promise<object>,
  ) {
    return [
      requireSession(deps, { touchActivity: false }),

      async (req: Request, res: Response) => {
        const actor = requestActor(req);
        let resource = 'schedule';
        try {
          const pair = typeof permission === 'function' ? permission(req) : permission;
          resource = pair.resource;
          const value = cached
            ? await cached(req, actor, pair)
            : await deps.prisma.$transaction(async (tx) => {
                await authorizeInTransaction(tx, actor, pair, clock, {
                  requireMfa: requireVerified,
                });
                return run(tx, req);
              });
          res.set('Cache-Control', 'no-store').json(value);
        } catch (error) {
          await rethrowWithAccessAudit(deps.auditRepository, actor, resource, error);
        }
      },
    ];
  }
  function mutate<S extends z.ZodType>(options: {
    operation: string;
    permission: PermissionPair;
    action: AuditAction;
    schema: S;
    targetParam?: string;
    status?: 200 | 201;
    extra?: (input: z.infer<S>) => PermissionPair[];
    run: (context: MutationContext, input: z.infer<S>) => Promise<Change>;
  }) {
    return [
      requireSession(deps, { touchActivity: false }),
      requirePermission(deps, options.permission.resource, options.permission.action),
      idempotencyMiddleware({ prisma: deps.prisma, operation: options.operation, clock }),
      async (req: Request, res: Response) => {
        const actor = requestActor(req);
        let targetId: string | undefined;
        let auditAction = options.action;
        try {
          if (options.targetParam) targetId = zParse(resourceId, req.params[options.targetParam]);
          const input = zParse(options.schema, req.body);
          const permissions = [options.permission, ...(options.extra?.(input) ?? [])];
          let barrier: EligibilityBarrier | undefined;
          const result = await (
            req as IdempotentRequest
          ).idempotency!.executeAtomic<Prisma.InputJsonObject>(
            async (tx) => {
              const context = await beginSchedulingWrite(tx, actor, permissions, testClock);
              const prior = await currentAttendableAppointments(tx, context.now);
              const change = await options.run({ ...context, tx, actor, targetId }, input);
              const cause =
                options.permission.resource === 'policy'
                  ? 'POLITICA'
                  : options.permission.action === 'change_capacity'
                    ? 'CAPACIDAD'
                    : 'AGENDA';
              await registerAppointmentImpacts(tx, deps.auditRepository, prior, {
                now: context.now,
                actorAccountId: actor.session.accountId,
                cause,
                key: options.operation,
                barrier: barrier!,
                sourceCapture: notificationSource,
              });
              auditAction = change.action ?? options.action;
              if (!change.unchanged) {
                const reasonCode = (input as { reasonCode?: string }).reasonCode;
                await deps.auditRepository.recordSuccessInTransaction(tx, {
                  action: auditAction,
                  targetResource: options.permission.resource,
                  targetId: change.targetId ?? targetId,
                  actorAccountId: actor.session.accountId,
                  ipAddress: actor.ipAddress,
                  reasonCode,
                  metadata: { scope: 'scheduling', ...change.metadata },
                });
              }
              return { status: options.status ?? 200, body: change.body };
            },
            async (tx) => {
              for (const pair of permissions)
                await authorizeInTransaction(tx, actor, pair, clock, { requireMfa: true });
            },
            async (tx) => {
              barrier = await acquireEligibilityBarrier(tx, 'SHARED');
            },
          );
          res.set('Cache-Control', 'no-store').status(result.status).json(result.body);
        } catch (error) {
          await rethrowWithAccessAudit(
            deps.auditRepository,
            actor,
            options.permission.resource,
            error,
            auditAction,
            targetId,
          );
        }
      },
    ];
  }

  const physicians = base + '/physicians';
  router.get(
    physicians,
    ...read(p.physician, (tx, req) => {
      const { limit, cursor } = zParse(listQuery, req.query);
      return physicianPage(tx, limit, cursor);
    }),
  );
  router.post(
    physicians,
    ...mutate({
      operation: 'createPhysician',
      permission: p.physician,
      action: 'PHYSICIAN_CREATED',
      schema: physicianInput,
      status: 201,
      async run({ tx, establishmentId }, input) {
        const body = await createPhysician(tx, establishmentId, input);
        return { body, targetId: body.id };
      },
    }),
  );
  router.patch(
    physicians + '/:physicianId',
    ...mutate({
      operation: 'updatePhysician',
      permission: p.physician,
      action: 'PHYSICIAN_UPDATED',
      schema: physicianChange,
      targetParam: 'physicianId',
      async run({ tx, establishmentId, targetId, now }, input) {
        return { body: await updatePhysician(tx, targetId!, establishmentId, input, now) };
      },
    }),
  );

  const policy = base + '/policy';
  router.get(
    policy,
    ...read(
      (req) => (zParse(policyQuery, req.query).view === 'preparation' ? p.prepare : p.policy),
      async (tx, req) => {
        const query = zParse(policyQuery, req.query);
        return policyDto(
          query.date ? await activePolicy(tx, clock()) : await latestPolicy(tx),
          query.date,
        );
      },
    ),
  );
  router.put(
    policy,
    ...mutate({
      operation: 'updateSchedulingPolicy',
      permission: p.policy,
      action: 'SCHEDULING_POLICY_UPDATED',
      schema: policyInput,
      run: ({ tx, establishmentId, now }, input) => updatePolicy(tx, establishmentId, now, input),
    }),
  );
  router.put(
    physicians + '/:physicianId/availability',
    ...mutate({
      operation: 'setPhysicianAvailability',
      permission: p.prepare,
      action: 'PHYSICIAN_AVAILABILITY_UPDATED',
      schema: availabilityInput,
      targetParam: 'physicianId',
      async run({ tx, targetId, establishmentId, now }, input) {
        return { body: await setPhysicianAvailability(tx, targetId!, establishmentId, now, input) };
      },
    }),
  );
  const schedules = base + '/schedules';
  router.get(
    schedules,
    ...read(p.prepare, async (tx, req) => {
      const { limit, cursor, date } = zParse(scheduleQuery, req.query);
      return listSchedules(tx, limit, cursor, date);
    }),
  );
  router.post(
    schedules,
    ...mutate({
      operation: 'createSchedule',
      permission: p.prepare,
      action: 'SCHEDULE_PREPARED',
      schema: scheduleInput,
      status: 201,
      async run({ tx, establishmentId, now }, input) {
        const body = await prepareSchedule(tx, establishmentId, now, input);
        return { body, targetId: body.id };
      },
    }),
  );
  router.patch(
    schedules + '/:scheduleId',
    ...mutate({
      operation: 'editSchedule',
      permission: p.prepare,
      action: 'SCHEDULE_EDITED',
      schema: scheduleEdit,
      targetParam: 'scheduleId',
      extra: (input) => (input.capacity === undefined ? [] : [p.capacity]),
      async run({ tx, targetId, establishmentId, now }, input) {
        const { body, before, after } = await editSchedule(
          tx,
          targetId!,
          establishmentId,
          now,
          input,
        );
        return before === after
          ? { body }
          : {
              body,
              action: 'SCHEDULE_CAPACITY_UPDATED',
              metadata: { capacityBefore: before, capacityAfter: after },
            };
      },
    }),
  );

  router.get('/scheduling/physicians', async (req, res, next) => {
    try {
      const rawSpecialtyId =
        typeof req.query.specialtyId === 'string' ? req.query.specialtyId.trim() : '';
      const specialtyId = rawSpecialtyId ? zParse(resourceId, rawSpecialtyId) : undefined;
      const body = await deps.prisma.$transaction((tx) =>
        publicPhysicianDirectory(tx, specialtyId),
      );
      res.set('Cache-Control', 'no-store').json(body);
    } catch (error) {
      next(error);
    }
  });

  router.get(
    '/scheduling/availability',
    ...read(
      p.read,
      (tx, req) => listAvailability(tx, clock(), zParse(offerQuery, req.query)),
      false,
      cache
        ? async (req, actor, pair) => {
            let filters: OfferFilters | undefined;
            const snapshot = await cache.read<AvailabilitySnapshot>({
              family: 'offer',
              get query() {
                if (!filters) throw new Error('Authorization must precede offer parsing');
                return filters;
              },
              authorize: async (tx) => {
                await authorizeInTransaction(tx, actor, pair, clock, { requireMfa: false });
                filters ??= zParse(offerQuery, req.query);
              },
              scope: (tx) => availabilityScope(tx, filters!),
              load: async (tx, at) => {
                const now =
                  at ??
                  (await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`)[0]!.now;
                return listAvailabilitySnapshot(tx, now, filters!);
              },
              boundary: (value) => value.validUntil,
              project: ({ page }) => ({
                items: page.items,
                total: page.total,
                nextCursor: page.nextCursor,
                zone: page.zone,
              }),
              restore: (payload, now, validUntil) => ({
                page: {
                  ...(payload as Omit<AvailabilitySnapshot['page'], 'asOf'>),
                  asOf: now.toISOString(),
                },
                validUntil,
              }),
            });
            return snapshot.page;
          }
        : undefined,
    ),
  );
  const transitionRoutes = [
    {
      slug: 'publish',
      operation: 'publishSchedule',
      permission: p.publish,
      action: 'SCHEDULE_PUBLISHED',
      run: ({ tx, targetId, establishmentId, now }: MutationContext, version: number) =>
        publishSchedule(tx, targetId!, establishmentId, now, version),
    },
    {
      slug: 'withdraw',
      operation: 'withdrawSchedule',
      permission: p.withdraw,
      action: 'SCHEDULE_WITHDRAWN',
      run: ({ tx, targetId }: MutationContext, version: number) =>
        withdrawSchedule(tx, targetId!, version),
    },
    {
      slug: 'resume',
      operation: 'resumeSchedule',
      permission: p.resume,
      action: 'SCHEDULE_RESUMED',
      run: ({ tx, targetId, now }: MutationContext, version: number) =>
        resumeSchedule(tx, targetId!, now, version),
    },
  ] as const;
  for (const route of transitionRoutes) {
    router.post(
      schedules + '/:scheduleId/' + route.slug,
      ...mutate({
        operation: route.operation,
        permission: route.permission,
        action: route.action,
        schema: transition,
        targetParam: 'scheduleId',
        async run(context, input) {
          return { body: await route.run(context, input.expectedVersion) };
        },
      }),
    );
  }
  const exceptions = base + '/exceptions';
  router.get(
    exceptions,
    ...read(p.exception, (tx, req) => {
      const { limit, cursor } = zParse(listQuery, req.query);
      return listScheduleExceptions(tx, limit, cursor);
    }),
  );
  router.post(
    exceptions,
    ...mutate({
      operation: 'createScheduleException',
      permission: p.exception,
      action: 'SCHEDULE_EXCEPTION_CREATED',
      schema: exceptionInput,
      status: 201,
      run: ({ tx, establishmentId, now }, input) =>
        createScheduleException(tx, establishmentId, now, input),
    }),
  );
  router.post(
    exceptions + '/:exceptionId/end',
    ...mutate({
      operation: 'endScheduleException',
      permission: p.exception,
      action: 'SCHEDULE_EXCEPTION_ENDED',
      schema: exceptionEnd,
      targetParam: 'exceptionId',
      run: ({ tx, targetId, now }) => endScheduleException(tx, targetId!, now),
    }),
  );
  router.get(
    base + '/audit/:eventId',
    ...read(p.audit, async (tx, req) => {
      const id = zParse(resourceId, req.params.eventId);
      const row = (await tx.securityAuditLog.findUnique({ where: { id } })) ?? missing();
      const meta = row.metadata;
      if (!meta || typeof meta !== 'object' || Array.isArray(meta) || meta.scope !== 'scheduling')
        return missing();
      const number = (value: unknown) => (typeof value === 'number' ? value : null);
      const string = (value: unknown) => (typeof value === 'string' ? value : null);
      return {
        id: row.id,
        actorAccountId: row.actorAccountId,
        action: row.action,
        targetResource: row.targetResource,
        targetId: row.targetId,
        occurredAt: row.occurredAt.toISOString(),
        outcome: row.outcome,
        reasonCode: row.reasonCode,
        correlationId: row.correlationId,
        capacityBefore: number(meta.capacityBefore),
        capacityAfter: number(meta.capacityAfter),
        policyBeforeId: string(meta.policyBeforeId),
        policyAfterId: string(meta.policyAfterId),
      };
    }),
  );

  return router;
}

function zParse<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  const parsed = schema.safeParse(value);
  return parsed.success ? (parsed.data as z.infer<S>) : invalid();
}
