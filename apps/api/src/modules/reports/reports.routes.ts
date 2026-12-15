import { Router, type ErrorRequestHandler } from 'express';
import { z } from 'zod';
import type { ReportScopeAction } from '../../generated/prisma/client.js';
import { HttpError, sendApiError } from '../../shared/http/errors.js';
import type { AuthzMiddlewareDependencies } from '../access-control/authz.middleware.js';
import { forbiddenAccess } from '../access-control/rbac-policy.js';
import { eligibleReportScope } from '../access-control/report-scopes.service.js';
import {
  authorizePgReportSession,
  revalidateReportSession,
  type ReportActor,
} from '../access-control/transactional-authz.js';
import { appointmentReport } from './appointment-report.service.js';
import { analyticsReport } from './analytics-report.service.js';
import { referralReport } from './referral-report.service.js';
import { createReportSeal } from './report-seal.js';
import { withReportRequest } from './report-request.js';
import {
  reportUnavailable,
  type createReportTransaction,
  type ReportContext,
  type ReportSql,
} from './report-transaction.js';

const appointmentFilters = z
  .strictObject({
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    specialty: z.string().min(1).max(40).optional(),
    state: z.enum(['CONFIRMED', 'CANCELLED', 'ATTENDED', 'NO_SHOW']).optional(),
    modality: z.enum(['SIS', 'PARTICULAR', 'REFERRED']).optional(),
  })
  .refine(({ from, to }) => (from === undefined) === (to === undefined));

const referralFilters = z
  .strictObject({
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    specialty: z.string().min(1).max(40).optional(),
    origin: z.string().min(1).max(40).optional(),
    state: z
      .enum(['RECEIVED', 'IN_REVIEW', 'OBSERVED', 'ACCEPTED', 'REJECTED', 'CLOSED'])
      .optional(),
  })
  .refine(({ from, to }) => (from === undefined) === (to === undefined));

const analyticsFilters = z.strictObject({
  days: z.enum(['14', '30', '60']).transform(Number).optional(),
  specialty: z.string().min(1).max(40).optional(),
});

const maxCatalogOffset = 10_000;
const catalogPageSize = 50;
const catalogFilters = z.strictObject({
  offset: z
    .string()
    .regex(/^(0|[1-9]\d{0,4})$/)
    .transform(Number)
    .refine((offset) => offset <= maxCatalogOffset)
    .optional(),
});
const familySchema = z.enum(['appointments', 'referrals']);
const dimensionSchema = z.enum(['specialty', 'origin']);

const checkoutErrors = new Set([
  'timeout exceeded when trying to connect',
  'Connection terminated due to connection timeout',
  'Connection terminated unexpectedly',
]);
const unavailableCodes = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  '57P01',
  '57P03',
  'P1001',
  'P2024',
]);

export const reportPersistenceErrors: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  const unavailable =
    error instanceof Error &&
    (checkoutErrors.has(error.message) ||
      ('code' in error && typeof error.code === 'string' && unavailableCodes.has(error.code)));
  if (!res.headersSent && unavailable) {
    sendApiError(res, 503, 'REPORT_UNAVAILABLE', 'No fue posible consultar el reporte.');
    return;
  }
  next(error);
};

export async function authorizeReportAction(
  sql: ReportSql,
  actor: ReportActor,
  action: ReportScopeAction,
) {
  const roles = await authorizePgReportSession(sql, actor);
  const grant = await findReportGrant(sql, actor, action);
  if (!grant || !eligibleReportScope(action, roles)) throw forbiddenAccess();
  return grant;
}

async function findReportGrant(sql: ReportSql, actor: ReportActor, action: ReportScopeAction) {
  const grant = await sql.query<{ establishmentId: string; generation: string }>(
    `SELECT h.id AS "establishmentId", s.generation
     FROM report_scopes s JOIN hra_establishment h ON h.id=s.establishment_id
     WHERE h.singleton_key=1 AND h.is_synthetic AND s.account_id=$1::uuid
       AND s.action=$2::"ReportScopeAction" AND s.revoked_at IS NULL FOR SHARE OF s`,
    [actor.session.accountId, action],
  );
  return grant.rows[0];
}

const badQuery = () => new HttpError(400, 'VALIDATION_ERROR', 'Revisa los filtros del reporte.');
function parseFilters<T>(schema: z.ZodType<T>, input: unknown) {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw badQuery();
  return parsed.data;
}

type ReportEvidence = {
  reportVariant: 'REPORT' | 'FILTER_OPTIONS';
  reportFamily: 'appointments' | 'referrals';
  reportDimension?: 'specialty' | 'origin';
  reportCount: number;
  reportFilterFields?: string[];
};

export function createReportsRouter(
  deps: AuthzMiddlewareDependencies,
  transactions: ReturnType<typeof createReportTransaction>,
  key?: string,
) {
  const router = Router();
  const seal = key ? createReportSeal(key) : undefined;
  async function query<T>(
    actor: ReportActor,
    { signal, deadline }: { signal: AbortSignal; deadline: number },
    action: ReportScopeAction,
    load: (
      sql: ReportContext,
      grant: { establishmentId: string; generation: string },
    ) => Promise<{ data: T; evidence: ReportEvidence }>,
    admissionError?: () => HttpError,
  ) {
    return transactions.run(
      actor.session.sessionId,
      signal,
      async (sql) => {
        const grant = await authorizeReportAction(sql, actor, action);
        const { data, evidence } = await load(sql, grant);
        await revalidateReportSession(sql, actor);
        await deps.auditRepository.recordPgSuccessInTransaction(sql, {
          action: 'REPORT_QUERIED',
          targetResource: 'reports',
          actorAccountId: actor.session.accountId,
          metadata: { scope: 'reports', ...evidence },
        });
        return data;
      },
      deadline,
      admissionError,
    );
  }
  router.get(
    '/admin/reports/:family/filters/:dimension',
    withReportRequest(deps, transactions, async (req, res, actor, context) => {
      const family = familySchema.safeParse(req.params.family);
      const dimension = dimensionSchema.safeParse(req.params.dimension);
      if (
        !family.success ||
        !dimension.success ||
        (family.data === 'appointments' && dimension.data === 'origin')
      )
        throw badQuery();
      const data = await query(
        actor,
        context,
        (family.data + '_read') as ReportScopeAction,
        async (sql, { establishmentId }) => {
          const parsed = catalogFilters.safeParse(req.query);
          if (!parsed.success) throw badQuery();
          const offset = parsed.data.offset ?? 0;
          // Shorten the penultimate page when a 50-row step would skip the last valid offset.
          const pageSize =
            offset < maxCatalogOffset
              ? Math.min(catalogPageSize, maxCatalogOffset - offset)
              : catalogPageSize;
          const result =
            dimension.data === 'specialty'
              ? await sql.query<{ code: string; label: string }>(
                  'SELECT code, name AS label FROM specialties WHERE establishment_id=$1 AND is_synthetic ORDER BY code LIMIT $2 OFFSET $3',
                  [establishmentId, pageSize + 1, offset],
                )
              : await sql.query<{ code: string; label: string }>(
                  'SELECT code,label FROM referral_origins ORDER BY code LIMIT $1 OFFSET $2',
                  [pageSize + 1, offset],
                );
          const items = result.rows.slice(0, pageSize);
          return {
            data: {
              items,
              nextOffset:
                result.rows.length > pageSize && offset < maxCatalogOffset
                  ? offset + pageSize
                  : null,
            },
            evidence: {
              reportVariant: 'FILTER_OPTIONS',
              reportFamily: family.data,
              reportDimension: dimension.data,
              reportCount: items.length,
            },
          };
        },
        reportUnavailable,
      );
      if (!context.signal.aborted) res.json(data);
    }),
  );
  router.get(
    '/admin/reports/analytics',
    withReportRequest(deps, transactions, async (req, res, actor, context) => {
      const filters = parseFilters(analyticsFilters, req.query);
      const data = await query(
        actor,
        context,
        'appointments_read',
        async (sql, { establishmentId }) => {
          const analytics = await analyticsReport(sql, establishmentId, filters);
          return {
            data: analytics,
            evidence: {
              reportVariant: 'REPORT',
              reportFamily: 'appointments',
              reportCount: analytics.kpis.totalBookings,
              reportFilterFields: filters.specialty ? ['specialty'] : [],
            },
          };
        },
      );
      if (!context.signal.aborted) res.json(data);
    }),
  );
  for (const family of ['appointments', 'referrals'] as const) {
    router.get(
      '/admin/reports/' + family,
      withReportRequest(deps, transactions, async (req, res, actor, context) => {
        const data = await query(
          actor,
          context,
          `${family}_read`,
          async (sql, { establishmentId, generation }) => {
            const report =
              family === 'appointments'
                ? await appointmentReport(
                    sql,
                    establishmentId,
                    parseFilters(appointmentFilters, req.query),
                  )
                : await referralReport(
                    sql,
                    establishmentId,
                    parseFilters(referralFilters, req.query),
                  );
            const exportGrant = seal && (await findReportGrant(sql, actor, `${family}_export`));
            const exportSeal =
              exportGrant && seal
                ? seal.issue(
                    report,
                    {
                      accountId: actor.session.accountId,
                      sessionId: actor.session.sessionId,
                      establishmentId,
                      readGeneration: generation,
                      exportGeneration: exportGrant.generation,
                    },
                    Date.now(),
                  )
                : null;
            return {
              data: { report, exportSeal },
              evidence: {
                reportVariant: 'REPORT',
                reportFamily: family,
                reportCount:
                  report.family === 'appointments'
                    ? report.appointments.values.visibleTotal
                    : report.referrals.values.total,
                reportFilterFields: Object.keys(report.requestedFilters),
              },
            };
          },
        );
        if (!context.signal.aborted) res.json(data);
      }),
    );
  }
  return router;
}
