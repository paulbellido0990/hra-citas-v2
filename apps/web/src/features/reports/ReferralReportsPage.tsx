import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useAuth } from '../../app/AuthContext';
import { ApiClientError, httpClient } from '../../shared/api/httpClient';
import { ReportDownload } from './ReportDownload';
import { useReportDownloadState, type ReviewedReport } from './report-download-state';
import { useReportSearchError } from './report-search-error';

type Option = { code: string; label: string };
type CatalogPage = { items: Option[]; nextOffset: number | null };
type Dimension = 'origin' | 'specialty';
type Catalogs = Record<Dimension, CatalogPage>;
type ReferralResult = {
  cut: string;
  zone: string;
  demo: string;
  referralNotice: string;
  period: { from: string; to: string };
  referrals: {
    dateBasis: 'REFERRAL_RECEIVED_AT';
    effectiveFilters: Partial<Record<Dimension | 'state', string>>;
    values: {
      total: number;
      states: Record<string, number>;
      attempts: Record<string, number>;
      historicallyScheduledReferrals: number;
      historicallyCommittedAppointments: number;
      activeConfirmedReferrals: number;
      pendingReferrals: number;
      inconsistentReferrals: number;
    };
  };
};

const dimensionLabels = { origin: 'Origen', specialty: 'Especialidad', state: 'Estado' };
const states = {
  RECEIVED: 'Recibida',
  IN_REVIEW: 'En revisión',
  OBSERVED: 'Observada',
  ACCEPTED: 'Aceptada',
  REJECTED: 'Rechazada',
  CLOSED: 'Cerrada',
};
const attempts = {
  PENDING: 'Pendiente',
  COMMITTED: 'Consolidado',
  NOT_COMMITTED: 'No consolidado',
};
const control = 'min-h-11 w-full rounded border border-slate-500 bg-white p-2';
const button = 'min-h-11 rounded bg-sky-900 px-4 text-white disabled:opacity-60';
const root = '/admin/reports/referrals';

async function catalogPage(dimension: Dimension, signal: AbortSignal, offset = 0) {
  return (
    await httpClient.get<CatalogPage>(root + '/filters/' + dimension + '?offset=' + offset, {
      signal,
    })
  ).data;
}

function Summary({ report }: { report: ReferralResult }) {
  const { values, effectiveFilters } = report.referrals;
  const labels = [
    ['Referencias recibidas', values.total],
    ['Referencias con programación conciliada', values.historicallyScheduledReferrals],
    ['Citas históricas conciliadas', values.historicallyCommittedAppointments],
    ['Referencias con cita confirmada', values.activeConfirmedReferrals],
    ['Referencias con intento pendiente', values.pendingReferrals],
    ['Referencias con evidencia inconsistente', values.inconsistentReferrals],
  ] as const;
  return (
    <section
      aria-labelledby="referral-summary"
      className="min-w-0 space-y-4 rounded-lg border bg-white p-4"
    >
      <h2 id="referral-summary" className="text-lg font-semibold">
        Referencias recibidas
      </h2>
      <p>{report.demo}</p>
      <p>{report.referralNotice}</p>
      <p>Fecha de recepción en {report.zone}</p>
      <p>
        Período {report.period.from} a {report.period.to}
      </p>
      <p>
        Corte del reporte{' '}
        <time dateTime={report.cut} className="[overflow-wrap:anywhere]">
          {report.cut}
        </time>
      </p>
      <h3 className="font-semibold">Filtros aplicados</h3>
      {Object.keys(effectiveFilters).length ? (
        <ul className="list-disc pl-5">
          {Object.entries(effectiveFilters).map(([key, value]) => (
            <li key={key}>
              {dimensionLabels[key as keyof typeof dimensionLabels]} · {value}
            </li>
          ))}
        </ul>
      ) : (
        <p>Sin filtros adicionales</p>
      )}
      {values.total === 0 && (
        <p role="status">No hay referencias para los filtros seleccionados.</p>
      )}
      <p>
        Los intentos pendientes y la evidencia inconsistente pueden quedar sin programación
        conciliada.
      </p>
      <dl className="grid grid-cols-[1fr_auto] gap-2">
        {labels.map(([label, value]) => (
          <div key={label} className="contents">
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <h3 className="font-semibold">Estados de referencias</h3>
      <dl className="grid grid-cols-[1fr_auto] gap-2">
        {Object.entries(states).map(([code, label]) => (
          <div key={code} className="contents">
            <dt>{label}</dt>
            <dd>{values.states[code]}</dd>
          </div>
        ))}
      </dl>
      <h3 className="font-semibold">Intentos de programación</h3>
      <dl className="grid grid-cols-[1fr_auto] gap-2">
        {Object.entries(attempts).map(([code, label]) => (
          <div key={code} className="contents">
            <dt>{label}</dt>
            <dd>{values.attempts[code]}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function ReferralSearch() {
  const [catalogs, setCatalogs] = useState<Catalogs>();
  const searchError = useReportSearchError();
  const resultsHeading = useRef<HTMLHeadingElement>(null);

  const [catalogError, setCatalogError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [catalogWork, setCatalogWork] = useState<AbortController>();
  const { reviewed, stale, busy, begin, finish, invalidate } =
    useReportDownloadState<ReferralResult>();

  useEffect(() => {
    if (reviewed && !reviewed.signal.aborted) resultsHeading.current?.focus();
  }, [reviewed]);

  useEffect(() => {
    const abort = new AbortController();
    void (async () => {
      try {
        const specialty = await catalogPage('specialty', abort.signal);
        const origin = await catalogPage('origin', abort.signal);
        if (!abort.signal.aborted) setCatalogs({ specialty, origin });
      } catch {
        if (!abort.signal.aborted) setCatalogError(true);
      }
    })();
    return () => abort.abort();
  }, [revision]);
  useEffect(() => () => catalogWork?.abort(), [catalogWork]);

  async function more(dimension: Dimension) {
    const catalog = catalogs?.[dimension];
    if (!catalogs || !catalog || catalog.nextOffset === null || catalogBusy || busy) return;
    const abort = new AbortController();
    setCatalogWork(abort);
    setCatalogBusy(true);
    try {
      const data = await catalogPage(dimension, abort.signal, catalog.nextOffset);
      if (!abort.signal.aborted)
        setCatalogs({
          ...catalogs,
          [dimension]: { items: [...catalog.items, ...data.items], nextOffset: data.nextOffset },
        });
    } catch {
      if (!abort.signal.aborted) setCatalogError(true);
    } finally {
      if (!abort.signal.aborted) setCatalogBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const filter = new URLSearchParams();
    for (const [name, value] of new FormData(event.currentTarget))
      if (typeof value === 'string' && value) filter.set(name, value);
    const signal = begin();
    searchError.clear();
    try {
      const { data } = await httpClient.get<Omit<ReviewedReport<ReferralResult>, 'signal'>>(
        root + '?' + filter,
        { signal },
      );
      finish(signal, data);
    } catch (cause) {
      if (!signal.aborted)
        searchError.show(
          cause,
          filter,
          cause instanceof ApiClientError ? cause.message : 'No fue posible consultar el reporte.',
        );
    } finally {
      finish(signal);
    }
  }

  return (
    <>
      <form
        className="space-y-3"
        onChange={(event) => {
          invalidate(true);
          searchError.clearCorrectedDateError(event.currentTarget);
        }}
        onSubmit={submit}
      >
        <fieldset className="grid gap-4 sm:grid-cols-2">
          <legend className="mb-2 font-semibold">Filtros del reporte</legend>
          <label>
            Desde
            <input name="from" type="date" className={control} {...searchError.dateProps} />
          </label>
          <label>
            Hasta
            <input name="to" type="date" className={control} {...searchError.dateProps} />
          </label>
          {(['origin', 'specialty'] as const).map((dimension) => (
            <div key={dimension} className="space-y-2">
              <label>
                {dimensionLabels[dimension]}
                <select name={dimension} className={control} disabled={!catalogs}>
                  <option value="">Todos</option>
                  {catalogs?.[dimension].items.map(({ code, label }) => (
                    <option key={code} value={code}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              {catalogs?.[dimension].nextOffset != null && (
                <button
                  type="button"
                  className={button}
                  disabled={catalogBusy || busy}
                  onClick={() => void more(dimension)}
                >
                  Cargar más opciones de {dimensionLabels[dimension].toLowerCase()}
                </button>
              )}
            </div>
          ))}
          <label>
            Estado
            <select name="state" className={control}>
              <option value="">Todos</option>
              {Object.entries(states).map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </fieldset>
        {!catalogs && !catalogError && <p role="status">Consultando opciones…</p>}
        {catalogError && (
          <div className="space-y-2">
            <p role="alert">No fue posible cargar las opciones de filtro.</p>
            <button
              type="button"
              className={button}
              onClick={() => {
                setCatalogError(false);
                setCatalogs(undefined);
                setRevision((value) => value + 1);
              }}
            >
              Reintentar opciones
            </button>
          </div>
        )}
        <button
          type="submit"
          className={button}
          disabled={busy || catalogBusy || (!catalogs && !catalogError)}
        >
          Consultar reporte
        </button>
      </form>
      {busy && <p role="status">Consultando reporte…</p>}
      {searchError.error && (
        <p role="alert" tabIndex={-1} {...searchError.summaryProps}>
          {searchError.error}
        </p>
      )}
      {reviewed && (
        <>
          <h2 tabIndex={-1} ref={resultsHeading} className="text-lg font-semibold">
            Resultado del reporte
          </h2>
          {stale && <p role="status">Filtros modificados. Consulta de nuevo para descargar.</p>}
          <ReportDownload
            family="referrals"
            seal={reviewed.exportSeal}
            reportSignal={reviewed.signal}
            onRejected={(status) => {
              const accessLost = status === 401 || status === 403;
              invalidate(false, accessLost);
              if (accessLost)
                searchError.showGeneral(
                  'No fue posible descargar el CSV. Vuelve a consultar el reporte.',
                );
            }}
          />
          <Summary report={reviewed.report} />
        </>
      )}
    </>
  );
}

export function ReferralReportsPage() {
  const { state } = useAuth();
  const account =
    state.status === 'authenticated' && state.identity.authLevel === 'MFA_VERIFIED'
      ? state.identity.account
      : undefined;
  return (
    <section aria-labelledby="referrals-report-title" className="space-y-4">
      <h1 id="referrals-report-title" className="text-2xl font-bold">
        Reportes de referencias
      </h1>
      {account ? (
        <ReferralSearch key={account.id} />
      ) : state.status === 'checking' ? (
        <p role="status">Comprobando sesión…</p>
      ) : (
        <p role="alert">Se requiere una sesión con MFA y permiso de lectura de reportes.</p>
      )}
    </section>
  );
}
