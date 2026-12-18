import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiClientError } from '../../shared/api/httpClient';
import {
  patientPortalApi,
  type NotificationConsentEventItem,
  type NotificationConsentSummary,
} from './patient-portal.api';

interface NotificationConsentPanelProps {
  initialSummary: NotificationConsentSummary;
  onUpdated?: (summary: NotificationConsentSummary) => void;
  liveMode?: boolean;
}

function formatIsoDate(value: string | null): string {
  if (!value) return 'Sin registro';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString('es-PE', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'America/Lima',
  });
}

export function NotificationConsentPanel({
  initialSummary,
  onUpdated,
  liveMode = false,
}: NotificationConsentPanelProps) {
  const [consent, setConsent] = useState<NotificationConsentSummary>(initialSummary);
  const [history, setHistory] = useState<NotificationConsentEventItem[]>([]);
  const [checked, setChecked] = useState<boolean>(initialSummary.granted);
  const [loadingHistory, setLoadingHistory] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const userTouchedRef = useRef<boolean>(false);
  const stateGenerationRef = useRef<number>(0);
  const latestVersionRef = useRef<number>(initialSummary.version);

  useEffect(() => {
    if (initialSummary.version < latestVersionRef.current) return;
    latestVersionRef.current = initialSummary.version;
    setConsent(initialSummary);
    if (!userTouchedRef.current) {
      setChecked(initialSummary.granted);
    }
  }, [initialSummary]);

  useEffect(() => {
    let active = true;
    const reqGeneration = stateGenerationRef.current;
    async function loadDetails() {
      setLoadingHistory(true);
      try {
        const res = await patientPortalApi.getNotificationConsent();
        if (
          !active ||
          reqGeneration !== stateGenerationRef.current ||
          res.consent.version < latestVersionRef.current
        ) {
          return;
        }
        latestVersionRef.current = res.consent.version;
        setConsent(res.consent);
        if (!userTouchedRef.current) {
          setChecked(res.consent.granted);
        }
        setHistory(res.history);
      } catch {
        // Keep initial summary cleanly without leaking technical details.
      } finally {
        if (active && reqGeneration === stateGenerationRef.current) {
          setLoadingHistory(false);
        }
      }
    }
    void loadDetails();
    return () => {
      active = false;
    };
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setErrorMessage('');
    setStatusMessage('');

    try {
      const previousGranted = consent.granted;
      const updated = await patientPortalApi.updateNotificationConsent({
        granted: checked,
        expectedVersion: consent.version,
        consentVersion: 'optin-v1',
      });
      stateGenerationRef.current += 1;
      latestVersionRef.current = updated.consent.version;
      userTouchedRef.current = false;
      setLoadingHistory(false);
      setConsent(updated.consent);
      setChecked(updated.consent.granted);
      setHistory(updated.history);
      onUpdated?.(updated.consent);

      if (updated.consent.granted === previousGranted) {
        setStatusMessage(
          updated.consent.granted
            ? 'Tu consentimiento ya se encontraba otorgado.'
            : 'Tu preferencia de no recibir notificaciones informativas se mantiene vigente.',
        );
      } else if (updated.consent.granted) {
        setStatusMessage('Consentimiento otorgado y guardado correctamente.');
      } else {
        setStatusMessage(
          'Consentimiento revocado correctamente sin afectar tu sesión, citas ni conformidades asistidas.',
        );
      }
    } catch (error) {
      if (error instanceof ApiClientError && error.status === 409) {
        setErrorMessage(
          'Tu preferencia cambió recientemente en otra pestaña. Actualizamos el estado actual; vuelve a confirmar si corresponde.',
        );
        try {
          const latest = await patientPortalApi.getNotificationConsent();
          stateGenerationRef.current += 1;
          latestVersionRef.current = latest.consent.version;
          userTouchedRef.current = false;
          setLoadingHistory(false);
          setConsent(latest.consent);
          setChecked(latest.consent.granted);
          setHistory(latest.history);
          onUpdated?.(latest.consent);
        } catch {
          // ignore refresh failure
        }
      } else if (error instanceof ApiClientError && error.status === 401) {
        setErrorMessage('Tu sesión expiró. Vuelve a iniciar sesión para guardar tu preferencia.');
      } else {
        setErrorMessage(
          'No pudimos actualizar tu preferencia en este momento. Intenta nuevamente.',
        );
      }
    } finally {
      setSubmitting(false);
    }
  }

  const stateLabel = consent.granted
    ? 'Otorgado'
    : consent.revokedAt
      ? 'Revocado'
      : 'No otorgado (desactivado por defecto)';

  return (
    <section
      aria-labelledby="notification-consent-heading"
      className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 id="notification-consent-heading" className="text-lg font-bold text-slate-900">
            Preferencias de notificaciones informativas (opt-in)
          </h2>
          <p className="text-sm text-slate-700">
            Decide de forma libre y revocable si deseas autorizar futuros avisos informativos sobre
            tus trámites en el HRA.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center rounded-md border border-slate-400 bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-900">
            Estado: {stateLabel}
          </span>
          <span className="inline-flex items-center rounded-md border border-sky-800 bg-sky-50 px-3 py-1 text-xs font-semibold text-sky-950">
            {liveMode
              ? consent.deliveryActive
                ? 'Avisos por correo: Activos'
                : 'Avisos por correo: Desactivados'
              : consent.deliveryActive
                ? 'Capacidad DEMO: Habilitada en prueba'
                : 'Capacidad DEMO: Deshabilitada'}
          </span>
        </div>
      </div>

      <dl className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm sm:grid-cols-2">
        <div className="min-w-0">
          <dt className="font-semibold text-slate-800">
            Correo electrónico verificado (solo lectura)
          </dt>
          <dd className="mt-0.5 break-all text-slate-900">{consent.verifiedEmail}</dd>
        </div>
        <div className="min-w-0">
          <dt className="font-semibold text-slate-800">Versión de consentimiento</dt>
          <dd className="mt-0.5 text-slate-900">
            {consent.consentVersion} · Revisión {consent.version}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="font-semibold text-slate-800">Último otorgamiento</dt>
          <dd className="mt-0.5 text-slate-900">{formatIsoDate(consent.grantedAt)}</dd>
        </div>
        <div className="min-w-0">
          <dt className="font-semibold text-slate-800">Última revocación</dt>
          <dd className="mt-0.5 text-slate-900">{formatIsoDate(consent.revokedAt)}</dd>
        </div>
      </dl>

      <div className="rounded-lg border border-sky-800 bg-sky-50 p-4 text-sm text-slate-900">
        <p className="font-semibold text-sky-950">
          {liveMode
            ? 'Avisos informativos por correo electrónico'
            : 'Alcance de captura DEMO administrativa (alcance SPEC-007)'}
        </p>
        <p className="mt-1">
          {liveMode
            ? 'Los avisos sobre citas y referencias se envían a tu correo verificado únicamente cuando mantienes tu autorización activa.'
            : consent.deliveryNotice}
        </p>
        {!liveMode && (
          <p className="mt-1 text-slate-800">
            Una capacidad activa no equivale a consentimiento, envío SMTP, recepción ni lectura del
            titular, y no existe buzón del paciente en el portal.
          </p>
        )}
      </div>

      <div className="rounded-lg border border-slate-300 bg-slate-50 p-4 text-sm text-slate-800">
        <p className="font-semibold text-slate-900">Separación de permisos y funciones</p>
        <ul className="mt-1 list-disc space-y-1 pl-5">
          <li>
            El correo de verificación y recuperación de cuenta (SPEC-001) funciona de manera
            independiente y no se desactiva al revocar este opt-in.
          </li>
          <li>
            Las conformidades puntuales temporales para trámites asistidos en Admisión HRA
            (SPEC-004/005) son independientes y se gestionan en su propia sección.
          </li>
          <li>
            Los avisos administrativos no inscriben en una lista de espera ni retienen, ofertan o
            reservan cupos; cualquier reserva o reprogramación exige disponibilidad vigente y
            confirmación explícita. El alcance de avisos de cupos liberados o lista de espera
            (RF-031) permanece diferido fuera de SPEC-007 sin etapa futura asignada.
          </li>
        </ul>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="flex items-start gap-3">
          <input
            id="portal-notification-optin"
            type="checkbox"
            checked={checked}
            onChange={(event) => {
              userTouchedRef.current = true;
              setChecked(event.target.checked);
            }}
            disabled={submitting}
            className="mt-1 h-5 w-5 shrink-0 rounded border-slate-500 text-sky-900 focus:ring-2 focus:ring-sky-900"
          />
          <label
            htmlFor="portal-notification-optin"
            className="cursor-pointer text-sm leading-relaxed font-medium text-slate-900"
          >
            Autorizo recibir notificaciones informativas por correo electrónico verificado (
            {consent.verifiedEmail}) cuando el servicio de envíos de SPEC-007 sea habilitado.
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex min-h-11 items-center justify-center rounded-md bg-sky-900 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-800 disabled:opacity-60"
          >
            {submitting ? 'Guardando…' : 'Guardar preferencia'}
          </button>
        </div>
      </form>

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
          className="rounded-md border border-red-700 bg-red-50 p-3 text-sm font-medium text-red-900"
        >
          {errorMessage}
        </div>
      )}

      <div className="border-t border-slate-200 pt-4">
        <h3 className="text-sm font-bold text-slate-900">Historial reciente de consentimiento</h3>
        {loadingHistory ? (
          <p className="mt-2 text-sm text-slate-700">Cargando historial…</p>
        ) : history.length === 0 ? (
          <p className="mt-2 text-sm text-slate-700">
            Aún no registras cambios de consentimiento. La preferencia permanece desactivada por
            defecto.
          </p>
        ) : (
          <ul className="mt-2 space-y-2 text-sm text-slate-800">
            {history.slice(0, 5).map((item) => (
              <li
                key={item.sequence}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-2"
              >
                <span className="font-medium text-slate-900">
                  #{item.sequence} ·{' '}
                  {item.granted ? 'Consentimiento otorgado' : 'Consentimiento revocado'}
                </span>
                <span className="text-xs text-slate-700">
                  {formatIsoDate(item.occurredAt)} · {item.consentVersion}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
