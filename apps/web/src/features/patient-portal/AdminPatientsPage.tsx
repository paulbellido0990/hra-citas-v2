import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useOutletContext } from 'react-router';
import { useAuth } from '../../app/AuthContext';
import type { LayoutOutletContext } from '../../app/Layout';
import { ApiClientError } from '../../shared/api/httpClient';
import {
  DniLookupPanel,
  type AppliedDniLookupData,
  type CoordinatedInvalidationSignal,
} from './DniLookupPanel';
import { formatDataSourceLabel } from './portal-status-labels';
import {
  patientPortalApi,
  type AdminHospitalRecordResponse,
  type HospitalRecordCorrectionItem,
  type HospitalRecordCorrectionReason,
  type SisCoverageDisplayStatus,
} from './patient-portal.api';

const DATE_TIME_FMT = new Intl.DateTimeFormat('es-PE', {
  dateStyle: 'medium',
  timeStyle: 'short',
});

const SIS_OPTIONS: ReadonlyArray<{ value: SisCoverageDisplayStatus; label: string }> = [
  { value: 'SIS_UNVERIFIED', label: 'Estado SIS no verificado' },
  { value: 'SIS_SIMULATED_ELIGIBLE', label: 'SIS simulado elegible' },
  { value: 'SIS_SIMULATED_INELIGIBLE', label: 'No elegible en entorno sintético' },
];

const REASON_OPTIONS: ReadonlyArray<{ value: HospitalRecordCorrectionReason; label: string }> = [
  { value: 'NAME_TYPO_CORRECTION', label: 'Corrección tipográfica de nombre sintético' },
  {
    value: 'SIS_COVERAGE_VERIFICATION_UPDATE',
    label: 'Actualización administrativa de cobertura SIS simulada',
  },
  {
    value: 'ADMINISTRATIVE_DATA_CORRECTION',
    label: 'Corrección administrativa general de datos permitidos',
  },
];

const inputClass =
  'mt-1 block w-full min-h-11 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-sky-900 focus:outline-2 focus:outline-offset-1 focus:outline-sky-900';

const primaryBtnClass =
  'inline-flex min-h-11 items-center justify-center rounded-md bg-sky-900 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-900';

const secondaryBtnClass =
  'inline-flex min-h-11 items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-900 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-900';

function mapAdminError(cause: unknown): string {
  if (cause instanceof ApiClientError) {
    if (cause.status === 429) {
      return 'Se alcanzó temporalmente el límite de consultas puntuales por protección anti-abuso. Espere unos minutos antes de intentar nuevamente.';
    }
    if (cause.status === 401 || cause.status === 403) {
      return 'La sesión expiró o no cuenta con MFA, permiso o concesión vigente de Admisión HRA.';
    }
    if (cause.status === 404) {
      return 'No se encontró un registro hospitalario sintético con el criterio exacto ingresado.';
    }
    if (cause.code === 'VERSION_CONFLICT') {
      return 'El registro fue actualizado previamente. Vuelva a consultar el detalle antes de guardar otra corrección.';
    }
    if (cause.code === 'COVERAGE_PERIOD_CONFLICT') {
      return 'Existe una regla temporal SIS incompatible para este instante. Verifique el registro e intente más tarde.';
    }
    if (cause.code === 'NO_EFFECTIVE_CHANGE') {
      return 'No se detectaron cambios efectivos en el nombre ni en la cobertura SIS simulada.';
    }
    if (cause.code === 'DUPLICATE_SYNTHETIC_DNI' || cause.code === 'DUPLICATE_HRA_HISTORY_CODE') {
      return 'Ya existe un registro sintético con el DNI o código de historia HRA indicado.';
    }
    return cause.message;
  }
  return 'No fue posible completar la operación administrativa. Inténtelo nuevamente.';
}

export function AdminPatientsPage() {
  const outletContext = useOutletContext<LayoutOutletContext | null>();
  const liveMode = Boolean(outletContext?.liveMode);
  const { state } = useAuth();
  const isAuthorizedAdmin =
    state.status === 'authenticated' &&
    state.identity.authLevel === 'MFA_VERIFIED' &&
    state.identity.account.roles.includes('ADMISION_HRA');

  // Manual intake state
  const [dni, setDni] = useState('');
  const [historyCode, setHistoryCode] = useState('');
  const [fullName, setFullName] = useState('');
  const [initialSis, setInitialSis] = useState<SisCoverageDisplayStatus>('SIS_UNVERIFIED');
  const [appliedProvenance, setAppliedProvenance] = useState<AppliedDniLookupData | null>(null);
  const [appliedCorrectionProvenance, setAppliedCorrectionProvenance] = useState<
    (AppliedDniLookupData & { recordId: string }) | null
  >(null);
  const [invalidationSignal, setInvalidationSignal] =
    useState<CoordinatedInvalidationSignal | null>(null);

  // Exact lookup state
  const [lookupKind, setLookupKind] = useState<'SYNTHETIC_DNI' | 'HRA_HISTORY_CODE'>(
    'SYNTHETIC_DNI',
  );
  const [lookupValue, setLookupValue] = useState('');

  // Selected record + correction state
  const [record, setRecord] = useState<AdminHospitalRecordResponse | null>(null);
  const [editFullName, setEditFullName] = useState('');
  const [editSis, setEditSis] = useState<SisCoverageDisplayStatus>('SIS_UNVERIFIED');
  const [reasonCode, setReasonCode] =
    useState<HospitalRecordCorrectionReason>('NAME_TYPO_CORRECTION');
  const [corrections, setCorrections] = useState<HospitalRecordCorrectionItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);

  const handleApplyDniLookup = useCallback((data: AppliedDniLookupData) => {
    setDni(data.syntheticDni);
    setFullName(data.fullName);
    setAppliedProvenance(data);
    setStatusMessage(
      'Datos sintéticos normalizados aplicados al formulario de alta. Si edita el nombre manualmente se registrará como MANUAL_HRA.',
    );
    setErrorMessage('');
  }, []);

  const handleApplyToCorrect = useCallback(
    (data: AppliedDniLookupData & { recordId: string }) => {
      if (!record || record.id !== data.recordId) return;
      setEditFullName(data.fullName);
      setAppliedCorrectionProvenance(data);
      setStatusMessage(
        `Nombre normalizado aplicado al formulario de corrección de ${record.hraHistoryCode}. Si edita el nombre manualmente se registrará como MANUAL_HRA.`,
      );
      setErrorMessage('');
    },
    [record],
  );

  const handleInvalidateApplied = useCallback(() => {
    // AUD-011-04 / AUD-011-04-R2: Clear unedited provider-derived values on invalidation/expiration,
    // while preserving legitimate independent manual edits.
    setAppliedProvenance((prev) => {
      if (prev) {
        setFullName((current) => (current.trim() === prev.fullName ? '' : current));
      }
      return null;
    });
    setAppliedCorrectionProvenance((prev) => {
      if (prev && record && prev.recordId === record.id) {
        setEditFullName((current) =>
          current.trim() === prev.fullName ? record.fullName : current,
        );
      }
      return null;
    });
  }, [record]);

  const requestCoordinatedInvalidation = useCallback(
    (reason: string) => {
      handleInvalidateApplied();
      setInvalidationSignal((prev) => ({ epoch: (prev?.epoch ?? 0) + 1, reason }));
    },
    [handleInvalidateApplied],
  );

  // Feedback
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  // AUD-011-04-R1: Expire applied provenance in forms even if panel state changed independently
  useEffect(() => {
    if (!appliedProvenance) return;
    const expiresMs = Date.parse(appliedProvenance.expiresAt);
    if (!Number.isFinite(expiresMs)) return;
    const remaining = expiresMs - Date.now();
    if (remaining <= 0) {
      handleInvalidateApplied();
      return;
    }
    const timer = window.setTimeout(() => {
      handleInvalidateApplied();
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [appliedProvenance, handleInvalidateApplied]);

  useEffect(() => {
    if (!appliedCorrectionProvenance) return;
    const expiresMs = Date.parse(appliedCorrectionProvenance.expiresAt);
    if (!Number.isFinite(expiresMs)) return;
    const remaining = expiresMs - Date.now();
    if (remaining <= 0) {
      handleInvalidateApplied();
      return;
    }
    const timer = window.setTimeout(() => {
      handleInvalidateApplied();
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [appliedCorrectionProvenance, handleInvalidateApplied]);

  async function loadCorrections(recordId: string, cursor?: string) {
    const page = await patientPortalApi.listHospitalRecordCorrections(recordId, {
      cursor,
      limit: 10,
    });
    setCorrections((prev) => (cursor ? [...prev, ...page.items] : page.items));
    setNextCursor(page.nextCursor);
  }

  function applySelectedRecord(next: AdminHospitalRecordResponse) {
    setRecord(next);
    setEditFullName(next.fullName);
    setEditSis(next.sisCoverage.status);
    setAppliedCorrectionProvenance((prev) => (prev && prev.recordId === next.id ? prev : null));
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setStatusMessage('');
    setErrorMessage('');
    try {
      if (appliedProvenance && Date.parse(appliedProvenance.expiresAt) <= Date.now()) {
        // AUD-011-04: Never silently convert expired provider data into MANUAL_HRA
        requestCoordinatedInvalidation(
          'El resultado del adaptador DNI expiró y fue limpiado del panel y formulario.',
        );
        setErrorMessage(
          'El resultado del adaptador DNI expiró y fue limpiado; ingrese el nombre manualmente o realice una nueva consulta.',
        );
        return;
      }
      const canAttachProvenance =
        appliedProvenance !== null &&
        appliedProvenance.purposeCode === 'ADMISSION_NEW_RECORD' &&
        appliedProvenance.syntheticDni === dni.trim() &&
        appliedProvenance.fullName === fullName.trim() &&
        Date.now() < Date.parse(appliedProvenance.expiresAt);
      const created = await patientPortalApi.createSyntheticHospitalRecord({
        syntheticDni: dni,
        hraHistoryCode: historyCode,
        fullName,
        sisCoverageStatus: initialSis,
        ...(canAttachProvenance ? { provenanceReceipt: appliedProvenance.provenanceReceipt } : {}),
      });
      applySelectedRecord(created);
      setCorrections([]);
      setNextCursor(null);
      setDni('');
      setHistoryCode('');
      setFullName('');
      setInitialSis('SIS_UNVERIFIED');
      setAppliedProvenance(null);
      setStatusMessage(
        `Paciente sintético registrado correctamente con código ${created.hraHistoryCode}.`,
      );
    } catch (cause) {
      setErrorMessage(mapAdminError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function handleLookup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setStatusMessage('');
    setErrorMessage('');
    try {
      const found = await patientPortalApi.lookupSyntheticHospitalRecord({
        kind: lookupKind,
        value: lookupValue,
      });
      applySelectedRecord(found);
      await loadCorrections(found.id);
      setStatusMessage(`Registro puntual ${found.hraHistoryCode} consultado correctamente.`);
    } catch (cause) {
      setRecord(null);
      setAppliedCorrectionProvenance(null);
      setCorrections([]);
      setNextCursor(null);
      setErrorMessage(mapAdminError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function handleCorrect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!record) return;
    setBusy(true);
    setStatusMessage('');
    setErrorMessage('');
    try {
      if (
        appliedCorrectionProvenance &&
        Date.parse(appliedCorrectionProvenance.expiresAt) <= Date.now()
      ) {
        requestCoordinatedInvalidation(
          'El resultado del adaptador DNI para corrección expiró y fue limpiado del panel y formulario.',
        );
        setErrorMessage(
          'El resultado del adaptador DNI para corrección expiró y fue limpiado; ingrese el nombre manualmente o realice una nueva consulta.',
        );
        return;
      }
      const canAttachCorrectionProvenance =
        appliedCorrectionProvenance !== null &&
        appliedCorrectionProvenance.recordId === record.id &&
        appliedCorrectionProvenance.purposeCode === 'ADMISSION_RECORD_CORRECTION' &&
        appliedCorrectionProvenance.fullName === editFullName.trim() &&
        Date.now() < Date.parse(appliedCorrectionProvenance.expiresAt);

      const payload: {
        expectedVersion: number;
        reasonCode: HospitalRecordCorrectionReason;
        fullName?: string;
        sisCoverageStatus?: SisCoverageDisplayStatus;
        provenanceReceipt?: string;
      } = {
        expectedVersion: record.version,
        reasonCode,
      };
      if (editFullName.trim() !== record.fullName) {
        payload.fullName = editFullName;
      }
      if (editSis !== record.sisCoverage.status) {
        payload.sisCoverageStatus = editSis;
      }
      if (payload.fullName === undefined && payload.sisCoverageStatus === undefined) {
        payload.fullName = editFullName;
      }
      if (canAttachCorrectionProvenance && payload.fullName !== undefined) {
        payload.provenanceReceipt = appliedCorrectionProvenance.provenanceReceipt;
      }
      const updated = await patientPortalApi.correctSyntheticHospitalRecord(record.id, payload);
      setAppliedCorrectionProvenance(null);
      applySelectedRecord(updated);
      await loadCorrections(updated.id);
      setStatusMessage(
        `Corrección registrada correctamente (versión ${updated.version}) en ${updated.hraHistoryCode}.`,
      );
    } catch (cause) {
      setErrorMessage(mapAdminError(cause));
    } finally {
      setBusy(false);
    }
  }

  if (state.status === 'checking') {
    return (
      <section aria-labelledby="admin-patients-loading" className="space-y-4">
        <h1 id="admin-patients-loading" className="text-2xl font-bold text-slate-900">
          Gestión de pacientes sintéticos del HRA
        </h1>
        <p role="status" className="text-sm text-slate-700">
          Verificando sesión y credenciales de Admisión HRA...
        </p>
      </section>
    );
  }

  if (!isAuthorizedAdmin) {
    return (
      <section aria-labelledby="admin-patients-denied" className="space-y-4">
        <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
          <h1 id="admin-patients-denied" className="text-2xl font-bold text-slate-900">
            Acceso restringido a Admisión HRA con MFA
          </h1>
          <p className="mt-2 text-sm text-slate-700">
            Esta vista es exclusiva para personal autorizado de Admisión HRA con verificación MFA
            vigente y concesiones específicas.
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            <Link to="/login" className={primaryBtnClass}>
              Ir a inicio de sesión
            </Link>
            <Link to="/" className={secondaryBtnClass}>
              Volver al inicio
            </Link>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section aria-labelledby="admin-patients-heading" className="space-y-6">
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 id="admin-patients-heading" className="text-2xl font-bold text-slate-900">
            {liveMode ? 'Gestión de pacientes del HRA' : 'Gestión de pacientes sintéticos del HRA'}
          </h1>
          <span
            className={
              liveMode
                ? 'inline-flex items-center rounded-md border border-[#075b56]/30 bg-[#edf3eb] px-3 py-1 text-xs font-semibold text-[#075b56]'
                : 'inline-flex items-center rounded-md border border-amber-700 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-950'
            }
          >
            {liveMode
              ? 'Admisión en línea · Protección Ley N.° 29733'
              : 'Entorno sintético de prueba — Sin consulta externa oficial'}
          </span>
        </div>
        <p className="mt-2 text-sm leading-relaxed text-slate-700">
          {liveMode
            ? 'Registro administrativo de pacientes, consulta puntual de DNI mediante apiperu.pe con constancia auditable y actualización controlada de nombre completo y cobertura SIS.'
            : 'Registro manual sintético, consulta puntual protegida contra búsquedas masivas y corrección controlada limitada al nombre completo sintético y la cobertura SIS simulada. Esta etapa no consulta servicios externos oficiales (API Perú / SIS / REFCON) y no crea cuentas digitales automáticamente.'}
        </p>
        <div className="mt-4 flex flex-wrap gap-3 text-sm">
          <Link to="/admin/account-access" className={secondaryBtnClass}>
            Vinculación cuenta-registro
          </Link>
          <Link to="/admin/citas" className={secondaryBtnClass}>
            Citas asistidas
          </Link>
          <Link to="/admin/referencias/conformidades" className={secondaryBtnClass}>
            Programación referida asistida
          </Link>
        </div>
      </div>

      {statusMessage && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-lg border border-emerald-700 bg-emerald-50 p-4 text-sm font-medium text-emerald-950"
        >
          {statusMessage}
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          aria-live="assertive"
          className="rounded-lg border border-red-700 bg-red-50 p-4 text-sm font-medium text-red-950"
        >
          {errorMessage}
        </div>
      )}

      <DniLookupPanel
        liveMode={liveMode}
        selectedRecord={
          record
            ? {
                id: record.id,
                hraHistoryCode: record.hraHistoryCode,
                maskedSyntheticDni: record.maskedSyntheticDni,
                fullName: record.fullName,
              }
            : null
        }
        externalInvalidation={invalidationSignal}
        onApplyToCreate={handleApplyDniLookup}
        onApplyToCorrect={handleApplyToCorrect}
        onInvalidateApplied={handleInvalidateApplied}
      />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <form
          onSubmit={handleCreate}
          className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6"
          aria-labelledby="manual-intake-heading"
        >
          <h2 id="manual-intake-heading" className="text-lg font-semibold text-slate-900">
            {liveMode ? 'Alta administrativa de paciente' : 'Alta manual de paciente sintético'}
          </h2>
          <p className="text-xs text-slate-700">
            {liveMode
              ? 'El DNI y el código de historia HRA quedan inmutables tras el registro.'
              : 'El DNI sintético y el código de historia HRA quedan inmutables tras el registro.'}
          </p>

          <div>
            <label htmlFor="create-dni" className="block text-sm font-medium text-slate-900">
              {liveMode ? 'DNI (8 dígitos)' : 'DNI sintético (8 dígitos, inicia en 9)'}
            </label>
            <input
              id="create-dni"
              name="syntheticDni"
              type="text"
              required
              pattern={liveMode ? '^[0-9]{8}$' : '^9[0-9]{7}$'}
              maxLength={8}
              value={dni}
              onChange={(e) => {
                setDni(e.target.value.replace(/\D/g, '').slice(0, 8));
                if (appliedProvenance) {
                  // AUD-011-04-R2: Coordinated invalidation across create form, DniLookupPanel,
                  // and server (clears unedited name, hides MATCHED card, blocks re-apply,
                  // preserves manual edits, and surfaces remote invalidate failures).
                  requestCoordinatedInvalidation(
                    'El resultado del adaptador DNI fue invalidado al modificar el DNI en el formulario de alta.',
                  );
                }
              }}
              className={inputClass}
              placeholder={liveMode ? '45678912' : '90001234'}
            />
          </div>

          <div>
            <label htmlFor="create-history" className="block text-sm font-medium text-slate-900">
              {liveMode ? 'Código de historia HRA' : 'Código de historia HRA sintético'}
            </label>
            <input
              id="create-history"
              name="hraHistoryCode"
              type="text"
              required
              maxLength={32}
              value={historyCode}
              onChange={(e) => setHistoryCode(e.target.value)}
              className={inputClass}
              placeholder={liveMode ? 'HRA-2026-0001' : 'HRA-SYN-1234'}
            />
          </div>

          <div>
            <label htmlFor="create-name" className="block text-sm font-medium text-slate-900">
              {liveMode ? 'Nombre completo' : 'Nombre completo sintético'}
            </label>
            <input
              id="create-name"
              name="fullName"
              type="text"
              required
              minLength={3}
              maxLength={160}
              value={fullName}
              onChange={(e) => {
                setFullName(e.target.value);
                setAppliedProvenance(null);
              }}
              className={inputClass}
              placeholder={liveMode ? 'María Elena Quispe Huamán' : 'Persona Sintética Ejemplo HRA'}
            />
          </div>

          <div>
            <label htmlFor="create-sis" className="block text-sm font-medium text-slate-900">
              {liveMode ? 'Cobertura SIS inicial' : 'Cobertura SIS simulada inicial'}
            </label>
            <select
              id="create-sis"
              name="sisCoverageStatus"
              value={initialSis}
              onChange={(e) => setInitialSis(e.target.value as SisCoverageDisplayStatus)}
              className={inputClass}
            >
              {SIS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {liveMode && opt.value === 'SIS_SIMULATED_ELIGIBLE'
                    ? 'SIS elegible'
                    : liveMode && opt.value === 'SIS_SIMULATED_INELIGIBLE'
                      ? 'No elegible SIS'
                      : opt.label}
                </option>
              ))}
            </select>
          </div>

          <button type="submit" disabled={busy} className={primaryBtnClass}>
            {liveMode ? 'Registrar paciente' : 'Registrar paciente sintético'}
          </button>
        </form>

        <form
          onSubmit={handleLookup}
          className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6"
          aria-labelledby="exact-lookup-heading"
        >
          <h2 id="exact-lookup-heading" className="text-lg font-semibold text-slate-900">
            Consulta puntual protegida
          </h2>
          <p className="text-xs text-slate-700">
            Solo coincidencia exacta (sin listados masivos ni comodines). Sujeta a auditoría y cuota
            anti-abuso compartida por operador.
          </p>

          <div>
            <label htmlFor="lookup-kind" className="block text-sm font-medium text-slate-900">
              Criterio exacto
            </label>
            <select
              id="lookup-kind"
              name="kind"
              value={lookupKind}
              onChange={(e) =>
                setLookupKind(e.target.value as 'SYNTHETIC_DNI' | 'HRA_HISTORY_CODE')
              }
              className={inputClass}
            >
              <option value="SYNTHETIC_DNI">
                {liveMode ? 'DNI exacto' : 'DNI sintético exacto'}
              </option>
              <option value="HRA_HISTORY_CODE">Código de historia HRA exacto</option>
            </select>
          </div>

          <div>
            <label htmlFor="lookup-value" className="block text-sm font-medium text-slate-900">
              Valor exacto
            </label>
            <input
              id="lookup-value"
              name="value"
              type="text"
              required
              maxLength={32}
              value={lookupValue}
              onChange={(e) => setLookupValue(e.target.value)}
              className={inputClass}
              placeholder={
                lookupKind === 'SYNTHETIC_DNI'
                  ? liveMode
                    ? '45678912'
                    : '90000001'
                  : liveMode
                    ? 'HRA-2026-0001'
                    : 'HRA-SYN-0001'
              }
            />
          </div>

          <button type="submit" disabled={busy} className={primaryBtnClass}>
            Consultar registro puntual
          </button>
        </form>
      </div>

      {record && (
        <div className="space-y-6 rounded-xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              {liveMode
                ? 'Detalle del registro hospitalario'
                : 'Detalle del registro hospitalario sintético'}
            </h2>
            <dl className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <dt className="text-xs font-semibold text-slate-700 uppercase">
                  {liveMode ? 'Nombre completo' : 'Nombre sintético'}
                </dt>
                <dd className="mt-1 text-sm font-medium text-slate-900 break-words">
                  {record.fullName}
                </dd>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <dt className="text-xs font-semibold text-slate-700 uppercase">
                  Historia HRA (inmutable)
                </dt>
                <dd className="mt-1 text-sm font-medium text-slate-900 break-all">
                  {record.hraHistoryCode}
                </dd>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <dt className="text-xs font-semibold text-slate-700 uppercase">
                  {liveMode ? 'DNI (inmutable)' : 'DNI sintético (inmutable)'}
                </dt>
                <dd className="mt-1 text-sm font-medium text-slate-900">
                  {record.maskedSyntheticDni}
                </dd>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <dt className="text-xs font-semibold text-slate-700 uppercase">
                  Cobertura SIS simulada
                </dt>
                <dd className="mt-1 text-sm font-semibold text-sky-900">
                  {record.sisCoverage.label}
                </dd>
                <dd className="mt-1 text-xs text-slate-700">
                  {record.sisCoverage.simulationDisclaimer}
                </dd>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <dt className="text-xs font-semibold text-slate-700 uppercase">
                  Procedencia y captura original
                </dt>
                <dd className="mt-1 text-sm text-slate-900">
                  {formatDataSourceLabel(record.dataSource, liveMode)} ·{' '}
                  {DATE_TIME_FMT.format(new Date(record.dataRecordedAt))}
                </dd>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <dt className="text-xs font-semibold text-slate-700 uppercase">
                  Versión y vínculo de cuenta
                </dt>
                <dd className="mt-1 text-sm text-slate-900">
                  Versión {record.version} ·{' '}
                  {record.hasLinkedAccount ? 'Cuenta digital vinculada' : 'Sin vínculo de cuenta'}
                </dd>
              </div>
            </dl>
          </div>

          <form
            onSubmit={handleCorrect}
            className="space-y-4 border-t border-slate-200 pt-5"
            aria-labelledby="controlled-correction-heading"
          >
            <h3
              id="controlled-correction-heading"
              className="text-base font-semibold text-slate-900"
            >
              Corrección controlada (solo nombre y cobertura SIS simulada)
            </h3>
            <p className="text-xs text-slate-700">
              {liveMode
                ? `El DNI (${record.maskedSyntheticDni}) y el código de historia (${record.hraHistoryCode}) son inmutables y no se modifican tras el alta. Las citas, tickets y referencias consolidadas permanecen intactas.`
                : `El DNI sintético (${record.maskedSyntheticDni}) y el código de historia (${record.hraHistoryCode}) son inmutables y no se modifican tras el alta manual. Las citas, tickets y referencias consolidadas permanecen intactas.`}
            </p>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="edit-name" className="block text-sm font-medium text-slate-900">
                  {liveMode ? 'Nuevo nombre completo' : 'Nuevo nombre completo sintético'}
                </label>
                <input
                  id="edit-name"
                  type="text"
                  minLength={3}
                  maxLength={160}
                  value={editFullName}
                  onChange={(e) => {
                    setEditFullName(e.target.value);
                    setAppliedCorrectionProvenance(null);
                  }}
                  className={inputClass}
                />
              </div>

              <div>
                <label htmlFor="edit-sis" className="block text-sm font-medium text-slate-900">
                  Nueva cobertura SIS simulada
                </label>
                <select
                  id="edit-sis"
                  value={editSis}
                  onChange={(e) => setEditSis(e.target.value as SisCoverageDisplayStatus)}
                  className={inputClass}
                >
                  {SIS_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="edit-reason" className="block text-sm font-medium text-slate-900">
                Motivo administrativo obligatorio
              </label>
              <select
                id="edit-reason"
                value={reasonCode}
                onChange={(e) => setReasonCode(e.target.value as HospitalRecordCorrectionReason)}
                className={inputClass}
              >
                {REASON_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <button type="submit" disabled={busy} className={primaryBtnClass}>
              Guardar corrección controlada
            </button>
          </form>

          <div className="border-t border-slate-200 pt-5">
            <h3 className="text-base font-semibold text-slate-900">Historial de correcciones</h3>
            {corrections.length === 0 ? (
              <p className="mt-2 text-sm text-slate-700">
                Este registro sintético aún no registra correcciones administrativas posteriores.
              </p>
            ) : (
              <ul className="mt-3 space-y-2">
                {corrections.map((item) => (
                  <li
                    key={item.id}
                    className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-800"
                  >
                    <p className="font-semibold text-slate-900">
                      #{item.sequence} · {item.reasonCode} · Campos: {item.changedFields.join(', ')}
                    </p>
                    <p className="mt-1 text-xs text-slate-700">
                      Fecha: {DATE_TIME_FMT.format(new Date(item.occurredAt))} · Procedencia:{' '}
                      {formatDataSourceLabel(item.dataSource)}
                      {item.sisStatusAfter ? ` · SIS → ${item.sisStatusAfter}` : ''}
                    </p>
                  </li>
                ))}
              </ul>
            )}
            {nextCursor && (
              <div className="mt-3">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void loadCorrections(record.id, nextCursor)}
                  className={secondaryBtnClass}
                >
                  Cargar más correcciones
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      <section
        aria-labelledby="admin-assisted-links-heading"
        className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6"
      >
        <h2 id="admin-assisted-links-heading" className="text-lg font-semibold text-slate-900">
          Accesos operativos asistidos acotados
        </h2>
        <p className="text-sm leading-relaxed text-slate-700">
          Toda acción asistida exige MFA vigente, alcance explícito y conformidad vigente del
          titular cuando corresponde. Admisión HRA nunca puede suplantar al titular ni alterar su
          opt-in de notificaciones informativas.
        </p>
        <nav aria-label="Flujos asistidos relacionados" className="flex flex-wrap gap-2">
          <Link to="/admin/account-access" className={secondaryBtnClass}>
            Vinculación de cuentas y registros
          </Link>
          <Link to="/admin/citas" className={secondaryBtnClass}>
            Citas asistidas con conformidad vigente
          </Link>
          <Link to="/admin/referencias/conformidades" className={secondaryBtnClass}>
            Programación referida con conformidad
          </Link>
        </nav>
      </section>
    </section>
  );
}
