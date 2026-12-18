import type {
  HospitalRecordDataSource,
  PortalAppointmentPreview,
  PortalReferralPreview,
} from './patient-portal.api';

export function formatDataSourceLabel(source: HospitalRecordDataSource, liveMode = false): string {
  switch (source) {
    case 'MANUAL_HRA':
      return 'Registro en Admisión HRA';
    case 'DEMO_SEED':
      return liveMode ? 'Registro institucional HRA' : 'Semilla sintética de demostración';
    case 'LEGACY_PRE_SPEC006':
      return liveMode ? 'Registro hospitalario HRA' : 'Registro sintético previo migrado';
    case 'DNI_ADAPTER_STUB':
      return liveMode ? 'Verificación DNI HRA' : 'Adaptador DNI sintético (modo stub)';
    case 'DNI_ADAPTER_SANDBOX':
      return 'Adaptador DNI (sandbox autorizado)';
    case 'DNI_ADAPTER_API_PERU':
      return 'Verificación DNI (API Perú)';
  }
}

export function formatLimaDateTime(value: string | null): string {
  if (!value) return 'Sin registro';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('es-PE', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'America/Lima',
  });
}

export function formatAppointmentStateLabel(state: PortalAppointmentPreview['state']): string {
  switch (state) {
    case 'CONFIRMED':
      return 'Cita confirmada';
    case 'CANCELLED':
      return 'Cita cancelada';
    case 'ATTENDED':
      return 'Cita atendida';
    case 'NO_SHOW':
      return 'Inasistencia registrada';
  }
}

export function formatReferralStateLabel(state: PortalReferralPreview['state']): string {
  switch (state) {
    case 'RECEIVED':
      return 'Referencia recibida';
    case 'IN_REVIEW':
      return 'Referencia en revisión';
    case 'OBSERVED':
      return 'Referencia observada';
    case 'ACCEPTED':
      return 'Referencia aceptada';
    case 'REJECTED':
      return 'Referencia rechazada';
    case 'CLOSED':
      return 'Referencia cerrada';
  }
}

export function formatReferralProgrammingLabel(item: PortalReferralPreview): {
  headline: string;
  explanation: string;
} {
  if (item.programming === 'PENDING_VERIFICATION') {
    return {
      headline: 'Programación pendiente de comprobación',
      explanation:
        'Existe un intento de programación en verificación; todavía no se muestra una cita ni ticket confirmados.',
    };
  }
  if (item.programming === 'CONFIRMED') {
    return {
      headline: 'Cita confirmada asociada a esta referencia',
      explanation: 'Ya cuentas con un cupo confirmado y ticket vigente para esta referencia.',
    };
  }
  if (item.programming === 'ATTENDED') {
    return {
      headline: 'Cita referida atendida',
      explanation: 'La cita asociada a esta referencia fue registrada como atendida.',
    };
  }
  if (item.programming === 'NO_SHOW') {
    return {
      headline: 'Inasistencia en cita referida',
      explanation: 'La cita asociada a esta referencia registró inasistencia.',
    };
  }
  if (item.state === 'ACCEPTED') {
    return {
      headline: 'Referencia aceptada — aún sin cita confirmada',
      explanation:
        'La aceptación de tu referencia no equivale a una cita confirmada; requiere programación asistida o confirmación posterior.',
    };
  }
  return {
    headline: `${formatReferralStateLabel(item.state)} — sin cita programada`,
    explanation: 'Consulta el detalle en Mis referencias para conocer los próximos pasos.',
  };
}
