import { Prisma } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import { eligibleOffer, schedulingEligibility } from '../medical-schedules/availability.service.js';
import type { ReportSql } from './report-transaction.js';

export function reportLimit() {
  return new HttpError(422, 'REPORT_LIMIT_EXCEEDED', 'Reduce el periodo o los filtros.');
}

export interface AppointmentFilters {
  from?: string;
  to?: string;
  specialty?: string;
  state?: 'CONFIRMED' | 'CANCELLED' | 'ATTENDED' | 'NO_SHOW';
  modality?: 'SIS' | 'PARTICULAR' | 'REFERRED';
}

export async function readReportPeriod(sql: ReportSql, from?: string, to?: string) {
  const data = await sql.query<{ cut: string; from: string; to: string; days: number }>(
    `WITH clock AS (SELECT clock_timestamp() AS cut), dates AS (
       SELECT cut, coalesce($1::date, (cut AT TIME ZONE 'America/Lima')::date) AS lo,
         coalesce($2::date, (cut AT TIME ZONE 'America/Lima')::date) AS hi FROM clock
     )
     SELECT to_char(cut AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cut,
       lo::text AS "from", hi::text AS "to", (hi-lo+1) AS days FROM dates`,
    [from ?? null, to ?? null],
  );
  const period = data.rows[0]!;
  if (period.days < 1)
    throw new HttpError(400, 'VALIDATION_ERROR', 'Revisa el orden de las fechas.');
  if (period.days > 31) throw reportLimit();
  return { cut: period.cut, period: { from: period.from, to: period.to } };
}

function rate(numerator: number, denominator: number) {
  return denominator ? Math.round((10_000 * numerator) / denominator) / 100 : null;
}

export async function appointmentReport(
  sql: ReportSql,
  establishmentId: string,
  filters: AppointmentFilters,
) {
  const { from, to, specialty, modality, state } = filters;
  const { cut, period } = await readReportPeriod(sql, from, to);
  const specialtyOnly = specialty === undefined ? {} : { specialty };
  const cancellationFilters = { ...specialtyOnly, ...(modality === undefined ? {} : { modality }) };
  const requestedFilters = { ...cancellationFilters, ...(state === undefined ? {} : { state }) };
  if (specialty) {
    const match = await sql.query(
      'SELECT id FROM specialties WHERE establishment_id=$1 AND is_synthetic AND code=$2',
      [establishmentId, specialty],
    );
    if (!match.rowCount)
      throw new HttpError(400, 'VALIDATION_ERROR', 'La especialidad no pertenece al catálogo.');
  }
  const base = [establishmentId, period.from, period.to, specialty ?? null];
  const census = await sql.query<{
    total: number;
    cancelled: number;
    impacted: number;
    confirmedVisible: number;
    cancelledVisible: number;
    attendedVisible: number;
    noShowVisible: number;
  }>(
    `WITH cohort AS MATERIALIZED (
       SELECT a.id, a.state, x.id AS assignment_id
       FROM appointments a
       JOIN hospital_records p ON p.id=a.patient_id AND p.is_synthetic
       JOIN LATERAL (SELECT x.id,x.slot_id,x.local_date,x.specialty_id
         FROM appointment_assignments x WHERE x.appointment_id=a.id ORDER BY x.ordinal DESC LIMIT 1) x ON true
       JOIN availability_slots slot ON slot.id=x.slot_id
       JOIN schedules s ON s.id=slot.schedule_id AND s.establishment_id=$1::uuid
       JOIN specialties sp ON sp.id=x.specialty_id AND sp.establishment_id=$1::uuid AND sp.is_synthetic
       WHERE x.local_date BETWEEN $2::date AND $3::date AND ($4::text IS NULL OR sp.code=$4)
         AND ($5::text IS NULL OR a.modality::text=$5)
       LIMIT 50001
     ), visible AS (SELECT * FROM cohort WHERE $6::text IS NULL OR state::text=$6)
     SELECT (SELECT count(*)::int FROM cohort) AS total,
       (SELECT count(*)::int FROM cohort WHERE state='CANCELLED') AS cancelled,
       count(*) FILTER (WHERE state='CONFIRMED')::int AS "confirmedVisible",
       count(*) FILTER (WHERE state='CANCELLED')::int AS "cancelledVisible",
       count(*) FILTER (WHERE state='ATTENDED')::int AS "attendedVisible",
       count(*) FILTER (WHERE state='NO_SHOW')::int AS "noShowVisible",
       count(*) FILTER (WHERE EXISTS (
         SELECT 1 FROM appointment_impacts i WHERE i.appointment_id=visible.id
           AND i.assignment_id=visible.assignment_id AND i.resolved_at IS NULL))::int AS impacted
     FROM visible`,
    [...base, modality ?? null, state ?? null],
  );
  const a = census.rows[0]!;
  if (a.total > 50_000) throw reportLimit();

  const candidates = Prisma.sql`
    ${schedulingEligibility(Prisma.sql`${cut}::timestamptz`, 'offer')},
    eligible AS MATERIALIZED (
      SELECT DISTINCT c.id
      FROM candidates c
      JOIN specialties sp ON sp.id=c.specialty_id AND sp.establishment_id=${establishmentId}::uuid AND sp.is_synthetic
      WHERE ${eligibleOffer}
        AND (c.starts_at AT TIME ZONE 'America/Lima')::date BETWEEN ${period.from}::date AND ${period.to}::date
        AND (${specialty ?? null}::text IS NULL OR sp.code=${specialty ?? null})
      LIMIT 50001
    ), occupied_hra AS MATERIALIZED (
      SELECT o.slot_id AS id
      FROM appointment_occupancies o
      JOIN appointments a ON a.id=o.appointment_id AND a.state='CONFIRMED'
      JOIN hospital_records p ON p.id=a.patient_id AND p.is_synthetic
      JOIN availability_slots v ON v.id=o.slot_id
      JOIN schedules s ON s.id=v.schedule_id AND s.establishment_id=${establishmentId}::uuid
      JOIN specialties sp ON sp.id=v.specialty_id AND sp.establishment_id=s.establishment_id AND sp.is_synthetic
      WHERE v.starts_at > ${cut}::timestamptz
        AND (v.starts_at AT TIME ZONE 'America/Lima')::date BETWEEN ${period.from}::date AND ${period.to}::date
        AND (${specialty ?? null}::text IS NULL OR sp.code=${specialty ?? null})
      LIMIT 50001
    )
    SELECT (SELECT count(*)::int FROM eligible) AS eligible, count(*)::int AS total,
      count(e.id)::int AS occupied FROM occupied_hra o LEFT JOIN eligible e ON e.id=o.id
  `;
  const capacity = await sql.query<{ eligible: number; total: number; occupied: number }>(
    candidates.text,
    candidates.values,
  );
  const c = capacity.rows[0]!;
  if (c.eligible > 50_000 || c.total > 50_000) throw reportLimit();
  const eventCount = await sql.query<{ events: number }>(
    `SELECT count(*)::int AS events FROM (
      SELECT e.id FROM appointment_events e
      JOIN appointment_assignments x ON x.id=e.to_assignment_id AND x.appointment_id=e.appointment_id
      JOIN appointments a ON a.id=e.appointment_id
      JOIN hospital_records p ON p.id=a.patient_id AND p.is_synthetic
      JOIN availability_slots v ON v.id=x.slot_id
      JOIN schedules s ON s.id=v.schedule_id AND s.establishment_id=$1::uuid
      JOIN specialties sp ON sp.id=x.specialty_id AND sp.establishment_id=s.establishment_id AND sp.is_synthetic
      WHERE e.kind='RESCHEDULED' AND e.recorded_at <= $5::timestamptz
        AND e.recorded_at >= ($2::date::timestamp AT TIME ZONE 'America/Lima')
        AND e.recorded_at < (($3::date + 1)::timestamp AT TIME ZONE 'America/Lima')
        AND ($4::text IS NULL OR sp.code=$4)
      LIMIT 50001
    ) e`,
    [...base, cut],
  );
  const { events } = eventCount.rows[0]!;
  if (events > 50_000) throw reportLimit();
  return {
    family: 'appointments' as const,
    cut,
    zone: 'America/Lima' as const,
    period,
    demo: 'DEMO \u2014 datos sint\u00e9ticos HRA' as const,
    requestedFilters,
    appointments: {
      dateBasis: 'LAST_ASSIGNMENT_DATE',
      effectiveFilters: requestedFilters,
      values: {
        states: {
          CONFIRMED: a.confirmedVisible,
          CANCELLED: a.cancelledVisible,
          ATTENDED: a.attendedVisible,
          NO_SHOW: a.noShowVisible,
        },
        visibleTotal: a.confirmedVisible + a.cancelledVisible + a.attendedVisible + a.noShowVisible,
        openImpacted: a.impacted,
      },
    },
    cancellations: {
      dateBasis: 'LAST_ASSIGNMENT_DATE',
      effectiveFilters: cancellationFilters,
      values: { cancelled: a.cancelled, baseTotal: a.total, rate: rate(a.cancelled, a.total) },
    },
    capacity: {
      dateBasis: 'SLOT_START_DATE',
      effectiveFilters: specialtyOnly,
      values: {
        eligible: c.eligible,
        occupied: c.occupied,
        free: c.eligible - c.occupied,
        occupiedOutsideEligible: c.total - c.occupied,
        rate: rate(c.occupied, c.eligible),
      },
    },
    rescheduling: {
      dateBasis: 'EVENT_RECORDED_AT',
      effectiveFilters: specialtyOnly,
      values: { events },
    },
  };
}
