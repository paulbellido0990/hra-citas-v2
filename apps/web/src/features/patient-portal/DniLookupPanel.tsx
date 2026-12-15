import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiClientError } from '../../shared/api/httpClient';
import {
  createAttestationUuid,
  dniLookupApi,
  type DniLookupMatchedResponse,
  type DniLookupPurposeCode,
} from './dni-lookup.api';
import { formatDataSourceLabel, formatLimaDateTime } from './portal-status-labels';

export interface AppliedDniLookupData {
  syntheticDni: string;
  fullName: string;
  purposeCode: DniLookupPurposeCode;
  provenanceReceipt: string;
  expiresAt: string;
}

export interface SelectedRecordForCorrection {
  id: string;
  hraHistoryCode: string;
  maskedSyntheticDni: string;
  fullName: string;
}

export interface CoordinatedInvalidationSignal {
  epoch: number;
  reason: string;
}

interface DniLookupPanelProps {
  selectedRecord: SelectedRecordForCorrection | null;
  liveMode?: boolean;
  externalInvalidation?: CoordinatedInvalidationSignal | null;
  onApplyToCreate: (data: AppliedDniLookupData) => void;
  onApplyToCorrect: (data: AppliedDniLookupData & { recordId: string }) => void;
  onInvalidateApplied: () => void;
}

type PanelViewState =
  | { kind: 'IDLE' }
  | { kind: 'LOADING' }
  | {
      kind: 'MATCHED';
      data: DniLookupMatchedResponse;
      queriedDni: string;
      purposeCode: DniLookupPurposeCode;
    }
  | { kind: 'NOT_FOUND'; observedAt: string; institutionalNotice: string }
  | { kind: 'INVALIDATED'; message: string };

const PURPOSE_OPTIONS: ReadonlyArray<{ value: DniLookupPurposeCode; label: string }> = [
  { value: 'ADMISSION_NEW_RECORD', label: 'Alta administrativa de nuevo registro' },
  { value: 'ADMISSION_RECORD_CORRECTION', label: 'Corrección administrativa de registro' },
  {
    value: 'ADMISSION_IDENTITY_ASSISTANCE',
    label: 'Asistencia puntual de identidad (solo consulta)',
  },
];

const inputClass =
  'mt-1 block w-full min-h-11 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-sky-900 focus:outline-2 focus:outline-offset-1 focus:outline-sky-900';

const primaryBtnClass =
  'inline-flex min-h-11 items-center justify-center rounded-md bg-sky-900 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-900';

const secondaryBtnClass =
  'inline-flex min-h-11 items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-900 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-900';

function mapDniLookupError(cause: unknown): string {
  if (cause instanceof ApiClientError) {
    switch (cause.code) {
      case 'DNI_ABUSE_BLOCKED':
        return 'Se alcanzó el límite temporal de consultas DNI por actor (10 intentos / 15 min). Continúe con el registro manual.';
      case 'DNI_GLOBAL_QUOTA_EXCEEDED':
        return 'Se agotó el presupuesto diario institucional del adaptador DNI. Continúe con el registro manual.';
      case 'DNI_PROVIDER_QUOTA_EXCEEDED':
        return 'El proveedor reportó cuota agotada. Continúe con el registro manual.';
      case 'DNI_ADAPTER_TIMEOUT':
        return 'La consulta al adaptador DNI excedió el tiempo máximo. Continúe con el registro manual.';
      case 'DNI_ADAPTER_UNAVAILABLE':
      case 'RESOURCE_BUSY':
        return 'El adaptador DNI no está disponible temporalmente. Continúe con el registro manual.';
      case 'DNI_ADAPTER_INVALID_RESPONSE':
        return 'El adaptador devolvió una respuesta inválida o incompleta. Continúe con el registro manual.';
      case 'DNI_AUDIT_UNAVAILABLE':
        return 'No fue posible registrar la auditoría obligatoria; no se muestran resultados. Continúe con el registro manual.';
      default:
        return cause.message;
    }
  }
  return 'No fue posible consultar el adaptador DNI. Continúe con el registro manual.';
}

export function DniLookupPanel({
  selectedRecord,
  liveMode = false,
  externalInvalidation = null,
  onApplyToCreate,
  onApplyToCorrect,
  onInvalidateApplied,
}: DniLookupPanelProps) {
  const [dniInput, setDniInput] = useState('');
  const [purposeCode, setPurposeCode] = useState<DniLookupPurposeCode>('ADMISSION_NEW_RECORD');
  const [consentAttested, setConsentAttested] = useState(false);
  const [viewState, setViewState] = useState<PanelViewState>({ kind: 'IDLE' });
  const [errorMessage, setErrorMessage] = useState('');
  const [invalidateWarning, setInvalidateWarning] = useState('');

  // Strictly in-memory sequence counter to discard late/stale responses (OBS-011-15)
  const requestSeqRef = useRef(0);
  const prevSelectedRecordIdRef = useRef<string | null>(selectedRecord?.id ?? null);
  const lastExternalInvalidationEpochRef = useRef<number>(externalInvalidation?.epoch ?? 0);

  // AUD-011-04-R2: Coordinated invalidation initiated from create/correction forms
  useEffect(() => {
    if (!externalInvalidation) return;
    if (externalInvalidation.epoch === lastExternalInvalidationEpochRef.current) return;
    lastExternalInvalidationEpochRef.current = externalInvalidation.epoch;
    void triggerRemoteInvalidation(externalInvalidation.reason);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalInvalidation?.epoch]);

  // AUD-011-04-R1: Prevent cross-record application when the selected hospital record changes
  useEffect(() => {
    const nextId = selectedRecord?.id ?? null;
    if (prevSelectedRecordIdRef.current !== nextId) {
      prevSelectedRecordIdRef.current = nextId;
      if (
        (viewState.kind === 'MATCHED' && viewState.purposeCode === 'ADMISSION_RECORD_CORRECTION') ||
        (viewState.kind === 'LOADING' && purposeCode === 'ADMISSION_RECORD_CORRECTION')
      ) {
        void triggerRemoteInvalidation(
          'El resultado previo de corrección fue invalidado al cambiar el registro hospitalario seleccionado.',
        );
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedRecord?.id]);

  // Automatic in-memory expiration when effective expiresAt elapses (<= 5 min)
  useEffect(() => {
    if (viewState.kind !== 'MATCHED') return;
    const expiresMs = Date.parse(viewState.data.expiresAt);
    if (!Number.isFinite(expiresMs)) return;
    const remaining = expiresMs - Date.now();
    if (remaining <= 0) {
      setViewState({
        kind: 'INVALIDATED',
        message: 'La consulta puntual expiró (vigencia máxima 5 min) y fue limpiada de memoria.',
      });
      onInvalidateApplied();
      return;
    }
    const timer = window.setTimeout(() => {
      setViewState({
        kind: 'INVALIDATED',
        message: 'La consulta puntual expiró (vigencia máxima 5 min) y fue limpiada de memoria.',
      });
      onInvalidateApplied();
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [viewState, onInvalidateApplied]);

  async function triggerRemoteInvalidation(reasonMessage: string) {
    requestSeqRef.current += 1;
    onInvalidateApplied();
    setViewState({ kind: 'INVALIDATED', message: reasonMessage });
    setErrorMessage('');
    setInvalidateWarning('');
    try {
      await dniLookupApi.invalidate();
    } catch {
      setInvalidateWarning(
        'Los datos locales fueron limpiados, pero no se pudo confirmar la invalidación en el servidor.',
      );
    }
  }

  function handleDniChange(nextValue: string) {
    setDniInput(nextValue);
    // AUD-011-05: Reset punctual consent confirmation whenever the target DNI changes
    setConsentAttested(false);
    if (viewState.kind === 'MATCHED' || viewState.kind === 'LOADING') {
      void triggerRemoteInvalidation(
        'El resultado previo en memoria fue invalidado al cambiar el DNI sintético.',
      );
    }
  }

  function handlePurposeChange(nextPurpose: DniLookupPurposeCode) {
    setPurposeCode(nextPurpose);
    // AUD-011-05: Reset punctual consent confirmation whenever purpose changes
    setConsentAttested(false);
    if (viewState.kind === 'MATCHED' || viewState.kind === 'LOADING') {
      void triggerRemoteInvalidation(
        'El resultado previo en memoria fue invalidado al cambiar la finalidad administrativa.',
      );
    }
  }

  async function handleClear() {
    setDniInput('');
    setConsentAttested(false);
    await triggerRemoteInvalidation('Consulta DNI limpiada de la memoria local.');
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage('');
    setInvalidateWarning('');

    const trimmed = dniInput.trim();
    const dniRe = liveMode ? /^[0-9]{8}$/ : /^9[0-9]{7}$/;
    if (!dniRe.test(trimmed)) {
      setErrorMessage(
        liveMode
          ? 'Ingrese un DNI válido de 8 dígitos numéricos.'
          : 'Ingrese un único DNI sintético de 8 dígitos iniciando en 9.',
      );
      return;
    }
    if (!consentAttested) {
      setErrorMessage(
        liveMode
          ? 'Debe confirmar la constancia explícita de consentimiento (Ley N.° 29733) antes de cada consulta.'
          : 'Debe confirmar la constancia explícita sintética puntual antes de cada consulta.',
      );
      return;
    }

    // AUD-011-04-R1: Always clear any previously applied transient lookup data before a new lookup
    // so a subsequent NOT_FOUND or error cannot leave prior provider-derived names in the forms.
    onInvalidateApplied();
    // AUD-011-05: Consume punctual confirmation immediately upon submission (even if lookup fails)
    setConsentAttested(false);
    const seq = ++requestSeqRef.current;
    setViewState({ kind: 'LOADING' });

    try {
      const response = await dniLookupApi.lookup({
        syntheticDni: trimmed,
        purposeCode,
        consentAttestation: {
          attested: true,
          attestationId: createAttestationUuid(),
          basisType: 'SYNTHETIC_EXPLICIT_CONSENT',
          targetScope: 'SINGLE_DNI_LOOKUP',
        },
      });

      // Discard late response if another lookup, DNI change, purpose change, or clear happened
      if (seq !== requestSeqRef.current) {
        return;
      }

      if (response.status === 'NOT_FOUND') {
        setViewState({
          kind: 'NOT_FOUND',
          observedAt: response.observedAt,
          institutionalNotice: response.institutionalNotice,
        });
        return;
      }

      setViewState({
        kind: 'MATCHED',
        data: response,
        queriedDni: trimmed,
        purposeCode,
      });
    } catch (cause) {
      if (seq !== requestSeqRef.current) {
        return;
      }
      setViewState({ kind: 'IDLE' });
      setErrorMessage(mapDniLookupError(cause));
    }
  }

  // Preliminary UI guard only: masked last-4 match does NOT prove full DNI equality.
  // Backend authoritatively verifies exact immutable synthetic DNI match before accepting receipt.
  const canApplyToSelectedCorrection =
    viewState.kind === 'MATCHED' &&
    viewState.purposeCode === 'ADMISSION_RECORD_CORRECTION' &&
    selectedRecord !== null &&
    viewState.queriedDni.endsWith(selectedRecord.maskedSyntheticDni.slice(-4));

  return (
    <section
      aria-labelledby="dni-adapter-heading"
      className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="dni-adapter-heading" className="text-lg font-semibold text-slate-900">
            {liveMode
              ? 'Consulta puntual de DNI (apiperu.pe)'
              : 'Consulta puntual asistida de DNI sintético (Adaptador FastAPI — modo stub)'}
          </h2>
          <p className="mt-1 text-xs text-slate-700">
            {liveMode
              ? 'Uso administrativo puntual bajo Ley N.° 29733 (LPDP Perú). No sustituye validación presencial de identidad ni verificación SIS. Los resultados permanecen en memoria hasta 5 minutos.'
              : 'Uso administrativo puntual. No equivale a consulta oficial RENIEC, autenticación del titular ni verificación SIS. Los resultados permanecen solo en memoria hasta 5 minutos.'}
          </p>
        </div>
        <span
          className={
            liveMode
              ? 'inline-flex items-center rounded-md border border-[#075b56]/30 bg-[#edf3eb] px-2.5 py-1 text-xs font-semibold text-[#075b56]'
              : 'inline-flex items-center rounded-md border border-amber-700 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-950'
          }
        >
          {liveMode ? 'Modo en vivo · apiperu.pe' : 'Modo stub sintético'}
        </span>
      </div>

      <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-4 md:grid-cols-2" noValidate>
        <div>
          <label htmlFor="dni-adapter-input" className="block text-sm font-medium text-slate-900">
            {liveMode
              ? 'Número de DNI (8 dígitos)'
              : 'DNI sintético puntual (8 dígitos, inicia en 9)'}
          </label>
          <input
            id="dni-adapter-input"
            name="dniAdapterSyntheticDni"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            maxLength={8}
            value={dniInput}
            onChange={(e) => handleDniChange(e.target.value.replace(/\D/g, '').slice(0, 8))}
            className={inputClass}
            placeholder={liveMode ? '45678912' : '91000001'}
          />
        </div>

        <div>
          <label htmlFor="dni-adapter-purpose" className="block text-sm font-medium text-slate-900">
            Finalidad administrativa autorizada
          </label>
          <select
            id="dni-adapter-purpose"
            value={purposeCode}
            onChange={(e) => handlePurposeChange(e.target.value as DniLookupPurposeCode)}
            className={inputClass}
          >
            {PURPOSE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="md:col-span-2">
          <label
            htmlFor="dni-adapter-consent"
            className="flex min-h-11 cursor-pointer items-start gap-3 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm text-slate-900"
          >
            <input
              id="dni-adapter-consent"
              type="checkbox"
              checked={consentAttested}
              onChange={(e) => setConsentAttested(e.target.checked)}
              className="mt-1 h-4 w-4 shrink-0 rounded border-slate-400 text-[#075b56] focus:ring-2 focus:ring-[#075b56]"
            />
            <span>
              {liveMode
                ? 'Confirmo autorización expresa del titular (Ley N.° 29733) para esta única consulta administrativa de DNI.'
                : 'Confirmo constancia explícita sintética puntual para esta única consulta administrativa (requiere reconfirmación en cada envío; independiente del opt-in de notificaciones).'}
            </span>
          </label>
        </div>

        <div className="flex flex-wrap gap-3 md:col-span-2">
          <button type="submit" disabled={viewState.kind === 'LOADING'} className={primaryBtnClass}>
            {viewState.kind === 'LOADING'
              ? 'Consultando DNI...'
              : liveMode
                ? 'Consultar DNI'
                : 'Consultar DNI sintético'}
          </button>
          <button
            type="button"
            onClick={() => void handleClear()}
            disabled={viewState.kind === 'IDLE' && dniInput === ''}
            className={secondaryBtnClass}
          >
            Limpiar consulta
          </button>
        </div>
      </form>

      {errorMessage && (
        <div
          role="alert"
          aria-live="assertive"
          className="rounded-lg border border-red-700 bg-red-50 p-4 text-sm font-medium text-red-950"
        >
          {errorMessage}
        </div>
      )}

      {invalidateWarning && (
        <div
          role="alert"
          aria-live="assertive"
          className="rounded-lg border border-amber-700 bg-amber-50 p-4 text-sm font-medium text-amber-950"
        >
          {invalidateWarning}
        </div>
      )}

      {viewState.kind === 'INVALIDATED' && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-lg border border-slate-300 bg-slate-50 p-3 text-sm text-slate-900"
        >
          {viewState.message}
        </div>
      )}

      {viewState.kind === 'NOT_FOUND' && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-lg border border-amber-700 bg-amber-50 p-4 text-sm text-amber-950"
        >
          <p className="font-semibold">Sin coincidencia en el adaptador DNI sintético.</p>
          <p className="mt-1">
            Observado: {formatLimaDateTime(viewState.observedAt)}. Puede continuar normalmente con
            el alta manual sin depender del adaptador.
          </p>
          <p className="mt-1 text-xs">{viewState.institutionalNotice}</p>
        </div>
      )}

      {viewState.kind === 'MATCHED' && (
        <div
          role="status"
          aria-live="polite"
          data-testid="dni-lookup-matched-card"
          className="space-y-3 rounded-lg border border-emerald-700 bg-emerald-50 p-4 text-sm text-emerald-950"
        >
          <p className="font-semibold">Coincidencia sintética transitoria disponible</p>
          <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div>
              <dt className="text-xs font-semibold uppercase text-emerald-900">
                Nombre normalizado
              </dt>
              <dd className="font-medium">{viewState.data.normalizedIdentity.fullName}</dd>
            </div>
            <div>
              <dt className="text-xs font-semibold uppercase text-emerald-900">Procedencia</dt>
              <dd>{formatDataSourceLabel(viewState.data.dataSource)}</dd>
            </div>
            <div>
              <dt className="text-xs font-semibold uppercase text-emerald-900">Observado</dt>
              <dd>{formatLimaDateTime(viewState.data.observedAt)}</dd>
            </div>
            <div>
              <dt className="text-xs font-semibold uppercase text-emerald-900">
                Vigencia máxima en memoria
              </dt>
              <dd>{formatLimaDateTime(viewState.data.expiresAt)}</dd>
            </div>
          </dl>
          <p className="text-xs">{viewState.data.institutionalNotice}</p>

          {viewState.purposeCode === 'ADMISSION_NEW_RECORD' && (
            <div>
              <button
                type="button"
                className={primaryBtnClass}
                onClick={() =>
                  onApplyToCreate({
                    syntheticDni: viewState.queriedDni,
                    fullName: viewState.data.normalizedIdentity.fullName,
                    purposeCode: viewState.purposeCode,
                    provenanceReceipt: viewState.data.provenanceReceipt,
                    expiresAt: viewState.data.expiresAt,
                  })
                }
              >
                Usar resultado en formulario de alta
              </button>
            </div>
          )}

          {viewState.purposeCode === 'ADMISSION_RECORD_CORRECTION' && (
            <div>
              {canApplyToSelectedCorrection && selectedRecord ? (
                <button
                  type="button"
                  className={primaryBtnClass}
                  onClick={() =>
                    onApplyToCorrect({
                      recordId: selectedRecord.id,
                      syntheticDni: viewState.queriedDni,
                      fullName: viewState.data.normalizedIdentity.fullName,
                      purposeCode: viewState.purposeCode,
                      provenanceReceipt: viewState.data.provenanceReceipt,
                      expiresAt: viewState.data.expiresAt,
                    })
                  }
                >
                  Usar resultado en formulario de corrección ({selectedRecord.hraHistoryCode})
                </button>
              ) : (
                <p className="text-xs font-medium text-amber-950">
                  Consulte primero el registro hospitalario cuyo DNI inmutable coincide con esta
                  consulta para habilitar la aplicación al formulario de corrección.
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
