import { acquireEligibilityBarrier } from '../../shared/notifications/eligibility-barrier.js';
import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { RoleCode, type AuditAction, type Prisma } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import {
  idempotencyMiddleware,
  type IdempotentRequest,
} from '../../shared/http/idempotency.middleware.js';
import type { HospitalRecordsService } from '../hospital-records/hospital-records.service.js';
import type { AccountAdminService } from './account-admin.service.js';
import {
  requireMfa,
  requirePermission,
  requireSession,
  type AuthzMiddlewareDependencies,
} from './authz.middleware.js';
import {
  assertOtherAccount,
  HOSPITAL_LINK,
  ROLE_MANAGE,
  STATUS_MANAGE,
  type PermissionPair,
} from './rbac-policy.js';
import {
  authorizeInTransaction,
  rethrowWithAccessAudit,
  type AccessActor,
} from './transactional-authz.js';

const uuid = z.uuid().transform((value) => value.toLowerCase());
const reason = z
  .string()
  .min(10)
  .max(255)
  .refine((value) => value.trim().length >= 10);
const linkBody = z.strictObject({ accountId: uuid, hospitalRecordId: uuid, reason });
const rolesBody = z.strictObject({
  roles: z
    .array(z.enum(RoleCode))
    .min(1)
    .refine((values) => values.length === new Set(values).size),
  reason,
});
const statusBody = z.strictObject({
  status: z.enum(['ACTIVE', 'SUSPENDED', 'DEACTIVATED']),
  reason,
});

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      'Revisa los datos requeridos para esta operación.',
    );
  return result.data;
}

interface AdminCommand<T> {
  operation: string;
  permission: PermissionPair;
  auditAction: AuditAction;
  read: (req: Request) => { targetId: string; input: T };
  execute: (
    tx: Prisma.TransactionClient,
    actor: AccessActor,
    targetId: string,
    input: T,
  ) => Promise<void>;
  status: 200 | 201;
  message: string;
}

export function createAdminAccountsRouter(
  deps: AuthzMiddlewareDependencies,
  accounts: AccountAdminService,
  records: HospitalRecordsService,
  clock: () => Date,
) {
  const router = Router();
  function handlers<T>(command: AdminCommand<T>): RequestHandler[] {
    const { operation, permission } = command;
    return [
      requireSession(deps, { touchActivity: false }),
      requirePermission(deps, permission.resource, permission.action),
      requireMfa(deps),
      idempotencyMiddleware({ prisma: deps.prisma, operation }),
      async (req, res) => {
        const request = req as IdempotentRequest;
        const actor: AccessActor = { session: request.authSession!, ipAddress: req.ip };
        let targetId: string | undefined;
        try {
          const data = command.read(req);
          targetId = data.targetId;
          const result = await request.idempotency!.executeAtomic(
            async (tx) => {
              await command.execute(tx, actor, data.targetId, data.input);
              return { status: command.status, body: { message: command.message } };
            },
            async (tx) => {
              await authorizeInTransaction(tx, actor, permission, clock, {
                targetId: data.targetId,
                requireMfa: true,
              });
              assertOtherAccount(actor.session.accountId, data.targetId);
            },
            async (tx) => {
              await acquireEligibilityBarrier(tx, 'EXCLUSIVE');
            },
          );
          res.set('Cache-Control', 'no-store').status(result.status).json(result.body);
        } catch (error) {
          await rethrowWithAccessAudit(
            deps.auditRepository,
            actor,
            permission.resource,
            error,
            command.auditAction,
            targetId,
          );
        }
      },
    ];
  }

  router.post(
    '/admin/hospital-record-links',
    ...handlers({
      operation: 'linkAccountToHospitalRecord',
      permission: HOSPITAL_LINK,
      auditAction: 'HOSPITAL_RECORD_LINKED',
      read: (req) => {
        const input = parse(linkBody, req.body);
        return { targetId: input.accountId, input };
      },
      execute: (tx, actor, _targetId, input) => records.link(tx, actor, input),
      status: 201,
      message: 'Registro hospitalario vinculado a la cuenta.',
    }),
  );
  router.put(
    '/admin/accounts/:accountId/roles',
    ...handlers({
      operation: 'updateAccountRoles',
      permission: ROLE_MANAGE,
      auditAction: 'ROLE_ASSIGNMENT_UPDATED',
      read: (req) => ({
        targetId: parse(uuid, req.params.accountId),
        input: parse(rolesBody, req.body),
      }),
      execute: (tx, actor, targetId, input) => accounts.setRoles(tx, actor, targetId, input.roles),
      status: 200,
      message: 'Roles de la cuenta actualizados.',
    }),
  );
  router.patch(
    '/admin/accounts/:accountId/status',
    ...handlers({
      operation: 'updateAccountStatus',
      permission: STATUS_MANAGE,
      auditAction: 'ACCOUNT_STATUS_UPDATED',
      read: (req) => ({
        targetId: parse(uuid, req.params.accountId),
        input: parse(statusBody, req.body),
      }),
      execute: (tx, actor, targetId, input) =>
        accounts.setStatus(tx, actor, targetId, input.status),
      status: 200,
      message: 'Estado de la cuenta actualizado.',
    }),
  );
  return router;
}
