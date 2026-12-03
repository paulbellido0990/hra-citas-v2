import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useAuth } from '../../app/AuthContext';
import { ApiClientError, httpClient } from '../../shared/api/httpClient';
import { ReportDownload } from './ReportDownload';
import { useReportDownloadState, type ReviewedReport } from './report-download-state';
import { useReportSearchError } from './report-search-error';

type Group = {
  dateBasis: string;
  effectiveFilters: Record<string, string>;
  values: Record<string, number | null>;
};
interface AppointmentResult {
  cut: string;
  zone: string;
  demo: string;
  period: { from: string; to: string };
  appointments: Omit<Group, 'values'> & {
    values: {
      states: Record<string, number>;
      visibleTotal: number;
      openImpacted: number;
    };
  };
  cancellations: Group;
  capacity: Group;
  rescheduling: Group;
}

interface CatalogPage {
  items: { code: string; label: string }[];
  nextOffset: number | null;
}

const periodBasis: Record<string, string> = {
  LAST_ASSIGNMENT_DATE: 'Fecha de la última asignación',
  SLOT_START_DATE: 'Fecha de inicio del cupo',
  EVENT_RECORDED_AT: 'Fecha de registro del evento',
};
const filterLabel: Record<string, string> = {
  specialty: 'Especialidad',
  state: 'Estado',
  modality: 'Modalidad',
};
const labels: Record<string, string> = {
  visibleTotal: 'Citas visibles',
  openImpacted: 'Citas con afectación abierta',
  CONFIRMED: 'Confirmadas',
  CANCELLED: 'Canceladas',
  ATTENDED: 'Atendidas',
  NO_SHOW: 'Inasistencias',
  cancelled: 'Citas canceladas',
  baseTotal: 'Total antes del filtro de estado',
  eligible: 'Cupos elegibles',
  occupied: 'Cupos ocupados',
  free: 'Cupos libres',
  occupiedOutsideEligible: 'Ocupaciones fuera de los cupos elegibles',
  events: 'Eventos de reprogramación',
};
const control = 'min-h-11 w-full rounded border border-slate-500 bg-white p-2';
const button = 'min-h-11 rounded bg-sky-900 px-4 text-white disabled:opacity-60';

function Indicator({
  title,
  group,
  rateLabel,
}: {
  title: string;
  group: Group;
  rateLabel?: string;
}) {
  return (
    <section
      aria-label={title}
      className="space-y-2 rounded-lg border border-slate-200 bg-white p-4"
    >
      <h2 className="text-lg font-semibold">{title}</h2>
      <p>{periodBasis[group.dateBasis]}</p>
      <p>Filtros aplicados</p>
      {Object.keys(group.effectiveFilters).length ? (
        <ul className="list-disc pl-5">
          {Object.entries(group.effectiveFilters).map(([key, value]) => (
            <li key={key}>
              {filterLabel[key]} · {value}
            </li>
          ))}
        </ul>
      ) : (
        <p>Sin filtros adicionales</p>
      )}
      <dl className="grid grid-cols-[1fr_auto] gap-2 text-sm">
        {Object.entries(group.values).map(([key, value]) => (
          <div key={key} className="contents">
            <dt>{key === 'rate' ? rateLabel : labels[key]}</dt>
            <dd>{value === null ? 'No aplica' : key === 'rate' ? value + ' %' : value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Search() {
  const [catalog, setCatalog] = useState<CatalogPage>();
  const [catalogError, setCatalogError] = useState(false);
  const [pendingCatalog, setPendingCatalog] = useState(false);
  const [revision, setRevision] = useState(0);
  const { reviewed, busy, stale, begin, finish, invalidate } =
    useReportDownloadState<AppointmentResult>();
  const result = reviewed?.report;
  const searchError = useReportSearchError();
  const resultsHeading = useRef<HTMLHeadingElement>(null);

  const laterCatalog = useRef<AbortController | null>(null);

  useEffect(() => {
    if (reviewed && !reviewed.signal.aborted) resultsHeading.current?.focus();
  }, [reviewed]);

  useEffect(() => {
    const abort = new AbortController();
    void httpClient
      .get<CatalogPage>('/admin/reports/appointments/filters/specialty', { signal: abort.signal })
      .then(({ data }) => {
        if (!abort.signal.aborted) setCatalog(data);
      })
      .catch(() => {
        if (!abort.signal.aborted) setCatalogError(true);
      });
    return () => {
      abort.abort();
      laterCatalog.current?.abort();
    };
  }, [revision]);

  async function loadMore() {
    if (!catalog || catalog.nextOffset === null || pendingCatalog) return;
    const abort = new AbortController();
    laterCatalog.current = abort;
    setPendingCatalog(true);
    try {
      const { data } = await httpClient.get<CatalogPage>(
        '/admin/reports/appointments/filters/specialty?offset=' + catalog.nextOffset,
        { signal: abort.signal },
      );
      if (!abort.signal.aborted)
        setCatalog({ items: [...catalog.items, ...data.items], nextOffset: data.nextOffset });
    } catch {
      if (!abort.signal.aborted) setCatalogError(true);
    } finally {
      if (!abort.signal.aborted) setPendingCatalog(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = new URLSearchParams();
    for (const [key, value] of new FormData(event.currentTarget))
      if (typeof value === 'string' && value) query.set(key, value);
    const signal = begin();
    searchError.clear();
    try {
      const { data } = await httpClient.get<Omit<ReviewedReport<AppointmentResult>, 'signal'>>(
        '/admin/reports/appointments?' + query,
        { signal },
      );
      finish(signal, data);
    } catch (cause) {
      if (!signal.aborted)
        searchError.show(
          cause,
          query,
          cause instanceof ApiClientError
            ? 'No fue posible consultar el reporte. ' + cause.message
            : 'No fue posible consultar el reporte. Inténtalo de nuevo.',
        );
    } finally {
      finish(signal);
    }
  }

  return (
    <>
      <form
        className="space-y-4"
        onSubmit={submit}
        onChange={(event) => {
          invalidate(true);
          searchError.clearCorrectedDateError(event.currentTarget);
        }}
      >
        <fieldset className="grid gap-3 sm:grid-cols-2">
          <legend className="mb-2 font-semibold">Filtros del reporte</legend>
          <label>
            Desde
            <input name="from" type="date" className={control} {...searchError.dateProps} />
          </label>
          <label>
            Hasta
            <input name="to" type="date" className={control} {...searchError.dateProps} />
          </label>
          <label>
            Especialidad
            <select name="specialty" className={control} disabled={!catalog}>
              <option value="">Todas</option>
              {catalog?.items.map(({ code, label }) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Estado
            <select name="state" className={control}>
              <option value="">Todos</option>
              {['CONFIRMED', 'CANCELLED', 'ATTENDED', 'NO_SHOW'].map((state) => (
                <option key={state} value={state}>
                  {labels[state]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Modalidad
            <select name="modality" className={control}>
              <option value="">Todas</option>
              <option value="SIS">SIS</option>
              <option value="PARTICULAR">Particular</option>
              <option value="REFERRED">Referencia</option>
            </select>
          </label>
        </fieldset>
        {catalog?.nextOffset != null && (
          <button
            type="button"
            className={button}
            onClick={() => void loadMore()}
            disabled={pendingCatalog || busy}
          >
            Cargar más especialidades
          </button>
        )}
        {catalogError && (
          <button
            type="button"
            className={button}
            onClick={() => {
              setCatalogError(false);
              setPendingCatalog(false);
              setRevision((value) => value + 1);
            }}
          >
            Reintentar catálogo
          </button>
        )}
        <button
          type="submit"
          className={button}
          disabled={busy || pendingCatalog || (!catalog && !catalogError)}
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
      {result && reviewed && (
        <div className="space-y-4">
          <h2 tabIndex={-1} ref={resultsHeading} className="text-lg font-semibold">
            Resultado del reporte
          </h2>
          {stale && <p role="status">Filtros modificados. Consulta de nuevo para descargar.</p>}
          <ReportDownload
            family="appointments"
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
          <p>{result.demo}</p>
          <dl className="text-sm">
            <dt>Período</dt>
            <dd>
              {result.period.from} a {result.period.to} ({result.zone})
            </dd>
            <dt>Corte del reporte</dt>
            <dd>
              <time dateTime={result.cut} className="[overflow-wrap:anywhere]">
                {result.cut}
              </time>
            </dd>
          </dl>
          {result.appointments.values.visibleTotal === 0 && (
            <p role="status">No hay citas para los filtros seleccionados.</p>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Indicator
              title="Citas"
              group={{
                ...result.appointments,
                values: {
                  ...result.appointments.values.states,
                  visibleTotal: result.appointments.values.visibleTotal,
                  openImpacted: result.appointments.values.openImpacted,
                },
              }}
            />
            <Indicator
              title="Cancelaciones"
              group={result.cancellations}
              rateLabel="Tasa de cancelación"
            />
            <Indicator title="Capacidad" group={result.capacity} rateLabel="Tasa de ocupación" />
            <Indicator title="Reprogramaciones" group={result.rescheduling} />
          </div>
        </div>
      )}
    </>
  );
}

export function AppointmentReportsPage() {
  const { state } = useAuth();
  const account =
    state.status === 'authenticated' && state.identity.authLevel === 'MFA_VERIFIED'
      ? state.identity.account
      : undefined;
  return (
    <section aria-labelledby="appointments-report-title" className="space-y-4">
      <h1 id="appointments-report-title" className="text-2xl font-bold">
        Reportes de citas
      </h1>
      {account ? (
        <Search key={account.id} />
      ) : state.status === 'checking' ? (
        <p role="status">Comprobando sesión…</p>
      ) : (
        <p role="alert">Se requiere una sesión con MFA y permiso de lectura de reportes.</p>
      )}
    </section>
  );
}
