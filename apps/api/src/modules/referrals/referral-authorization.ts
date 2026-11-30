import type { Prisma } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import type { AbuseProtectionStore } from '../../shared/security/abuse-protection.js';
import { forbiddenAccess } from '../access-control/rbac-policy.js';
import { authorizeInTransaction, type AccessActor } from '../access-control/transactional-authz.js';
import type { ReferralWorkPermission } from './referral-permissions.js';

export async function enforceReferralBudget(
  store: AbuseProtectionStore,
  actor: AccessActor,
  operation: string,
  correlationId: string,
) {
  const { accountId } = actor.session;
  const result = await store.consumeAttempt({
    policy: 'referral',
    subjectKey: operation + ':' + accountId,
    actorAccountId: accountId,
    ipAddress: actor.ipAddress,
    correlationId,
  });
  if (!result.allowed) {
    throw new HttpError(
      429,
      'ABUSE_LIMIT_TRIGGERED',
      'Intente nuevamente más tarde.',
      result.retryAfterSeconds,
    );
  }
}

export async function authorizeReferralWork(
  tx: Prisma.TransactionClient,
  actor: AccessActor,
  permission: ReferralWorkPermission,
  clock: () => Date,
  establishmentId: string,
) {
  await authorizeInTransaction(tx, actor, permission, clock, { requireMfa: true });
  const [scope] = await tx.$queryRaw<{ account_id: string }[]>`
    SELECT scope.account_id FROM referral_scopes scope
    WHERE scope.account_id = ${actor.session.accountId}::uuid
      AND scope.establishment_id = ${establishmentId}::uuid
      AND scope.action = ${permission.action} AND scope.revoked_at IS NULL
      AND EXISTS (
        SELECT 1 FROM account_roles ar JOIN roles role ON role.id = ar.role_id
        WHERE ar.account_id = scope.account_id AND role.code = 'ADMISION_HRA'
      )
    FOR SHARE OF scope
  `;
  if (!scope) throw forbiddenAccess();
}

export async function lockReferral(
  tx: Prisma.TransactionClient,
  referralId: string,
  establishmentId: string,
) {
  const [record] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM referrals WHERE id = ${referralId}::uuid
      AND establishment_id = ${establishmentId}::uuid FOR UPDATE
  `;
  if (!record) throw new HttpError(404, 'NOT_FOUND', 'Referencia no encontrada.');
  return tx.referral.findUniqueOrThrow({ where: { id: record.id } });
}
