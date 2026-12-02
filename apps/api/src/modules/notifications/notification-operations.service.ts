import { createHmac } from 'node:crypto';
import { z } from 'zod';
import {
  AuditOutcome,
  NotificationAcceptanceCertainty,
  NotificationReason,
  NotificationStartCertainty,
  NotificationState,
  NotificationType,
  Prisma,
  type PrismaClient,
} from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import {
  assertNoSecretsInIdempotentResponse,
  computeIdempotencyRequestHash,
  DEFAULT_IDEMPOTENCY_TTL_MS,
  deriveAdvisoryLockKey,
  parseRequiredIdempotencyKey,
} from '../../shared/http/idempotency.middleware.js';
import { acquireEligibilityBarrier } from '../../shared/notifications/eligibility-barrier.js';
import { resolveCorrelationId } from '../../shared/observability/correlation.js';
import type { AbuseProtectionStore } from '../../shared/security/abuse-protection.js';
import { secureCompareHexHashes } from '../../shared/security/tokens.js';
import { forbiddenAccess } from '../access-control/rbac-policy.js';
import { authorizeInTransaction, type AccessActor } from '../access-control/transactional-authz.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import type { NotificationEvidenceRepository } from './notification-evidence.repository.js';
import {
  notificationPermission,
  type NotificationScopeAction,
} from './notification-permissions.js';

type Tx = Prisma.TransactionClient;

const ListQuerySchema = z
  .object({
    state: z.nativeEnum(NotificationState).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().min(1).max(2048).optional(),
  })
  .strict();

const RecoverBodySchema = z
  .object({
    expectedVersion: z.number().int().min(1),
  })
  .strict();

const CursorPayloadSchema = z
  .object({
    actor: z.uuid(),
    est: z.uuid(),
    state: z.string(),
    createdAt: z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/),
    id: z.uuid(),
  })
  .strict();

export interface NotificationView {
  id: string;
  type: NotificationType;
  state: NotificationState;
  version: number;
  budgetUsed: number;
  confirmedStarts: number;
  unknownStarts: number;
  createdAt: string;
  eligibleAt: string;
  expiresAt: string;
  nextAttemptAt: string | null;
  resourceStartedAt: string | null;
  startCertainty: NotificationStartCertainty;
  acceptanceCertainty: NotificationAcceptanceCertainty;
  reasonCode: NotificationReason;
  correlationId: string;
}

export interface NotificationPage {
  items: NotificationView[];
  nextCursor: string | null;
}

export interface RecoveryView {
  id: string;
  state: 'EVALUATION_QUEUED';
  version: number;
  correlationId: string;
}

type NotificationRow = {
  id: string;
  type: NotificationType;
  state: NotificationState;
  version: number;
  budget_used: number;
  created_at: Date;
  created_at_us: string;
  eligible_at: Date;
  expires_at: Date;
  next_attempt_at: Date | null;
  reason_code: NotificationReason;
  correlation_id: string;
};

type AttemptAgg = {
  notification_id: string;
  confirmed_starts: number;
  unknown_starts: number;
  has_accepted: boolean;
  has_unknown_acceptance: boolean;
  latest_resource_started_at: Date | null;
};

function safeNotFound() {
  return new HttpError(404, 'NOT_FOUND', 'Recurso no encontrado.');
}

function projectNotificationView(row: NotificationRow, agg?: AttemptAgg): NotificationView {
  const confirmedStarts = agg?.confirmed_starts ?? 0;
  const unknownStarts = agg?.unknown_starts ?? 0;
  let startCertainty: NotificationStartCertainty;
  if (confirmedStarts > 0) startCertainty = 'CONFIRMED';
  else if (unknownStarts > 0) startCertainty = 'UNKNOWN';
  else startCertainty = 'NOT_STARTED';

  let acceptanceCertainty: NotificationAcceptanceCertainty;
  if (row.state === 'ACCEPTED' || agg?.has_accepted) acceptanceCertainty = 'ACCEPTED';
  else if (agg?.has_unknown_acceptance) acceptanceCertainty = 'UNKNOWN';
  else acceptanceCertainty = 'NOT_COMMITTED';

  const resourceStartedAt =
    startCertainty === 'CONFIRMED' && agg?.latest_resource_started_at
      ? agg.latest_resource_started_at.toISOString()
      : null;

  return {
    id: row.id,
    type: row.type,
    state: row.state,
    version: row.version,
    budgetUsed: row.budget_used,
    confirmedStarts,
    unknownStarts,
    createdAt: row.created_at.toISOString(),
    eligibleAt: row.eligible_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
    nextAttemptAt: row.next_attempt_at ? row.next_attempt_at.toISOString() : null,
    resourceStartedAt,
    startCertainty,
    acceptanceCertainty,
    reasonCode: row.reason_code,
    correlationId: row.correlation_id,
  };
}

export class NotificationOperationsService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly audit: AuditRepository,
    private readonly evidence: NotificationEvidenceRepository,
    private readonly abuse: AbuseProtectionStore,
    private readonly secret: string,
    private readonly clock?: () => Date,
  ) {}

  private signCursor(payload: z.infer<typeof CursorPayloadSchema>): string {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = createHmac('sha256', this.secret)
      .update('spec007/cursor/v1:' + encoded, 'utf8')
      .digest('hex');
    return `${encoded}.${sig}`;
  }

  private parseCursor(
    raw: string,
    expected: { actor: string; est: string; state: string },
  ): { createdAt: string; id: string } {
    const parts = raw.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1] || !/^[a-f0-9]{64}$/.test(parts[1])) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'Cursor de paginación inválido.');
    }
    const expectedSig = createHmac('sha256', this.secret)
      .update('spec007/cursor/v1:' + parts[0], 'utf8')
      .digest('hex');
    if (!secureCompareHexHashes(expectedSig, parts[1])) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'Cursor de paginación inválido.');
    }
    try {
      const parsed = CursorPayloadSchema.parse(
        JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')),
      );
      if (
        parsed.actor !== expected.actor ||
        parsed.est !== expected.est ||
        parsed.state !== expected.state
      ) {
        throw new Error('Cursor binding mismatch');
      }
      return { createdAt: parsed.createdAt, id: parsed.id };
    } catch {
      throw new HttpError(400, 'VALIDATION_ERROR', 'Cursor de paginación inválido.');
    }
  }

  private async authorizeScopedOperator(
    tx: Tx,
    actor: AccessActor,
    action: NotificationScopeAction,
    now: Date,
  ): Promise<{ establishmentId: string }> {
    const permission =
      action === 'read_work' ? notificationPermission.readWork : notificationPermission.recover;
    await authorizeInTransaction(tx, actor, permission, () => now, { requireMfa: true });
    const roles = await tx.$queryRaw<{ code: string }[]>`
      SELECT r.code::text AS code
      FROM account_roles ar JOIN roles r ON r.id = ar.role_id
      WHERE ar.account_id = ${actor.session.accountId}::uuid
        AND r.code = 'ADMISION_HRA'::"RoleCode"
      FOR SHARE OF ar, r`;
    if (roles.length === 0) throw forbiddenAccess();

    const scopes = await tx.$queryRaw<{ establishment_id: string }[]>`
      SELECT ns.establishment_id
      FROM notification_scopes ns
      JOIN hra_establishment h ON h.id = ns.establishment_id
      WHERE ns.account_id = ${actor.session.accountId}::uuid
        AND ns.action = ${action}
        AND ns.revoked_at IS NULL
        AND h.singleton_key = 1
      LIMIT 1`;
    if (!scopes[0]) throw safeNotFound();
    return { establishmentId: scopes[0].establishment_id };
  }

  private async enforceRateBudget(actor: AccessActor) {
    const check = await this.abuse.consumeAttempt({
      policy: 'notifications',
      subjectKey: actor.session.accountId,
      actorAccountId: actor.session.accountId,
      ipAddress: actor.ipAddress ?? null,
    });
    if (!check.allowed) {
      throw new HttpError(
        429,
        'ABUSE_LIMIT_TRIGGERED',
        'Se excedió el límite temporal de consultas administrativas.',
        check.retryAfterSeconds ?? 60,
      );
    }
  }

  private async resolveNow(tx: Tx): Promise<Date> {
    if (this.clock) return this.clock();
    const [row] = await tx.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS now`;
    return row.now;
  }

  private async loadAttemptAggregates(tx: Tx, ids: string[]): Promise<Map<string, AttemptAgg>> {
    if (ids.length === 0) return new Map();
    const rows = await tx.$queryRaw<AttemptAgg[]>`
      SELECT notification_id,
             count(*) FILTER (WHERE start_certainty = 'CONFIRMED')::int AS confirmed_starts,
             count(*) FILTER (WHERE start_certainty = 'UNKNOWN')::int AS unknown_starts,
             bool_or(acceptance_certainty = 'ACCEPTED') AS has_accepted,
             bool_or(acceptance_certainty = 'UNKNOWN') AS has_unknown_acceptance,
             max(resource_started_at) FILTER (WHERE start_certainty = 'CONFIRMED') AS latest_resource_started_at
      FROM notification_attempts
      WHERE notification_id = ANY(${ids}::uuid[])
      GROUP BY notification_id`;
    return new Map(rows.map((r) => [r.notification_id, r]));
  }

  async list(actor: AccessActor, rawQuery: unknown): Promise<NotificationPage> {
    try {
      const parsed = ListQuerySchema.safeParse(rawQuery);
      if (!parsed.success) {
        throw new HttpError(400, 'VALIDATION_ERROR', 'Parámetros de consulta inválidos.');
      }
      const { state, limit, cursor } = parsed.data;
      await this.enforceRateBudget(actor);

      return await this.prisma.$transaction(async (tx) => {
        const now = await this.resolveNow(tx);
        const { establishmentId } = await this.authorizeScopedOperator(tx, actor, 'read_work', now);
        const stateKey = state ?? 'ALL';
        const decoded = cursor
          ? this.parseCursor(cursor, {
              actor: actor.session.accountId,
              est: establishmentId,
              state: stateKey,
            })
          : null;

        const stateClause = state
          ? Prisma.sql`AND state = ${state}::"NotificationState"`
          : Prisma.empty;
        const cursorClause = decoded
          ? Prisma.sql`AND (created_at, id) < (${decoded.createdAt}::timestamptz, ${decoded.id}::uuid)`
          : Prisma.empty;

        const rows = await tx.$queryRaw<NotificationRow[]>`
          SELECT id, type, state, version, budget_used, created_at,
                 to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_us,
                 eligible_at, expires_at, next_attempt_at, reason_code, correlation_id
          FROM administrative_notifications
          WHERE establishment_id = ${establishmentId}::uuid
            ${stateClause}
            ${cursorClause}
          ORDER BY created_at DESC, id DESC
          LIMIT ${limit + 1}`;

        const hasMore = rows.length > limit;
        const pageRows = hasMore ? rows.slice(0, limit) : rows;
        const aggs = await this.loadAttemptAggregates(
          tx,
          pageRows.map((r) => r.id),
        );
        const items = pageRows.map((r) => projectNotificationView(r, aggs.get(r.id)));
        const last = pageRows[pageRows.length - 1];
        const nextCursor =
          hasMore && last
            ? this.signCursor({
                actor: actor.session.accountId,
                est: establishmentId,
                state: stateKey,
                createdAt: last.created_at_us,
                id: last.id,
              })
            : null;
        await this.audit.recordSuccessInTransaction(tx, {
          action: 'AUDIT_LOG_QUERIED',
          targetResource: 'administrative_notification',
          targetId: null,
          actorAccountId: actor.session.accountId,
          ipAddress: actor.ipAddress ?? null,
          reasonCode: 'READ_WORK_LIST',
          metadata: { scope: 'notifications', resultCount: items.length },
        });
        return { items, nextCursor };
      });
    } catch (error) {
      await this.auditDeniedIfAuth(actor, null, error);
      throw error instanceof HttpError
        ? error
        : new HttpError(500, 'INTERNAL_SERVER_ERROR', 'No fue posible listar las notificaciones.');
    }
  }

  async get(actor: AccessActor, rawId: string): Promise<NotificationView> {
    try {
      const id = z.uuid().safeParse(rawId);
      if (!id.success) {
        throw new HttpError(400, 'VALIDATION_ERROR', 'Identificador de notificación inválido.');
      }
      await this.enforceRateBudget(actor);

      return await this.prisma.$transaction(async (tx) => {
        const now = await this.resolveNow(tx);
        const { establishmentId } = await this.authorizeScopedOperator(tx, actor, 'read_work', now);
        const rows = await tx.$queryRaw<NotificationRow[]>`
          SELECT id, type, state, version, budget_used, created_at,
                 to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_us,
                 eligible_at, expires_at, next_attempt_at, reason_code, correlation_id
          FROM administrative_notifications
          WHERE id = ${id.data}::uuid AND establishment_id = ${establishmentId}::uuid`;
        const row = rows[0];
        if (!row) throw safeNotFound();
        const aggs = await this.loadAttemptAggregates(tx, [row.id]);
        await this.audit.recordSuccessInTransaction(tx, {
          action: 'AUDIT_LOG_QUERIED',
          targetResource: 'administrative_notification',
          targetId: row.id,
          actorAccountId: actor.session.accountId,
          ipAddress: actor.ipAddress ?? null,
          reasonCode: 'READ_WORK_DETAIL',
          metadata: { scope: 'notifications', resultCount: 1 },
        });
        return projectNotificationView(row, aggs.get(row.id));
      });
    } catch (error) {
      await this.auditDeniedIfAuth(actor, null, error);
      throw error instanceof HttpError
        ? error
        : new HttpError(500, 'INTERNAL_SERVER_ERROR', 'No fue posible consultar la notificación.');
    }
  }

  async requestRecovery(
    actor: AccessActor,
    rawId: string,
    rawBody: unknown,
    suppliedKey: string | undefined,
  ): Promise<{ status: 202; body: RecoveryView; replayed: boolean }> {
    const operation = 'requestAdministrativeNotificationRecovery';
    try {
      const id = z.uuid().safeParse(rawId);
      if (!id.success) {
        throw new HttpError(400, 'VALIDATION_ERROR', 'Identificador de notificación inválido.');
      }
      const idempotencyKey = parseRequiredIdempotencyKey(suppliedKey);
      const parsed = RecoverBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw new HttpError(
          400,
          'VALIDATION_ERROR',
          'Los datos de solicitud de recuperación son inválidos.',
        );
      }
      const input = parsed.data;
      await this.enforceRateBudget(actor);

      const requestHash = computeIdempotencyRequestHash({
        operation,
        params: { notificationId: id.data },
        body: input,
      });
      const lockKey = deriveAdvisoryLockKey(actor.session.accountId, operation, idempotencyKey);

      return await this.prisma.$transaction(
        async (tx) => {
          await acquireEligibilityBarrier(tx, 'SHARED');
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lockKey}::bigint)`;
          const now = await this.resolveNow(tx);
          // Reauthorize strictly BEFORE checking idempotency replay.
          const { establishmentId } = await this.authorizeScopedOperator(tx, actor, 'recover', now);

          const prior = await tx.idempotencyRecord.findUnique({
            where: {
              actorAccountId_operation_idempotencyKey: {
                actorAccountId: actor.session.accountId,
                operation,
                idempotencyKey,
              },
            },
          });
          if (prior) {
            if (prior.expiresAt.getTime() > now.getTime()) {
              if (!secureCompareHexHashes(prior.requestHash, requestHash)) {
                throw new HttpError(
                  409,
                  'IDEMPOTENCY_CONFLICT',
                  'La clave Idempotency-Key ya fue utilizada con una solicitud diferente.',
                );
              }
              return {
                status: 202 as const,
                body: prior.responseBody as unknown as RecoveryView,
                replayed: true,
              };
            }
            await tx.idempotencyRecord.delete({
              where: {
                actorAccountId_operation_idempotencyKey: {
                  actorAccountId: actor.session.accountId,
                  operation,
                  idempotencyKey,
                },
              },
            });
          }

          const rows = await tx.$queryRaw<
            {
              id: string;
              state: NotificationState;
              version: number;
              budget_used: number;
              correlation_id: string;
            }[]
          >`SELECT id, state, version, budget_used, correlation_id
            FROM administrative_notifications
            WHERE id = ${id.data}::uuid AND establishment_id = ${establishmentId}::uuid
            FOR UPDATE`;
          const notice = rows[0];
          if (!notice) throw safeNotFound();

          if (input.expectedVersion !== notice.version) {
            throw new HttpError(
              409,
              'VERSION_CONFLICT',
              'La notificación cambió previamente; actualice la vista antes de reintentar.',
            );
          }

          if (['ACCEPTED', 'SUPPRESSED', 'EXPIRED', 'FAILED_FINAL'].includes(notice.state)) {
            throw new HttpError(
              409,
              'RECOVERY_NOT_ALLOWED',
              'La notificación ya se encuentra en un estado terminal y no admite recuperación.',
            );
          }

          const nextVersion = notice.version + 1;
          const correlationId = resolveCorrelationId();
          await tx.$executeRaw`
            UPDATE administrative_notifications
            SET reason_code = 'RECOVERY_REQUESTED',
                version = ${nextVersion},
                updated_at = clock_timestamp()
            WHERE id = ${notice.id}::uuid`;

          await this.evidence.record(tx, {
            notificationId: notice.id,
            action: 'NOTIFICATION_RECOVERY_REQUESTED',
            actorAccountId: actor.session.accountId,
            correlationId,
            reason: 'RECOVERY_REQUESTED',
            previousState: notice.state,
            newState: notice.state,
            certainty:
              notice.state === 'PROCESSING' || notice.state === 'UNCERTAIN'
                ? 'UNKNOWN'
                : 'NOT_COMMITTED',
            metadata: { budgetUsed: notice.budget_used },
          });

          const body: RecoveryView = {
            id: notice.id,
            state: 'EVALUATION_QUEUED',
            version: nextVersion,
            correlationId,
          };
          assertNoSecretsInIdempotentResponse(body);

          await tx.idempotencyRecord.create({
            data: {
              idempotencyKey,
              actorAccountId: actor.session.accountId,
              operation,
              requestHash,
              responseStatus: 202,
              responseBody: body as unknown as Prisma.InputJsonObject,
              expiresAt: new Date(now.getTime() + DEFAULT_IDEMPOTENCY_TTL_MS),
            },
          });

          return { status: 202 as const, body, replayed: false };
        },
        { maxWait: 15_000, timeout: 20_000 },
      );
    } catch (error) {
      await this.auditDeniedIfAuth(actor, null, error);
      throw error instanceof HttpError
        ? error
        : new HttpError(
            500,
            'INTERNAL_SERVER_ERROR',
            'No fue posible solicitar la evaluación de recuperación.',
          );
    }
  }

  private async auditDeniedIfAuth(actor: AccessActor, targetId: string | null, error: unknown) {
    if (error instanceof HttpError && [401, 403, 404].includes(error.statusCode)) {
      await this.audit.recordNonSuccessIndependent({
        action: 'AUTHORIZATION_DENIED',
        targetResource: 'administrative_notification',
        targetId,
        actorAccountId: actor.session.accountId,
        ipAddress: actor.ipAddress ?? null,
        outcome: AuditOutcome.DENIED,
        reasonCode: error.code,
        metadata: { scope: 'notifications' },
      });
    }
  }
}
