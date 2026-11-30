import type { AuditAction, Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import {
  assertNoSecretsInIdempotentResponse,
  computeIdempotencyRequestHash,
  deriveAdvisoryLockKey,
  parseRequiredIdempotencyKey,
} from '../../shared/http/idempotency.middleware.js';
import { hashOpaqueToken, secureCompareHexHashes } from '../../shared/security/tokens.js';
import { authorizeInTransaction, type AccessActor } from '../access-control/transactional-authz.js';
import { appointmentPermission } from '../appointments/appointment-authz.js';
import { linkedPatient } from '../appointments/booking.service.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import { lockSchedulingEstablishment } from '../medical-schedules/scheduling-transaction.js';
import { authorizeReferralWork, lockReferral } from './referral-authorization.js';
import { referralPermission, type ReferralWorkPermission } from './referral-permissions.js';

type ReferralContext = {
  tx: Prisma.TransactionClient;
  establishmentId: string;
  now: Date;
  referral: Awaited<ReturnType<typeof lockReferral>> | null;
};
type ReferralMutation = {
  status: 200 | 201 | 204;
  body: Prisma.InputJsonObject;
  targetId: string;
  reasonCode?: string;
};

export async function runReferralTransaction(options: {
  prisma: PrismaClient;
  audit: AuditRepository;
  actor: AccessActor;
  correlationId: string;
  permission: ReferralWorkPermission | typeof referralPermission.authorizeSchedule;
  operation: string;
  action: AuditAction;
  referralId?: string;
  suppliedKey: string | undefined;
  intent: unknown;
  clock?: () => Date;
  resolveTargetAccount?: (tx: Prisma.TransactionClient) => Promise<string | undefined>;
  beforeAccountLocks?: (tx: Prisma.TransactionClient) => Promise<void>;
  authorizeObject?: (context: ReferralContext) => Promise<void>;
  mutate: (context: ReferralContext) => Promise<ReferralMutation>;
}) {
  const { prisma, audit, actor, correlationId, permission, operation, action } = options;
  const { accountId } = actor.session;
  const clock = options.clock ?? (() => new Date());
  const patientAction = permission.action === 'authorize_schedule';
  try {
    const key = parseRequiredIdempotencyKey(options.suppliedKey);
    const lock = deriveAdvisoryLockKey(accountId, operation, key);
    const selector = { actorAccountId: accountId, operation, keyDigest: hashOpaqueToken(key) };
    const intentDigest = computeIdempotencyRequestHash({
      operation,
      params: { referralId: options.referralId ?? null },
      body: options.intent,
    });
    return await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lock}::bigint)`;
        await options.beforeAccountLocks?.(tx);
        const targetId = await options.resolveTargetAccount?.(tx);
        const sessionOptions = { requireMfa: !patientAction, targetId };
        await authorizeInTransaction(tx, actor, permission, clock, sessionOptions);
        if (patientAction) {
          await authorizeInTransaction(
            tx,
            actor,
            appointmentPermission.authorizeAssistance,
            clock,
            sessionOptions,
          );
        }
        const establishmentId = await lockSchedulingEstablishment(tx);
        const readClock = async () =>
          options.clock?.() ??
          (await tx.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS now`)[0].now;
        let now = await readClock();
        if (permission.action !== 'authorize_schedule') {
          await authorizeReferralWork(tx, actor, permission, () => now, establishmentId);
        }
        const referral = options.referralId
          ? await lockReferral(tx, options.referralId, establishmentId)
          : null;
        now = await readClock();
        await authorizeInTransaction(tx, actor, permission, () => now, sessionOptions);
        if (patientAction) {
          await authorizeInTransaction(
            tx,
            actor,
            appointmentPermission.authorizeAssistance,
            () => now,
            sessionOptions,
          );
          if (!referral || referral.patientId !== (await linkedPatient(tx, accountId))) {
            throw new HttpError(404, 'NOT_FOUND', 'Referencia no encontrada.');
          }
        }
        const context = { tx, establishmentId, now, referral };
        await options.authorizeObject?.(context);

        const prior = await tx.referralReceipt.findUnique({
          where: { actorAccountId_operation_keyDigest: selector },
        });
        if (prior) {
          if (!secureCompareHexHashes(prior.intentDigest, intentDigest)) {
            throw new HttpError(
              409,
              'IDEMPOTENCY_CONFLICT',
              'La clave ya se utilizó con otra solicitud.',
            );
          }
          if (referral && referral.id !== prior.targetId) {
            throw new HttpError(
              409,
              'REFERRAL_EVIDENCE_INCONSISTENT',
              'No se pudo comprobar la evidencia.',
            );
          }
          if (!referral) {
            await lockReferral(tx, prior.targetId, establishmentId);
            const replayTime = await readClock();
            await authorizeInTransaction(tx, actor, permission, () => replayTime, {
              requireMfa: true,
            });
          }
          return { status: prior.resultStatus, body: prior.resultProjection, replayed: true };
        }
        const result = await options.mutate(context);
        if (referral && result.targetId !== referral.id) {
          throw new Error('Referral effect does not match the authorized object.');
        }
        assertNoSecretsInIdempotentResponse(result.body);
        await audit.recordSuccessInTransaction(tx, {
          action,
          targetResource: permission.resource,
          targetId: result.targetId,
          actorAccountId: accountId,
          ipAddress: actor.ipAddress,
          correlationId,
          reasonCode: result.reasonCode,
          metadata: { scope: 'referrals' },
        });
        await tx.referralReceipt.create({
          data: {
            ...selector,
            intentDigest,
            targetId: result.targetId,
            resultStatus: result.status,
            resultProjection: result.body,
            recordedAt: now,
          },
        });
        return { status: result.status, body: result.body, replayed: false };
      },
      { maxWait: 15_000, timeout: 20_000 },
    );
  } catch (error) {
    const status = error instanceof HttpError ? error.statusCode : 500;
    await audit.recordNonSuccessIndependent({
      action: [401, 403].includes(status) ? 'AUTHORIZATION_DENIED' : action,
      targetResource: permission.resource,
      actorAccountId: accountId,
      ipAddress: actor.ipAddress,
      targetId: options.referralId,
      correlationId,
      outcome: status < 500 ? 'DENIED' : 'FAILED',
      reasonCode: error instanceof HttpError ? error.code : 'REFERRAL_TRANSACTION_FAILED',
      metadata: { scope: 'referrals' },
    });
    if (error instanceof HttpError) {
      if (error.code === 'SCHEDULING_UNAVAILABLE') {
        throw new HttpError(503, 'SERVICE_UNAVAILABLE', 'El servicio no está disponible.');
      }
      throw error;
    }
    throw new HttpError(500, 'INTERNAL_SERVER_ERROR', 'No fue posible completar la operación.');
  }
}
