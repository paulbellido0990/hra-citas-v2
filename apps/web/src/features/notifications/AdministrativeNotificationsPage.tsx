import { useCallback, useEffect, useState } from 'react';
import { Link, useOutletContext } from 'react-router';
import type { LayoutOutletContext } from '../../app/Layout';
import { useAuth } from '../../app/AuthContext';
import { ApiClientError } from '../../shared/api/httpClient';
import {
  notificationsApi,
  type NotificationAcceptanceCertainty,
  type NotificationReason,
  type NotificationStartCertainty,
  type NotificationState,
  type NotificationType,
  type NotificationView,
} from './notifications.api';

const STATE_LABELS: Record<NotificationState, string> = {
  PENDING: 'Pendiente',
  PROCESSING: 'En procesamiento',
  RETRY_WAIT: 'En espera de reintento',
  ACCEPTED: 'Aceptada (captura DEMO)',
  SUPPRESSED: 'Suprimida',
  EXPIRED: 'Expirada',
  FAILED_FINAL: 'Fallo definitivo',
  UNCERTAIN: 'Resultado incierto',
};

const TYPE_LABELS: Record<NotificationType, string> = {
  CONFIRMATION: 'Confirmación de reserva',
  REMINDER: 'Recordatorio',
  RESCHEDULED: 'Reprogramación',
  IMPACT: 'Afectación de agenda',
  CANCELLED: 'Cancelación',
};

const START_CERTAINTY_LABELS: Record<NotificationStartCertainty, string> = {
  CONFIRMED: 'Confirmado',
  NOT_STARTED: 'No iniciado',
  UNKNOWN: 'Desconocido',
};

const ACCEPTANCE_CERTAINTY_LABELS: Record<NotificationAcceptanceCertainty, string> = {
  ACCEPTED: 'Aceptada',
  NOT_COMMITTED: 'No confirmada',
  UNKNOWN: 'Desconocida',
};

const REASON_LABELS: Record<NotificationReason, string> = {
  NONE: 'Sin observación',
  CONSENT_INELIGIBLE: 'Consentimiento no vigente o revocado',
  ACCOUNT_INELIGIBLE: 'Cuenta no elegible',
  CONTACT_CHANGED: 'Contacto modificado o no verificado',
  LINK_CHANGED: 'Vínculo hospitalario modificado',
  EVENT_OBSOLETE: 'Evento o asignación obsoletos',
  WINDOW_CLOSED: 'Ventana de vigencia cerrada',
  REFERRAL_UNVERIFIED: 'Programación referida pendiente de comprobación',
  PREPARED: 'Ranura preparada (sin inicio acreditado)',
  TRANSIENT_FAILURE: 'Fallo transitorio acreditado',
  PERMANENT_FAILURE: 'Rechazo permanente',
  OUTCOME_UNKNOWN: 'Resultado pendiente de comprobación autoritativa',
  BUDGET_EXHAUSTED: 'Presupuesto de 3 ranuras agotado',
  CAPTURE_ACCEPTED: 'Captura DEMO aceptada en PostgreSQL',
  RECOVERY_REQUESTED: 'Evaluación de recuperación solicitada',
};

function formatLimaDate(value: string | null, emptyLabel: string): string {
  if (!value) return emptyLabel;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString('es-PE', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'America/Lima',
  });
}

function canRequestRecovery(item: NotificationView): boolean {
  return ['PENDING', 'PROCESSING', 'RETRY_WAIT', 'UNCERTAIN'].includes(item.state);
}

export function AdministrativeNotificationsPage() {
  const outletContext = useOutletContext<LayoutOutletContext | null>();
  const liveMode = Boolean(outletContext?.liveMode);
  const { state: authState } = useAuth();
  const [filterState, setFilterState] = useState<NotificationState | ''>('');
  const [items, setItems] = useState<NotificationView[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [recoveringId, setRecoveringId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  const isAuthorizedAdmission =
    authState.status === 'authenticated' &&
    authState.identity.authLevel === 'MFA_VERIFIED' &&
    authState.identity.account.roles.includes('ADMISION_HRA');

  const loadNotifications = useCallback(
    async (cursor?: string | null, append = false) => {
      setLoading(true);
      setErrorMessage('');
      try {
        const page = await notificationsApi.list({
          state: filterState,
          limit: 25,
          cursor: cursor ?? undefined,
        });
        setItems((prev) => (append ? [...prev, ...page.items] : page.items));
        setNextCursor(page.nextCursor);
      } catch (error) {
        if (!append) {
          setItems([]);
          setNextCursor(null);
        }
        if (error instanceof ApiClientError) {
          if (error.status === 404) {
            setErrorMessage(
              'No cuentas con ámbito operativo vigente para consultar notificaciones administrativas en este establecimiento.',
            );
          } else if (error.status === 429) {
            setErrorMessage(
              'Se excedió el límite temporal de consultas administrativas. Intenta nuevamente en unos momentos.',
            );
          } else if (error.status === 401 || error.status === 403) {
            setErrorMessage(
              'Tu sesión o segundo factor MFA no están vigentes para consultar notificaciones administrativas.',
            );
          } else {
            setErrorMessage('No fue posible consultar el estado operativo de notificaciones.');
          }
        } else {
          setErrorMessage('No fue posible consultar el estado operativo de notificaciones.');
        }
      } finally {
        setLoading(false);
      }
    },
    [filterState],
  );

  useEffect(() => {
    if (isAuthorizedAdmission) {
      void loadNotifications(null, false);
    }
  }, [isAuthorizedAdmission, loadNotifications]);

  async function handleRecover(item: NotificationView) {
    if (recoveringId) return;
    setRecoveringId(item.id);
    setErrorMessage('');
    setStatusMessage('');
    try {
      const recovery = await notificationsApi.requestRecovery(item.id, item.version);
      setStatusMessage(
        `Evaluación de recuperación en cola (versión ${recovery.version}, correlación ${recovery.correlationId.slice(0, 8)}).`,
      );
      await loadNotifications(null, false);
    } catch (error) {
      if (error instanceof ApiClientError && error.status === 409) {
        setErrorMessage(
          error.code === 'RECOVERY_NOT_ALLOWED'
            ? 'Esta notificación ya está en un estado terminal y no admite recuperación.'
            : 'La notificación cambió antes de tu solicitud. Actualizamos el estado vigente.',
        );
        await loadNotifications(null, false);
      } else if (error instanceof ApiClientError && error.status === 404) {
        setErrorMessage(
          'No cuentas con ámbito operativo de recuperación vigente para esta notificación.',
        );
      } else {
        setErrorMessage('No fue posible registrar la solicitud de evaluación de recuperación.');
      }
    } finally {
      setRecoveringId(null);
    }
  }

  return (
    <section aria-labelledby="admin-notifications-heading" className="space-y-6">
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <h1
              id="admin-notifications-heading"
              className="text-2xl font-bold tracking-tight text-slate-900"
            >
              {liveMode ? 'Notificaciones administrativas' : 'Notificaciones administrativas DEMO'}
            </h1>
            <p className="text-sm text-slate-700">
              Supervisión operativa mínima y recuperación autoritativa para personal de Admisión HRA
              con MFA y ámbito vigente.
            </p>
          </div>
          <span className="inline-flex items-center rounded-md border border-sky-800 bg-sky-50 px-3 py-1 text-xs font-semibold text-sky-950">
            {liveMode ? 'Portal en línea · HRA' : 'Entorno sintético HRA'}
          </span>
        </div>

        <div className="mt-4 rounded-lg border border-sky-800 bg-sky-50 p-4 text-sm text-slate-900">
          <p className="font-semibold text-sky-950">
            {liveMode
              ? 'Seguimiento de avisos informativos'
              : 'Alcance del transporte DEMO transaccional'}
          </p>
          <p className="mt-1">
            {liveMode
              ? 'Supervisa el estado de entrega de los avisos administrativos del hospital. Esta vista protege la privacidad del paciente sin exponer cuerpos de mensaje ni datos clínicos.'
              : 'Captura DEMO administrativa; no entrega SMTP ni acredita recepción o lectura por el titular. Esta vista no muestra direcciones completas, cuerpos de mensaje ni datos clínicos, y ningún aviso reserva o garantiza cupo.'}
          </p>
        </div>
      </div>

      {authState.status === 'checking' ? (
        <div className="rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-700">
          Verificando sesión administrativa…
        </div>
      ) : !isAuthorizedAdmission ? (
        <div className="space-y-3 rounded-xl border border-amber-700 bg-amber-50 p-5 text-sm text-slate-900">
          <p className="font-semibold text-amber-950">Acceso restringido</p>
          <p>
            Esta sección es exclusiva para personal autorizado de Admisión HRA con sesión activa,
            segundo factor MFA verificado y ámbito operativo asignado.
          </p>
          <div className="flex flex-wrap gap-3">
            <Link
              to="/login"
              className="inline-flex min-h-11 items-center rounded-md bg-sky-900 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-800"
            >
              Ir a mi sesión
            </Link>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
            <div className="min-w-0 space-y-1">
              <label
                htmlFor="notification-state-filter"
                className="block text-sm font-semibold text-slate-900"
              >
                Filtrar por estado operativo
              </label>
              <select
                id="notification-state-filter"
                value={filterState}
                onChange={(event) => setFilterState(event.target.value as NotificationState | '')}
                className="min-h-11 w-full rounded-md border border-slate-400 bg-white px-3 py-2 text-sm text-slate-900 sm:w-64"
              >
                <option value="">Todos los estados</option>
                {(Object.keys(STATE_LABELS) as NotificationState[]).map((key) => (
                  <option key={key} value={key}>
                    {STATE_LABELS[key]}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={() => void loadNotifications(null, false)}
              disabled={loading}
              className="inline-flex min-h-11 items-center justify-center rounded-md border border-slate-400 bg-white px-4 py-2 text-sm font-semibold text-slate-900 hover:bg-slate-100 disabled:opacity-60"
            >
              {loading ? 'Actualizando…' : 'Actualizar lista'}
            </button>
          </div>

          <div
            role="status"
            aria-live="polite"
            className="min-h-5 text-sm font-medium text-emerald-900"
          >
            {statusMessage}
          </div>

          {errorMessage && (
            <div
              role="alert"
              className="rounded-lg border border-red-700 bg-red-50 p-4 text-sm font-medium text-red-900"
            >
              {errorMessage}
            </div>
          )}

          {!loading && items.length === 0 && !errorMessage ? (
            <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-700">
              No hay notificaciones administrativas registradas para el filtro seleccionado.
            </div>
          ) : (
            <div className="space-y-3">
              {items.map((item) => (
                <article
                  key={item.id}
                  aria-label={`Notificación ${item.id.slice(0, 8)}`}
                  className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <h2 className="text-base font-bold text-slate-900">
                        {TYPE_LABELS[item.type]} ·{' '}
                        <span className="font-mono text-sm text-slate-700">
                          {item.id.slice(0, 8)}
                        </span>
                      </h2>
                      <p className="text-xs text-slate-700">
                        Versión {item.version} · Correlación {item.correlationId.slice(0, 8)}
                      </p>
                    </div>
                    <span className="inline-flex items-center rounded-md border border-slate-400 bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-900">
                      Estado: {STATE_LABELS[item.state]}
                    </span>
                  </div>

                  <dl className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
                    <div className="min-w-0">
                      <dt className="font-semibold text-slate-800">Presupuesto y comienzos</dt>
                      <dd className="mt-0.5 text-slate-900">
                        Presupuesto: {item.budgetUsed} / 3 · Inicios confirmados:{' '}
                        {item.confirmedStarts} · Desconocidos: {item.unknownStarts}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="font-semibold text-slate-800">Certeza de inicio y captura</dt>
                      <dd className="mt-0.5 text-slate-900">
                        Inicio: {START_CERTAINTY_LABELS[item.startCertainty]} · Aceptación:{' '}
                        {ACCEPTANCE_CERTAINTY_LABELS[item.acceptanceCertainty]}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="font-semibold text-slate-800">Causa normalizada</dt>
                      <dd className="mt-0.5 text-slate-900">{REASON_LABELS[item.reasonCode]}</dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="font-semibold text-slate-800">Inicio real en recurso</dt>
                      <dd className="mt-0.5 text-slate-900">
                        {formatLimaDate(item.resourceStartedAt, 'Sin inicio acreditado')}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="font-semibold text-slate-800">Ventana de vigencia</dt>
                      <dd className="mt-0.5 text-slate-900">
                        {formatLimaDate(item.eligibleAt, '—')} →{' '}
                        {formatLimaDate(item.expiresAt, '—')}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="font-semibold text-slate-800">Próxima evaluación</dt>
                      <dd className="mt-0.5 text-slate-900">
                        {formatLimaDate(item.nextAttemptAt, 'No programada')}
                      </dd>
                    </div>
                  </dl>

                  {canRequestRecovery(item) && (
                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        onClick={() => void handleRecover(item)}
                        disabled={recoveringId !== null}
                        className="inline-flex min-h-11 items-center justify-center rounded-md bg-sky-900 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-800 disabled:opacity-60"
                      >
                        {recoveringId === item.id
                          ? 'Solicitando evaluación…'
                          : 'Solicitar evaluación de recuperación'}
                      </button>
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}

          {nextCursor && (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={() => void loadNotifications(nextCursor, true)}
                disabled={loading}
                className="inline-flex min-h-11 items-center justify-center rounded-md border border-slate-400 bg-white px-4 py-2 text-sm font-semibold text-slate-900 hover:bg-slate-100 disabled:opacity-60"
              >
                Cargar más notificaciones
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
