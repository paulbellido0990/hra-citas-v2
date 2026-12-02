import { useEffect, useState } from 'react';
import { useAuth } from '../../app/AuthContext';
import { ApiClientError, httpClient } from '../../shared/api/httpClient';

interface MetricSeries {
  operation: string;
  method: string;
  completed: number;
  success: number;
  expected: number;
  technicalFailures: number;
  technicalFailureRate: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
  latencyCensored: boolean;
  saturated: boolean;
}

interface MetricsWindow {
  instance: string;
  startedAt: string;
  windowStart: string;
  windowEnd: string;
  cut: string;
  series: MetricSeries[];
}

type Reading = { accountId: string; data: MetricsWindow } | { accountId: string; error: string };

const denied = 'No tienes permiso para consultar el diagnóstico técnico.';
const time = new Intl.DateTimeFormat('es-PE', {
  timeZone: 'UTC',
  dateStyle: 'medium',
  timeStyle: 'long',
});
const rate = new Intl.NumberFormat('es-PE', { style: 'percent', maximumFractionDigits: 2 });

function percentile(value: number | null, series: MetricSeries) {
  if (value !== null) return value + ' ms';
  if (series.saturated) return 'Sin medición por saturación';
  if (series.latencyCensored) return '60 000 ms o más';
  return 'Sin muestras';
}

export function DiagnosticsPage() {
  const { state } = useAuth();
  const accountId =
    state.status === 'authenticated' && state.identity.authLevel === 'MFA_VERIFIED'
      ? state.identity.account.id
      : undefined;
  const [reading, setReading] = useState<Reading>();
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!accountId) return;
    const abort = new AbortController();
    void httpClient
      .get<MetricsWindow>('/admin/observability/metrics', { signal: abort.signal })
      .then(({ data }) => {
        if (!abort.signal.aborted) setReading({ accountId, data });
      })
      .catch((error: unknown) => {
        if (abort.signal.aborted) return;
        const forbidden = error instanceof ApiClientError && [401, 403].includes(error.status);
        setReading({
          accountId,
          error: forbidden ? denied : 'No fue posible consultar las métricas.',
        });
      });
    return () => abort.abort();
  }, [accountId, revision]);

  const current = accountId && reading?.accountId === accountId ? reading : undefined;
  const metrics = current && 'data' in current ? current.data : undefined;
  return (
    <section className="space-y-5" aria-labelledby="diagnostics-title">
      <h1 id="diagnostics-title" className="text-2xl font-bold">
        Diagnóstico técnico
      </h1>
      {accountId && (
        <button
          type="button"
          className="min-h-11 rounded-md bg-sky-900 px-4 text-white"
          onClick={() => {
            setReading(undefined);
            setRevision((value) => value + 1);
          }}
        >
          Actualizar métricas
        </button>
      )}
      {!current && (accountId || state.status === 'checking') && (
        <p role="status">Consultando métricas…</p>
      )}
      {!accountId && state.status !== 'checking' && <p role="alert">{denied}</p>}
      {current && 'error' in current && <p role="alert">{current.error}</p>}
      {metrics && (
        <>
          <dl className="grid gap-4 rounded-lg border border-slate-200 bg-white p-4 sm:grid-cols-2">
            <div>
              <dt>Ventana UTC</dt>
              <dd>
                {time.format(new Date(metrics.windowStart))} —{' '}
                {time.format(new Date(metrics.windowEnd))}
              </dd>
            </div>
            <div>
              <dt>Corte de lectura</dt>
              <dd>
                <time dateTime={metrics.cut}>{time.format(new Date(metrics.cut))}</time>
              </dd>
            </div>
            <div>
              <dt>Inicio de la instancia</dt>
              <dd>
                <time dateTime={metrics.startedAt}>{time.format(new Date(metrics.startedAt))}</time>
              </dd>
            </div>
            <div>
              <dt>Instancia</dt>
              <dd className="break-all">{metrics.instance}</dd>
            </div>
          </dl>
          <ul className="grid gap-3 sm:grid-cols-2">
            {metrics.series.map((series) => (
              <li
                key={series.operation + '/' + series.method}
                className="min-w-0 rounded-lg border border-slate-200 bg-white p-4"
              >
                <h2 className="font-semibold [overflow-wrap:anywhere]">
                  {series.operation} · {series.method}
                </h2>
                <dl className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1 text-sm">
                  <dt>Completadas</dt>
                  <dd>{series.completed}</dd>
                  <dt>Éxitos</dt>
                  <dd>{series.success}</dd>
                  <dt>Rechazos esperados</dt>
                  <dd>{series.expected}</dd>
                  <dt>Fallos técnicos</dt>
                  <dd>{series.technicalFailures}</dd>
                  <dt>Tasa de fallos</dt>
                  <dd>
                    {series.technicalFailureRate === null
                      ? 'Sin medición'
                      : rate.format(series.technicalFailureRate / 100)}
                  </dd>
                  <dt>Percentil 50</dt>
                  <dd>{percentile(series.p50Ms, series)}</dd>
                  <dt>Percentil 95</dt>
                  <dd>{percentile(series.p95Ms, series)}</dd>
                </dl>
                {series.latencyCensored && <p className="mt-2 text-sm">Latencia censurada</p>}
                {series.saturated && <p className="mt-2 text-sm">Contadores saturados</p>}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
