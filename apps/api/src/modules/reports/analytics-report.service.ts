import { HttpError } from '../../shared/http/errors.js';
import type { ReportContext } from './report-transaction.js';

export interface AnalyticsFilters {
  days?: number;
  specialty?: string;
}

export interface AnalyticsDailyPoint {
  date: string;
  total: number;
  confirmed: number;
  attended: number;
  cancelled: number;
  openSlots: number;
}

export interface AnalyticsForecastPoint {
  date: string;
  dayLabel: string;
  predicted: number;
  lowerBound: number;
  upperBound: number;
}

export interface AnalyticsSpecialtyStat {
  code: string;
  name: string;
  totalBookings: number;
  confirmed: number;
  attended: number;
  cancelled: number;
  totalSlots: number;
  openUpcomingSlots: number;
  occupancyPct: number;
  projected7d: number;
}

export interface AnalyticsPhysicianStat {
  physicianName: string;
  specialtyName: string;
  totalBookings: number;
  confirmed: number;
  attended: number;
  totalSlots: number;
  occupancyPct: number;
}

export interface AnalyticsBookingRow {
  appointmentId: string;
  patientName: string;
  hraHistoryCode: string;
  accountEmail: string | null;
  specialtyCode: string;
  specialtyName: string;
  physicianName: string;
  roomCode: string;
  roomName: string;
  localDate: string;
  startsAt: string;
  endsAt: string;
  state: 'CONFIRMED' | 'CANCELLED' | 'ATTENDED' | 'NO_SHOW';
  modality: 'SIS' | 'PARTICULAR' | 'REFERRED';
  channel: string;
  createdAt: string;
}

export interface AnalyticsSaturationAlert {
  specialtyCode: string;
  specialtyName: string;
  occupancyPct: number;
  openUpcomingSlots: number;
  riskLevel: 'ALTO' | 'MEDIO' | 'BAJO';
  recommendation: string;
}

export interface AnalyticsDashboardReport {
  generatedAt: string;
  zone: 'America/Lima';
  windowDays: number;
  selectedSpecialty: string | null;
  specialtiesCatalog: Array<{ code: string; name: string }>;
  kpis: {
    totalBookings: number;
    confirmedBookings: number;
    attendedBookings: number;
    cancelledBookings: number;
    noShowBookings: number;
    uniquePatients: number;
    totalSlots: number;
    bookedSlots: number;
    openUpcomingSlots: number;
    occupancyRatePct: number;
    activeSpecialties: number;
    activePhysicians: number;
    activeRooms: number;
    projectedNext7DaysTotal: number;
    trendDirection: 'UP' | 'STABLE' | 'DOWN';
    trendDeltaPct: number;
  };
  dailySeries: AnalyticsDailyPoint[];
  forecastSeries: AnalyticsForecastPoint[];
  forecastSummary: {
    next7DaysTotal: number;
    avgDailyDemand: number;
    peakDay: { date: string; dayLabel: string; predicted: number } | null;
    trendDirection: 'UP' | 'STABLE' | 'DOWN';
    trendDeltaPct: number;
    methodologyNote: string;
    saturationAlerts: AnalyticsSaturationAlert[];
  };
  bySpecialty: AnalyticsSpecialtyStat[];
  byModality: Array<{ modality: 'SIS' | 'PARTICULAR' | 'REFERRED'; count: number; pct: number }>;
  byChannel: Array<{ channel: string; count: number; pct: number }>;
  byPhysician: AnalyticsPhysicianStat[];
  bookings: AnalyticsBookingRow[];
}

const DAY_LABELS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'] as const;

function pct(numerator: number, denominator: number): number {
  if (!denominator) return 0;
  return Math.round((numerator / denominator) * 1000) / 10;
}

function addDaysIso(isoDate: string, offsetDays: number): string {
  const [y = 2026, m = 1, d = 1] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + offsetDays));
  return dt.toISOString().slice(0, 10);
}

function dayOfWeekUtc(isoDate: string): number {
  const [y = 2026, m = 1, d = 1] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function buildForecast(
  todayLima: string,
  dailySeries: AnalyticsDailyPoint[],
): {
  points: AnalyticsForecastPoint[];
  next7DaysTotal: number;
  avgDailyDemand: number;
  peakDay: { date: string; dayLabel: string; predicted: number } | null;
  trendDirection: 'UP' | 'STABLE' | 'DOWN';
  trendDeltaPct: number;
} {
  // Use active demand days (up to today + already booked upcoming days) for OLS + weekday seasonality
  const samples = dailySeries.map((pt, idx) => ({
    x: idx,
    y: pt.total,
    dow: dayOfWeekUtc(pt.date),
  }));

  const n = samples.length;
  const meanX = n ? samples.reduce((acc, s) => acc + s.x, 0) / n : 0;
  const meanY = n ? samples.reduce((acc, s) => acc + s.y, 0) / n : 0;

  let num = 0;
  let den = 0;
  for (const s of samples) {
    num += (s.x - meanX) * (s.y - meanY);
    den += (s.x - meanX) ** 2;
  }
  const rawSlope = den > 0 ? num / den : 0;
  // Clamp extreme slopes when sample variance is small
  const slope = Math.max(-1.5, Math.min(1.5, rawSlope));
  const intercept = meanY - slope * meanX;

  // Residual standard deviation for confidence band
  let sse = 0;
  for (const s of samples) {
    const fitted = Math.max(0, intercept + slope * s.x);
    sse += (s.y - fitted) ** 2;
  }
  const sigma = n > 2 ? Math.sqrt(sse / (n - 2)) : Math.max(1, meanY * 0.25);

  // Day-of-week seasonality multiplier (smoothed toward 1.0)
  const dowTotals = new Array<number>(7).fill(0);
  const dowCounts = new Array<number>(7).fill(0);
  for (const s of samples) {
    dowTotals[s.dow] = (dowTotals[s.dow] ?? 0) + s.y;
    dowCounts[s.dow] = (dowCounts[s.dow] ?? 0) + 1;
  }
  const globalMean = Math.max(0.5, meanY);
  const dowWeights = dowTotals.map((sum, dow) => {
    const cnt = dowCounts[dow] ?? 0;
    if (!cnt) return dow === 0 ? 0.35 : 1.0;
    const raw = sum / cnt / globalMean;
    return Math.max(0.35, Math.min(1.45, 0.55 + 0.45 * raw));
  });

  // Lookup existing confirmed upcoming bookings to anchor near-term forecast floor
  const existingByDate = new Map(dailySeries.map((pt) => [pt.date, pt.total]));
  const todayIdx = dailySeries.findIndex((pt) => pt.date === todayLima);
  const baseIdx = todayIdx >= 0 ? todayIdx : Math.max(0, n - 1);

  const points: AnalyticsForecastPoint[] = [];
  for (let h = 1; h <= 7; h++) {
    const date = addDaysIso(todayLima, h);
    const dow = dayOfWeekUtc(date);
    const trendVal = Math.max(0.4, intercept + slope * (baseIdx + h));
    const seasonal = trendVal * (dowWeights[dow] ?? 1);
    const alreadyBooked = existingByDate.get(date) ?? 0;
    // Forecast cannot be lower than already confirmed bookings on that day
    const predicted = Math.max(alreadyBooked, Math.round(seasonal * 10) / 10);
    const band = Math.max(1, Math.round(sigma * (0.75 + h * 0.08) * 10) / 10);
    points.push({
      date,
      dayLabel: DAY_LABELS[dow] ?? 'Día',
      predicted: Math.round(predicted),
      lowerBound: Math.max(alreadyBooked, Math.floor(predicted - band)),
      upperBound: Math.ceil(predicted + band),
    });
  }

  const next7DaysTotal = points.reduce((sum, p) => sum + p.predicted, 0);
  const avgDailyDemand = Math.round((next7DaysTotal / 7) * 10) / 10;

  // Compare recent 7-day average vs projected 7-day average
  const last7 = dailySeries.slice(Math.max(0, baseIdx - 6), baseIdx + 1);
  const last7Total = last7.reduce((sum, pt) => sum + pt.total, 0);
  const trendDeltaPct =
    last7Total > 0
      ? Math.round(((next7DaysTotal - last7Total) / last7Total) * 1000) / 10
      : next7DaysTotal > 0
        ? 100
        : 0;

  const trendDirection: 'UP' | 'STABLE' | 'DOWN' =
    trendDeltaPct >= 5 ? 'UP' : trendDeltaPct <= -5 ? 'DOWN' : 'STABLE';

  const peak =
    points.length > 0
      ? points.reduce((best, cur) => (cur.predicted > best.predicted ? cur : best), points[0]!)
      : null;

  return {
    points,
    next7DaysTotal,
    avgDailyDemand,
    peakDay: peak ? { date: peak.date, dayLabel: peak.dayLabel, predicted: peak.predicted } : null,
    trendDirection,
    trendDeltaPct,
  };
}

export async function analyticsReport(
  sql: ReportContext,
  establishmentId: string,
  filters: AnalyticsFilters,
): Promise<AnalyticsDashboardReport> {
  const windowDays = filters.days ?? 30;
  const specialtyCode = filters.specialty ?? null;

  if (specialtyCode) {
    const match = await sql.query(
      'SELECT id FROM specialties WHERE establishment_id=$1::uuid AND is_synthetic AND code=$2',
      [establishmentId, specialtyCode],
    );
    if (!match.rowCount) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'La especialidad no pertenece al catálogo.');
    }
  }

  const todayRow = await sql.query<{ today: string }>(
    `SELECT ($1::timestamptz AT TIME ZONE 'America/Lima')::date::text AS today`,
    [sql.cut],
  );
  const todayLima = todayRow.rows[0]!.today;
  const lookbackDays = Math.max(7, Math.round(windowDays * 0.6));
  const lookaheadDays = Math.max(14, windowDays - lookbackDays);
  const fromDate = addDaysIso(todayLima, -lookbackDays);
  const toDate = addDaysIso(todayLima, lookaheadDays);

  const [
    catalogRes,
    infraRes,
    kpiRes,
    dailyRes,
    specialtyRes,
    modalityRes,
    channelRes,
    physicianRes,
    bookingsRes,
  ] = await Promise.all([
    sql.query<{ code: string; name: string }>(
      `SELECT code, name
       FROM specialties
       WHERE establishment_id=$1::uuid AND is_synthetic AND is_active
       ORDER BY name ASC`,
      [establishmentId],
    ),
    sql.query<{ specialties: number; physicians: number; rooms: number }>(
      `SELECT
         (SELECT count(*)::int FROM specialties WHERE establishment_id=$1::uuid AND is_synthetic AND is_active) AS specialties,
         (SELECT count(*)::int FROM physicians WHERE establishment_id=$1::uuid AND is_active) AS physicians,
         (SELECT count(*)::int FROM consultation_rooms WHERE establishment_id=$1::uuid AND is_synthetic AND is_active) AS rooms`,
      [establishmentId],
    ),
    sql.query<{
      totalBookings: number;
      confirmedBookings: number;
      attendedBookings: number;
      cancelledBookings: number;
      noShowBookings: number;
      uniquePatients: number;
      totalSlots: number;
      bookedSlots: number;
      openUpcomingSlots: number;
    }>(
      `WITH latest_appts AS (
         SELECT a.id, a.patient_id, a.state, x.slot_id, x.local_date, sp.code AS specialty_code
         FROM appointments a
         JOIN hospital_records p ON p.id=a.patient_id
         JOIN LATERAL (
           SELECT x.slot_id, x.local_date, x.specialty_id
           FROM appointment_assignments x
           WHERE x.appointment_id=a.id
           ORDER BY x.ordinal DESC
           LIMIT 1
         ) x ON true
         JOIN availability_slots slot ON slot.id=x.slot_id
         JOIN schedules s ON s.id=slot.schedule_id AND s.establishment_id=$1::uuid
         JOIN specialties sp ON sp.id=x.specialty_id AND sp.establishment_id=$1::uuid
         WHERE x.local_date BETWEEN $2::date AND $3::date
           AND ($4::text IS NULL OR sp.code=$4)
       ),
       window_slots AS (
         SELECT v.id, v.starts_at,
           EXISTS (
             SELECT 1 FROM appointment_occupancies o
             JOIN appointments a ON a.id=o.appointment_id AND a.state IN ('CONFIRMED','ATTENDED')
             WHERE o.slot_id=v.id
           ) AS is_booked,
           EXISTS (
             SELECT 1 FROM slot_suppressions sup WHERE sup.slot_id=v.id
           ) AS is_suppressed
         FROM availability_slots v
         JOIN schedules s ON s.id=v.schedule_id AND s.establishment_id=$1::uuid AND s.state='PUBLISHED'
         JOIN specialties sp ON sp.id=v.specialty_id AND sp.establishment_id=$1::uuid
         WHERE (v.starts_at AT TIME ZONE 'America/Lima')::date BETWEEN $2::date AND $3::date
           AND ($4::text IS NULL OR sp.code=$4)
       )
       SELECT
         (SELECT count(*)::int FROM latest_appts) AS "totalBookings",
         (SELECT count(*)::int FROM latest_appts WHERE state='CONFIRMED') AS "confirmedBookings",
         (SELECT count(*)::int FROM latest_appts WHERE state='ATTENDED') AS "attendedBookings",
         (SELECT count(*)::int FROM latest_appts WHERE state='CANCELLED') AS "cancelledBookings",
         (SELECT count(*)::int FROM latest_appts WHERE state='NO_SHOW') AS "noShowBookings",
         (SELECT count(DISTINCT patient_id)::int FROM latest_appts) AS "uniquePatients",
         (SELECT count(*)::int FROM window_slots WHERE NOT is_suppressed) AS "totalSlots",
         (SELECT count(*)::int FROM window_slots WHERE is_booked) AS "bookedSlots",
         (SELECT count(*)::int FROM window_slots WHERE NOT is_suppressed AND NOT is_booked AND starts_at > $5::timestamptz) AS "openUpcomingSlots"`,
      [establishmentId, fromDate, toDate, specialtyCode, sql.cut],
    ),
    sql.query<{
      date: string;
      total: number;
      confirmed: number;
      attended: number;
      cancelled: number;
      openSlots: number;
    }>(
      `WITH cal AS (
         SELECT generate_series($2::date, $3::date, interval '1 day')::date AS d
       ),
       appts AS (
         SELECT x.local_date AS d, a.state
         FROM appointments a
         JOIN LATERAL (
           SELECT x.slot_id, x.local_date, x.specialty_id
           FROM appointment_assignments x
           WHERE x.appointment_id=a.id
           ORDER BY x.ordinal DESC
           LIMIT 1
         ) x ON true
         JOIN availability_slots slot ON slot.id=x.slot_id
         JOIN schedules s ON s.id=slot.schedule_id AND s.establishment_id=$1::uuid
         JOIN specialties sp ON sp.id=x.specialty_id AND sp.establishment_id=$1::uuid
         WHERE x.local_date BETWEEN $2::date AND $3::date
           AND ($4::text IS NULL OR sp.code=$4)
       ),
       open_by_day AS (
         SELECT (v.starts_at AT TIME ZONE 'America/Lima')::date AS d, count(*)::int AS open_slots
         FROM availability_slots v
         JOIN schedules s ON s.id=v.schedule_id AND s.establishment_id=$1::uuid AND s.state='PUBLISHED'
         JOIN specialties sp ON sp.id=v.specialty_id AND sp.establishment_id=$1::uuid
         LEFT JOIN slot_suppressions sup ON sup.slot_id=v.id
         LEFT JOIN appointment_occupancies o ON o.slot_id=v.id
         WHERE sup.slot_id IS NULL AND o.slot_id IS NULL
           AND (v.starts_at AT TIME ZONE 'America/Lima')::date BETWEEN $2::date AND $3::date
           AND ($4::text IS NULL OR sp.code=$4)
         GROUP BY 1
       )
       SELECT
         cal.d::text AS date,
         count(appts.d)::int AS total,
         count(*) FILTER (WHERE appts.state='CONFIRMED')::int AS confirmed,
         count(*) FILTER (WHERE appts.state='ATTENDED')::int AS attended,
         count(*) FILTER (WHERE appts.state='CANCELLED')::int AS cancelled,
         coalesce(max(open_by_day.open_slots), 0)::int AS "openSlots"
       FROM cal
       LEFT JOIN appts ON appts.d = cal.d
       LEFT JOIN open_by_day ON open_by_day.d = cal.d
       GROUP BY cal.d
       ORDER BY cal.d ASC`,
      [establishmentId, fromDate, toDate, specialtyCode],
    ),
    sql.query<{
      code: string;
      name: string;
      totalBookings: number;
      confirmed: number;
      attended: number;
      cancelled: number;
      totalSlots: number;
      openUpcomingSlots: number;
    }>(
      `WITH sp_appts AS (
         SELECT x.specialty_id, a.state
         FROM appointments a
         JOIN LATERAL (
           SELECT x.slot_id, x.local_date, x.specialty_id
           FROM appointment_assignments x
           WHERE x.appointment_id=a.id
           ORDER BY x.ordinal DESC
           LIMIT 1
         ) x ON true
         JOIN availability_slots slot ON slot.id=x.slot_id
         JOIN schedules s ON s.id=slot.schedule_id AND s.establishment_id=$1::uuid
         WHERE x.local_date BETWEEN $2::date AND $3::date
       ),
       sp_slots AS (
         SELECT v.specialty_id,
           count(*) FILTER (WHERE sup.slot_id IS NULL)::int AS total_slots,
           count(*) FILTER (WHERE sup.slot_id IS NULL AND o.slot_id IS NULL AND v.starts_at > $4::timestamptz)::int AS open_upcoming
         FROM availability_slots v
         JOIN schedules s ON s.id=v.schedule_id AND s.establishment_id=$1::uuid AND s.state='PUBLISHED'
         LEFT JOIN slot_suppressions sup ON sup.slot_id=v.id
         LEFT JOIN appointment_occupancies o ON o.slot_id=v.id
         WHERE (v.starts_at AT TIME ZONE 'America/Lima')::date BETWEEN $2::date AND $3::date
         GROUP BY v.specialty_id
       )
       SELECT
         sp.code,
         sp.name,
         count(a.specialty_id)::int AS "totalBookings",
         count(*) FILTER (WHERE a.state='CONFIRMED')::int AS confirmed,
         count(*) FILTER (WHERE a.state='ATTENDED')::int AS attended,
         count(*) FILTER (WHERE a.state='CANCELLED')::int AS cancelled,
         coalesce(max(sl.total_slots), 0)::int AS "totalSlots",
         coalesce(max(sl.open_upcoming), 0)::int AS "openUpcomingSlots"
       FROM specialties sp
       LEFT JOIN sp_appts a ON a.specialty_id = sp.id
       LEFT JOIN sp_slots sl ON sl.specialty_id = sp.id
       WHERE sp.establishment_id=$1::uuid AND sp.is_synthetic AND sp.is_active
         AND ($5::text IS NULL OR sp.code=$5)
       GROUP BY sp.id, sp.code, sp.name
       ORDER BY "totalBookings" DESC, sp.name ASC`,
      [establishmentId, fromDate, toDate, sql.cut, specialtyCode],
    ),
    sql.query<{ modality: 'SIS' | 'PARTICULAR' | 'REFERRED'; count: number }>(
      `SELECT a.modality::text AS modality, count(*)::int AS count
       FROM appointments a
       JOIN LATERAL (
         SELECT x.slot_id, x.local_date, x.specialty_id
         FROM appointment_assignments x
         WHERE x.appointment_id=a.id
         ORDER BY x.ordinal DESC
         LIMIT 1
       ) x ON true
       JOIN availability_slots slot ON slot.id=x.slot_id
       JOIN schedules s ON s.id=slot.schedule_id AND s.establishment_id=$1::uuid
       JOIN specialties sp ON sp.id=x.specialty_id AND sp.establishment_id=$1::uuid
       WHERE x.local_date BETWEEN $2::date AND $3::date
         AND ($4::text IS NULL OR sp.code=$4)
       GROUP BY a.modality
       ORDER BY count DESC`,
      [establishmentId, fromDate, toDate, specialtyCode],
    ),
    sql.query<{ channel: string; count: number }>(
      `SELECT a.channel::text AS channel, count(*)::int AS count
       FROM appointments a
       JOIN LATERAL (
         SELECT x.slot_id, x.local_date, x.specialty_id
         FROM appointment_assignments x
         WHERE x.appointment_id=a.id
         ORDER BY x.ordinal DESC
         LIMIT 1
       ) x ON true
       JOIN availability_slots slot ON slot.id=x.slot_id
       JOIN schedules s ON s.id=slot.schedule_id AND s.establishment_id=$1::uuid
       JOIN specialties sp ON sp.id=x.specialty_id AND sp.establishment_id=$1::uuid
       WHERE x.local_date BETWEEN $2::date AND $3::date
         AND ($4::text IS NULL OR sp.code=$4)
       GROUP BY a.channel
       ORDER BY count DESC`,
      [establishmentId, fromDate, toDate, specialtyCode],
    ),
    sql.query<{
      physicianName: string;
      specialtyName: string;
      totalBookings: number;
      confirmed: number;
      attended: number;
      totalSlots: number;
    }>(
      `WITH phys_slots AS (
         SELECT v.physician_id, v.specialty_id,
           count(*) FILTER (WHERE sup.slot_id IS NULL)::int AS total_slots
         FROM availability_slots v
         JOIN schedules s ON s.id=v.schedule_id AND s.establishment_id=$1::uuid AND s.state='PUBLISHED'
         LEFT JOIN slot_suppressions sup ON sup.slot_id=v.id
         WHERE (v.starts_at AT TIME ZONE 'America/Lima')::date BETWEEN $2::date AND $3::date
         GROUP BY v.physician_id, v.specialty_id
       ),
       phys_appts AS (
         SELECT slot.physician_id, x.specialty_id, a.state
         FROM appointments a
         JOIN LATERAL (
           SELECT x.slot_id, x.local_date, x.specialty_id
           FROM appointment_assignments x
           WHERE x.appointment_id=a.id
           ORDER BY x.ordinal DESC
           LIMIT 1
         ) x ON true
         JOIN availability_slots slot ON slot.id=x.slot_id
         JOIN schedules s ON s.id=slot.schedule_id AND s.establishment_id=$1::uuid
         WHERE x.local_date BETWEEN $2::date AND $3::date
       )
       SELECT
         ph.display_name AS "physicianName",
         sp.name AS "specialtyName",
         count(pa.physician_id)::int AS "totalBookings",
         count(*) FILTER (WHERE pa.state='CONFIRMED')::int AS confirmed,
         count(*) FILTER (WHERE pa.state='ATTENDED')::int AS attended,
         coalesce(max(psl.total_slots), 0)::int AS "totalSlots"
       FROM physicians ph
       JOIN physician_specialties ps ON ps.physician_id=ph.id AND ps.is_active
       JOIN specialties sp ON sp.id=ps.specialty_id AND sp.establishment_id=$1::uuid AND sp.is_active
       LEFT JOIN phys_slots psl ON psl.physician_id=ph.id AND psl.specialty_id=sp.id
       LEFT JOIN phys_appts pa ON pa.physician_id=ph.id AND pa.specialty_id=sp.id
       WHERE ph.establishment_id=$1::uuid AND ph.is_active
         AND ($4::text IS NULL OR sp.code=$4)
       GROUP BY ph.id, ph.display_name, sp.id, sp.name
       ORDER BY "totalBookings" DESC, ph.display_name ASC
       LIMIT 20`,
      [establishmentId, fromDate, toDate, specialtyCode],
    ),
    sql.query<AnalyticsBookingRow>(
      `SELECT
         a.id::text AS "appointmentId",
         hr.full_name AS "patientName",
         hr.hra_history_code AS "hraHistoryCode",
         acc.email AS "accountEmail",
         sp.code AS "specialtyCode",
         sp.name AS "specialtyName",
         ph.display_name AS "physicianName",
         rm.code AS "roomCode",
         rm.name AS "roomName",
         x.local_date::text AS "localDate",
         x.starts_at::text AS "startsAt",
         x.ends_at::text AS "endsAt",
         a.state::text AS state,
         a.modality::text AS modality,
         a.channel::text AS channel,
         a.created_at::text AS "createdAt"
       FROM appointments a
       JOIN hospital_records hr ON hr.id=a.patient_id
       LEFT JOIN account_hospital_links ahl ON ahl.hospital_record_id=hr.id
       LEFT JOIN digital_accounts acc ON acc.id=ahl.account_id
       JOIN LATERAL (
         SELECT x.slot_id, x.local_date, x.specialty_id, x.starts_at, x.ends_at
         FROM appointment_assignments x
         WHERE x.appointment_id=a.id
         ORDER BY x.ordinal DESC
         LIMIT 1
       ) x ON true
       JOIN availability_slots slot ON slot.id=x.slot_id
       JOIN schedules s ON s.id=slot.schedule_id AND s.establishment_id=$1::uuid
       JOIN specialties sp ON sp.id=x.specialty_id AND sp.establishment_id=$1::uuid
       JOIN physicians ph ON ph.id=slot.physician_id
       JOIN consultation_rooms rm ON rm.id=slot.room_id
       WHERE x.local_date BETWEEN $2::date AND $3::date
         AND ($4::text IS NULL OR sp.code=$4)
       ORDER BY a.created_at DESC, x.starts_at DESC
       LIMIT 200`,
      [establishmentId, fromDate, toDate, specialtyCode],
    ),
  ]);

  const kpi = kpiRes.rows[0]!;
  const infra = infraRes.rows[0]!;
  const dailySeries = dailyRes.rows;
  const forecast = buildForecast(todayLima, dailySeries);

  const totalBookingsForShare = Math.max(1, kpi.totalBookings);
  const bySpecialty: AnalyticsSpecialtyStat[] = specialtyRes.rows.map((row) => {
    const activeBooked = row.confirmed + row.attended;
    const occupancyPct = pct(activeBooked, row.totalSlots);
    const share = row.totalBookings / totalBookingsForShare;
    const projected7d = Math.max(
      row.confirmed > 0 ? 1 : 0,
      Math.round(forecast.next7DaysTotal * share),
    );
    return {
      ...row,
      occupancyPct,
      projected7d,
    };
  });

  const saturationAlerts: AnalyticsSaturationAlert[] = bySpecialty
    .map((sp) => {
      const pressure =
        sp.openUpcomingSlots > 0
          ? sp.projected7d / sp.openUpcomingSlots
          : sp.projected7d > 0
            ? 2
            : 0;
      const riskLevel: 'ALTO' | 'MEDIO' | 'BAJO' =
        sp.occupancyPct >= 65 || pressure >= 0.75
          ? 'ALTO'
          : sp.occupancyPct >= 35 || pressure >= 0.4
            ? 'MEDIO'
            : 'BAJO';
      const recommendation =
        riskLevel === 'ALTO'
          ? `Abrir turnos adicionales en ${sp.name}: demanda proyectada (${sp.projected7d}) presiona los ${sp.openUpcomingSlots} cupos abiertos.`
          : riskLevel === 'MEDIO'
            ? `Monitorear agenda de ${sp.name}: ocupación moderada (${sp.occupancyPct}%) con ${sp.openUpcomingSlots} cupos disponibles.`
            : `Capacidad holgada en ${sp.name}: ${sp.openUpcomingSlots} cupos disponibles frente a ${sp.projected7d} reservas estimadas.`;
      return {
        specialtyCode: sp.code,
        specialtyName: sp.name,
        occupancyPct: sp.occupancyPct,
        openUpcomingSlots: sp.openUpcomingSlots,
        riskLevel,
        recommendation,
      };
    })
    .slice(0, 5);

  const byModality = modalityRes.rows.map((row) => ({
    modality: row.modality,
    count: row.count,
    pct: pct(row.count, kpi.totalBookings),
  }));

  const byChannel = channelRes.rows.map((row) => ({
    channel: row.channel,
    count: row.count,
    pct: pct(row.count, kpi.totalBookings),
  }));

  const byPhysician: AnalyticsPhysicianStat[] = physicianRes.rows.map((row) => ({
    ...row,
    occupancyPct: pct(row.confirmed + row.attended, row.totalSlots),
  }));

  return {
    generatedAt: sql.cut,
    zone: 'America/Lima',
    windowDays,
    selectedSpecialty: specialtyCode,
    specialtiesCatalog: catalogRes.rows,
    kpis: {
      totalBookings: kpi.totalBookings,
      confirmedBookings: kpi.confirmedBookings,
      attendedBookings: kpi.attendedBookings,
      cancelledBookings: kpi.cancelledBookings,
      noShowBookings: kpi.noShowBookings,
      uniquePatients: kpi.uniquePatients,
      totalSlots: kpi.totalSlots,
      bookedSlots: kpi.bookedSlots,
      openUpcomingSlots: kpi.openUpcomingSlots,
      occupancyRatePct: pct(kpi.bookedSlots, kpi.totalSlots),
      activeSpecialties: infra.specialties,
      activePhysicians: infra.physicians,
      activeRooms: infra.rooms,
      projectedNext7DaysTotal: forecast.next7DaysTotal,
      trendDirection: forecast.trendDirection,
      trendDeltaPct: forecast.trendDeltaPct,
    },
    dailySeries,
    forecastSeries: forecast.points,
    forecastSummary: {
      next7DaysTotal: forecast.next7DaysTotal,
      avgDailyDemand: forecast.avgDailyDemand,
      peakDay: forecast.peakDay,
      trendDirection: forecast.trendDirection,
      trendDeltaPct: forecast.trendDeltaPct,
      methodologyNote:
        'Proyección estadística administrativa basada en regresión lineal ordinaria (OLS) sobre la serie diaria, ajustada por estacionalidad de día de semana con banda de confianza ±1σ y piso de citas ya confirmadas.',
      saturationAlerts,
    },
    bySpecialty,
    byModality,
    byChannel,
    byPhysician,
    bookings: bookingsRes.rows,
  };
}
