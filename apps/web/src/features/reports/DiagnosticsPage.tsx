import { useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '../../app/AuthContext';
import { ApiClientError, httpClient } from '../../shared/api/httpClient';
import { getChatbotMetrics, type ChatbotMetricsResponse } from '../chatbot/chatbot.api';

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
type ChatbotReading =
  { accountId: string; data: ChatbotMetricsResponse } | { accountId: string; error: string };

const denied = 'No tienes permiso para consultar el diagnóstico técnico.';
const time = new Intl.DateTimeFormat('es-PE', {
  timeZone: 'UTC',
  dateStyle: 'medium',
  timeStyle: 'long',
});
const rate = new Intl.NumberFormat('es-PE', { style: 'percent', maximumFractionDigits: 2 });
const integerFormat = new Intl.NumberFormat('es-PE');

function utcDateIso(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return d.toISOString().slice(0, 10);
}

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
  const [chatbotReading, setChatbotReading] = useState<ChatbotReading>();
  const [fromDate, setFromDate] = useState(() => utcDateIso(-6));
  const [toDate, setToDate] = useState(() => utcDateIso(0));
  const [appliedRange, setAppliedRange] = useState(() => ({
    fromDate: utcDateIso(-6),
    toDate: utcDateIso(0),
  }));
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

  useEffect(() => {
    if (!accountId) return;
    const abort = new AbortController();
    void getChatbotMetrics({
      fromDate: appliedRange.fromDate,
      toDate: appliedRange.toDate,
      limit: 50,
      signal: abort.signal,
    })
      .then((data) => {
        if (!abort.signal.aborted) setChatbotReading({ accountId, data });
      })
      .catch((error: unknown) => {
        if (abort.signal.aborted) return;
        const forbidden = error instanceof ApiClientError && [401, 403].includes(error.status);
        const badRange = error instanceof ApiClientError && [400, 422].includes(error.status);
        setChatbotReading({
          accountId,
          error: forbidden
            ? denied
            : badRange
              ? error.message || 'El rango de fechas debe ser válido y no exceder 31 días.'
              : 'No fue posible consultar las métricas del asistente de IA.',
        });
      });
    return () => abort.abort();
  }, [accountId, appliedRange, revision]);

  function handleRangeSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setChatbotReading(undefined);
    setAppliedRange({ fromDate, toDate });
  }

  const current = accountId && reading?.accountId === accountId ? reading : undefined;
  const metrics = current && 'data' in current ? current.data : undefined;
  const currentChatbot =
    accountId && chatbotReading?.accountId === accountId ? chatbotReading : undefined;
  const chatbotMetrics =
    currentChatbot && 'data' in currentChatbot ? currentChatbot.data : undefined;

  const chatbotTotals = chatbotMetrics?.items.reduce(
    (acc, item) => {
      acc.requests += item.requestCount;
      acc.toolCalls += item.toolCallCount;
      acc.weightedLatency += item.avgLatencyMs * item.requestCount;
      acc.tokens += item.promptTokens + item.outputTokens + item.thoughtsTokens;
      if (item.usageEstimated) acc.estimatedTurns += item.requestCount;
      else acc.verifiedTurns += item.requestCount;
      return acc;
    },
    {
      requests: 0,
      toolCalls: 0,
      weightedLatency: 0,
      tokens: 0,
      verifiedTurns: 0,
      estimatedTurns: 0,
    },
  );
  const avgChatbotLatency =
    chatbotTotals && chatbotTotals.requests > 0
      ? Math.round(chatbotTotals.weightedLatency / chatbotTotals.requests)
      : 0;

  return (
    <section className="space-y-6" aria-labelledby="diagnostics-title">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 id="diagnostics-title" className="text-2xl font-bold">
          Diagnóstico técnico
        </h1>
        {accountId && (
          <button
            type="button"
            className="hra-button"
            onClick={() => {
              setReading(undefined);
              setChatbotReading(undefined);
              setRevision((value) => value + 1);
            }}
          >
            Actualizar métricas
          </button>
        )}
      </div>
      {!current && (accountId || state.status === 'checking') && (
        <p role="status">Consultando métricas…</p>
      )}
      {!accountId && state.status !== 'checking' && <p role="alert">{denied}</p>}
      {current && 'error' in current && <p role="alert">{current.error}</p>}
      {metrics && (
        <>
          <dl className="grid gap-4 rounded-2xl border border-[#dde4dc] bg-[#f8faf6] p-4 sm:grid-cols-2">
            <div>
              <dt className="text-sm font-medium text-[#52675e]">Ventana UTC</dt>
              <dd className="mt-0.5 font-medium text-[#173c38]">
                {time.format(new Date(metrics.windowStart))} —{' '}
                {time.format(new Date(metrics.windowEnd))}
              </dd>
            </div>
            <div>
              <dt className="text-sm font-medium text-[#52675e]">Corte de lectura</dt>
              <dd className="mt-0.5 font-medium text-[#173c38]">
                <time dateTime={metrics.cut}>{time.format(new Date(metrics.cut))}</time>
              </dd>
            </div>
            <div>
              <dt className="text-sm font-medium text-[#52675e]">Inicio de la instancia</dt>
              <dd className="mt-0.5 font-medium text-[#173c38]">
                <time dateTime={metrics.startedAt}>{time.format(new Date(metrics.startedAt))}</time>
              </dd>
            </div>
            <div>
              <dt className="text-sm font-medium text-[#52675e]">Instancia</dt>
              <dd className="mt-0.5 break-all font-medium text-[#173c38]">{metrics.instance}</dd>
            </div>
          </dl>
          <ul className="grid gap-3 sm:grid-cols-2">
            {metrics.series.map((series) => (
              <li
                key={series.operation + '/' + series.method}
                className="min-w-0 rounded-2xl border border-[#dde4dc] bg-white p-4"
              >
                <h2 className="font-semibold text-[#173c38] [overflow-wrap:anywhere]">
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

      {accountId && (
        <section
          aria-labelledby="chatbot-metrics-title"
          className="space-y-4 border-t border-[#dde4dc] pt-6"
        >
          <div>
            <h2 id="chatbot-metrics-title" className="text-xl font-bold text-[#173c38]">
              Métricas del Asistente de IA (telemetría anonimizada)
            </h2>
            <p className="mt-1 text-sm text-[#52675e]">
              Agregados por intención, modo operativo y resultado sin datos personales ni contenido
              clínico (máximo 31 días UTC).
            </p>
          </div>

          <form
            onSubmit={handleRangeSubmit}
            className="grid gap-3 rounded-2xl border border-[#dde4dc] bg-[#f8faf6] p-4 sm:grid-cols-3 sm:items-end"
          >
            <label className="block text-sm font-medium text-[#173c38]">
              Desde (UTC)
              <input
                type="date"
                className="hra-field mt-1 block w-full"
                value={fromDate}
                max={toDate}
                onChange={(event) => setFromDate(event.target.value)}
                required
              />
            </label>
            <label className="block text-sm font-medium text-[#173c38]">
              Hasta (UTC)
              <input
                type="date"
                className="hra-field mt-1 block w-full"
                value={toDate}
                min={fromDate}
                onChange={(event) => setToDate(event.target.value)}
                required
              />
            </label>
            <button type="submit" className="hra-button-secondary w-full">
              Consultar asistente IA
            </button>
          </form>

          {!currentChatbot && <p role="status">Consultando métricas del asistente de IA…</p>}
          {currentChatbot && 'error' in currentChatbot && (
            <p
              role="status"
              className="rounded-xl border border-[#dde4dc] bg-[#f8faf6] p-3 text-sm"
            >
              {currentChatbot.error}
            </p>
          )}
          {chatbotMetrics && chatbotTotals && (
            <>
              <dl className="grid gap-3 sm:grid-cols-4">
                <div className="rounded-2xl border border-[#dde4dc] bg-[#f8faf6] p-3.5">
                  <dt className="text-xs font-medium text-[#52675e]">Turnos registrados</dt>
                  <dd className="mt-1 text-xl font-bold text-[#075b56]">
                    {integerFormat.format(chatbotTotals.requests)}
                  </dd>
                </div>
                <div className="rounded-2xl border border-[#dde4dc] bg-[#f8faf6] p-3.5">
                  <dt className="text-xs font-medium text-[#52675e]">Latencia promedio</dt>
                  <dd className="mt-1 text-xl font-bold text-[#075b56]">{avgChatbotLatency} ms</dd>
                </div>
                <div className="rounded-2xl border border-[#dde4dc] bg-[#f8faf6] p-3.5">
                  <dt className="text-xs font-medium text-[#52675e]">Tokens totales</dt>
                  <dd className="mt-1 text-xl font-bold text-[#075b56]">
                    {integerFormat.format(chatbotTotals.tokens)}
                  </dd>
                </div>
                <div className="rounded-2xl border border-[#dde4dc] bg-[#f8faf6] p-3.5">
                  <dt className="text-xs font-medium text-[#52675e]">Telemetría real / estimada</dt>
                  <dd className="mt-1 text-sm font-semibold text-[#173c38]">
                    {integerFormat.format(chatbotTotals.verifiedTurns)} reales ·{' '}
                    {integerFormat.format(chatbotTotals.estimatedTurns)} est.
                  </dd>
                </div>
              </dl>

              {chatbotMetrics.items.length === 0 ? (
                <p
                  role="status"
                  className="rounded-xl border border-[#dde4dc] bg-white p-4 text-sm"
                >
                  Sin actividad del asistente de IA registrada entre {chatbotMetrics.fromDate} y{' '}
                  {chatbotMetrics.toDate}.
                </p>
              ) : (
                <ul className="grid gap-3 sm:grid-cols-2">
                  {chatbotMetrics.items.map((item) => (
                    <li
                      key={`${item.metricDateUtc}-${item.intentCode}-${item.operationalMode}-${item.outcomeCode}-${String(item.usageEstimated)}`}
                      className="min-w-0 rounded-2xl border border-[#dde4dc] bg-white p-4"
                    >
                      <h3 className="font-semibold text-[#173c38] [overflow-wrap:anywhere]">
                        {item.metricDateUtc} · {item.intentCode} ({item.operationalMode})
                      </h3>
                      <dl className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1 text-sm">
                        <dt>Resultado</dt>
                        <dd>{item.outcomeCode}</dd>
                        <dt>Turnos</dt>
                        <dd>{integerFormat.format(item.requestCount)}</dd>
                        <dt>Herramientas</dt>
                        <dd>{integerFormat.format(item.toolCallCount)}</dd>
                        <dt>Latencia media</dt>
                        <dd>{item.avgLatencyMs} ms</dd>
                        <dt>Tokens entrada / salida</dt>
                        <dd>
                          {integerFormat.format(item.promptTokens)} /{' '}
                          {integerFormat.format(item.outputTokens)}
                        </dd>
                        <dt>Medición</dt>
                        <dd>{item.usageEstimated ? 'Estimada' : 'Verificada'}</dd>
                      </dl>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </section>
      )}
    </section>
  );
}
