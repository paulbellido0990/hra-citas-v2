import { Prisma, type AuditAction, type RoleCode } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import { ResourceBusy } from '../../shared/db/resource-admission.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import type { ReportSql } from '../reports/report-transaction.js';
import type { ValidatedSessionContext } from '../auth/session.service.js';
import { forbiddenAccess, hasHraPermission, type PermissionPair } from './rbac-policy.js';

export interface AccessActor {
  session: ValidatedSessionContext;
  ipAddress?: string;
}

export type ReportActor = { session: Pick<ValidatedSessionContext, 'accountId' | 'sessionId'> };

/** Opaque, opt-in evidence; the transaction object owns all four row locks
 * until its real COMMIT/ROLLBACK. No cross-transaction authorization cache. */
export type AuthorizationLockEvidence = Readonly<{ locked: true }>;
type AuthorizationOptions = {
  targetId?: string;
  requireMfa?: boolean;
  locks?: AuthorizationLockEvidence;
};
const authorizationLocks = new WeakMap<
  AuthorizationLockEvidence,
  {
    tx: Prisma.TransactionClient;
    accountId: string;
    sessionId: string;
    targetId: string;
    permission: string;
    requireMfa: boolean;
    rows: Awaited<ReturnType<typeof lockActor>>;
  }
>();

export async function authorizeInTransaction(
  tx: Prisma.TransactionClient,
  actor: AccessActor,
  permission: PermissionPair,
  clock: () => Date,
  options: AuthorizationOptions = {},
): Promise<void> {
  await lockAndCheckActor(tx, actor, permission, clock, options);
}

export async function authorizeAndLockInTransaction(
  tx: Prisma.TransactionClient,
  actor: AccessActor,
  permission: PermissionPair,
  clock: () => Date,
  options: AuthorizationOptions = {},
): Promise<AuthorizationLockEvidence> {
  return (await lockAndCheckActor(tx, actor, permission, clock, options)).locks;
}

export async function authorizeReportSessionInTransaction(
  tx: Prisma.TransactionClient,
  actor: AccessActor,
  clock: () => Date,
) {
  return (await lockAndCheckActor(tx, actor, null, clock, { requireMfa: true })).roles;
}

export async function authorizeSessionInTransaction(
  tx: Prisma.TransactionClient,
  actor: AccessActor,
  clock: () => Date,
) {
  return (await lockAndCheckActor(tx, actor, null, clock, { requireMfa: false })).roles;
}

type ReadRows = <T extends object>(statement: Prisma.Sql) => Promise<T[]>;

async function lockActor(
  read: ReadRows,
  actor: ReportActor,
  targetId: string,
  permission: PermissionPair | null,
) {
  const { accountId, sessionId } = actor.session;
  // Match COM-014: account parents in UUID order, then sessions and RBAC rows.
  await read(Prisma.sql`SELECT id FROM digital_accounts
    WHERE id IN (${accountId}::uuid, ${targetId}::uuid) ORDER BY id FOR UPDATE`);
  await read(Prisma.sql`SELECT id FROM sessions
    WHERE id = ${sessionId}::uuid AND account_id = ${accountId}::uuid FOR SHARE`);
  const roles = await read<{ is_privileged: boolean; code: RoleCode }>(Prisma.sql`
    SELECT r.is_privileged, r.code FROM account_roles ar JOIN roles r ON r.id = ar.role_id
    WHERE ar.account_id = ${accountId}::uuid ORDER BY r.id FOR SHARE OF ar, r
  `);
  const grants = permission
    ? await read<PermissionPair>(Prisma.sql`
    SELECT p.resource, p.action FROM account_roles ar JOIN role_permissions rp ON rp.role_id = ar.role_id
    JOIN permissions p ON p.id = rp.permission_id
    WHERE ar.account_id = ${accountId}::uuid AND p.resource = ${permission.resource} AND p.action = ${permission.action}
    ORDER BY rp.role_id, p.id FOR SHARE OF rp, p
  `)
    : [];
  return { roles, grants };
}

export function reportSqlReader(sql: ReportSql): ReadRows {
  return async <T extends object>(statement: Prisma.Sql) =>
    (await sql.query<T>(statement.text, statement.values)).rows;
}

async function readReportSession(read: ReadRows, where: Prisma.Sql) {
  const [session] = await read<{
    sessionId: string;
    accountId: string;
    live: boolean;
    mfa: boolean;
  }>(Prisma.sql`
    SELECT s.id AS "sessionId", a.id AS "accountId",
       s.status='ACTIVE' AND a.status='ACTIVE' AND a.contact_verified_at IS NOT NULL
       AND s.idle_expires_at>clock_timestamp() AND s.absolute_expires_at>clock_timestamp() AS live,
       s.auth_level='MFA_VERIFIED' AND a.mfa_status='ENABLED' AS mfa
    FROM sessions s JOIN digital_accounts a ON a.id=s.account_id
    WHERE ${where}`);
  return session;
}

export function prefilterReportSession(sql: ReportSql, tokenHash: string) {
  return readReportSession(reportSqlReader(sql), Prisma.sql`s.token_hash=${tokenHash}`);
}

async function requireLiveReportSession(read: ReadRows, actor: ReportActor) {
  const { sessionId, accountId } = actor.session;
  const session = await readReportSession(
    read,
    Prisma.sql`s.id=${sessionId}::uuid AND a.id=${accountId}::uuid`,
  );
  if (!session?.live) throw new HttpError(401, 'UNAUTHENTICATED', 'La sesión ya no está vigente.');
  if (!session.mfa)
    throw new HttpError(401, 'MFA_REQUIRED', 'Se requiere una sesión con MFA vigente.');
}

export function revalidateReportSession(sql: ReportSql, actor: ReportActor) {
  return requireLiveReportSession(reportSqlReader(sql), actor);
}

export async function authorizePgReportSession(sql: ReportSql, actor: ReportActor) {
  const read = reportSqlReader(sql);
  const { roles } = await lockActor(read, actor, actor.session.accountId, null);
  await requireLiveReportSession(read, actor);
  return roles.map(({ code }) => code);
}

async function lockAndCheckActor(
  tx: Prisma.TransactionClient,
  actor: AccessActor,
  permission: PermissionPair | null,
  clock: () => Date,
  options: AuthorizationOptions,
) {
  const { accountId, sessionId } = actor.session;
  const targetId = options.targetId ?? accountId;
  const permissionKey = JSON.stringify(
    permission ? [permission.resource, permission.action] : null,
  );
  const existing = options.locks ? authorizationLocks.get(options.locks) : undefined;
  if (
    options.locks &&
    (!existing ||
      existing.tx !== tx ||
      existing.accountId !== accountId ||
      existing.sessionId !== sessionId ||
      existing.targetId !== targetId ||
      existing.permission !== permissionKey ||
      existing.requireMfa !== !!options.requireMfa)
  )
    throw new Error('AUTHORIZATION_LOCK_EVIDENCE_MISMATCH');
  const rows =
    existing?.rows ??
    (await lockActor((statement) => tx.$queryRaw(statement), actor, targetId, permission));
  const { roles, grants } = rows;
  // Account/session/RBAC rows remain locked above in COM-014 order. Read
  // session and account together at the same final decision point; Prisma's
  // relation lookup required two SQL round trips while holding HRA (T049).
  const [session] = await tx.$queryRaw<
    {
      accountId: string;
      status: string;
      authLevel: string;
      idleExpiresAt: Date;
      absoluteExpiresAt: Date;
      accountStatus: string;
      mfaStatus: string;
      contactVerifiedAt: Date | null;
    }[]
  >`
    SELECT s.account_id AS "accountId",s.status,s.auth_level AS "authLevel",
      s.idle_expires_at AS "idleExpiresAt",s.absolute_expires_at AS "absoluteExpiresAt",
      a.status AS "accountStatus",a.mfa_status AS "mfaStatus",a.contact_verified_at AS "contactVerifiedAt"
    FROM sessions s JOIN digital_accounts a ON a.id=s.account_id WHERE s.id=${sessionId}::uuid
  `;
  const now = clock();
  if (
    !session ||
    session.accountId !== accountId ||
    session.status !== 'ACTIVE' ||
    session.accountStatus !== 'ACTIVE' ||
    !session.contactVerifiedAt ||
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
      (session.authLevel !== 'MFA_VERIFIED' || session.mfaStatus !== 'ENABLED'))
  ) {
    throw new HttpError(401, 'MFA_REQUIRED', 'Se requiere una sesión con MFA vigente.');
  }
  const locks = options.locks ?? Object.freeze({ locked: true as const });
  if (!existing)
    authorizationLocks.set(locks, {
      tx,
      accountId,
      sessionId,
      targetId,
      permission: permissionKey,
      requireMfa: !!options.requireMfa,
      rows,
    });
  return { roles: roles.map(({ code }) => code), locks };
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
  await audit.recordNonSuccessForDecision({
    action: known && [401, 403].includes(error.statusCode) ? 'AUTHORIZATION_DENIED' : action,
    actorAccountId: actor.session.accountId,
    targetResource: resource,
    targetId,
    ipAddress: actor.ipAddress,
    outcome: known ? 'DENIED' : 'FAILED',
    reasonCode: known
      ? error.code
      : error instanceof ResourceBusy
        ? 'RESOURCE_CAPACITY'
        : 'ACCESS_TRANSACTION_FAILED',
    metadata: { scope: 'rbac' },
  });
  throw known || error instanceof ResourceBusy
    ? error
    : new HttpError(500, 'INTERNAL_SERVER_ERROR', 'No fue posible completar la operación.');
}
