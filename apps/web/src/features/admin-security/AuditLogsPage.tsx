import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../app/AuthContext';
import { ApiClientError, httpClient } from '../../shared/api/httpClient';
import { mfaButton, mfaInput } from '../mfa/MfaVerifyPage';

const actions = [
  'ACCOUNT_REGISTERED',
  'CONTACT_VERIFICATION_SENT',
  'CONTACT_VERIFIED',
  'CONTACT_VERIFICATION_FAILED',
  'LOGIN_SUCCEEDED',
  'LOGIN_FAILED',
  'ABUSE_LIMIT_TRIGGERED',
  'MFA_ENROLLMENT_STARTED',
  'MFA_ENROLLED',
  'MFA_VERIFICATION_SUCCEEDED',
  'MFA_VERIFICATION_FAILED',
  'MFA_RESET_BY_ADMIN',
  'SESSION_LOGGED_OUT',
  'SESSION_EXPIRED',
  'SESSIONS_REVOKED',
  'RECOVERY_REQUESTED',
  'RECOVERY_COMPLETED',
  'RECOVERY_FAILED',
  'AUTHORIZATION_DENIED',
  'ROLE_ASSIGNMENT_UPDATED',
  'ACCOUNT_STATUS_UPDATED',
  'HOSPITAL_RECORD_LINKED',
  'AUDIT_LOG_QUERIED',
  'BOOTSTRAP_ADMIN_CREATED',
  'PHYSICIAN_CREATED',
  'PHYSICIAN_UPDATED',
  'PHYSICIAN_AVAILABILITY_UPDATED',
  'SCHEDULING_POLICY_UPDATED',
  'SCHEDULE_PREPARED',
  'SCHEDULE_EDITED',
  'SCHEDULE_CAPACITY_UPDATED',
  'SCHEDULE_PUBLISHED',
  'SCHEDULE_WITHDRAWN',
  'SCHEDULE_RESUMED',
  'SCHEDULE_EXCEPTION_CREATED',
  'SCHEDULE_EXCEPTION_ENDED',
  'APPOINTMENT_CONFIRMED',
  'APPOINTMENT_CANCELLED',
  'APPOINTMENT_RESCHEDULED',
  'APPOINTMENT_OUTCOME_RECORDED',
  'APPOINTMENT_GRANT_CREATED',
  'APPOINTMENT_GRANT_REVOKED',
  'APPOINTMENT_IMPACT_OPENED',
  'APPOINTMENT_IMPACT_RESOLVED',
  'ESTABLISHMENT_UPDATED',
  'SPECIALTY_CREATED',
  'SPECIALTY_UPDATED',
  'SPECIALTY_DEACTIVATED',
  'SPECIALTY_REACTIVATED',
  'CONSULTATION_ROOM_CREATED',
  'CONSULTATION_ROOM_UPDATED',
  'CONSULTATION_ROOM_DEACTIVATED',
  'CONSULTATION_ROOM_REACTIVATED',
  'HOSPITAL_RECORD_CREATED',
  'HOSPITAL_RECORD_LOOKUP',
  'HOSPITAL_RECORD_CORRECTED',
  'SIS_COVERAGE_UPDATED',
  'NOTIFICATION_CONSENT_UPDATED',
] as const;
const outcomes = { SUCCESS: 'Éxito', DENIED: 'Denegado', FAILED: 'Fallido', BLOCKED: 'Bloqueado' };
const uuidPattern = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const formatter = new Intl.DateTimeFormat('es-PE', { dateStyle: 'medium', timeStyle: 'medium' });

interface AuditPageResult {
  items: {
    id: string;
    occurredAt: string;
    correlationId: string;
    actorAccountId: string | null;
    action: (typeof actions)[number];
    targetResource: string;
    targetId: string | null;
    outcome: keyof typeof outcomes;
    reasonCode: string | null;
  }[];
  nextCursor: string | null;
}

function AuditSearch() {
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
            <select className={mfaInput} name="action">
              <option value="">Todas</option>
              {actions.map((action) => (
                <option key={action}>{action}</option>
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
