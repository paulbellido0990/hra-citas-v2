import { Router } from 'express';
import { z } from 'zod';
import { HttpError } from '../../shared/http/errors.js';
import {
  requireMfa,
  requirePermission,
  requireSession,
  type AuthenticatedRequest,
  type AuthzMiddlewareDependencies,
} from '../access-control/authz.middleware.js';
import {
  HOSPITAL_CORRECT,
  HOSPITAL_CREATE_MANUAL,
  HOSPITAL_LOOKUP,
} from '../access-control/rbac-policy.js';
import type { HospitalRecordAdminService } from './hospital-record-admin.service.js';

const uuidSchema = z.uuid();
const limitSchema = z.coerce.number().int().min(1).max(50).default(20);

function parseRecordIdParam(raw: unknown): string {
  const parsed = uuidSchema.safeParse(raw);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'El identificador de registro no es válido.');
  }
  return parsed.data;
}

export function createHospitalRecordAdminRouter(
  service: HospitalRecordAdminService,
  deps: AuthzMiddlewareDependencies,
) {
  const router = Router();

  router.post(
    '/admin/hospital-records',
    requireSession(deps),
    requirePermission(deps, HOSPITAL_CREATE_MANUAL.resource, HOSPITAL_CREATE_MANUAL.action),
    requireMfa(deps),
    async (req, res) => {
      const actor = { session: (req as AuthenticatedRequest).authSession!, ipAddress: req.ip };
      const result = await service.createManual(
        actor,
        req.body,
        req.header('idempotency-key') ?? undefined,
      );
      res.set('Cache-Control', 'no-store');
      if (result.replayed) res.set('Idempotency-Replayed', 'true');
      res.status(result.status).json(result.body);
    },
  );

  router.post(
    '/admin/hospital-records/lookup',
    requireSession(deps),
    requirePermission(deps, HOSPITAL_LOOKUP.resource, HOSPITAL_LOOKUP.action),
    requireMfa(deps),
    async (req, res) => {
      const actor = { session: (req as AuthenticatedRequest).authSession!, ipAddress: req.ip };
      const view = await service.lookup(actor, req.body);
      res.set('Cache-Control', 'no-store').status(200).json(view);
    },
  );

  router.get(
    '/admin/hospital-records/:recordId',
    requireSession(deps),
    requirePermission(deps, HOSPITAL_LOOKUP.resource, HOSPITAL_LOOKUP.action),
    requireMfa(deps),
    async (req, res) => {
      const actor = { session: (req as AuthenticatedRequest).authSession!, ipAddress: req.ip };
      const recordId = parseRecordIdParam(req.params.recordId);
      const view = await service.getDetail(actor, recordId);
      res.set('Cache-Control', 'no-store').status(200).json(view);
    },
  );

  router.patch(
    '/admin/hospital-records/:recordId',
    requireSession(deps),
    requirePermission(deps, HOSPITAL_CORRECT.resource, HOSPITAL_CORRECT.action),
    requireMfa(deps),
    async (req, res) => {
      const actor = { session: (req as AuthenticatedRequest).authSession!, ipAddress: req.ip };
      const recordId = parseRecordIdParam(req.params.recordId);
      const result = await service.correct(
        actor,
        recordId,
        req.body,
        req.header('idempotency-key') ?? undefined,
      );
      res.set('Cache-Control', 'no-store');
      if (result.replayed) res.set('Idempotency-Replayed', 'true');
      res.status(result.status).json(result.body);
    },
  );

  router.get(
    '/admin/hospital-records/:recordId/corrections',
    requireSession(deps),
    requirePermission(deps, HOSPITAL_LOOKUP.resource, HOSPITAL_LOOKUP.action),
    requireMfa(deps),
    async (req, res) => {
      const actor = { session: (req as AuthenticatedRequest).authSession!, ipAddress: req.ip };
      const recordId = parseRecordIdParam(req.params.recordId);
      const limitParsed = limitSchema.safeParse(req.query.limit);
      if (!limitParsed.success) {
        throw new HttpError(
          400,
          'VALIDATION_ERROR',
          'El límite de paginación debe estar entre 1 y 50.',
        );
      }
      const cursor =
        typeof req.query.cursor === 'string' && req.query.cursor.length > 0
          ? req.query.cursor
          : undefined;
      const page = await service.listCorrections(actor, recordId, {
        cursor,
        limit: limitParsed.data,
      });
      res.set('Cache-Control', 'no-store').status(200).json(page);
    },
  );

  return router;
}
