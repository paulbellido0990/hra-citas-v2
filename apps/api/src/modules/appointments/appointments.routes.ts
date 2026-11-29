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
import { runAppointmentTransaction } from './appointment-transaction.js';
import { confirmAppointment, linkedPatient, ownTicket } from './booking.service.js';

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

export function appointmentsRouter(deps: AuthzMiddlewareDependencies, testClock?: () => Date) {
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
      authorizeObject: ({ tx }) => linkedPatient(tx, actor.session.accountId),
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

  return router;
}
