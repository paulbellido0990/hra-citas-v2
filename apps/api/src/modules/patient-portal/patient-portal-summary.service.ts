import {
  AuditOutcome,
  Prisma,
  type HospitalRecordDataSource,
  type PrismaClient,
} from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import {
  forbiddenAccess,
  HOSPITAL_READ,
  NOTIFICATION_CONSENT_READ_OWN,
} from '../access-control/rbac-policy.js';
import { authorizeInTransaction, type AccessActor } from '../access-control/transactional-authz.js';
import { appointmentPermission } from '../appointments/appointment-authz.js';
import { appointmentDetail } from '../appointments/appointment-views.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import { readActiveSisCoverage } from '../hospital-records/hospital-record-sis.js';
import {
  maskSyntheticDni,
  type SisCoverageProjection,
} from '../hospital-records/hospital-record-validation.js';
import { referralPermission } from '../referrals/referral-permissions.js';
import { inspectReferralScheduling } from '../referrals/referral-scheduling.service.js';
import {
  assertPatientRole,
  readNotificationConsentSummaryInTx,
  type NotificationConsentSummary,
} from './notification-consent.service.js';

type Tx = Prisma.TransactionClient;

const DIGITAL_ACCOUNT_READ_OWN = { resource: 'digital_account', action: 'read_own' } as const;

export const PORTAL_SIMULATION_LABEL =
  'Entorno sintético del Hospital Regional de Ayacucho (HRA) — Solo datos ficticios de prueba.';

export const PORTAL_LINKING_GUIDANCE =
  'Tu cuenta digital verificada aún no tiene un registro hospitalario vinculado en el HRA. Acude o coordina con Admisión HRA para completar la vinculación presencial autorizada con MFA; el portal no permite autovinculación mediante DNI.';

export interface PatientPortalSummaryResponse {
  simulationLabel: string;
  account: {
    id: string;
    verifiedEmail: string;
    hasLinkedHospitalRecord: boolean;
  };
  hospitalRecord: {
    id: string;
    hraHistoryCode: string;
    maskedSyntheticDni: string;
    fullName: string;
    dataSource: HospitalRecordDataSource;
    dataRecordedAt: string;
    lastCorrectionSource: HospitalRecordDataSource | null;
    lastCorrectedAt: string | null;
    updatedAt: string;
    sisCoverage: SisCoverageProjection;
  } | null;
  linkingGuidance: string | null;
  notificationConsent: NotificationConsentSummary;
  activity: {
    totalAppointmentsCount: number;
    pendingImpactsCount: number;
    upcomingConfirmedAppointments: Array<{
      appointmentId: string;
      ticketId: string;
      specialty: string;
      localDate: string;
      startsAt: string;
      state: 'CONFIRMED' | 'CANCELLED' | 'ATTENDED' | 'NO_SHOW';
      impactPending: boolean;
    }>;
    activeReferralsCount: number;
    acceptedWithoutAppointmentCount: number;
    pendingVerificationReferralsCount: number;
    latestReferrals: Array<{
      referralId: string;
      folio: string;
      state: 'RECEIVED' | 'IN_REVIEW' | 'OBSERVED' | 'ACCEPTED' | 'REJECTED' | 'CLOSED';
      programming:
        | 'NOT_SCHEDULED'
        | 'PENDING_VERIFICATION'
        | 'CONFIRMED'
        | 'CANCELLED'
        | 'ATTENDED'
        | 'NO_SHOW';
      appointmentId: string | null;
      ticketId: string | null;
    }>;
  };
}

interface LinkedHospitalRecordRow {
  id: string;
  synthetic_dni: string;
  hra_history_code: string;
  full_name: string;
  is_synthetic: boolean;
  data_source: HospitalRecordDataSource;
  data_recorded_at: Date;
  last_correction_source: HospitalRecordDataSource | null;
  last_corrected_at: Date | null;
  updated_at: Date;
}

function isSerializationFailure(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
    return true;
  }
  if (typeof error === 'object' && error !== null) {
    const candidate = error as { code?: string; meta?: { code?: string } };
    if (candidate.code === '40001' || candidate.meta?.code === '40001') {
      return true;
    }
  }
  return error instanceof Error && error.message.includes('40001');
}

async function resolveAuthoritativeNow(tx: Tx, clock?: () => Date): Promise<Date> {
  if (clock) return clock();
  const [row] = await tx.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS now`;
  return row.now;
}

/**
 * Unified read-only own summary executed in PostgreSQL REPEATABLE READ (1 bounded retry on 40001/P2034).
 * Constrained fields governed by data-model.md §3-§6:
 * - HospitalRecord.id, synthetic_dni, hra_history_code, full_name, is_synthetic, data_source,
 *   data_recorded_at, last_correction_source, last_corrected_at, updated_at
 * - DemoEligibility.patient_id, modality, decision, valid_from, valid_until
 * - PatientNotificationConsent.granted, consent_version, version, granted_at, revoked_at, updated_at
 */
export class PatientPortalSummaryService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly audit: AuditRepository,
    private readonly clock?: () => Date,
  ) {}

  private async readSnapshot(actor: AccessActor): Promise<PatientPortalSummaryResponse> {
    return this.prisma.$transaction(
      async (tx) => {
        const now = await resolveAuthoritativeNow(tx, this.clock);
        const nowFn = () => now;

        // Require PACIENTE role, active verified account, digital_account:read_own and notification_consent:read_own.
        const { email } = await assertPatientRole(tx, actor, DIGITAL_ACCOUNT_READ_OWN, nowFn);
        await authorizeInTransaction(tx, actor, NOTIFICATION_CONSENT_READ_OWN, nowFn, {
          requireMfa: false,
        });

        const [hra] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM hra_establishment WHERE singleton_key = 1
        `;
        if (!hra) {
          throw new HttpError(503, 'SERVICE_UNAVAILABLE', 'El servicio no está disponible.');
        }

        const notificationConsent = await readNotificationConsentSummaryInTx(
          tx,
          actor.session.accountId,
          email,
        );

        // Explicitly require HospitalRecord.is_synthetic = true: non-synthetic legacy fixtures are never projected.
        const linkedRows = await tx.$queryRaw<LinkedHospitalRecordRow[]>`
          SELECT hr.id, hr.synthetic_dni, hr.hra_history_code, hr.full_name, hr.is_synthetic,
                 hr.data_source, hr.data_recorded_at, hr.last_correction_source,
                 hr.last_corrected_at, hr.updated_at
          FROM account_hospital_links ahl
          JOIN hospital_records hr ON hr.id = ahl.hospital_record_id
          WHERE ahl.account_id = ${actor.session.accountId}::uuid
            AND hr.is_synthetic = true
          LIMIT 1
        `;
        const record = linkedRows[0];

        if (!record) {
          return {
            simulationLabel: PORTAL_SIMULATION_LABEL,
            account: {
              id: actor.session.accountId,
              verifiedEmail: email,
              hasLinkedHospitalRecord: false,
            },
            hospitalRecord: null,
            linkingGuidance: PORTAL_LINKING_GUIDANCE,
            notificationConsent,
            activity: {
              totalAppointmentsCount: 0,
              pendingImpactsCount: 0,
              upcomingConfirmedAppointments: [],
              activeReferralsCount: 0,
              acceptedWithoutAppointmentCount: 0,
              pendingVerificationReferralsCount: 0,
              latestReferrals: [],
            },
          };
        }

        // Fail-closed per-resource permissions when linked (zero permission amplification vs SPEC-001/004/005).
        await authorizeInTransaction(tx, actor, HOSPITAL_READ, nowFn, { requireMfa: false });
        await authorizeInTransaction(tx, actor, appointmentPermission.readOwn, nowFn, {
          requireMfa: false,
        });
        await authorizeInTransaction(tx, actor, referralPermission.readOwn, nowFn, {
          requireMfa: false,
        });

        const sisCoverage = await readActiveSisCoverage(tx, record.id, now);

        // Reuse SPEC-005 inspectReferralScheduling reconciliation rules FIRST so appointments linked
        // to referrals in PENDING_VERIFICATION are never projected as confirmed in the portal summary
        // (OBS-006-16), while pre-filtering referrals with zero attempts/appointments in a single batch
        // query to eliminate N+1 queries on unscheduled historical referrals (OBS-006-19).
        const allReferrals = await tx.referral.findMany({
          where: { patientId: record.id, establishmentId: hra.id },
          orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
          select: { id: true, folio: true, state: true },
        });

        const referralIds = allReferrals.map((r) => r.id);
        const referralsWithActivity = new Set<string>();
        if (referralIds.length > 0) {
          const activityRows = await tx.$queryRaw<{ referral_id: string }[]>`
            SELECT DISTINCT referral_id
            FROM (
              SELECT rsa.referral_id
              FROM referral_scheduling_attempts rsa
              WHERE rsa.referral_id = ANY(${referralIds}::uuid[])
              UNION
              SELECT a.referral_id
              FROM appointments a
              WHERE a.patient_id = ${record.id}::uuid
                AND a.referral_id IS NOT NULL
            ) linked
          `;
          for (const row of activityRows) {
            referralsWithActivity.add(row.referral_id);
          }
        }

        let activeReferralsCount = 0;
        let acceptedWithoutAppointmentCount = 0;
        let pendingVerificationReferralsCount = 0;
        const unsafeReferralIds: string[] = [];
        const latestReferrals: PatientPortalSummaryResponse['activity']['latestReferrals'] = [];

        for (const ref of allReferrals) {
          if (ref.state !== 'REJECTED' && ref.state !== 'CLOSED') {
            activeReferralsCount++;
          }

          let unsafe = false;
          let activeAppt:
            | Awaited<ReturnType<typeof inspectReferralScheduling>>['appointments'][number]
            | undefined;

          if (referralsWithActivity.has(ref.id)) {
            const sched = await inspectReferralScheduling(tx, ref.id);
            unsafe = Boolean(sched.pending || sched.inconsistent);
            if (unsafe) {
              unsafeReferralIds.push(ref.id);
            } else {
              activeAppt =
                sched.appointments.find(({ state }) => state !== 'CANCELLED') ??
                sched.appointments[0];
            }
          }

          const programming = unsafe
            ? 'PENDING_VERIFICATION'
            : (activeAppt?.state ?? 'NOT_SCHEDULED');

          if (unsafe) {
            pendingVerificationReferralsCount++;
          } else if (
            ref.state === 'ACCEPTED' &&
            (!activeAppt || activeAppt.state === 'CANCELLED')
          ) {
            acceptedWithoutAppointmentCount++;
          }

          if (latestReferrals.length < 3) {
            latestReferrals.push({
              referralId: ref.id,
              folio: ref.folio,
              state: ref.state,
              programming,
              appointmentId: activeAppt?.id ?? null,
              ticketId: activeAppt?.assignments[0]?.ticket?.id ?? null,
            });
          }
        }

        // Reuse SPEC-004 appointment projections and pending impacts, excluding appointments tied
        // to referrals currently gated in PENDING_VERIFICATION (without modifying physical rows).
        const safeAppointmentWhere: Prisma.AppointmentWhereInput =
          unsafeReferralIds.length > 0
            ? {
                patientId: record.id,
                OR: [{ referralId: null }, { referralId: { notIn: unsafeReferralIds } }],
              }
            : { patientId: record.id };

        const totalAppointmentsCount = await tx.appointment.count({
          where: safeAppointmentWhere,
        });
        const pendingImpactsCount = await tx.appointmentImpact.count({
          where: {
            resolvedAt: null,
            assignment: { appointment: safeAppointmentWhere },
          },
        });
        const confirmedRows =
          unsafeReferralIds.length > 0
            ? await tx.$queryRaw<{ id: string }[]>`
                SELECT a.id
                FROM appointments a
                JOIN LATERAL (
                  SELECT aa.starts_at, aa.ends_at
                  FROM appointment_assignments aa
                  WHERE aa.appointment_id = a.id
                  ORDER BY aa.ordinal DESC
                  LIMIT 1
                ) curr ON true
                WHERE a.patient_id = ${record.id}::uuid
                  AND a.state = 'CONFIRMED'::"AppointmentState"
                  AND curr.ends_at >= ${now}
                  AND (a.referral_id IS NULL OR NOT (a.referral_id = ANY(${unsafeReferralIds}::uuid[])))
                ORDER BY curr.starts_at ASC, a.id ASC
                LIMIT 3
              `
            : await tx.$queryRaw<{ id: string }[]>`
                SELECT a.id
                FROM appointments a
                JOIN LATERAL (
                  SELECT aa.starts_at, aa.ends_at
                  FROM appointment_assignments aa
                  WHERE aa.appointment_id = a.id
                  ORDER BY aa.ordinal DESC
                  LIMIT 1
                ) curr ON true
                WHERE a.patient_id = ${record.id}::uuid
                  AND a.state = 'CONFIRMED'::"AppointmentState"
                  AND curr.ends_at >= ${now}
                ORDER BY curr.starts_at ASC, a.id ASC
                LIMIT 3
              `;
        const upcomingConfirmedAppointments = await Promise.all(
          confirmedRows.map(async ({ id }) => {
            const detail = (await appointmentDetail(tx, record.id, id, now)).appointment;
            return {
              appointmentId: detail.appointmentId,
              ticketId: detail.ticketId,
              specialty: detail.specialty,
              localDate: detail.localDate,
              startsAt: detail.startsAt,
              state: detail.state,
              impactPending: detail.impactPending,
            };
          }),
        );

        return {
          simulationLabel: PORTAL_SIMULATION_LABEL,
          account: {
            id: actor.session.accountId,
            verifiedEmail: email,
            hasLinkedHospitalRecord: true,
          },
          hospitalRecord: {
            id: record.id,
            hraHistoryCode: record.hra_history_code,
            maskedSyntheticDni: maskSyntheticDni(record.synthetic_dni),
            fullName: record.full_name,
            dataSource: record.data_source,
            dataRecordedAt: record.data_recorded_at.toISOString(),
            lastCorrectionSource: record.last_correction_source,
            lastCorrectedAt: record.last_corrected_at
              ? record.last_corrected_at.toISOString()
              : null,
            updatedAt: record.updated_at.toISOString(),
            sisCoverage,
          },
          linkingGuidance: null,
          notificationConsent,
          activity: {
            totalAppointmentsCount,
            pendingImpactsCount,
            upcomingConfirmedAppointments,
            activeReferralsCount,
            acceptedWithoutAppointmentCount,
            pendingVerificationReferralsCount,
            latestReferrals,
          },
        };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        maxWait: 10_000,
        timeout: 15_000,
      },
    );
  }

  async getSummary(actor: AccessActor): Promise<PatientPortalSummaryResponse> {
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          return await this.readSnapshot(actor);
        } catch (error) {
          if (attempt === 0 && isSerializationFailure(error)) {
            continue;
          }
          throw error;
        }
      }
      throw forbiddenAccess();
    } catch (error) {
      const known = error instanceof HttpError;
      if (known && (error.statusCode === 401 || error.statusCode === 403)) {
        await this.audit.recordNonSuccessIndependent({
          action: 'AUTHORIZATION_DENIED',
          targetResource: 'patient_portal',
          targetId: null,
          actorAccountId: actor.session.accountId,
          ipAddress: actor.ipAddress ?? null,
          outcome: AuditOutcome.DENIED,
          reasonCode: error.code,
          metadata: { scope: 'patient_portal' },
        });
      }
      throw known
        ? error
        : new HttpError(
            500,
            'INTERNAL_SERVER_ERROR',
            'No fue posible obtener el resumen del portal del paciente.',
          );
    }
  }
}
