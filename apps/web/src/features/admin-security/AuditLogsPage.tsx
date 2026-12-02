import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../app/AuthContext';
import { ApiClientError, httpClient } from '../../shared/api/httpClient';
import { mfaButton, mfaInput } from '../mfa/MfaVerifyPage';

const outcomes = { SUCCESS: 'Éxito', DENIED: 'Denegado', FAILED: 'Fallido', BLOCKED: 'Bloqueado' };
const uuidPattern = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const formatter = new Intl.DateTimeFormat('es-PE', { dateStyle: 'medium', timeStyle: 'medium' });

interface AuditPageResult {
  items: {
    id: string;
    occurredAt: string;
    correlationId: string;
    actorAccountId: string | null;
    action: string;
    targetResource: string;
    targetId: string | null;
    outcome: keyof typeof outcomes;
    reasonCode: string | null;
  }[];
  nextCursor: string | null;
}

function AuditSearch() {
  const [catalog, setCatalog] = useState<{ actions: string[] } | { error: string }>();
  const [catalogVersion, setCatalogVersion] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void httpClient
      .get<{ actions: string[] }>('/admin/audit-logs/actions', { signal: controller.signal })
      .then(({ data }) => {
        if (!controller.signal.aborted) setCatalog(data);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const denied = error instanceof ApiClientError && [401, 403].includes(error.status);
        setCatalog({
          error: denied
            ? 'Ya no tienes permiso para consultar las acciones de auditoría.'
            : 'No pudimos consultar las acciones de auditoría.',
        });
      });
    return () => controller.abort();
  }, [catalogVersion]);

  const [result, setResult] = useState<AuditPageResult>();
  const [filters, setFilters] = useState(new URLSearchParams());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const resultsHeading = useRef<HTMLHeadingElement>(null);
  const inFlight = useRef(false);

  async function search(query: URLSearchParams) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    setResult(undefined);
    resultsHeading.current?.focus();
    try {
      const response = await httpClient.get<AuditPageResult>('/admin/audit-logs?' + query);
      setResult(response.data);
    } catch (cause) {
      setError(
        cause instanceof ApiClientError && (cause.status === 401 || cause.status === 403)
          ? 'La sesión expiró o ya no tienes permiso para consultar la bitácora.'
          : cause instanceof ApiClientError && cause.status === 400
            ? 'Revisa los filtros o inicia una búsqueda nueva.'
            : 'No pudimos consultar la bitácora. Inténtalo de nuevo.',
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    const query = new URLSearchParams();
    for (const [field, value] of new FormData(event.currentTarget)) {
      if (typeof value !== 'string' || !value.trim()) continue;
      if (field === 'from' || field === 'to') {
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) {
          setResult(undefined);
          setError('Revisa las fechas de búsqueda.');
          return;
        }
        query.set(field, date.toISOString());
      } else {
        query.set(field, value.trim());
      }
    }
    setFilters(query);
    void search(query);
  }

  return (
    <>
      {!catalog && <p role="status">Consultando acciones de auditoría…</p>}
      {catalog && 'error' in catalog && (
        <div>
          <p role="alert">{catalog.error}</p>
          <button
            type="button"
            className={mfaButton}
            onClick={() => {
              setCatalog(undefined);
              setCatalogVersion((value) => value + 1);
            }}
          >
            Reintentar la consulta de acciones
          </button>
        </div>
      )}
      <form onSubmit={submit} className="space-y-4">
        <fieldset disabled={busy} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <legend className="mb-2 font-semibold">Filtros</legend>
          <label className="block">
            Desde (hora local)
            <input className={mfaInput} name="from" type="datetime-local" />
          </label>
          <label className="block">
            Hasta (hora local)
            <input className={mfaInput} name="to" type="datetime-local" />
          </label>
          <label className="block">
            Identificador de la cuenta del actor
            <input
              className={mfaInput}
              name="actorAccountId"
              pattern={uuidPattern}
              maxLength={36}
            />
          </label>
          <label className="block">
            Identificador de correlación
            <input className={mfaInput} name="correlationId" pattern={uuidPattern} maxLength={36} />
          </label>
          <label className="block">
            Acción
            <select
              aria-label="Acción"
              className={mfaInput}
              name="action"
              disabled={!catalog || !('actions' in catalog)}
            >
              <option value="">Todas</option>
              {catalog &&
                'actions' in catalog &&
                catalog.actions.map((action) => (
                  <option key={action} value={action}>
                    {action}
                  </option>
                ))}
            </select>
          </label>
          <label className="block">
            Resultado
            <select className={mfaInput} name="outcome">
              <option value="">Todos</option>
              {Object.entries(outcomes).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            Resultados por página
            <input
              className={mfaInput}
              name="limit"
              type="number"
              min={1}
              max={100}
              defaultValue={50}
            />
          </label>
        </fieldset>
        <button className={mfaButton} disabled={busy}>
          Buscar eventos
        </button>
      </form>

      <section aria-labelledby="audit-results" className="space-y-3">
        <h2 ref={resultsHeading} tabIndex={-1} id="audit-results" className="text-lg font-semibold">
          Resultados
        </h2>
        <p role="status">
          {busy
            ? 'Consultando la bitácora…'
            : result &&
              (result.items.length === 0
                ? 'No se encontraron eventos.'
                : 'Eventos en esta página: ' + result.items.length)}
        </p>
        {error && <p role="alert">{error}</p>}
        {result && result.items.length > 0 && (
          <ul aria-label="Eventos de auditoría" className="space-y-3">
            {result.items.map((entry) => (
              <li
                key={entry.id}
                className="min-w-0 rounded-lg border border-slate-300 bg-white p-4"
              >
                <h3 className="font-semibold break-all">{entry.action}</h3>
                {entry.outcome === 'SUCCESS' &&
                  /^(SCHEDULE_|SCHEDULING_POLICY_|PHYSICIAN_)/.test(entry.action) && (
                    <Link
                      className="inline-flex min-h-11 items-center text-sky-900 underline"
                      to={'/admin/programacion/auditoria/' + entry.id}
                    >
                      Ver evidencia de programación
                    </Link>
                  )}
                <dl className="mt-2 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
                  <div>
                    <dt>Fecha y hora local</dt>
                    <dd>
                      <time dateTime={entry.occurredAt}>
                        {formatter.format(new Date(entry.occurredAt))}
                      </time>
                    </dd>
                  </div>
                  <div>
                    <dt>Resultado</dt>
                    <dd>{outcomes[entry.outcome]}</dd>
                  </div>
                  <div>
                    <dt>Identificador del evento</dt>
                    <dd className="break-all">{entry.id}</dd>
                  </div>
                  <div>
                    <dt>Correlación</dt>
                    <dd className="break-all">{entry.correlationId}</dd>
                  </div>
                  <div>
                    <dt>Cuenta del actor</dt>
                    <dd className="break-all">{entry.actorAccountId ?? 'Sin cuenta'}</dd>
                  </div>
                  <div>
                    <dt>Recurso</dt>
                    <dd className="break-all">{entry.targetResource}</dd>
                  </div>
                  <div>
                    <dt>Identificador del recurso</dt>
                    <dd className="break-all">{entry.targetId ?? 'No aplica'}</dd>
                  </div>
                  <div>
                    <dt>Código de motivo</dt>
                    <dd className="break-all">{entry.reasonCode ?? 'No aplica'}</dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        )}
        {result?.nextCursor && (
          <button
            className={mfaButton}
            type="button"
            onClick={() => {
              const next = new URLSearchParams(filters);
              next.set('cursor', result.nextCursor!);
              void search(next);
            }}
          >
            Página siguiente
          </button>
        )}
      </section>
    </>
  );
}

export function AuditLogsPage() {
  const { state } = useAuth();
  const account =
    state.status === 'authenticated' &&
    state.identity.authLevel === 'MFA_VERIFIED' &&
    state.identity.account.roles.includes('ADMIN_SEGURIDAD')
      ? state.identity.account
      : undefined;

  return (
    <section className="mx-auto max-w-3xl space-y-4" aria-labelledby="audit-title">
      <h1 id="audit-title" className="text-2xl font-bold">
        Bitácora de auditoría
      </h1>
      {account ? (
        <AuditSearch key={account.id} />
      ) : state.status === 'checking' ? (
        <p role="status">Comprobando la sesión…</p>
      ) : (
        <p>Acceso reservado a administración de seguridad con MFA verificado.</p>
      )}
      <Link to="/login" className="inline-flex min-h-11 items-center text-sky-900 underline">
        Volver a sesión
      </Link>
    </section>
  );
}
