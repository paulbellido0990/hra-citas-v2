import type { AuditAction, Prisma, RoleCode } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import type { ValidatedSessionContext } from '../auth/session.service.js';
import { forbiddenAccess, hasHraPermission, type PermissionPair } from './rbac-policy.js';

export interface AccessActor {
  session: ValidatedSessionContext;
  ipAddress?: string;
}

export async function authorizeInTransaction(
  tx: Prisma.TransactionClient,
  actor: AccessActor,
  permission: PermissionPair,
  clock: () => Date,
  options: { targetId?: string; requireMfa?: boolean } = {},
): Promise<void> {
  await lockAndCheckActor(tx, actor, permission, clock, options);
}

export function authorizeReportSessionInTransaction(
  tx: Prisma.TransactionClient,
  actor: AccessActor,
  clock: () => Date,
) {
  return lockAndCheckActor(tx, actor, null, clock, { requireMfa: true });
}

async function lockAndCheckActor(
  tx: Prisma.TransactionClient,
  actor: AccessActor,
  permission: PermissionPair | null,
  clock: () => Date,
  options: { targetId?: string; requireMfa?: boolean },
) {
  const { accountId, sessionId } = actor.session;
  const targetId = options.targetId ?? accountId;
  // Match COM-014: account parents in UUID order, then sessions and RBAC rows.
  await tx.$queryRaw`SELECT id FROM digital_accounts
    WHERE id IN (${accountId}::uuid, ${targetId}::uuid) ORDER BY id FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM sessions
    WHERE id = ${sessionId}::uuid AND account_id = ${accountId}::uuid FOR SHARE`;
  const roles = await tx.$queryRaw<{ is_privileged: boolean; code: RoleCode }[]>`
    SELECT r.is_privileged, r.code FROM account_roles ar JOIN roles r ON r.id = ar.role_id
    WHERE ar.account_id = ${accountId}::uuid ORDER BY r.id FOR SHARE OF ar, r
  `;
  const grants = permission
    ? await tx.$queryRaw<PermissionPair[]>`
    SELECT p.resource, p.action FROM account_roles ar JOIN role_permissions rp ON rp.role_id = ar.role_id
    JOIN permissions p ON p.id = rp.permission_id
    WHERE ar.account_id = ${accountId}::uuid AND p.resource = ${permission.resource} AND p.action = ${permission.action}
    ORDER BY rp.role_id, p.id FOR SHARE OF rp, p
  `
    : [];
  const session = await tx.session.findUnique({
    where: { id: sessionId },
    select: {
      accountId: true,
      status: true,
      authLevel: true,
      idleExpiresAt: true,
      absoluteExpiresAt: true,
      account: { select: { status: true, mfaStatus: true, contactVerifiedAt: true } },
    },
  });
  const now = clock();
  if (
    !session ||
    session.accountId !== accountId ||
    session.status !== 'ACTIVE' ||
    session.account.status !== 'ACTIVE' ||
    !session.account.contactVerifiedAt ||
    session.idleExpiresAt <= now ||
    session.absoluteExpiresAt <= now
  ) {
    throw new HttpError(401, 'UNAUTHENTICATED', 'La sesión ya no está vigente.');
  }
  if (permission && !hasHraPermission(grants, permission.resource, permission.action))
    throw forbiddenAccess();
  if (
    session.authLevel === 'MFA_PENDING' ||
    ((options.requireMfa || roles.some((role) => role.is_privileged)) &&
      (session.authLevel !== 'MFA_VERIFIED' || session.account.mfaStatus !== 'ENABLED'))
  ) {
    throw new HttpError(401, 'MFA_REQUIRED', 'Se requiere una sesión con MFA vigente.');
  }
  return roles.map(({ code }) => code);
}

export async function rethrowWithAccessAudit(
  audit: AuditRepository,
  actor: AccessActor,
  resource: string,
  error: unknown,
  action: AuditAction = 'AUTHORIZATION_DENIED',
  targetId?: string,
): Promise<never> {
  const known = error instanceof HttpError;
  await audit.recordNonSuccessIndependent({
    action: known && [401, 403].includes(error.statusCode) ? 'AUTHORIZATION_DENIED' : action,
    actorAccountId: actor.session.accountId,
    targetResource: resource,
    targetId,
    ipAddress: actor.ipAddress,
    outcome: known ? 'DENIED' : 'FAILED',
    reasonCode: known ? error.code : 'ACCESS_TRANSACTION_FAILED',
    metadata: { scope: 'rbac' },
  });
  throw known
    ? error
    : new HttpError(500, 'INTERNAL_SERVER_ERROR', 'No fue posible completar la operación.');
}
