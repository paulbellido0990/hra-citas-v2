import { acquireEligibilityBarrier } from '../../shared/notifications/eligibility-barrier.js';
import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import {
  ReportScopeAction,
  RoleCode,
  type AuditAction,
  type Prisma,
} from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import {
  idempotencyMiddleware,
  computeIdempotencyRequestHash,
  runIdempotentTransaction,
  type IdempotentRequest,
} from '../../shared/http/idempotency.middleware.js';
import type { HospitalRecordsService } from '../hospital-records/hospital-records.service.js';
import type { AccountAdminService } from './account-admin.service.js';
import {
  requireMfa,
  minimizeAuthorizationAudit,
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
import { listReportScopes, reportScopeTarget, setReportScope } from './report-scopes.service.js';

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
  const reportScopePath = '/admin/accounts/:accountId/report-scopes';
  const reportScopeProtection = [
    (_req: Request, res: import('express').Response, next: import('express').NextFunction) => {
      res.set('Cache-Control', 'no-store');
      next();
    },
    minimizeAuthorizationAudit,
    requireSession(deps, { touchActivity: false }),
    requirePermission(deps, ROLE_MANAGE.resource, ROLE_MANAGE.action),
    requireMfa(deps),
  ];
  const reportScopeActor = (req: Request): AccessActor => ({
    session: (req as IdempotentRequest).authSession!,
  });

  async function authorizeScopeAdmin(
    tx: Prisma.TransactionClient,
    actor: AccessActor,
    targetId: string,
  ) {
    await authorizeInTransaction(tx, actor, ROLE_MANAGE, clock, { targetId, requireMfa: true });
    assertOtherAccount(actor.session.accountId, targetId);
    return reportScopeTarget(tx, targetId);
  }

  async function recordScopeView(
    tx: Prisma.TransactionClient,
    actor: AccessActor,
    targetId: string,
    reportVariant: 'SCOPE_VIEW' | 'SCOPE_REPLAY',
  ) {
    await deps.auditRepository.recordSuccessInTransaction(tx, {
      action: 'REPORT_QUERIED',
      targetResource: 'report_scope',
      actorAccountId: actor.session.accountId,
      targetId,
      metadata: { scope: 'reports', reportVariant },
    });
  }

  router.get(reportScopePath, ...reportScopeProtection, async (req, res) => {
    const actor = reportScopeActor(req);
    let targetId: string | undefined;
    try {
      if (Object.keys(req.query).length !== 0)
        throw new HttpError(400, 'VALIDATION_ERROR', 'Consulta no válida.');
      const id = parse(uuid, req.params.accountId);
      targetId = id;
      const actions = await deps.prisma.$transaction(async (tx) => {
        const target = await authorizeScopeAdmin(tx, actor, id);
        const views = await listReportScopes(tx, id, target.establishmentId);
        await recordScopeView(tx, actor, id, 'SCOPE_VIEW');
        return views;
      });
      res.json({ actions });
    } catch (error) {
      await rethrowWithAccessAudit(
        deps.auditRepository,
        actor,
        'report_scope',
        error,
        'REPORT_QUERIED',
        targetId,
      );
    }
  });

  router.put(reportScopePath + '/:action', ...reportScopeProtection, async (req, res) => {
    const actor = reportScopeActor(req);
    let targetId: string | undefined;
    try {
      if (Object.keys(req.query).length !== 0)
        throw new HttpError(400, 'VALIDATION_ERROR', 'Consulta no válida.');
      const id = parse(uuid, req.params.accountId);
      targetId = id;
      const action = parse(z.enum(ReportScopeAction), req.params.action);
      const input = parse(
        z.strictObject({ enabled: z.boolean(), revision: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }),
        req.body,
      );
      const key = req.get('Idempotency-Key')?.trim();
      if (!key)
        throw new HttpError(
          400,
          'MISSING_IDEMPOTENCY_KEY',
          'Se requiere una clave de idempotencia.',
        );
      if (!/^[\x21-\x7e]{16,128}$/.test(key))
        throw new HttpError(400, 'INVALID_IDEMPOTENCY_KEY', 'Clave de idempotencia no válida.');
      const operation = 'setReportScope';
      const receipt = await runIdempotentTransaction({
        prisma: deps.prisma,
        actorAccountId: actor.session.accountId,
        operation,
        idempotencyKey: key,
        requestHash: computeIdempotencyRequestHash({
          operation,
          params: { id, action, scope: 'HRA' },
          body: input,
        }),
        authorize: async (tx) => {
          await authorizeScopeAdmin(tx, actor, id);
        },
        handler: async (tx) => ({
          status: 200,
          body: await setReportScope(tx, deps.auditRepository, actor, id, action, input, clock),
        }),
        onReplay: (tx) => recordScopeView(tx, actor, id, 'SCOPE_REPLAY'),
      });
      if (receipt.replayed) res.set('Idempotency-Replayed', 'true');
      res.status(receipt.status).json(receipt.body);
    } catch (error) {
      await rethrowWithAccessAudit(
        deps.auditRepository,
        actor,
        'report_scope',
        error,
        'REPORT_SCOPE_CHANGED',
        targetId,
      );
    }
  });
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
