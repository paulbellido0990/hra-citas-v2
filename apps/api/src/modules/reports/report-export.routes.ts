import express, {
  Router,
  type ErrorRequestHandler,
  type RequestHandler,
  type Response,
} from 'express';
import { z } from 'zod';
import { HttpError, isMalformedJsonError } from '../../shared/http/errors.js';
import type { AuthzMiddlewareDependencies } from '../access-control/authz.middleware.js';
import { forbiddenAccess } from '../access-control/rbac-policy.js';
import { revalidateReportSession } from '../access-control/transactional-authz.js';
import { authorizeReportAction } from './reports.routes.js';
import { buildReportCsv } from './report-csv.js';
import { createReportSeal } from './report-seal.js';
import { withReportRequest } from './report-request.js';
import type { createReportTransaction } from './report-transaction.js';

const payload = z.strictObject({
  seal: z
    .string()
    .min(1)
    .max(32768)
    .regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),
});
const familyCode = z.enum(['appointments', 'referrals']);
const invalidSeal = () =>
  new HttpError(409, 'REPORT_REVIEW_REQUIRED', 'Actualiza el reporte antes de descargar.');
export function installReportExportBodyParser(
  app: express.Express,
  auditRejection: (res: Response, error: HttpError) => Promise<void>,
) {
  const rejectedBody: ErrorRequestHandler = async (error: unknown, _req, res, next) => {
    let rejection: HttpError | undefined;
    if (
      error &&
      typeof error === 'object' &&
      'type' in error &&
      error.type === 'entity.too.large'
    ) {
      rejection = new HttpError(
        413,
        'PAYLOAD_TOO_LARGE',
        'La solicitud de descarga excede el limite.',
      );
    } else if (isMalformedJsonError(error)) {
      rejection = new HttpError(400, 'INVALID_JSON', 'El cuerpo JSON de la solicitud es inválido.');
    }
    if (rejection) await auditRejection(res, rejection);
    next(rejection ?? error);
  };
  const noStore: RequestHandler = (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  };
  app.use(
    '/api/v1/admin/reports/:family/export',
    noStore,
    express.json({ limit: '40kb' }),
    rejectedBody,
  );
}

export function createReportExportRouter(
  deps: AuthzMiddlewareDependencies,
  transactions: ReturnType<typeof createReportTransaction>,
  key?: string,
) {
  const router = Router();
  const seal = key ? createReportSeal(key) : undefined;
  router.post(
    '/admin/reports/:family/export',
    withReportRequest(deps, transactions, async (req, res, actor, context) => {
      const family = familyCode.safeParse(req.params.family);
      const request = payload.safeParse(req.body);
      if (!family.success || !request.success || Object.keys(req.query).length)
        throw new HttpError(400, 'VALIDATION_ERROR', 'Revisa la solicitud de descarga.');
      if (!seal) throw forbiddenAccess();
      const csv = await transactions.run(
        actor.session.sessionId,
        context.signal,
        async (sql) => {
          const read = await authorizeReportAction(
            sql,
            actor,
            family.data === 'appointments' ? 'appointments_read' : 'referrals_read',
          );
          const write = await authorizeReportAction(
            sql,
            actor,
            family.data === 'appointments' ? 'appointments_export' : 'referrals_export',
          );
          const verified = seal.verify(
            request.data.seal,
            family.data,
            {
              accountId: actor.session.accountId,
              sessionId: actor.session.sessionId,
              establishmentId: read.establishmentId,
              readGeneration: read.generation,
              exportGeneration: write.generation,
            },
            Date.now(),
          );
          if (!verified) throw invalidSeal();
          const file = buildReportCsv(verified.projection);
          await revalidateReportSession(sql, actor);
          if (verified.expiresAt <= Date.now()) throw invalidSeal();
          await deps.auditRepository.recordPgSuccessInTransaction(sql, {
            action: 'REPORT_EXPORTED',
            targetResource: 'reports',
            actorAccountId: actor.session.accountId,
            metadata: { scope: 'reports', reportFamily: family.data, reportCount: file.count },
          });
          return file;
        },
        context.deadline,
      );
      if (!context.signal.aborted) {
        res.set({
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Length': String(csv.body.length),
          'Content-Digest': csv.digest,
          'Content-Disposition': csv.disposition,
          'Cache-Control': 'no-store, no-transform',
        });
        res.end(csv.body);
      }
    }),
  );
  return router;
}
