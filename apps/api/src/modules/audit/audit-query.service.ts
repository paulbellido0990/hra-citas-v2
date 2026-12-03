import {
  Prisma,
  AuditAction,
  type AuditOutcome,
  type PrismaClient,
} from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import { authorizeInTransaction, type AccessActor } from '../access-control/transactional-authz.js';
import type { AuditRepository } from './audit.repository.js';

export const READ_SECURITY_AUDIT = { resource: 'security_audit', action: 'read' } as const;

export interface AuditQueryFilters {
  from?: string;
  to?: string;
  actorAccountId?: string;
  action?: AuditAction;
  outcome?: AuditOutcome;
  correlationId?: string;
  cursor?: string;
  limit?: number;
}

interface AuditLogItem {
  id: string;
  occurredAt: string;
  correlationId: string;
  actorAccountId: string | null;
  action: AuditAction;
  targetResource: string;
  targetId: string | null;
  outcome: AuditOutcome;
  reasonCode: string | null;
}

function auditPredicates(filters: AuditQueryFilters) {
  const criteria = [Prisma.sql`TRUE`];
  if (filters.from) criteria.push(Prisma.sql`a.occurred_at >= ${filters.from}::timestamptz`);
  if (filters.to) criteria.push(Prisma.sql`a.occurred_at <= ${filters.to}::timestamptz`);
  if (filters.actorAccountId)
    criteria.push(Prisma.sql`a.actor_account_id = ${filters.actorAccountId}::uuid`);
  if (filters.action) criteria.push(Prisma.sql`a.action = ${filters.action}::"AuditAction"`);
  if (filters.outcome) criteria.push(Prisma.sql`a.outcome = ${filters.outcome}::"AuditOutcome"`);
  if (filters.correlationId)
    criteria.push(Prisma.sql`a.correlation_id = ${filters.correlationId}::uuid`);
  return Prisma.join(criteria, ' AND ');
}

export class AuditQueryService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly audit: AuditRepository,
    private readonly clock: () => Date,
  ) {}

  actionCatalog(actor: AccessActor) {
    return this.prisma.$transaction(async (tx) => {
      await authorizeInTransaction(tx, actor, READ_SECURITY_AUDIT, this.clock, {
        requireMfa: true,
      });
      const actions = Object.values(AuditAction).sort();
      await this.audit.recordSuccessInTransaction(tx, {
        action: 'AUDIT_LOG_QUERIED',
        targetResource: READ_SECURITY_AUDIT.resource,
        actorAccountId: actor.session.accountId,
        metadata: { scope: 'audit', reportVariant: 'ACTION_CATALOG', resultCount: actions.length },
      });
      return { actions };
    });
  }

  query(actor: AccessActor, filters: AuditQueryFilters) {
    return this.prisma.$transaction(async (tx) => {
      await authorizeInTransaction(tx, actor, READ_SECURITY_AUDIT, this.clock, {
        requireMfa: true,
      });
      if (filters.from && filters.to) {
        const [range] = await tx.$queryRaw<
          { valid: boolean }[]
        >`SELECT ${filters.from}::timestamptz <= ${filters.to}::timestamptz AS valid`;
        if (!range?.valid)
          throw new HttpError(
            400,
            'VALIDATION_ERROR',
            'La fecha inicial debe ser anterior o igual a la fecha final.',
          );
      }
      const limit = filters.limit ?? 50;
      const criteria = auditPredicates(filters);
      let bound = Prisma.empty;
      if (filters.cursor) {
        const [cursor] = await tx.$queryRaw<{ id: string }[]>`
          SELECT a.id FROM security_audit_logs a WHERE a.id = ${filters.cursor}::uuid AND ${criteria}
        `;
        if (!cursor)
          throw new HttpError(400, 'INVALID_CURSOR', 'El cursor no corresponde a la consulta.');
        // Compare in PostgreSQL to preserve timestamptz microseconds and UUID tie-breaking.
        // Newer inserts stay ahead of this cursor; a fresh query starts at the new head.
        bound = Prisma.sql`AND (a.occurred_at, a.id) < (
          SELECT c.occurred_at, c.id FROM security_audit_logs c WHERE c.id = ${cursor.id}::uuid
        )`;
      }
      // data-model.md §2.8: only fields authorized by OpenAPI AuditLogItem.
      const rows = await tx.$queryRaw<AuditLogItem[]>`
        SELECT a.id, to_char(a.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "occurredAt",
          a.correlation_id AS "correlationId", a.actor_account_id AS "actorAccountId",
          a.action, a.target_resource AS "targetResource", a.target_id AS "targetId",
          a.outcome, a.reason_code AS "reasonCode"
        FROM security_audit_logs a
        WHERE ${criteria} ${bound}
        ORDER BY a.occurred_at DESC, a.id DESC
        LIMIT ${limit + 1}
      `;
      const items = rows.slice(0, limit);
      await this.audit.recordSuccessInTransaction(tx, {
        action: 'AUDIT_LOG_QUERIED',
        targetResource: READ_SECURITY_AUDIT.resource,
        actorAccountId: actor.session.accountId,
        ipAddress: actor.ipAddress,
        metadata: { scope: 'audit', filterFields: Object.keys(filters), resultCount: items.length },
      });
      return { items, nextCursor: rows.length > limit ? items.at(-1)!.id : null };
    });
  }
}
