import { createHash } from 'node:crypto';
import type { SealedProjection } from './report-seal.js';

const headings = [
  'entorno',
  'familia',
  'corte_utc',
  'zona',
  'desde',
  'hasta',
  'universo',
  'base_fecha',
  'filtros_efectivos',
  'indicador',
  'definicion',
  'valor',
  'unidad',
];

function quote(value: string | number) {
  const text = String(value);
  const safe =
    typeof value === 'string' && (/^[\s\p{Cc}]*[=+\-@]/u.test(text) || /^[ \f\v]*[\t\r]/.test(text))
      ? "'" + text
      : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function buildReportCsv(report: SealedProjection) {
  const rows: Array<Array<string | number>> = [headings];
  const fixed = [
    report.demo,
    report.family,
    report.cut,
    report.zone,
    report.period.from,
    report.period.to,
  ];
  function append(
    universe: string,
    group: { dateBasis: string; effectiveFilters: object },
    indicator: string,
    definition: string,
    value: number | null,
    unit = 'conteo',
  ) {
    rows.push([
      ...fixed,
      universe,
      group.dateBasis,
      JSON.stringify(group.effectiveFilters),
      indicator,
      definition,
      value ?? 'No aplica',
      unit,
    ]);
  }
  if (report.family === 'appointments') {
    const { appointments, cancellations, capacity, rescheduling } = report;
    for (const [state, amount] of Object.entries(appointments.values.states)) {
      append(
        'citas',
        appointments,
        state,
        'Citas en este estado en la ultima asignacion visible',
        amount,
      );
    }
    append(
      'citas',
      appointments,
      'total_visible',
      'Citas visibles con los filtros aplicados',
      appointments.values.visibleTotal,
    );
    append(
      'citas',
      appointments,
      'afectacion_abierta',
      'Citas visibles con afectacion abierta de la asignacion',
      appointments.values.openImpacted,
    );
    append(
      'cancelaciones',
      cancellations,
      'canceladas',
      'Citas canceladas antes de aplicar el filtro de estado',
      cancellations.values.cancelled,
    );
    append(
      'cancelaciones',
      cancellations,
      'total_base',
      'Citas antes de aplicar el filtro de estado',
      cancellations.values.baseTotal,
    );
    append(
      'cancelaciones',
      cancellations,
      'tasa',
      'Citas canceladas sobre el total base',
      cancellations.values.rate,
      'porcentaje',
    );
    append(
      'capacidad',
      capacity,
      'elegibles',
      'Cupos futuros publicados elegibles y sin supresion',
      capacity.values.eligible,
    );
    append(
      'capacidad',
      capacity,
      'ocupados',
      'Cupos elegibles ocupados por citas confirmadas',
      capacity.values.occupied,
    );
    append(
      'capacidad',
      capacity,
      'libres',
      'Cupos elegibles menos los ocupados',
      capacity.values.free,
    );
    append(
      'capacidad',
      capacity,
      'ocupados_fuera',
      'Cupos futuros ocupados fuera de los elegibles',
      capacity.values.occupiedOutsideEligible,
    );
    append(
      'capacidad',
      capacity,
      'tasa',
      'Cupos ocupados sobre cupos elegibles',
      capacity.values.rate,
      'porcentaje',
    );
    append(
      'reprogramaciones',
      rescheduling,
      'eventos',
      'Eventos confirmados registrados en el periodo',
      rescheduling.values.events,
    );
  } else {
    const group = report.referrals;
    const { states, attempts, ...values } = group.values;
    const definitions = {
      total: 'Referencias recibidas en la cohorte',
      historicallyScheduledReferrals: 'Referencias con programacion conciliada',
      historicallyCommittedAppointments: 'Citas historicas distintas con evidencia conciliada',
      activeConfirmedReferrals: 'Referencias con una cita confirmada conciliada',
      pendingReferrals: 'Referencias con al menos un intento pendiente',
      inconsistentReferrals: 'Referencias cuya evidencia no concilia',
    } as const;
    const universe = report.referralNotice;
    for (const [indicator, value] of Object.entries(values)) {
      append(universe, group, indicator, definitions[indicator as keyof typeof definitions], value);
    }
    for (const [state, value] of Object.entries(states)) {
      append(universe, group, state, 'Referencias en estado vigente', value);
    }
    for (const [state, value] of Object.entries(attempts)) {
      append(universe, group, 'intento_' + state, 'Intentos en estado durable', value);
    }
  }
  const body = Buffer.from(
    '\ufeff' + rows.map((row) => row.map(quote).join(',')).join('\r\n') + '\r\n',
  );
  if (body.length > 65_536) throw new Error('Report CSV exceeds its size budget.');
  return {
    body,
    count: rows.length - 1,
    disposition: 'attachment; filename="hra-demo-' + report.family + '.csv"',
    digest: 'sha-256=:' + createHash('sha256').update(body).digest('base64') + ':',
  };
}
