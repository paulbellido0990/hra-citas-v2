import { Router, type Request } from 'express';
import type { NotificationSourceCapturePort } from '../../shared/notifications/source-capture.port.js';
import { z } from 'zod';
import { HttpError } from '../../shared/http/errors.js';
import type { AuditAction } from '../../generated/prisma/client.js';
import { IDEMPOTENCY_KEY_HEADER } from '../../shared/http/idempotency.middleware.js';
import { resolveCorrelationId } from '../../shared/observability/correlation.js';
import type { AbuseProtectionStore } from '../../shared/security/abuse-protection.js';
import {
  requireSession,
  type AuthenticatedRequest,
  type AuthzMiddlewareDependencies,
} from '../access-control/authz.middleware.js';
import { rethrowWithAccessAudit, type AccessActor } from '../access-control/transactional-authz.js';
import { enforceReferralBudget } from './referral-authorization.js';
import {
  getReferralWork,
  intakeInput,
  listReferralOrigins,
  listReferralWork,
  pageInput,
  readReferralWork,
  receiveReferral,
  referralState,
  referralUuid,
} from './referral-intake.service.js';
import { referralPermission as p } from './referral-permissions.js';
import { runReferralTransaction } from './referral-transaction.js';
import {
  activeReferredGrant,
  assignedReferredContext,
  assertHolderPermission,
  assertSchedulePermission,
  issueReferredConsent,
  missingReferredObject,
  ownSchedulingOptions,
  referredConsentInput,
  resolveRecipient,
} from './referral-consent.service.js';
import {
  invalidReferralCursor,
  makeReferralCursor,
  parseReferralCursor,
} from './referral-intake.service.js';
import { revokeGrant } from '../appointments/assistance.service.js';
import {
  closeReferral,
  closureReason,
  recordReferralReturn,
  terminalAppointmentForReturn,
} from './referral-return.service.js';
import {
  findReferralAttempt,
  readAttempt,
  reconcileAttempt,
  referralAttemptLock,
  referredBookingInput,
  scheduleReferral,
} from './referral-scheduling.service.js';
import { readOwnReferral, listOwnReferrals, getOwnReferral } from './referral-own.service.js';
import {
  authorizeReviewer,
  correctionInput,
  decisionInput,
  loadReferralHistory,
  observationInput,
  reviewReferral,
  reviewVersion,
} from './referral-review.service.js';

function actorFrom(req: Request): AccessActor {
  return { session: (req as AuthenticatedRequest).authSession!, ipAddress: req.ip };
}

export function referralsRouter(
  deps: AuthzMiddlewareDependencies,
  abuse: AbuseProtectionStore,
  key: string,
  testClock?: () => Date,
  sourceCapture?: NotificationSourceCapturePort,
) {
  const router = Router();
  const clock = testClock ?? (() => new Date());
  const protect = requireSession(deps, { touchActivity: false });
  const root = '/admin/referrals';
  const { prisma, auditRepository } = deps;
  const hold = '/referrals/:referralId';
  const scope = '/admin/referrals/:referralId';
  const returnSteps = [
    [
      'return',
      'recordSyntheticReferralReturn',
      p.recordReturn,
      'REFERRAL_RETURN_RECORDED',
      reviewVersion,
      recordReferralReturn,
    ],
    [
      'close',
      'closeReferral',
      p.close,
      'REFERRAL_CLOSED',
      reviewVersion.extend({ reasonCode: z.literal(closureReason) }),
      closeReferral,
    ],
  ] as const;
  for (const [step, operation, permission, action, schema, mutate] of returnSteps) {
    router.post(scope + '/' + step, protect, async (req, res) => {
      const actor = actorFrom(req);
      const referralId = referralUuid.parse(req.params.referralId);
      const input = schema.parse(req.body);
      const correlationId = resolveCorrelationId();
      const result = await runReferralTransaction({
        prisma,
        audit: auditRepository,
        actor,
        correlationId,
        action,
        permission,
        operation,
        referralId,
        suppliedKey: req.get(IDEMPOTENCY_KEY_HEADER),
        intent: input,
        clock: testClock,
        authorizeObject: async ({ tx }) => {
          await terminalAppointmentForReturn(tx, referralId);
        },
        mutate: ({ tx, now, referral }) =>
          mutate(tx, referral!, input.expectedVersion, now, actor.session.accountId, correlationId),
      });
      if (result.replayed) res.set('Idempotency-Replayed', 'true');
      res.status(result.status).json(result.body);
    });
  }
  const attemptPath = scope + '/scheduling-attempts/:attemptId';
  router.get(attemptPath, protect, async (req, res) => {
    const actor = actorFrom(req);
    const referralId = referralUuid.parse(req.params.referralId);
    const attemptId = referralUuid.parse(req.params.attemptId);
    const result = await readReferralWork(
      prisma,
      actor,
      clock,
      async (tx, establishmentId) => {
        await assertSchedulePermission(tx, actor, clock);
        if (!(await tx.referral.findFirst({ where: { id: referralId, establishmentId } })))
          throw missingReferredObject();
        return readAttempt(tx, referralId, attemptId);
      },
      p.schedule,
    );
    res.json(result);
  });
  router.post(attemptPath + '/reconcile', protect, async (req, res) => {
    const actor = actorFrom(req);
    const referralId = referralUuid.parse(req.params.referralId);
    const attemptId = referralUuid.parse(req.params.attemptId);
    z.strictObject({}).parse(req.body ?? {});
    const result = await runReferralTransaction({
      prisma,
      audit: auditRepository,
      actor,
      correlationId: resolveCorrelationId(),
      permission: p.schedule,
      operation: 'reconcileReferredSchedulingAttempt',
      action: 'REFERRAL_SCHEDULING_RECONCILED',
      referralId,
      clock: testClock,
      suppliedKey: req.get(IDEMPOTENCY_KEY_HEADER),
      intent: { attemptId },
      beforeAccountLocks: async (tx) => {
        const attempt = await findReferralAttempt(tx, referralId, attemptId);
        const lock = referralAttemptLock(attempt.actorAccountId, attempt.keyDigest);
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lock}::bigint)`;
      },
      authorizeObject: async ({ tx, now }) => {
        await assertSchedulePermission(tx, actor, () => now);
        await readAttempt(tx, referralId, attemptId);
      },
      mutate: ({ tx, now }) => reconcileAttempt(tx, referralId, attemptId, now),
    });
    if (result.replayed) res.set('Idempotency-Replayed', 'true');
    res.status(result.status).json(result.body);
  });

  router.post(scope + '/schedule', protect, async (req, res) => {
    const actor = actorFrom(req);
    const referralId = referralUuid.parse(req.params.referralId);
    const input = referredBookingInput.parse(req.body);
    await enforceReferralBudget(
      abuse,
      actor,
      'scheduleReferredAppointment',
      resolveCorrelationId(),
    );
    const result = await scheduleReferral({
      sourceCapture,
      prisma,
      audit: auditRepository,
      actor,
      referralId,
      input,
      key: req.get(IDEMPOTENCY_KEY_HEADER),
      clock: testClock,
    });
    if (result.replayed) res.set('Idempotency-Replayed', 'true');
    res.status(result.status).json(result.body);
  });

  router.get(hold + '/scheduling-options', protect, async (req, res) => {
    const actor = actorFrom(req);
    const id = referralUuid.parse(req.params.referralId);
    const query = z
      .strictObject({
        ...pageInput,
        expectedVersion: z
          .string()
          .regex(/^\d+$/)
          .transform(Number)
          .pipe(z.number().int().positive()),
      })
      .parse(req.query);
    await enforceReferralBudget(
      abuse,
      actor,
      'listOwnReferredSchedulingOptions',
      resolveCorrelationId(),
    );
    res.json(
      await readOwnReferral(prisma, actor, clock, async (tx, patientId, establishmentId) => {
        await assertHolderPermission(tx, actor, clock);
        const referral = await tx.referral.findFirst({ where: { id, patientId, establishmentId } });
        if (!referral) throw missingReferredObject();
        return ownSchedulingOptions(tx, referral, actor.session.accountId, key, query);
      }),
    );
  });

  router.post(hold + '/scheduling-grants', protect, async (req, res) => {
    const actor = actorFrom(req);
    const id = referralUuid.parse(req.params.referralId);
    const input = referredConsentInput.parse(req.body);
    const correlationId = resolveCorrelationId();
    const operation = 'createOwnReferredSchedulingGrant';
    await enforceReferralBudget(abuse, actor, operation, correlationId);
    let recipient: string | undefined;
    const result = await runReferralTransaction({
      prisma,
      audit: auditRepository,
      actor,
      correlationId,
      permission: p.authorizeSchedule,
      operation,
      action: 'REFERRAL_SCHEDULING_AUTHORIZED',
      referralId: id,
      clock: testClock,
      suppliedKey: req.get(IDEMPOTENCY_KEY_HEADER),
      intent: input,
      resolveTargetAccount: async (tx) => {
        const reference = await tx.referral.findUnique({ where: { id } });
        if (!reference) throw missingReferredObject();
        recipient = await resolveRecipient(
          tx,
          key,
          actor.session.accountId,
          reference,
          input.recipientOption,
        );
        return recipient;
      },
      authorizeObject: async ({ tx, referral }) => {
        if (
          !referral ||
          !recipient ||
          recipient !==
            (await resolveRecipient(
              tx,
              key,
              actor.session.accountId,
              referral,
              input.recipientOption,
            ))
        )
          throw missingReferredObject();
      },
      mutate: ({ tx, now, referral }) =>
        issueReferredConsent(tx, now, referral!, actor.session.accountId, recipient!, input),
    });
    if (result.replayed) res.set('Idempotency-Replayed', 'true');
    res.status(result.status).json(result.body);
  });

  router.post(hold + '/scheduling-grants/:grantId/revoke', protect, async (req, res) => {
    const actor = actorFrom(req);
    const id = referralUuid.parse(req.params.referralId);
    const grantId = referralUuid.parse(req.params.grantId);
    const correlationId = resolveCorrelationId();
    const operation = 'revokeOwnReferredSchedulingGrant';
    await enforceReferralBudget(abuse, actor, operation, correlationId);
    const result = await runReferralTransaction({
      prisma,
      audit: auditRepository,
      actor,
      correlationId,
      permission: p.authorizeSchedule,
      operation,
      action: 'REFERRAL_SCHEDULING_REVOKED',
      referralId: id,
      clock: testClock,
      suppliedKey: req.get(IDEMPOTENCY_KEY_HEADER),
      intent: { grantId },
      resolveTargetAccount: async (tx) =>
        (
          await tx.assistanceGrant.findFirst({
            where: { id: grantId, referralId: id, holderAccountId: actor.session.accountId },
            select: { employeeAccountId: true },
          })
        )?.employeeAccountId,
      mutate: async (ctx) => {
        const grant = await ctx.tx.assistanceGrant.findFirst({
          where: { id: grantId, referralId: id, holderAccountId: actor.session.accountId },
        });
        if (!grant) throw missingReferredObject();
        await revokeGrant(ctx, grant);
        return { status: 204, body: {}, targetId: id };
      },
    });
    if (result.replayed) res.set('Idempotency-Replayed', 'true');
    res.status(204).end();
  });

  router.get(root + '/assigned-scheduling-grants', protect, async (req, res) => {
    const actor = actorFrom(req);
    const page = z.strictObject(pageInput).parse(req.query);
    await enforceReferralBudget(
      abuse,
      actor,
      'listAssignedReferredSchedulingGrants',
      resolveCorrelationId(),
    );
    const result = await readReferralWork(
      prisma,
      actor,
      clock,
      async (tx, establishmentId) => {
        await assertSchedulePermission(tx, actor, clock);
        const binding = ['assigned-referred-grants', actor.session.accountId, establishmentId];
        const anchor = page.cursor ? parseReferralCursor(page.cursor, binding, key) : undefined;
        if (anchor !== undefined && typeof anchor !== 'string') throw invalidReferralCursor();
        const now = clock();
        const grants = await tx.assistanceGrant.findMany({
          where: {
            employeeAccountId: actor.session.accountId,
            purpose: 'BOOK',
            modality: 'REFERRED',
            revokedAt: null,
            consumedAt: null,
            expiresAt: { gt: now },
            referral: { establishmentId, state: 'ACCEPTED' },
            holder: {
              status: 'ACTIVE',
              contactVerifiedAt: { not: null },
              hospitalLink: { is: { hospitalRecord: { isSynthetic: true } } },
            },
          },
          orderBy: { id: 'asc' },
          include: { referral: true },
        });
        const items = [];
        for (const grant of grants) {
          if (
            (anchor && grant.id <= anchor) ||
            !grant.referral ||
            grant.referralVersion !== grant.referral.version
          )
            continue;
          try {
            await activeReferredGrant(
              tx,
              grant.id,
              grant.referral.id,
              actor.session.accountId,
              now,
            );
            items.push(await assignedReferredContext(tx, grant, grant.referral, now));
          } catch (error) {
            if (!(error instanceof HttpError) || ![404, 409].includes(error.statusCode))
              throw error;
          }
          if (items.length > page.limit) break;
        }
        return {
          items: items.slice(0, page.limit),
          nextCursor:
            items.length > page.limit
              ? makeReferralCursor(items[page.limit - 1]!.grantId, binding, key)
              : null,
        };
      },
      p.schedule,
    );
    res.json(result);
  });

  router.get(scope + '/scheduling-context', protect, async (req, res) => {
    const actor = actorFrom(req);
    const id = referralUuid.parse(req.params.referralId);
    const { grantId } = z.strictObject({ grantId: referralUuid }).parse(req.query);
    const result = await readReferralWork(
      prisma,
      actor,
      clock,
      async (tx, establishmentId) => {
        await assertSchedulePermission(tx, actor, clock);
        const referral = await tx.referral.findFirst({ where: { id, establishmentId } });
        if (!referral) throw missingReferredObject();
        const now = clock();
        const grant = await activeReferredGrant(tx, grantId, id, actor.session.accountId, now);
        return assignedReferredContext(tx, grant, referral, now);
      },
      p.schedule,
    );
    res.json(result);
  });

  router.get('/referrals', protect, async (req, res) => {
    const actor = actorFrom(req);
    const page = z.strictObject(pageInput).parse(req.query);
    res.json(
      await readOwnReferral(prisma, actor, clock, (tx, patientId, establishmentId) =>
        listOwnReferrals(tx, patientId, establishmentId, actor.session.accountId, key, page),
      ),
    );
  });

  router.get('/referrals/:referralId', protect, async (req, res) => {
    const actor = actorFrom(req);
    const id = referralUuid.parse(req.params.referralId);
    res.json(
      await readOwnReferral(prisma, actor, clock, (tx, patientId, establishmentId) =>
        getOwnReferral(tx, patientId, establishmentId, id),
      ),
    );
  });

  router.get(root + '/origins', protect, async (req, res) => {
    const actor = actorFrom(req);
    const page = z.strictObject(pageInput).parse(req.query);
    const result = await readReferralWork(
      prisma,
      actor,
      clock,
      (tx, establishmentId) => {
        const binding = ['origins', actor.session.accountId, establishmentId];
        return listReferralOrigins(tx, binding, key, page.limit, page.cursor);
      },
      p.receive,
    );
    res.json(result);
  });

  router.get(root, protect, async (req, res) => {
    const actor = actorFrom(req);
    const query = z
      .strictObject({
        ...pageInput,
        originId: referralUuid.optional(),
        state: referralState.optional(),
      })
      .parse(req.query);
    const result = await readReferralWork(prisma, actor, clock, (tx, establishmentId) =>
      listReferralWork(tx, establishmentId, actor.session.accountId, key, query),
    );
    res.json(result);
  });

  router.get(root + '/:referralId', protect, async (req, res) => {
    const actor = actorFrom(req);
    const id = referralUuid.parse(req.params.referralId);
    const result = await readReferralWork(prisma, actor, clock, (tx, establishmentId) =>
      getReferralWork(tx, establishmentId, id),
    );
    res.json(result);
  });

  router.get(root + '/:referralId/history', protect, async (req, res) => {
    const actor = actorFrom(req);
    const id = referralUuid.parse(req.params.referralId);
    const page = z.strictObject(pageInput).parse(req.query);
    res.json(
      await readReferralWork(prisma, actor, clock, (tx, establishmentId) =>
        loadReferralHistory(tx, id, establishmentId, actor.session.accountId, key, page),
      ),
    );
  });

  const reviewSteps = [
    [
      'start-review',
      'startReferralReview',
      p.startReview,
      'REFERRAL_REVIEW_STARTED',
      'START_REVIEW',
      reviewVersion,
      true,
    ],
    [
      'observe',
      'observeReferral',
      p.observe,
      'REFERRAL_OBSERVED',
      'OBSERVE',
      observationInput,
      true,
    ],
    [
      'correct',
      'correctObservedReferral',
      p.correct,
      'REFERRAL_CORRECTED',
      'CORRECT',
      correctionInput,
      false,
    ],
    [
      'resubmit',
      'resubmitObservedReferral',
      p.resubmit,
      'REFERRAL_RESUBMITTED',
      'RESUBMIT',
      reviewVersion,
      false,
    ],
    ['decide', 'decideReferral', p.decide, 'REFERRAL_ACCEPTED', 'DECIDE', decisionInput, true],
  ] as const;

  for (const [
    path,
    operation,
    permission,
    auditAction,
    action,
    schema,
    separatePreparer,
  ] of reviewSteps) {
    router.post(root + '/:referralId/' + path, protect, async (req, res) => {
      const actor = actorFrom(req);
      const correlationId = resolveCorrelationId();
      const target = referralUuid.safeParse(req.params.referralId);
      const input = schema.safeParse(req.body);
      if (!target.success || !input.success) {
        return rethrowWithAccessAudit(
          auditRepository,
          actor,
          permission.resource,
          new HttpError(400, 'VALIDATION_ERROR', 'La solicitud contiene datos inválidos.'),
          auditAction,
          target.success ? target.data : undefined,
        );
      }
      const event: AuditAction =
        'decision' in input.data && input.data.decision === 'REJECT'
          ? 'REFERRAL_REJECTED'
          : auditAction;
      const result = await runReferralTransaction({
        prisma,
        audit: auditRepository,
        actor,
        correlationId,
        permission,
        operation,
        action: event,
        referralId: target.data,
        clock: testClock,
        intent: input.data,
        suppliedKey: req.get(IDEMPOTENCY_KEY_HEADER),
        authorizeObject: separatePreparer
          ? async ({ tx, referral }) => {
              if (!referral) throw new Error('Referral unavailable during authorization.');
              await authorizeReviewer(tx, referral, actor.session.accountId);
            }
          : undefined,
        mutate: ({ tx, referral, now }) => {
          if (!referral) throw new Error('Referral unavailable during review.');
          return reviewReferral(
            tx,
            referral,
            action,
            input.data,
            actor.session.accountId,
            now,
            correlationId,
          );
        },
      });
      if (result.replayed) res.set('Idempotency-Replayed', 'true');
      res.status(result.status).json(result.body);
    });
  }

  router.post(root, protect, async (req, res) => {
    const actor = actorFrom(req);
    const correlationId = resolveCorrelationId();
    const input = intakeInput.safeParse(req.body);
    if (!input.success) {
      return rethrowWithAccessAudit(
        auditRepository,
        actor,
        'referral',
        new HttpError(400, 'VALIDATION_ERROR', 'La solicitud contiene datos inválidos.'),
        'REFERRAL_RECEIVED',
      );
    }
    const operation = 'receiveSyntheticReferral';
    await enforceReferralBudget(abuse, actor, operation, correlationId);
    const result = await runReferralTransaction({
      prisma,
      audit: auditRepository,
      actor,
      correlationId,
      permission: p.receive,
      operation,
      action: 'REFERRAL_RECEIVED',
      clock: testClock,
      suppliedKey: req.get(IDEMPOTENCY_KEY_HEADER),
      intent: input.data,
      mutate: ({ tx, establishmentId, now }) =>
        receiveReferral(
          tx,
          establishmentId,
          now,
          actor.session.accountId,
          correlationId,
          input.data,
        ),
    });
    if (result.replayed) res.set('Idempotency-Replayed', 'true');
    res.status(result.status).json(result.body);
  });
  return router;
}
