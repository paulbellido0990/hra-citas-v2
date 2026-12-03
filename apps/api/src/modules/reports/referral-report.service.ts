import type { ReferralState } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import { loadReportSchedulingFacts } from '../referrals/referral-scheduling.service.js';
import { readReportPeriod, reportLimit } from './appointment-report.service.js';
import type { ReportContext } from './report-transaction.js';

export interface ReferralReportFilters {
  from?: string;
  to?: string;
  specialty?: string;
  origin?: string;
  state?: ReferralState;
}

export async function referralReport(
  sql: ReportContext,
  establishmentId: string,
  filters: ReferralReportFilters,
) {
  const { from, to, specialty, origin, state } = filters;
  const { cut, period } = await readReportPeriod(sql, from, to);
  if (specialty || origin) {
    const exists = await sql.query<{ valid: boolean }>(
      `SELECT ($2::text IS NULL OR EXISTS(SELECT 1 FROM specialties WHERE establishment_id=$1 AND is_synthetic AND code=$2))
        AND ($3::text IS NULL OR EXISTS(SELECT 1 FROM referral_origins WHERE code=$3)) AS valid`,
      [establishmentId, specialty ?? null, origin ?? null],
    );
    if (!exists.rows[0]?.valid)
      throw new HttpError(400, 'VALIDATION_ERROR', 'Revisa el catálogo de filtros.');
  }
  const cohort = await sql.query<{ id: string; state: ReferralState }>(
    `SELECT r.id,r.state FROM referrals r
      JOIN hospital_records p ON p.id=r.patient_id AND p.is_synthetic
      JOIN referral_revisions rr ON rr.id=r.current_revision_id AND rr.referral_id=r.id
      JOIN specialties sp ON sp.id=rr.requested_specialty_id AND sp.establishment_id=r.establishment_id AND sp.is_synthetic
      JOIN referral_origins o ON o.id=r.origin_id
      WHERE r.establishment_id=$1::uuid
        AND r.received_at >= ($2::date::timestamp AT TIME ZONE 'America/Lima')
        AND r.received_at < (($3::date + 1)::timestamp AT TIME ZONE 'America/Lima')
        AND r.received_at <= $7::timestamptz
        AND ($4::text IS NULL OR sp.code=$4) AND ($5::text IS NULL OR o.code=$5)
        AND ($6::text IS NULL OR r.state::text=$6)
      ORDER BY r.id LIMIT 10001`,
    [
      establishmentId,
      period.from,
      period.to,
      specialty ?? null,
      origin ?? null,
      state ?? null,
      cut,
    ],
  );
  if (cohort.rows.length > 10_000) throw reportLimit();
  const values = {
    total: cohort.rows.length,
    states: { RECEIVED: 0, IN_REVIEW: 0, OBSERVED: 0, ACCEPTED: 0, REJECTED: 0, CLOSED: 0 },
    historicallyScheduledReferrals: 0,
    historicallyCommittedAppointments: 0,
    activeConfirmedReferrals: 0,
    pendingReferrals: 0,
    inconsistentReferrals: 0,
    attempts: { PENDING: 0, COMMITTED: 0, NOT_COMMITTED: 0 },
  };
  let remaining = 50_000;
  for (let offset = 0; offset < cohort.rows.length; offset += 200) {
    const batch = cohort.rows.slice(offset, offset + 200);
    const facts = await loadReportSchedulingFacts(
      sql,
      batch.map(({ id }) => id),
      remaining,
    );
    remaining -= facts.factCount;
    for (const row of batch) {
      values.states[row.state]++;
      const history = facts.histories.get(row.id)!;
      for (const attempt of history.attempts) values.attempts[attempt.status]++;
      if (history.pending) values.pendingReferrals++;
      if (history.inconsistent) {
        values.inconsistentReferrals++;
        continue;
      }
      const scheduled = new Set(
        [...history.projections.values()].map(({ appointmentId }) => appointmentId),
      );
      if (scheduled.size > 0) values.historicallyScheduledReferrals++;
      values.historicallyCommittedAppointments += scheduled.size;
      if (history.appointments.some(({ id, state }) => state === 'CONFIRMED' && scheduled.has(id)))
        values.activeConfirmedReferrals++;
    }
  }
  const requestedFilters = {
    ...(specialty === undefined ? {} : { specialty }),
    ...(origin === undefined ? {} : { origin }),
    ...(state === undefined ? {} : { state }),
  };
  return {
    family: 'referrals' as const,
    cut,
    zone: 'America/Lima' as const,
    period,
    demo: 'DEMO \u2014 datos sint\u00e9ticos HRA' as const,
    referralNotice: 'Referencias simuladas \u2014 sin conexi\u00f3n a REFCON' as const,
    requestedFilters,
    referrals: {
      dateBasis: 'REFERRAL_RECEIVED_AT' as const,
      effectiveFilters: requestedFilters,
      values,
    },
  };
}
