import type { NextFunction, Request, RequestHandler, Response } from 'express';
import {
  AuditAction,
  AuditOutcome,
  AuthLevel,
  MfaStatus,
  type PrismaClient,
} from '../../generated/prisma/client.js';
import { sendApiError } from '../../shared/http/errors.js';
import { resolveCorrelationId } from '../../shared/observability/correlation.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import type { SessionService, ValidatedSessionContext } from '../auth/session.service.js';
import { admissionForPrisma } from '../../shared/db/prisma.js';

export interface AuthzMiddlewareDependencies {
  prisma: PrismaClient;
  sessionService: SessionService;
  auditRepository: AuditRepository;
  sessionCookieName: string;
}

export interface RequireSessionOptions {
  /**
   * Solo las rutas explícitas de enrolamiento/verificación MFA y logout deben permitir MFA_PENDING.
   * Por defecto es false (denegación por defecto de pre-sesiones MFA en rutas protegidas).
   */
  allowMfaPending?: boolean;
  touchActivity?: boolean;
}

export type AuthenticatedRequest = Request & {
  authSession?: ValidatedSessionContext;
  activeCsrfSessionId?: string;
};

export function readCookieValue(req: Request, cookieName: string): string | undefined {
  const cookies = req.cookies as Record<string, unknown> | undefined;
  const value = cookies?.[cookieName];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

const minimizedAuthorizationAudits = new WeakSet<Request>();

export const minimizeAuthorizationAudit: RequestHandler = (req, _res, next) => {
  minimizedAuthorizationAudits.add(req);
  next();
};

async function auditAuthzDenial(
  auditRepository: AuditRepository,
  req: Request,
  input: {
    actorAccountId?: string | null;
    targetResource: string;
    reasonCode: string;
    authLevel?: AuthLevel;
    roleCodes?: ValidatedSessionContext['roles'];
  },
): Promise<void> {
  await auditRepository.recordNonSuccessForDecision({
    action: AuditAction.AUTHORIZATION_DENIED,
    targetResource: input.targetResource,
    outcome: AuditOutcome.DENIED,
    actorAccountId: input.actorAccountId ?? null,
    reasonCode: input.reasonCode,
    ipAddress: minimizedAuthorizationAudits.has(req) ? null : (req.ip ?? null),
    correlationId: resolveCorrelationId(),
    metadata: {
      scope: 'rbac',
      ...(input.authLevel ? { authLevel: input.authLevel } : {}),
      ...(input.roleCodes && input.roleCodes.length > 0 ? { roleCodes: input.roleCodes } : {}),
    },
  });
}

function foreground(deps: { prisma?: PrismaClient }, handler: RequestHandler): RequestHandler {
  const managed = deps.prisma ? admissionForPrisma(deps.prisma) : undefined;
  return managed
    ? (req, res, next) => managed.resources.scope('foreground', () => handler(req, res, next))
    : handler;
}

export function createActiveSessionContextMiddleware(
  deps: Pick<AuthzMiddlewareDependencies, 'sessionService' | 'sessionCookieName'> &
    Partial<Pick<AuthzMiddlewareDependencies, 'prisma'>>,
): RequestHandler {
  return foreground(
    deps,
    async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
      const authReq = req as AuthenticatedRequest;
      authReq.activeCsrfSessionId = undefined;

      const rawToken = readCookieValue(req, deps.sessionCookieName);
      if (!rawToken) {
        next();
        return;
      }

      // Validación contra PostgreSQL sin extender actividad (touchActivity: false)
      // para vincular el contexto CSRF únicamente a sesiones realmente vigentes.
      const validated = await deps.sessionService.validateSession({
        rawToken,
        touchActivity: false,
        ipAddress: req.ip ?? null,
        correlationId: resolveCorrelationId(),
      });

      if (validated.valid) {
        authReq.activeCsrfSessionId = validated.session.sessionId;
      }

      next();
    },
  );
}

export function requireSession(
  deps: AuthzMiddlewareDependencies,
  options: RequireSessionOptions = {},
): RequestHandler {
  const allowMfaPending = options.allowMfaPending === true;

  return foreground(
    deps,
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      const rawToken = readCookieValue(req, deps.sessionCookieName);
      if (!rawToken) {
        await auditAuthzDenial(deps.auditRepository, req, {
          targetResource: 'session',
          reasonCode: 'UNAUTHENTICATED',
        });
        sendApiError(res, 401, 'UNAUTHENTICATED', 'Autenticación requerida.');
        return;
      }

      const validated = await deps.sessionService.validateSession({
        rawToken,
        touchActivity: options.touchActivity ?? true,
        ipAddress: req.ip ?? null,
        correlationId: resolveCorrelationId(),
      });

      if (!validated.valid) {
        // SESSION_EXPIRED y ACCOUNT_INACTIVE ya registraron su evento específico en SessionService.
        if (
          validated.reason !== 'SESSION_IDLE_EXPIRED' &&
          validated.reason !== 'SESSION_ABSOLUTE_EXPIRED' &&
          validated.reason !== 'ACCOUNT_INACTIVE'
        ) {
          await auditAuthzDenial(deps.auditRepository, req, {
            targetResource: 'session',
            reasonCode: validated.reason,
          });
        }
        sendApiError(res, 401, 'UNAUTHENTICATED', 'Sesión ausente, expirada o revocada.');
        return;
      }

      if (validated.session.authLevel === AuthLevel.MFA_PENDING && !allowMfaPending) {
        await auditAuthzDenial(deps.auditRepository, req, {
          actorAccountId: validated.session.accountId,
          targetResource: 'mfa',
          reasonCode: 'MFA_REQUIRED',
          authLevel: validated.session.authLevel,
          roleCodes: validated.session.roles,
        });
        sendApiError(
          res,
          401,
          'MFA_REQUIRED',
          'Debe completar la verificación multifactor (MFA) antes de acceder a este recurso.',
        );
        return;
      }

      const authReq = req as AuthenticatedRequest;
      authReq.authSession = validated.session;
      authReq.activeCsrfSessionId = validated.session.sessionId;
      next();
    },
  );
}

export function requireMfa(deps: AuthzMiddlewareDependencies): RequestHandler {
  return foreground(
    deps,
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      const session = (req as AuthenticatedRequest).authSession;
      if (!session) {
        await auditAuthzDenial(deps.auditRepository, req, {
          targetResource: 'mfa',
          reasonCode: 'UNAUTHENTICATED',
        });
        sendApiError(res, 401, 'UNAUTHENTICATED', 'Autenticación requerida.');
        return;
      }

      if (session.authLevel !== AuthLevel.MFA_VERIFIED || session.mfaStatus !== MfaStatus.ENABLED) {
        await auditAuthzDenial(deps.auditRepository, req, {
          actorAccountId: session.accountId,
          targetResource: 'mfa',
          reasonCode: 'MFA_REQUIRED',
          authLevel: session.authLevel,
          roleCodes: session.roles,
        });
        sendApiError(
          res,
          401,
          'MFA_REQUIRED',
          'Se requiere una sesión con autenticación multifactor (MFA) verificada.',
        );
        return;
      }

      next();
    },
  );
}

export function requirePermission(
  deps: AuthzMiddlewareDependencies,
  resource: string,
  action: string,
): RequestHandler {
  return foreground(
    deps,
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      const session = (req as AuthenticatedRequest).authSession;
      if (!session) {
        await auditAuthzDenial(deps.auditRepository, req, {
          targetResource: resource,
          reasonCode: 'UNAUTHENTICATED',
        });
        sendApiError(res, 401, 'UNAUTHENTICATED', 'Autenticación requerida.');
        return;
      }

      if (session.authLevel === AuthLevel.MFA_PENDING) {
        await auditAuthzDenial(deps.auditRepository, req, {
          actorAccountId: session.accountId,
          targetResource: resource,
          reasonCode: 'MFA_REQUIRED',
          authLevel: session.authLevel,
          roleCodes: session.roles,
        });
        sendApiError(
          res,
          401,
          'MFA_REQUIRED',
          'Debe completar la verificación multifactor (MFA) antes de acceder a este recurso.',
        );
        return;
      }

      // Evaluación en vivo sobre PostgreSQL (denegación por defecto si el permiso no existe o fue revocado).
      const grantedRole = await deps.prisma.accountRole.findFirst({
        where: {
          accountId: session.accountId,
          role: {
            rolePermissions: {
              some: {
                permission: {
                  resource,
                  action,
                },
              },
            },
          },
        },
        include: {
          role: {
            select: {
              code: true,
              isPrivileged: true,
            },
          },
        },
      });

      if (!grantedRole) {
        await auditAuthzDenial(deps.auditRepository, req, {
          actorAccountId: session.accountId,
          targetResource: resource,
          reasonCode: 'PERMISSION_DENIED',
          authLevel: session.authLevel,
          roleCodes: session.roles,
        });
        sendApiError(
          res,
          403,
          'FORBIDDEN',
          'No cuenta con permisos suficientes para ejecutar esta acción en el HRA.',
        );
        return;
      }

      // Defensa en profundidad FR-009: todo rol privilegiado exige sesión MFA_VERIFIED y mfaStatus=ENABLED.
      if (
        (grantedRole.role.isPrivileged || session.isPrivileged) &&
        (session.authLevel !== AuthLevel.MFA_VERIFIED || session.mfaStatus !== MfaStatus.ENABLED)
      ) {
        await auditAuthzDenial(deps.auditRepository, req, {
          actorAccountId: session.accountId,
          targetResource: resource,
          reasonCode: 'MFA_REQUIRED',
          authLevel: session.authLevel,
          roleCodes: session.roles,
        });
        sendApiError(
          res,
          401,
          'MFA_REQUIRED',
          'Se requiere verificación multifactor (MFA) vigente para operaciones privilegiadas.',
        );
        return;
      }

      next();
    },
  );
}
