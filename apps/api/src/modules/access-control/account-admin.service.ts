import type { Prisma, RoleCode, MfaStatus } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import type { SessionService } from '../auth/session.service.js';
import { permitsStatusChange, type AdminStatus } from './rbac-policy.js';
import type { AccessActor } from './transactional-authz.js';
import { revokeIneligibleReportScopes } from './report-scopes.service.js';

async function targetAccount(tx: Prisma.TransactionClient, id: string) {
  // data-model.md §2.1 and §2.4: the caller already holds both account rows.
  const account = await tx.digitalAccount.findUnique({
    where: { id },
    select: {
      status: true,
      mfaStatus: true,
      contactVerifiedAt: true,
      accountRoles: { select: { roleId: true } },
    },
  });
  if (!account) throw new HttpError(404, 'NOT_FOUND', 'Cuenta no encontrada.');
  return account;
}

export class AccountAdminService {
  constructor(
    private readonly audit: AuditRepository,
    private readonly sessions: SessionService,
  ) {}

  async setRoles(
    tx: Prisma.TransactionClient,
    actor: AccessActor,
    targetId: string,
    codes: RoleCode[],
  ) {
    const account = await targetAccount(tx, targetId);
    if (
      !account.contactVerifiedAt ||
      account.status === 'PENDING_VERIFICATION' ||
      account.status === 'DEACTIVATED'
    ) {
      throw new HttpError(
        409,
        'ACCOUNT_STATE_CONFLICT',
        'El estado de la cuenta no permite cambiar sus roles.',
      );
    }
    const catalog = await tx.$queryRaw<{ id: string; code: RoleCode; is_privileged: boolean }[]>`
      SELECT id, code, is_privileged FROM roles ORDER BY id FOR SHARE
    `;
    const after = catalog.filter((role) => codes.includes(role.code));
    if (after.length !== codes.length)
      throw new HttpError(409, 'ROLE_CATALOG_CONFLICT', 'Un rol solicitado no está disponible.');
    const before = new Set(account.accountRoles.map(({ roleId }) => roleId));
    const next = new Set(after.map(({ id }) => id));
    const removed = [...before].filter((id) => !next.has(id));
    const added = after.filter(({ id }) => !before.has(id));
    const wasPrivileged = catalog.some((role) => before.has(role.id) && role.is_privileged);
    const remainsPrivileged = after.some((role) => role.is_privileged);
    const mfaStatus: MfaStatus = !remainsPrivileged
      ? 'NOT_REQUIRED'
      : wasPrivileged && account.mfaStatus !== 'NOT_REQUIRED'
        ? account.mfaStatus
        : 'REQUIRED_UNCONFIGURED';
    const { accountId: actorAccountId } = actor.session;
    if (removed.length > 0) {
      await tx.accountRole.deleteMany({ where: { accountId: targetId, roleId: { in: removed } } });
    }
    if (added.length > 0) {
      await tx.accountRole.createMany({
        data: added.map(({ id }) => ({
          accountId: targetId,
          roleId: id,
          assignedByAccountId: actorAccountId,
        })),
      });
    }
    if (mfaStatus !== account.mfaStatus) {
      await tx.mfaFactor.deleteMany({ where: { accountId: targetId } });
      await tx.digitalAccount.update({ where: { id: targetId }, data: { mfaStatus } });
    }
    const changed = removed.length > 0 || added.length > 0 || mfaStatus !== account.mfaStatus;
    const revoked = changed
      ? await this.sessions.revokeAllAccountSessions(
          {
            accountId: targetId,
            actorAccountId,
            ipAddress: actor.ipAddress,
            reason: 'ROLE_CHANGED',
            auditWhenZero: false,
          },
          tx,
        )
      : { revokedCount: 0 };
    if (removed.length > 0)
      await revokeIneligibleReportScopes(tx, this.audit, actor, targetId, codes);
    await this.audit.recordSuccessInTransaction(tx, {
      action: 'ROLE_ASSIGNMENT_UPDATED',
      targetResource: 'role_assignment',
      targetId,
      actorAccountId,
      ipAddress: actor.ipAddress,
      reasonCode: 'ADMIN_ROLE_UPDATE',
      metadata: {
        scope: 'rbac',
        roleCodes: codes,
        mfaStatusFrom: account.mfaStatus,
        mfaStatusTo: mfaStatus,
        revokedCount: revoked.revokedCount,
      },
    });
  }

  async setStatus(
    tx: Prisma.TransactionClient,
    actor: AccessActor,
    targetId: string,
    status: AdminStatus,
  ) {
    const account = await targetAccount(tx, targetId);
    // data-model.md §3: contact verification and a deactivated account cannot be bypassed.
    if (!account.contactVerifiedAt || !permitsStatusChange(account.status, status)) {
      throw new HttpError(
        409,
        'ACCOUNT_STATE_CONFLICT',
        'La transición de estado solicitada no está permitida.',
      );
    }
    const { accountId: actorAccountId } = actor.session;
    const changed = status !== account.status;
    if (changed) await tx.digitalAccount.update({ where: { id: targetId }, data: { status } });
    const revoked =
      changed && status !== 'ACTIVE'
        ? await this.sessions.revokeAllAccountSessions(
            {
              accountId: targetId,
              actorAccountId,
              ipAddress: actor.ipAddress,
              auditWhenZero: false,
              reason: status === 'SUSPENDED' ? 'ACCOUNT_SUSPENDED' : 'ACCOUNT_DEACTIVATED',
            },
            tx,
          )
        : { revokedCount: 0 };
    if (changed && status === 'DEACTIVATED')
      await revokeIneligibleReportScopes(tx, this.audit, actor, targetId, []);
    await this.audit.recordSuccessInTransaction(tx, {
      action: 'ACCOUNT_STATUS_UPDATED',
      targetResource: 'digital_account',
      targetId,
      actorAccountId,
      ipAddress: actor.ipAddress,
      reasonCode: 'ADMIN_ACCOUNT_STATUS_UPDATE',
      metadata: {
        scope: 'rbac',
        statusFrom: account.status,
        statusTo: status,
        revokedCount: revoked.revokedCount,
      },
    });
  }
}
