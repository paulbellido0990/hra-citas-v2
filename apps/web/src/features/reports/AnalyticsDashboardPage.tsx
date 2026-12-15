import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../app/AuthContext';
import { ApiClientError, httpClient } from '../../shared/api/httpClient';
import { Icon } from '../../shared/ui/Icon';

interface AnalyticsDailyPoint {
  date: string;
  total: number;
  confirmed: number;
  attended: number;
  cancelled: number;
  openSlots: number;
}

interface AnalyticsForecastPoint {
  date: string;
  dayLabel: string;
  predicted: number;
  lowerBound: number;
  upperBound: number;
}

interface AnalyticsSpecialtyStat {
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

interface AnalyticsPhysicianStat {
  physicianName: string;
  specialtyName: string;
  totalBookings: number;
  confirmed: number;
  attended: number;
  totalSlots: number;
  occupancyPct: number;
}

interface AnalyticsBookingRow {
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

interface AnalyticsSaturationAlert {
  specialtyCode: string;
  specialtyName: string;
  occupancyPct: number;
  openUpcomingSlots: number;
  riskLevel: 'ALTO' | 'MEDIO' | 'BAJO';
  recommendation: string;
}

interface AnalyticsDashboardReport {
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

const STATE_META: Record<
  AnalyticsBookingRow['state'],
  { label: string; badgeClass: string; barColor: string }
> = {
  CONFIRMED: {
    label: 'Confirmada',
    badgeClass: 'bg-[#d8e9de] text-[#073b35] border border-[#075b56]/25',
    barColor: '#075b56',
  },
  ATTENDED: {
    label: 'Atendida',
    badgeClass: 'bg-emerald-100 text-emerald-950 border border-emerald-700/25',
    barColor: '#00a884',
  },
  CANCELLED: {
    label: 'Cancelada',
    badgeClass: 'bg-rose-100 text-rose-900 border border-rose-700/25',
    barColor: '#c2410c',
  },
  NO_SHOW: {
    label: 'No asistió',
    badgeClass: 'bg-amber-100 text-amber-950 border border-amber-700/25',
    barColor: '#b45309',
  },
};

const MODALITY_META: Record<'SIS' | 'PARTICULAR' | 'REFERRED', { label: string; color: string }> = {
  SIS: { label: 'SIS', color: '#075b56' },
  PARTICULAR: { label: 'Particular', color: '#00a884' },
  REFERRED: { label: 'Referencia', color: '#d97706' },
};

const CHANNEL_LABELS: Record<string, string> = {
  OWN: 'Portal paciente',
  ASSISTED: 'Admisión HRA',
  SELF_SERVICE: 'Portal paciente',
  ADMISSION_ASSISTED: 'Admisión HRA',
};

function formatShortDate(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}/${parts[1]}`;
}

function formatLimaTime(isoTs: string): string {
  const date = new Date(isoTs);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('es-PE', {
    timeZone: 'America/Lima',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

function TrendForecastChart({
  dailySeries,
  forecastSeries,
}: {
  dailySeries: AnalyticsDailyPoint[];
  forecastSeries: AnalyticsForecastPoint[];
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const combined = useMemo(() => {
    const hist = dailySeries.map((d) => ({
      date: d.date,
      label: formatShortDate(d.date),
      kind: 'actual' as const,
      value: d.total,
      confirmed: d.confirmed,
      attended: d.attended,
      cancelled: d.cancelled,
      lower: d.total,
      upper: d.total,
    }));
    const lastHistDate = hist[hist.length - 1]?.date ?? '';
    const future = forecastSeries
      .filter((f) => f.date > lastHistDate)
      .map((f) => ({
        date: f.date,
        label: `${f.dayLabel} ${formatShortDate(f.date)}`,
        kind: 'forecast' as const,
        value: f.predicted,
        confirmed: 0,
        attended: 0,
        cancelled: 0,
        lower: f.lowerBound,
        upper: f.upperBound,
      }));
    return { hist, future, all: [...hist, ...future] };
  }, [dailySeries, forecastSeries]);

  const width = 820;
  const height = 270;
  const pad = { top: 22, right: 24, bottom: 38, left: 40 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;

  const totalCount = combined.all.length;
  const maxVal = Math.max(
    6,
    ...combined.all.map((p) => p.upper),
    ...combined.all.map((p) => p.value),
  );
  const yMax = Math.ceil(maxVal * 1.18);

  const xAt = (idx: number) =>
    pad.left + (totalCount <= 1 ? innerW / 2 : (idx / (totalCount - 1)) * innerW);
  const yAt = (val: number) => pad.top + innerH - (val / yMax) * innerH;

  const actualLine = combined.hist
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xAt(i).toFixed(1)} ${yAt(p.value).toFixed(1)}`)
    .join(' ');
  const actualArea =
    combined.hist.length > 0
      ? `${actualLine} L ${xAt(combined.hist.length - 1).toFixed(1)} ${(pad.top + innerH).toFixed(1)} L ${xAt(0).toFixed(1)} ${(pad.top + innerH).toFixed(1)} Z`
      : '';

  const forecastStartIdx = Math.max(0, combined.hist.length - 1);
  const forecastPoints = [
    ...(combined.hist.length > 0
      ? [{ idx: forecastStartIdx, val: combined.hist[forecastStartIdx]!.value }]
      : []),
    ...combined.future.map((p, i) => ({ idx: combined.hist.length + i, val: p.value })),
  ];
  const forecastLine = forecastPoints
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xAt(p.idx).toFixed(1)} ${yAt(p.val).toFixed(1)}`)
    .join(' ');

  const bandPolygon =
    combined.future.length > 0
      ? [
          ...combined.future.map(
            (p, i) => `${xAt(combined.hist.length + i).toFixed(1)},${yAt(p.upper).toFixed(1)}`,
          ),
          ...[...combined.future]
            .reverse()
            .map(
              (p, i) =>
                `${xAt(combined.hist.length + combined.future.length - 1 - i).toFixed(1)},${yAt(p.lower).toFixed(1)}`,
            ),
        ].join(' ')
      : '';

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => Math.round(yMax * t));
  const xLabelStep = Math.max(1, Math.ceil(totalCount / 8));
  const activePoint = hoveredIdx !== null ? combined.all[hoveredIdx] : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#40594e]">
        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-1.5 font-semibold text-[#073b35]">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-[#075b56]" />
            Reservas reales / programadas
          </span>
          <span className="inline-flex items-center gap-1.5 font-semibold text-[#9a3412]">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-[#d97706]" />
            Predicción +7 días (OLS + estacionalidad)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-5 rounded bg-amber-300/45" />
            Banda de confianza (±1σ)
          </span>
        </div>
        {activePoint && (
          <div className="rounded-full border border-[#075b56]/20 bg-[#edf7f2] px-3 py-1 font-semibold text-[#073b35]">
            {activePoint.label}:{' '}
            {activePoint.kind === 'actual'
              ? `${activePoint.value} citas (${activePoint.confirmed} conf., ${activePoint.attended} atend.)`
              : `~${activePoint.value} citas estimadas (rango ${activePoint.lower}–${activePoint.upper})`}
          </div>
        )}
      </div>

      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-auto w-full min-w-[540px]"
          role="img"
          aria-label="Gráfica de evolución diaria de citas y predicción estadística para los próximos 7 días"
        >
          <defs>
            <linearGradient id="hra-analytics-area" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#00a884" stopOpacity="0.34" />
              <stop offset="100%" stopColor="#075b56" stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {/* Horizontal gridlines */}
          {yTicks.map((tick, idx) => {
            const y = yAt(tick);
            return (
              <g key={`${tick}-${idx}`}>
                <line
                  x1={pad.left}
                  x2={width - pad.right}
                  y1={y}
                  y2={y}
                  stroke="#073b35"
                  strokeOpacity="0.09"
                  strokeDasharray={tick === 0 ? undefined : '4 4'}
                />
                <text
                  x={pad.left - 8}
                  y={y + 4}
                  textAnchor="end"
                  fontSize="11"
                  fill="#52675e"
                  fontWeight="600"
                >
                  {tick}
                </text>
              </g>
            );
          })}

          {/* Divider between actual series and forecast */}
          {combined.hist.length > 0 && combined.future.length > 0 && (
            <line
              x1={xAt(combined.hist.length - 1)}
              x2={xAt(combined.hist.length - 1)}
              y1={pad.top}
              y2={pad.top + innerH}
              stroke="#075b56"
              strokeOpacity="0.35"
              strokeDasharray="3 3"
            />
          )}

          {/* Confidence band */}
          {bandPolygon && <polygon points={bandPolygon} fill="#f59e0b" fillOpacity="0.2" />}

          {/* Actual area + line */}
          {actualArea && <path d={actualArea} fill="url(#hra-analytics-area)" />}
          {actualLine && (
            <path
              d={actualLine}
              fill="none"
              stroke="#075b56"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {/* Forecast dashed line */}
          {forecastLine && (
            <path
              d={forecastLine}
              fill="none"
              stroke="#d97706"
              strokeWidth="2.8"
              strokeDasharray="7 5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {/* Interactive nodes + X labels */}
          {combined.all.map((p, idx) => {
            const cx = xAt(idx);
            const cy = yAt(p.value);
            const isHovered = hoveredIdx === idx;
            const showLabel = idx % xLabelStep === 0 || idx === totalCount - 1;
            return (
              <g
                key={p.date}
                onMouseEnter={() => setHoveredIdx(idx)}
                onMouseLeave={() => setHoveredIdx(null)}
                className="cursor-pointer"
              >
                <circle
                  cx={cx}
                  cy={cy}
                  r={isHovered ? 6 : 3.5}
                  fill={p.kind === 'actual' ? '#075b56' : '#d97706'}
                  stroke="#ffffff"
                  strokeWidth="2"
                />
                <circle cx={cx} cy={cy} r="13" fill="transparent" />
                {showLabel && (
                  <text
                    x={cx}
                    y={height - 10}
                    textAnchor="middle"
                    fontSize="10.5"
                    fill={p.kind === 'forecast' ? '#9a3412' : '#52675e'}
                    fontWeight={p.kind === 'forecast' ? '700' : '500'}
                  >
                    {formatShortDate(p.date)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

function ModalityDonut({
  items,
  total,
}: {
  items: Array<{ modality: 'SIS' | 'PARTICULAR' | 'REFERRED'; count: number; pct: number }>;
  total: number;
}) {
  const radius = 56;
  const circumference = 2 * Math.PI * radius;
  const segments = items.reduce<
    Array<{
      modality: 'SIS' | 'PARTICULAR' | 'REFERRED';
      count: number;
      pct: number;
      dash: number;
      offset: number;
      color: string;
      label: string;
    }>
  >((acc, item) => {
    const prevOffset = acc.reduce((s, x) => s + x.dash, 0);
    const dash = total > 0 ? (item.count / total) * circumference : 0;
    const meta = MODALITY_META[item.modality];
    acc.push({
      ...item,
      dash,
      offset: prevOffset,
      color: meta.color,
      label: meta.label,
    });
    return acc;
  }, []);

  return (
    <div className="flex flex-col items-center gap-5 sm:flex-row">
      <svg
        viewBox="0 0 156 156"
        className="h-36 w-36 shrink-0"
        role="img"
        aria-label="Distribución de citas por modalidad SIS, Particular y Referencia"
      >
        <circle cx="78" cy="78" r={radius} fill="none" stroke="#e9eeea" strokeWidth="20" />
        <g transform="rotate(-90 78 78)">
          {segments.map((seg) => (
            <circle
              key={seg.modality}
              cx="78"
              cy="78"
              r={radius}
              fill="none"
              stroke={seg.color}
              strokeWidth="20"
              strokeDasharray={`${seg.dash} ${circumference}`}
              strokeDashoffset={-seg.offset}
            />
          ))}
        </g>
        <text x="78" y="74" textAnchor="middle" fontSize="22" fontWeight="800" fill="#073b35">
          {total}
        </text>
        <text x="78" y="92" textAnchor="middle" fontSize="11" fontWeight="600" fill="#52675e">
          citas
        </text>
      </svg>

      <ul className="w-full space-y-2.5 text-sm">
        {segments.length === 0 ? (
          <li className="text-[#52675e]">Sin reservas en la ventana seleccionada.</li>
        ) : (
          segments.map((seg) => (
            <li key={seg.modality} className="flex items-center justify-between gap-3">
              <span className="inline-flex items-center gap-2 font-semibold text-[#073b35]">
                <span
                  className="inline-block h-3 w-3 rounded-full"
                  style={{ backgroundColor: seg.color }}
                />
                {seg.label}
              </span>
              <span className="tabular-nums text-[#40594e]">
                <strong className="text-[#073b35]">{seg.count}</strong> ({seg.pct}%)
              </span>
            </li>
          ))
        )}
      </ul>
    </div>
  );
}

export function AnalyticsDashboardPage() {
  const { state } = useAuth();
  const [days, setDays] = useState<'14' | '30' | '60'>('30');
  const [specialty, setSpecialty] = useState('');
  const [data, setData] = useState<AnalyticsDashboardReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [stateFilter, setStateFilter] = useState<'ALL' | AnalyticsBookingRow['state']>('ALL');

  const authorized =
    state.status === 'authenticated' &&
    state.identity.authLevel === 'MFA_VERIFIED' &&
    state.identity.account.roles.some(
      (role) => role === 'ADMIN_SEGURIDAD' || role === 'ADMISION_HRA',
    );

  const loadAnalytics = useCallback(async () => {
    if (!authorized) return;
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ days });
      if (specialty) params.set('specialty', specialty);
      const res = await httpClient.get<AnalyticsDashboardReport>(
        `/admin/reports/analytics?${params.toString()}`,
      );
      setData(res.data);
    } catch (err) {
      if (err instanceof ApiClientError && err.message) {
        setError(err.message);
      } else {
        setError('No fue posible cargar las estadísticas y predicciones.');
      }
    } finally {
      setLoading(false);
    }
  }, [authorized, days, specialty]);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics]);

  const filteredBookings = useMemo(() => {
    if (!data) return [];
    const q = searchTerm.trim().toLowerCase();
    return data.bookings.filter((row) => {
      if (stateFilter !== 'ALL' && row.state !== stateFilter) return false;
      if (!q) return true;
      return (
        row.patientName.toLowerCase().includes(q) ||
        row.hraHistoryCode.toLowerCase().includes(q) ||
        row.specialtyName.toLowerCase().includes(q) ||
        row.physicianName.toLowerCase().includes(q) ||
        (row.accountEmail?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [data, searchTerm, stateFilter]);

  if (!authorized) {
    return (
      <section aria-labelledby="analytics-heading" className="hra-surface space-y-3">
        <h1 id="analytics-heading" className="text-2xl font-bold text-[#073b35]">
          Estadísticas y predicciones
        </h1>
        <p className="text-sm text-[#40594e]">
          Esta vista requiere una sesión administrativa autenticada con verificación multifactor
          (MFA) activa y permiso de lectura de reportes de citas.
        </p>
      </section>
    );
  }

  const maxSpecialtyBookings = Math.max(
    1,
    ...(data?.bySpecialty.map((s) => s.totalBookings) ?? [1]),
  );

  return (
    <section aria-labelledby="analytics-heading" className="space-y-6">
      {/* Aura 3D Executive Header */}
      <header className="hra-portal-banner">
        <div className="space-y-3">
          <span className="hra-eyebrow">ANALÍTICA OPERATIVA Y PREDICCIONES · HRA</span>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 id="analytics-heading" className="text-2xl font-bold sm:text-3xl">
              Estadísticas, reservas y predicciones
            </h1>
            <span className="hra-portal-pill">
              <Icon name="chart" className="h-4 w-4" />
              Datos en vivo · PostgreSQL HRA
            </span>
          </div>
          <p className="text-sm leading-relaxed">
            Supervisa la evolución real de reservas, ocupación por especialidad y médico, directorio
            de personas con citas y proyección de demanda para los próximos 7 días.
          </p>

          <div className="flex flex-wrap items-end gap-3 pt-2">
            <label className="text-xs font-semibold text-[#dcf6e9]">
              Horizonte
              <select
                aria-label="Horizonte de análisis"
                value={days}
                onChange={(e) => setDays(e.target.value as '14' | '30' | '60')}
                className="mt-1 block min-h-11 rounded-xl border border-[#a4ffd1]/40 bg-[#05322e] px-3 py-2 text-sm font-semibold text-white"
              >
                <option value="14">Últimos 14 días + agenda</option>
                <option value="30">Últimos 30 días + agenda</option>
                <option value="60">Últimos 60 días + agenda</option>
              </select>
            </label>

            <label className="text-xs font-semibold text-[#dcf6e9]">
              Especialidad
              <select
                aria-label="Filtrar por especialidad"
                value={specialty}
                onChange={(e) => setSpecialty(e.target.value)}
                className="mt-1 block min-h-11 rounded-xl border border-[#a4ffd1]/40 bg-[#05322e] px-3 py-2 text-sm font-semibold text-white"
              >
                <option value="">Todas las especialidades</option>
                {(data?.specialtiesCatalog ?? []).map((sp) => (
                  <option key={sp.code} value={sp.code}>
                    {sp.name}
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              onClick={() => void loadAnalytics()}
              disabled={loading}
              className="inline-flex min-h-11 items-center gap-2 rounded-full bg-[#a4ffd1] px-5 py-2.5 text-sm font-bold text-[#05332e] transition hover:bg-[#c6ffe2] disabled:opacity-60"
            >
              <Icon name="chart" className="h-4 w-4" />
              {loading ? 'Actualizando…' : 'Actualizar datos'}
            </button>
          </div>
        </div>
      </header>

      {error && (
        <div role="alert" className="text-sm font-medium">
          {error}
        </div>
      )}

      {loading && !data && (
        <div role="status" aria-live="polite" className="hra-surface text-sm text-[#40594e]">
          Calculando indicadores estadísticos y predicciones de demanda…
        </div>
      )}

      {data && (
        <>
          {/* KPI Row */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <article className="hra-surface space-y-1.5">
              <span className="hra-eyebrow">RESERVAS REGISTRADAS</span>
              <p className="font-display text-3xl font-extrabold text-[#073b35] tabular-nums">
                {data.kpis.totalBookings}
              </p>
              <p className="text-xs text-[#40594e]">
                <strong>{data.kpis.confirmedBookings}</strong> confirmadas ·{' '}
                <strong>{data.kpis.attendedBookings}</strong> atendidas ·{' '}
                <strong>{data.kpis.uniquePatients}</strong> pacientes únicos
              </p>
            </article>

            <article className="hra-surface space-y-1.5">
              <span className="hra-eyebrow">OCUPACIÓN DE CUPOS</span>
              <p className="font-display text-3xl font-extrabold text-[#075b56] tabular-nums">
                {data.kpis.occupancyRatePct}%
              </p>
              <p className="text-xs text-[#40594e]">
                <strong>{data.kpis.bookedSlots}</strong> ocupados de{' '}
                <strong>{data.kpis.totalSlots}</strong> ·{' '}
                <strong>{data.kpis.openUpcomingSlots}</strong> cupos próximos abiertos
              </p>
            </article>

            <article className="hra-surface space-y-1.5">
              <span className="hra-eyebrow">PREDICCIÓN +7 DÍAS</span>
              <div className="flex items-baseline gap-2">
                <p className="font-display text-3xl font-extrabold text-[#9a3412] tabular-nums">
                  {data.kpis.projectedNext7DaysTotal}
                </p>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                    data.kpis.trendDirection === 'UP'
                      ? 'bg-emerald-100 text-emerald-900'
                      : data.kpis.trendDirection === 'DOWN'
                        ? 'bg-amber-100 text-amber-900'
                        : 'bg-slate-100 text-slate-800'
                  }`}
                >
                  {data.kpis.trendDeltaPct >= 0 ? '+' : ''}
                  {data.kpis.trendDeltaPct}%
                </span>
              </div>
              <p className="text-xs text-[#40594e]">
                Promedio <strong>{data.forecastSummary.avgDailyDemand}/día</strong>
                {data.forecastSummary.peakDay
                  ? ` · Pico: ${data.forecastSummary.peakDay.dayLabel} ${formatShortDate(data.forecastSummary.peakDay.date)} (~${data.forecastSummary.peakDay.predicted})`
                  : ''}
              </p>
            </article>

            <article className="hra-surface space-y-1.5">
              <span className="hra-eyebrow">CAPACIDAD HOSPITALARIA</span>
              <p className="font-display text-3xl font-extrabold text-[#073b35] tabular-nums">
                {data.kpis.activePhysicians} médicos
              </p>
              <p className="text-xs text-[#40594e]">
                <strong>{data.kpis.activeSpecialties}</strong> especialidades activas ·{' '}
                <strong>{data.kpis.activeRooms}</strong> consultorios operativos
              </p>
            </article>
          </div>

          {/* Main Trend + 7-day Forecast Chart */}
          <section className="hra-surface space-y-5" aria-labelledby="trend-chart-heading">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <span className="hra-eyebrow">SERIE TEMPORAL Y PROYECCIÓN</span>
                <h2 id="trend-chart-heading" className="mt-1 text-xl font-bold text-[#073b35]">
                  Evolución diaria de citas y predicción a 7 días
                </h2>
              </div>
              <span className="rounded-full border border-[#075b56]/20 bg-[#edf7f2] px-3 py-1 text-xs font-semibold text-[#073b35]">
                Tendencia:{' '}
                {data.forecastSummary.trendDirection === 'UP'
                  ? 'Creciente'
                  : data.forecastSummary.trendDirection === 'DOWN'
                    ? 'Decreciente'
                    : 'Estable'}
              </span>
            </div>

            <TrendForecastChart
              dailySeries={data.dailySeries}
              forecastSeries={data.forecastSeries}
            />

            {/* Forecast Day Cards */}
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-7">
              {data.forecastSeries.map((day) => (
                <div
                  key={day.date}
                  className="rounded-2xl border border-[#073b35]/10 bg-[#faf9f5] p-3 text-center"
                >
                  <p className="text-xs font-bold text-[#075b56]">
                    {day.dayLabel} {formatShortDate(day.date)}
                  </p>
                  <p className="mt-1 font-display text-xl font-extrabold text-[#073b35] tabular-nums">
                    {day.predicted}
                  </p>
                  <p className="text-[11px] text-[#52675e] tabular-nums">
                    Rango {day.lowerBound}–{day.upperBound}
                  </p>
                </div>
              ))}
            </div>

            {/* Predictive Saturation Alerts */}
            {data.forecastSummary.saturationAlerts.length > 0 && (
              <div className="space-y-2.5 rounded-2xl border border-[#075b56]/15 bg-[#f4faf6] p-4">
                <h3 className="text-sm font-bold text-[#073b35]">
                  Alertas predictivas de capacidad por especialidad
                </h3>
                <ul className="grid grid-cols-1 gap-2 md:grid-cols-2">
                  {data.forecastSummary.saturationAlerts.map((alert) => (
                    <li
                      key={alert.specialtyCode}
                      className="flex items-start gap-2.5 rounded-xl border border-[#073b35]/10 bg-white p-3 text-xs"
                    >
                      <span
                        className={`mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold ${
                          alert.riskLevel === 'ALTO'
                            ? 'bg-rose-100 text-rose-900'
                            : alert.riskLevel === 'MEDIO'
                              ? 'bg-amber-100 text-amber-900'
                              : 'bg-emerald-100 text-emerald-900'
                        }`}
                      >
                        {alert.riskLevel}
                      </span>
                      <span className="leading-relaxed text-[#2e3d35]">{alert.recommendation}</span>
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-[#52675e]">{data.forecastSummary.methodologyNote}</p>
              </div>
            )}
          </section>

          {/* Asymmetric 7/5 Grid: Specialty Bars + Modality Donut & Status */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <section
              className="hra-surface space-y-4 lg:col-span-7"
              aria-labelledby="specialty-chart-heading"
            >
              <div>
                <span className="hra-eyebrow">DEMANDA Y CAPACIDAD</span>
                <h2 id="specialty-chart-heading" className="mt-1 text-xl font-bold text-[#073b35]">
                  Citas y ocupación por especialidad
                </h2>
              </div>

              <div className="space-y-3.5">
                {data.bySpecialty.map((sp) => {
                  const barWidth = Math.max(
                    4,
                    Math.round((sp.totalBookings / maxSpecialtyBookings) * 100),
                  );
                  return (
                    <div key={sp.code} className="space-y-1.5">
                      <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                        <span className="font-semibold text-[#073b35]">{sp.name}</span>
                        <span className="text-xs text-[#40594e] tabular-nums">
                          <strong className="text-[#073b35]">{sp.totalBookings}</strong> citas ·
                          Ocupación <strong>{sp.occupancyPct}%</strong> · +{sp.projected7d} est. 7d
                        </span>
                      </div>
                      <div className="h-3 w-full overflow-hidden rounded-full bg-[#edf3eb]">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-[#075b56] to-[#00a884] transition-all duration-300"
                          style={{ width: `${barWidth}%` }}
                        />
                      </div>
                      <p className="text-[11px] text-[#52675e] tabular-nums">
                        Confirmadas: {sp.confirmed} · Atendidas: {sp.attended} · Canceladas:{' '}
                        {sp.cancelled} · Cupos abiertos próximos: {sp.openUpcomingSlots}
                      </p>
                    </div>
                  );
                })}
              </div>
            </section>

            <section
              className="hra-surface space-y-6 lg:col-span-5"
              aria-labelledby="modality-chart-heading"
            >
              <div>
                <span className="hra-eyebrow">SEGMENTACIÓN</span>
                <h2 id="modality-chart-heading" className="mt-1 text-xl font-bold text-[#073b35]">
                  Modalidad, estados y canales
                </h2>
              </div>

              <ModalityDonut items={data.byModality} total={data.kpis.totalBookings} />

              <div className="space-y-2.5 border-t border-[#073b35]/10 pt-4">
                <h3 className="text-xs font-bold tracking-wider text-[#40594e] uppercase">
                  Distribución por estado
                </h3>
                {(
                  [
                    ['CONFIRMED', data.kpis.confirmedBookings],
                    ['ATTENDED', data.kpis.attendedBookings],
                    ['CANCELLED', data.kpis.cancelledBookings],
                    ['NO_SHOW', data.kpis.noShowBookings],
                  ] as const
                ).map(([st, count]) => {
                  const meta = STATE_META[st];
                  const share = data.kpis.totalBookings
                    ? Math.round((count / data.kpis.totalBookings) * 100)
                    : 0;
                  return (
                    <div key={st} className="space-y-1">
                      <div className="flex justify-between text-xs">
                        <span className="font-semibold text-[#073b35]">{meta.label}</span>
                        <span className="tabular-nums text-[#40594e]">
                          <strong>{count}</strong> ({share}%)
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-[#edf3eb]">
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${share}%`, backgroundColor: meta.barColor }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              {data.byChannel.length > 0 && (
                <div className="space-y-2 border-t border-[#073b35]/10 pt-4">
                  <h3 className="text-xs font-bold tracking-wider text-[#40594e] uppercase">
                    Canal de reserva
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    {data.byChannel.map((ch) => (
                      <span
                        key={ch.channel}
                        className="rounded-full border border-[#075b56]/20 bg-[#f4faf6] px-3 py-1 text-xs font-semibold text-[#073b35]"
                      >
                        {CHANNEL_LABELS[ch.channel] ?? ch.channel}: {ch.count} ({ch.pct}%)
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </section>
          </div>

          {/* Physician Workload Grid */}
          <section className="hra-surface space-y-4" aria-labelledby="physician-chart-heading">
            <div>
              <span className="hra-eyebrow">CARGA OPERATIVA POR PROFESIONAL</span>
              <h2 id="physician-chart-heading" className="mt-1 text-xl font-bold text-[#073b35]">
                Actividad por médico y consultorio
              </h2>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {data.byPhysician.map((ph) => (
                <div
                  key={`${ph.physicianName}-${ph.specialtyName}`}
                  className="space-y-2 rounded-2xl border border-[#073b35]/10 bg-[#faf9f5] p-4"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-display text-sm font-bold text-[#073b35]">
                        {ph.physicianName}
                      </p>
                      <p className="text-xs text-[#52675e]">{ph.specialtyName}</p>
                    </div>
                    <span className="rounded-full bg-[#d8e9de] px-2.5 py-0.5 text-xs font-bold text-[#073b35] tabular-nums">
                      {ph.totalBookings} citas
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-[#e3ebe4]">
                    <div
                      className="h-full rounded-full bg-[#075b56]"
                      style={{ width: `${Math.min(100, Math.max(4, ph.occupancyPct))}%` }}
                    />
                  </div>
                  <p className="text-[11px] text-[#52675e] tabular-nums">
                    Ocupación: <strong>{ph.occupancyPct}%</strong> · Confirmadas: {ph.confirmed} ·
                    Atendidas: {ph.attended} · Cupos: {ph.totalSlots}
                  </p>
                </div>
              ))}
            </div>
          </section>

          {/* Named Bookings Directory */}
          <section className="hra-surface space-y-4" aria-labelledby="bookings-directory-heading">
            <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
              <div>
                <span className="hra-eyebrow">DIRECTORIO NOMINAL DE RESERVAS</span>
                <h2
                  id="bookings-directory-heading"
                  className="mt-1 text-xl font-bold text-[#073b35]"
                >
                  Personas que reservaron citas ({filteredBookings.length})
                </h2>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <label className="sr-only" htmlFor="bookings-search-input">
                  Buscar por nombre, historia, especialidad o médico
                </label>
                <input
                  id="bookings-search-input"
                  type="search"
                  placeholder="Buscar nombre, médico o especialidad…"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="hra-field max-w-xs"
                />
                {(
                  [
                    ['ALL', 'Todas'],
                    ['CONFIRMED', 'Confirmadas'],
                    ['ATTENDED', 'Atendidas'],
                    ['CANCELLED', 'Canceladas'],
                  ] as const
                ).map(([st, label]) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStateFilter(st)}
                    className={`min-h-11 rounded-full px-3.5 text-xs font-semibold transition ${
                      stateFilter === st
                        ? 'bg-[#075b56] text-white'
                        : 'border border-[#073b35]/15 bg-[#faf9f5] text-[#073b35] hover:bg-[#d8e9de]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="hra-table-region">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Paciente</th>
                    <th scope="col">Especialidad</th>
                    <th scope="col">Médico y consultorio</th>
                    <th scope="col">Fecha y hora</th>
                    <th scope="col">Modalidad</th>
                    <th scope="col">Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredBookings.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="text-center text-sm text-[#52675e]">
                        No hay reservas que coincidan con el filtro aplicado.
                      </td>
                    </tr>
                  ) : (
                    filteredBookings.map((row) => {
                      const stMeta = STATE_META[row.state];
                      return (
                        <tr key={row.appointmentId}>
                          <td>
                            <div className="font-semibold text-[#073b35]">{row.patientName}</div>
                            <div className="text-xs text-[#52675e]">
                              {row.hraHistoryCode}
                              {row.accountEmail ? ` · ${row.accountEmail}` : ''}
                            </div>
                          </td>
                          <td className="font-medium text-[#173c38]">{row.specialtyName}</td>
                          <td>
                            <div className="text-sm font-medium text-[#073b35]">
                              {row.physicianName}
                            </div>
                            <div className="text-xs text-[#52675e]">
                              {row.roomCode} · {row.roomName}
                            </div>
                          </td>
                          <td className="whitespace-nowrap tabular-nums">
                            <div className="font-semibold text-[#073b35]">{row.localDate}</div>
                            <div className="text-xs text-[#52675e]">
                              {formatLimaTime(row.startsAt)} – {formatLimaTime(row.endsAt)}
                            </div>
                          </td>
                          <td>
                            <span className="rounded-full border border-[#075b56]/20 bg-[#f4faf6] px-2.5 py-0.5 text-xs font-semibold text-[#073b35]">
                              {MODALITY_META[row.modality]?.label ?? row.modality}
                            </span>
                          </td>
                          <td>
                            <span
                              className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${stMeta.badgeClass}`}
                            >
                              {stMeta.label}
                            </span>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </section>
  );
}
