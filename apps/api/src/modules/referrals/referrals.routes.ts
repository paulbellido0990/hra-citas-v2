import { Router, type Request } from 'express';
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
) {
  const router = Router();
  const clock = testClock ?? (() => new Date());
  const protect = requireSession(deps, { touchActivity: false });
  const root = '/admin/referrals';
  const { prisma, auditRepository } = deps;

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
