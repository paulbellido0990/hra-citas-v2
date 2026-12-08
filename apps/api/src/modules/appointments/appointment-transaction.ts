import {
  acquireEligibilityBarrier,
  type EligibilityBarrier,
} from '../../shared/notifications/eligibility-barrier.js';
import {
  Prisma,
  type AuditAction,
  type PrismaClient,
  type AppointmentReceipt,
} from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import type { NotificationSourceCapturePort } from '../../shared/notifications/source-capture.port.js';
import {
  assertNoSecretsInIdempotentResponse,
  computeIdempotencyRequestHash,
  deriveAdvisoryLockKey,
  parseRequiredIdempotencyKey,
} from '../../shared/http/idempotency.middleware.js';
import { secureCompareHexHashes, hashOpaqueToken } from '../../shared/security/tokens.js';
import type { PermissionPair } from '../access-control/rbac-policy.js';
import {
  authorizeAndLockInTransaction,
  type AccessActor,
} from '../access-control/transactional-authz.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import { lockSchedulingEstablishmentAt } from '../medical-schedules/scheduling-transaction.js';

type Tx = Prisma.TransactionClient;
export type AppointmentReceiptSelector = Pick<
  AppointmentReceipt,
  'actorAccountId' | 'operation' | 'keyDigest'
>;
export type AppointmentReceiptRead = Pick<
  AppointmentReceipt,
  'intentDigest' | 'resultStatus' | 'resultProjection'
>;
type Mutation = {
  status: 200 | 201 | 204;
  body: Prisma.InputJsonObject | null;
  targetId: string;
  reasonCode?: string;
};

export type AppointmentTransactionContext = {
  tx: Tx;
  barrier: EligibilityBarrier;
  sourceCapture?: NotificationSourceCapturePort;
  now: Date;
  establishmentId: string;
};

export const MAX_CONCURRENT_HRA_WRITES_PER_INSTANCE = 8;
const hraWriteGates = new WeakMap<object, { active: number; queue: Array<() => void> }>();

export async function withHraWriteGate<R>(key: object, work: () => Promise<R>): Promise<R> {
  let gate = hraWriteGates.get(key);
  if (!gate) {
    gate = { active: 0, queue: [] };
    hraWriteGates.set(key, gate);
  }
  if (gate.active >= MAX_CONCURRENT_HRA_WRITES_PER_INSTANCE) {
    await new Promise<void>((resolve) => {
      gate!.queue.push(resolve);
    });
  }
  gate.active++;
  try {
    return await work();
  } finally {
    gate.active--;
    const next = gate.queue.shift();
    if (next) next();
  }
}

export async function runAppointmentTransaction<T>(options: {
  prisma: PrismaClient;
  audit: AuditRepository;
  actor: AccessActor;
  permission: PermissionPair;
  requireMfa: boolean;
  operation: string;
  action: AuditAction;
  suppliedKey: string | undefined;
  intent: Parameters<typeof computeIdempotencyRequestHash>[0]['body'];
  auditTargetId?: string;
  clock?: () => Date;
  sourceCapture?: NotificationSourceCapturePort;
  advisoryLockKey?: bigint;
  resolveTargetAccount?: (tx: Tx) => Promise<string>;
  authorizeObject: (context: AppointmentTransactionContext) => Promise<T>;
  authorizeObjectAndReceipt?: (
    context: AppointmentTransactionContext,
    selector: AppointmentReceiptSelector,
  ) => Promise<{ authorized: T; prior: AppointmentReceiptRead | null }>;
  authorizeReplay?: (
    context: AppointmentTransactionContext,
    authorized: T,
    projection: Prisma.JsonValue,
  ) => Promise<void>;
  mutate: (context: AppointmentTransactionContext, authorized: T) => Promise<Mutation>;
  afterReceipt?: (context: AppointmentTransactionContext, result: Mutation) => Promise<void>;
}) {
  const { actor, audit, action, operation, prisma, permission, requireMfa } = options;
  const actorAccountId = actor.session.accountId;
  const clock = options.clock ?? (() => new Date());
  try {
    const key = parseRequiredIdempotencyKey(options.suppliedKey);
    const lock = options.advisoryLockKey ?? deriveAdvisoryLockKey(actorAccountId, operation, key);
    const keyDigest = hashOpaqueToken(key);
    const intentDigest = computeIdempotencyRequestHash({ operation, body: options.intent });
    const selector = { actorAccountId, operation, keyDigest };
    return await withHraWriteGate(prisma, () =>
      prisma.$transaction(
        async (tx) => {
          const barrier = await acquireEligibilityBarrier(tx, 'SHARED');
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lock}::bigint)`;
          const targetId = await options.resolveTargetAccount?.(tx);
          const locks = await authorizeAndLockInTransaction(tx, actor, permission, clock, {
            requireMfa,
            targetId,
          });
          const locked = await lockSchedulingEstablishmentAt(tx);
          const establishmentId = locked.establishmentId;
          const now = options.clock?.() ?? locked.now;
          await authorizeAndLockInTransaction(tx, actor, permission, () => now, {
            requireMfa,
            targetId,
            locks,
          });
          const context = {
            tx,
            now,
            establishmentId,
            barrier,
            sourceCapture: options.sourceCapture,
          };
          const { authorized, prior } = options.authorizeObjectAndReceipt
            ? await options.authorizeObjectAndReceipt(context, selector)
            : {
                authorized: await options.authorizeObject(context),
                prior: await tx.appointmentReceipt.findUnique({
                  where: { actorAccountId_operation_keyDigest: selector },
                }),
              };
          if (prior) {
            if (!secureCompareHexHashes(prior.intentDigest, intentDigest)) {
              throw new HttpError(
                409,
                'IDEMPOTENCY_CONFLICT',
                'La clave ya se utilizó con otra solicitud.',
              );
            }
            await options.authorizeReplay?.(context, authorized, prior.resultProjection);
            return { status: prior.resultStatus, body: prior.resultProjection, replayed: true };
          }

          const result = await options.mutate(context, authorized);
          assertNoSecretsInIdempotentResponse(result.body);
          await audit.recordSuccessInTransaction(tx, {
            action,
            targetResource: permission.resource,
            targetId: result.targetId,
            actorAccountId,
            reasonCode: result.reasonCode,
            ipAddress: actor.ipAddress,
            metadata: { scope: 'appointments' },
          });
          await tx.appointmentReceipt.create({
            data: {
              ...selector,
              intentDigest,
              resultStatus: result.status,
              resultProjection: result.body ?? Prisma.DbNull,
              recordedAt: now,
            },
          });
          await options.afterReceipt?.(context, result);
          return { status: result.status, body: result.body, replayed: false };
        },
        { maxWait: 15_000, timeout: 20_000 },
      ),
    );
  } catch (error) {
    const status = error instanceof HttpError ? error.statusCode : 500;
    await audit.recordNonSuccessIndependent({
      action: status === 401 || status === 403 ? 'AUTHORIZATION_DENIED' : action,
      targetResource: permission.resource,
      actorAccountId,
      targetId: options.auditTargetId,
      ipAddress: actor.ipAddress,
      outcome: status < 500 ? 'DENIED' : 'FAILED',
      reasonCode: error instanceof HttpError ? error.code : 'APPOINTMENT_TRANSACTION_FAILED',
      metadata: { scope: 'appointments' },
    });
    throw error;
  }
}
