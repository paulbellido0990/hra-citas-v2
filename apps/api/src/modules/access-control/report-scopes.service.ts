import { createHash, randomUUID } from 'node:crypto';
import { ReportScopeAction, type Prisma, type RoleCode } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import type { AccessActor } from './transactional-authz.js';

export const reportScopeActions = Object.values(ReportScopeAction);

export function eligibleReportScope(action: ReportScopeAction, roles: readonly RoleCode[]) {
  return (
    roles.includes('ADMISION_HRA') ||
    (action === 'diagnostics_read' && roles.includes('ADMIN_SEGURIDAD'))
  );
}

export async function reportScopeTarget(tx: Prisma.TransactionClient, accountId: string) {
  const account = await tx.digitalAccount.findUnique({
    where: { id: accountId },
    select: {
      status: true,
      contactVerifiedAt: true,
      accountRoles: { select: { role: { select: { code: true } } } },
    },
  });
  const hra = await tx.hraEstablishment.findFirst({
    where: { singletonKey: 1, isSynthetic: true },
    select: { id: true },
  });
  if (!hra || !account) throw new HttpError(404, 'NOT_FOUND', 'Cuenta no encontrada.');
  return {
    establishmentId: hra.id,
    active: account.status === 'ACTIVE' && account.contactVerifiedAt !== null,
    roles: account.accountRoles.map(({ role }) => role.code),
  };
}

function revision(
  accountId: string,
  establishmentId: string,
  action: ReportScopeAction,
  generation?: string,
) {
  return createHash('sha256')
    .update(JSON.stringify([accountId, establishmentId, action, generation ?? null]))
    .digest('base64url');
}

export async function listReportScopes(
  tx: Prisma.TransactionClient,
  accountId: string,
  establishmentId: string,
) {
  const rows = await tx.reportScope.findMany({ where: { accountId, establishmentId } });
  return reportScopeActions.map((action) => {
    const row = rows.find((scope) => scope.action === action);
    return {
      action,
      enabled: row?.revokedAt === null,
      revision: revision(accountId, establishmentId, action, row?.generation),
    };
  });
}

async function recordScopeChange(
  tx: Prisma.TransactionClient,
  audit: AuditRepository,
  actor: AccessActor,
  targetId: string,
  action: ReportScopeAction,
  changed: boolean,
) {
  await audit.recordSuccessInTransaction(tx, {
    action: 'REPORT_SCOPE_CHANGED',
    targetResource: 'report_scope',
    actorAccountId: actor.session.accountId,
    targetId,
    metadata: {
      scope: 'reports',
      reportAction: action,
      reportMutation: changed ? 'CHANGED' : 'NO_OP',
    },
  });
}

export async function setReportScope(
  tx: Prisma.TransactionClient,
  audit: AuditRepository,
  actor: AccessActor,
  accountId: string,
  action: ReportScopeAction,
  input: { enabled: boolean; revision: string },
  clock: () => Date,
) {
  const target = await reportScopeTarget(tx, accountId);
  const { establishmentId } = target;
  const identity = { accountId, establishmentId, action };
  const where = { accountId_establishmentId_action: identity };
  // The administrative transaction holds the target account row throughout.
  const row = await tx.reportScope.findUnique({ where });
  if (revision(accountId, establishmentId, action, row?.generation) !== input.revision)
    throw new HttpError(409, 'REPORT_SCOPE_STALE', 'La concesión cambió. Actualice la consulta.');
  if (input.enabled && (!target.active || !eligibleReportScope(action, target.roles)))
    throw new HttpError(409, 'ACCOUNT_STATE_CONFLICT', 'La cuenta no admite esta concesión.');
  const changed = (row?.revokedAt === null) !== input.enabled;
  if (changed) {
    const updatedAt = clock();
    const change = {
      generation: randomUUID(),
      updatedAt,
      revokedAt: input.enabled ? null : updatedAt,
    };
    await tx.reportScope.upsert({ where, create: { ...identity, ...change }, update: change });
  }
  await recordScopeChange(tx, audit, actor, accountId, action, changed);
  return { action, enabled: input.enabled };
}

export async function revokeIneligibleReportScopes(
  tx: Prisma.TransactionClient,
  audit: AuditRepository,
  actor: AccessActor,
  accountId: string,
  roles: readonly RoleCode[],
) {
  const rows = await tx.reportScope.findMany({
    where: { accountId, revokedAt: null },
    orderBy: [{ establishmentId: 'asc' }, { action: 'asc' }],
  });
  for (const { establishmentId, action } of rows) {
    if (eligibleReportScope(action, roles)) continue;
    const updatedAt = new Date();
    await tx.reportScope.update({
      where: { accountId_establishmentId_action: { accountId, establishmentId, action } },
      data: { generation: randomUUID(), revokedAt: updatedAt, updatedAt },
    });
    await recordScopeChange(tx, audit, actor, accountId, action, true);
  }
}
