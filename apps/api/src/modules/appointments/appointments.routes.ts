import type { AuditAction, Prisma } from '../../generated/prisma/client.js';
import type { NotificationSourceCapturePort } from '../../shared/notifications/source-capture.port.js';
import { resolveCorrelationId } from '../../shared/observability/correlation.js';
import type { PermissionPair } from '../access-control/rbac-policy.js';
import {
  activeGrant,
  assignedGrantContext,
  grantPermissions,
  consumeGrant,
  createGrant,
  grantById,
  grantInput,
  resolveOriginalImpact,
  revokeGrant,
} from './assistance.service.js';
import { changeOwnAppointment, ownedAppointment } from './lifecycle.service.js';
import { appointmentDetail, ownAppointmentPage } from './appointment-views.js';
import { admissionPage, recordOutcome, scopedAppointment } from './appointment-outcomes.service.js';
import { Router, type Request } from 'express';
import { z } from 'zod';
import {
  requireSession,
  type AuthenticatedRequest,
  type AuthzMiddlewareDependencies,
} from '../access-control/authz.middleware.js';
import {
  authorizeInTransaction,
  rethrowWithAccessAudit,
  type AccessActor,
} from '../access-control/transactional-authz.js';
import { HttpError } from '../../shared/http/errors.js';
import { IDEMPOTENCY_KEY_HEADER } from '../../shared/http/idempotency.middleware.js';
import { appointmentPermission as p } from './appointment-authz.js';
import {
  runAppointmentTransaction,
  type AppointmentTransactionContext,
} from './appointment-transaction.js';
import {
  confirmAppointment,
  linkedPatient,
  linkedPatientAndReceipt,
  missingAppointment,
  ownTicket,
} from './booking.service.js';

const uuid = z.uuid().transform((value) => value.toLowerCase());
const booking = z
  .strictObject({
    targetSlotId: uuid,
    modality: z.enum(['SIS', 'PARTICULAR']),
    confirmed: z.literal(true),
    acceptsDemoTerms: z.literal(true).optional(),
  })
  .refine((data) => data.modality !== 'PARTICULAR' || data.acceptsDemoTerms === true);

function actorFrom(req: Request): AccessActor {
  return { session: (req as AuthenticatedRequest).authSession!, ipAddress: req.ip };
}

export function appointmentsRouter(
  deps: AuthzMiddlewareDependencies,
  testClock?: () => Date,
  sourceCapture?: NotificationSourceCapturePort,
) {
  const router = Router();
  const clock = testClock ?? (() => new Date());
  const protect = requireSession(deps, { touchActivity: false });
  router.post('/appointments', protect, async (req, res) => {
    const actor = actorFrom(req);
    const body = booking.safeParse(req.body);
    if (!body.success) {
      return rethrowWithAccessAudit(
        deps.auditRepository,
        actor,
        p.bookOwn.resource,
        new HttpError(400, 'VALIDATION_ERROR', 'La solicitud contiene datos inválidos.'),
        'APPOINTMENT_CONFIRMED',
      );
    }
    const result = await runAppointmentTransaction({
      prisma: deps.prisma,
      audit: deps.auditRepository,
      actor,
      permission: p.bookOwn,
      requireMfa: false,
      operation: 'confirmOwnAppointment',
      action: 'APPOINTMENT_CONFIRMED',
      suppliedKey: req.get(IDEMPOTENCY_KEY_HEADER),
      intent: body.data,
      clock: testClock,
      sourceCapture,
      authorizeObject: ({ tx }) => linkedPatient(tx, actor.session.accountId),
      authorizeObjectAndReceipt: ({ tx }, selector) =>
        linkedPatientAndReceipt(tx, actor.session.accountId, selector),
      authorizeReplay: async ({ tx }, patientId, projection) => {
        const saved = z.object({ appointmentId: uuid }).safeParse(projection);
        if (!saved.success) throw missingAppointment();
        await ownedAppointment(tx, patientId, saved.data.appointmentId);
      },
      mutate: async (context, patientId) => {
        const confirmed = await confirmAppointment(context, {
          patientId,
          actorAccountId: actor.session.accountId,
          slotId: body.data.targetSlotId,
          modality: body.data.modality,
          channel: 'OWN',
        });
        return { status: 201, body: confirmed, targetId: confirmed.appointmentId };
      },
    });
    if (result.replayed) res.set('Idempotency-Replayed', 'true');
    res.set('Cache-Control', 'no-store').status(result.status).json(result.body);
  });

  router.get('/appointments/:appointmentId/tickets/:ticketId', protect, async (req, res) => {
    const actor = actorFrom(req);
    try {
      const { appointmentId, ticketId } = z
        .object({ appointmentId: uuid, ticketId: uuid })
        .parse(req.params);
      const body = await deps.prisma.$transaction(async (tx) => {
        await authorizeInTransaction(tx, actor, p.readOwn, clock);
        const patientId = await linkedPatient(tx, actor.session.accountId);
        return ownTicket(tx, patientId, appointmentId, ticketId, clock());
      });
      res.set('Cache-Control', 'no-store').json(body);
    } catch (error) {
      const failure =
        error instanceof z.ZodError
          ? new HttpError(400, 'VALIDATION_ERROR', 'La solicitud contiene datos inválidos.')
          : error;
      await rethrowWithAccessAudit(deps.auditRepository, actor, p.readOwn.resource, failure);
    }
  });

  type Tx = Prisma.TransactionClient;
  type Context = AppointmentTransactionContext;
  const confirmation = {
    expectedVersion: z.number().int().min(1).max(2_147_483_647),
    confirmed: z.literal(true),
  };
  const reasonCode = z.enum([
    'PATIENT_REQUEST',
    'SCHEDULE_IMPACT',
    'ATTENDANCE_CONFIRMED',
    'ABSENCE_CONFIRMED',
    'OTHER_ADMINISTRATIVE',
  ]);
  const badRequest = () =>
    new HttpError(400, 'VALIDATION_ERROR', 'La solicitud contiene datos inválidos.');

  function write<S extends z.ZodType, A>(o: {
    path: string;
    operation: string;
    schema: S;
    permission: PermissionPair;
    action: AuditAction;
    admin?: boolean;
    targetAccount?: (tx: Tx, actor: AccessActor, input: z.output<S>) => Promise<string>;
    authorize: (ctx: Context, actor: AccessActor, input: z.output<S>, id: string) => Promise<A>;
    mutate: (
      ctx: Context,
      value: A,
      actor: AccessActor,
      input: z.output<S>,
      id: string,
    ) => Promise<{
      status: 200 | 201 | 204;
      body: Prisma.InputJsonObject | null;
      targetId: string;
      reasonCode?: string;
    }>;
  }) {
    router.post(o.path, protect, async (req, res) => {
      const actor = actorFrom(req);
      const parsed = o.schema.safeParse(req.body);
      const rawId = req.params.appointmentId ?? req.params.grantId;
      const routeId = rawId === undefined ? undefined : uuid.safeParse(rawId);
      if (!parsed.success || (routeId && !routeId.success)) {
        return rethrowWithAccessAudit(
          deps.auditRepository,
          actor,
          'appointment',
          badRequest(),
          o.action,
        );
      }
      const input = parsed.data;
      const id = routeId?.data ?? '';
      const result = await runAppointmentTransaction({
        prisma: deps.prisma,
        audit: deps.auditRepository,
        actor,
        permission: o.permission,
        requireMfa: o.admin ?? false,
        operation: o.operation,
        action: o.action,
        suppliedKey: req.get(IDEMPOTENCY_KEY_HEADER),
        intent: { id, input },
        clock: testClock,
        sourceCapture,
        auditTargetId: id || undefined,
        resolveTargetAccount: o.targetAccount
          ? (tx) => o.targetAccount!(tx, actor, input)
          : undefined,
        authorizeObject: (ctx) => o.authorize(ctx, actor, input, id),
        mutate: (ctx, value) => o.mutate(ctx, value, actor, input, id),
      });
      if (result.replayed) res.set('Idempotency-Replayed', 'true');
      res.set('Cache-Control', 'no-store').status(result.status);
      if (result.status === 204) res.end();
      else res.json(result.body);
    });
  }

  write({
    path: '/appointments/assistance-grants',
    operation: 'createOwnAssistanceGrant',
    schema: grantInput,
    permission: p.authorizeAssistance,
    action: 'APPOINTMENT_GRANT_CREATED',
    targetAccount: async (_tx, _actor, input) => input.employeeAccountId,
    authorize: ({ tx }, actor) => linkedPatient(tx, actor.session.accountId),
    mutate: async (ctx, patientId, actor, input) => {
      const body = await createGrant(ctx, actor.session.accountId, patientId, input);
      return { status: 201, body, targetId: body.id };
    },
  });
  write({
    path: '/appointments/assistance-grants/:grantId/revoke',
    operation: 'revokeOwnAssistanceGrant',
    schema: z.union([z.undefined(), z.strictObject({})]),
    permission: p.authorizeAssistance,
    action: 'APPOINTMENT_GRANT_REVOKED',
    authorize: async ({ tx }, actor, _input, id) => {
      const grant = await grantById(tx, id);
      if (
        (grant.purpose === 'BOOK' && grant.modality === 'REFERRED') ||
        grant.holderAccountId !== actor.session.accountId ||
        grant.patientId !== (await linkedPatient(tx, actor.session.accountId))
      )
        throw missingAppointment();
      return grant;
    },
    mutate: async (ctx, grant) => {
      await revokeGrant(ctx, grant);
      return { status: 204, body: null, targetId: grant.id };
    },
  });
  const assistedConfirmation = z.strictObject({ grantId: uuid, confirmed: z.literal(true) });
  const grantHolder = async (tx: Tx, actor: AccessActor, input: { grantId: string }) =>
    (await grantById(tx, input.grantId, actor.session.accountId)).holderAccountId;
  write({
    path: '/admin/appointments',
    operation: 'confirmAssistedAppointment',
    schema: assistedConfirmation,
    permission: p.bookAssisted,
    action: 'APPOINTMENT_CONFIRMED',
    admin: true,
    targetAccount: grantHolder,
    authorize: async ({ tx, now }, actor, input) => {
      const grant = await activeGrant(tx, input.grantId, actor.session.accountId, now, 'BOOK');
      const { modality } = grant;
      if (modality === 'REFERRED') throw missingAppointment();
      return { ...grant, modality };
    },
    mutate: async (ctx, grant, actor) => {
      if (grant.consumedAt) throw missingAppointment();
      const body = await confirmAppointment(ctx, {
        patientId: grant.patientId,
        slotId: grant.targetSlotId,
        modality: grant.modality,
        actorAccountId: actor.session.accountId,
        channel: 'ASSISTED',
      });
      await consumeGrant(ctx, grant, body.appointmentId);
      return { status: 201, body, targetId: body.appointmentId };
    },
  });
  write({
    path: '/admin/appointments/:appointmentId/resolve-impact',
    operation: 'resolveOriginalAppointmentImpact',
    schema: z.strictObject({ ...confirmation, grantId: uuid, reasonCode }),
    permission: p.resolveImpact,
    action: 'APPOINTMENT_IMPACT_RESOLVED',
    admin: true,
    targetAccount: grantHolder,
    authorize: async ({ tx, now }, actor, input, id) => {
      const grant = await activeGrant(
        tx,
        input.grantId,
        actor.session.accountId,
        now,
        'IMPACT_RESOLVE',
      );
      if (grant.appointmentId !== id) throw missingAppointment();
      return grant;
    },
    mutate: async (ctx, grant, _actor, input, id) => {
      const body = await resolveOriginalImpact(
        ctx,
        grant,
        id,
        input.expectedVersion,
        input.reasonCode,
        resolveCorrelationId(),
      );
      return { status: 200, body, targetId: id, reasonCode: input.reasonCode };
    },
  });
  const own = async ({ tx }: Context, actor: AccessActor, _input: unknown, id: string) =>
    ownedAppointment(tx, await linkedPatient(tx, actor.session.accountId), id);
  write({
    path: '/appointments/:appointmentId/cancel',
    operation: 'cancelOwnAppointment',
    schema: z.strictObject(confirmation),
    permission: p.cancelOwn,
    action: 'APPOINTMENT_CANCELLED',
    authorize: own,
    mutate: async (ctx, appointment, actor, input, id) => {
      const body = await changeOwnAppointment(
        ctx,
        appointment,
        actor.session.accountId,
        input.expectedVersion,
      );
      return { status: 200, body, targetId: id };
    },
  });
  write({
    path: '/appointments/:appointmentId/reschedule',
    operation: 'rescheduleOwnAppointment',
    schema: z.strictObject({ ...confirmation, targetSlotId: uuid, reasonCode }),
    permission: p.rescheduleOwn,
    action: 'APPOINTMENT_RESCHEDULED',
    authorize: own,
    mutate: async (ctx, appointment, actor, input, id) => {
      const body = await changeOwnAppointment(
        ctx,
        appointment,
        actor.session.accountId,
        input.expectedVersion,
        input,
      );
      return { status: 200, body, targetId: id, reasonCode: input.reasonCode };
    },
  });

  const listQuery = z.strictObject({
    limit: z
      .string()
      .regex(/^[1-9]\d{0,2}$/)
      .transform(Number)
      .refine((n) => n <= 100)
      .optional(),
    cursor: uuid.optional(),
  });
  router.get('/admin/appointments', protect, async (req, res) => {
    const actor = actorFrom(req);
    try {
      const query = listQuery.safeParse(req.query);
      if (!query.success) throw badRequest();
      const { limit, cursor } = query.data;
      const body = await deps.prisma.$transaction(async (tx) => {
        await authorizeInTransaction(tx, actor, p.recordOutcome, clock, { requireMfa: true });
        return admissionPage(tx, actor.session.accountId, limit ?? 20, cursor);
      });
      res.set('Cache-Control', 'no-store').json(body);
    } catch (error) {
      await rethrowWithAccessAudit(deps.auditRepository, actor, 'appointment', error);
    }
  });

  write({
    path: '/admin/appointments/:appointmentId/outcome',
    operation: 'recordAppointmentOutcome',
    schema: z.strictObject({
      ...confirmation,
      result: z.enum(['ATTENDED', 'NO_SHOW']),
      reasonCode,
    }),
    permission: p.recordOutcome,
    action: 'APPOINTMENT_OUTCOME_RECORDED',
    admin: true,
    authorize: ({ tx }, actor, _input, id) => scopedAppointment(tx, actor.session.accountId, id),
    mutate: async (ctx, appointment, actor, input, id) => {
      const body = await recordOutcome(ctx, appointment, actor.session.accountId, input);
      return { status: 200, body, targetId: id, reasonCode: input.reasonCode };
    },
  });

  const openedRead = async (req: Request, run: (tx: Tx, patient: string) => Promise<object>) => {
    const actor = actorFrom(req);
    try {
      return await deps.prisma.$transaction(async (tx) => {
        await authorizeInTransaction(tx, actor, p.readOwn, clock);
        return run(tx, await linkedPatient(tx, actor.session.accountId));
      });
    } catch (error) {
      await rethrowWithAccessAudit(
        deps.auditRepository,
        actor,
        'appointment',
        error instanceof z.ZodError ? badRequest() : error,
      );
    }
  };
  router.get('/appointments', protect, async (req, res) => {
    const body = await openedRead(req, (tx, patient) => {
      const { limit, cursor } = listQuery.parse(req.query);
      return ownAppointmentPage(tx, patient, clock(), limit ?? 20, cursor);
    });
    res.set('Cache-Control', 'no-store').json(body);
  });
  router.get('/appointments/:appointmentId', protect, async (req, res) => {
    const body = await openedRead(req, (tx, patient) =>
      appointmentDetail(tx, patient, uuid.parse(req.params.appointmentId), clock()),
    );
    res.set('Cache-Control', 'no-store').json(body);
  });
  router.get('/admin/appointments/assistance-grants/:grantId', protect, async (req, res) => {
    const actor = actorFrom(req);
    try {
      const id = uuid.parse(req.params.grantId);
      const body = await deps.prisma.$transaction(async (tx) => {
        const { holderAccountId, purpose } = await grantById(tx, id, actor.session.accountId);
        await authorizeInTransaction(tx, actor, grantPermissions[purpose], clock, {
          targetId: holderAccountId,
          requireMfa: true,
        });
        return assignedGrantContext(tx, id, actor.session.accountId, clock(), purpose);
      });
      res.set('Cache-Control', 'no-store').json(body);
    } catch (error) {
      await rethrowWithAccessAudit(
        deps.auditRepository,
        actor,
        'appointment',
        error instanceof z.ZodError ? badRequest() : error,
      );
    }
  });
  write({
    path: '/admin/appointments/:appointmentId/impact-reschedule',
    operation: 'rescheduleImpactedAppointment',
    schema: z.strictObject({ ...confirmation, grantId: uuid, impactId: uuid, reasonCode }),
    permission: p.rescheduleImpacted,
    action: 'APPOINTMENT_RESCHEDULED',
    admin: true,
    targetAccount: grantHolder,
    authorize: async ({ tx, now }, actor, input, id) => {
      const grant = await activeGrant(
        tx,
        input.grantId,
        actor.session.accountId,
        now,
        'IMPACT_RESCHEDULE',
      );
      if (grant.appointmentId !== id || grant.impactId !== input.impactId)
        throw missingAppointment();
      return grant;
    },
    mutate: async (ctx, grant, actor, input, id) => {
      const a = await ownedAppointment(ctx.tx, grant.patientId, id);
      if (
        grant.consumedAt ||
        grant.sourceAssignmentId !== a.current.id ||
        grant.expectedVersion !== input.expectedVersion
      )
        throw missingAppointment();
      const matched = await ctx.tx.$queryRaw<{ id: string }[]>`SELECT id FROM appointment_impacts
        WHERE id=${input.impactId}::uuid AND assignment_id=${a.current.id}::uuid AND resolved_at IS NULL FOR UPDATE`;
      if (!matched.length) throw missingAppointment();
      const body = await changeOwnAppointment(
        ctx,
        a,
        actor.session.accountId,
        input.expectedVersion,
        {
          targetSlotId: grant.targetSlotId,
          reasonCode: input.reasonCode,
        },
      );
      await consumeGrant(ctx, grant, id);
      return { status: 200, body, targetId: id, reasonCode: input.reasonCode };
    },
  });

  return router;
}
