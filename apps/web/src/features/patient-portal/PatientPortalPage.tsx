import { useCallback, useEffect, useState } from 'react';
import { Link, useOutletContext } from 'react-router';
import { Icon } from '../../shared/ui/Icon';
import { useAuth } from '../../app/AuthContext';
import type { LayoutOutletContext } from '../../app/Layout';
import { ApiClientError } from '../../shared/api/httpClient';
import { NotificationConsentPanel } from './NotificationConsentPanel';
import {
  patientPortalApi,
  type NotificationConsentSummary,
  type PatientPortalSummaryResponse,
} from './patient-portal.api';
import {
  formatAppointmentStateLabel,
  formatDataSourceLabel,
  formatLimaDateTime,
  formatReferralProgrammingLabel,
  formatReferralStateLabel,
} from './portal-status-labels';

export function PatientPortalPage() {
  const outletContext = useOutletContext<LayoutOutletContext | null>();
  const liveMode = Boolean(outletContext?.liveMode);
  const { state, refresh } = useAuth();
  const [summary, setSummary] = useState<PatientPortalSummaryResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string>('');

  const isPatient =
    state.status === 'authenticated' && state.identity.account.roles.includes('PACIENTE');

  const loadSummary = useCallback(async () => {
    setLoading(true);
    setErrorMessage('');
    try {
      const data = await patientPortalApi.getSummary();
      setSummary(data);
    } catch (error) {
      setSummary(null);
      if (error instanceof ApiClientError && error.status === 401) {
        void refresh();
        setErrorMessage(
          'Tu sesión expiró o dejó de estar activa. Inicia sesión nuevamente para consultar tu portal.',
        );
      } else if (error instanceof ApiClientError && error.status === 403) {
        setErrorMessage('Tu cuenta no tiene autorización vigente para consultar este portal.');
      } else {
        setErrorMessage(
          'No pudimos cargar tu resumen del portal en este momento. Intenta de nuevo.',
        );
      }
    } finally {
      setLoading(false);
    }
  }, [refresh]);

  useEffect(() => {
    if (isPatient) {
      void loadSummary();
    } else {
      setSummary(null);
      setErrorMessage('');
    }
  }, [isPatient, loadSummary]);

  function handleConsentUpdated(nextConsent: NotificationConsentSummary) {
    setSummary((current) => (current ? { ...current, notificationConsent: nextConsent } : current));
  }

  return (
    <section aria-labelledby="patient-portal-heading" className="space-y-6">
      <header className="hra-portal-banner">
        <div className="space-y-4">
          <span className="hra-eyebrow">TU ESPACIO DE ATENCIÓN</span>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1
              id="patient-portal-heading"
              className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl"
            >
              Mi portal del paciente
            </h1>
            <span className="hra-portal-pill">
              {liveMode ? 'Portal en línea · HRA' : 'Entorno sintético HRA · Datos ficticios'}
            </span>
          </div>
          <p className="text-sm leading-relaxed text-slate-700">
            {liveMode
              ? 'Gestiona tus citas médicas, referencias recibidas y preferencias de aviso en el Hospital Regional de Ayacucho.'
              : (summary?.simulationLabel ??
                'Entorno sintético del Hospital Regional de Ayacucho (HRA) — Solo datos ficticios de prueba.')}
          </p>
          {isPatient && summary?.account.hasLinkedHospitalRecord && (
            <nav
              aria-label="Accesos directos del portal"
              className="grid grid-cols-1 gap-2 min-[360px]:grid-cols-2 sm:flex sm:flex-wrap"
            >
              <Link
                to="/disponibilidad"
                className="inline-flex min-h-11 items-center justify-center rounded-xl bg-sky-900 px-4 py-3 text-sm font-semibold text-white shadow-sm hover:bg-sky-800"
              >
                <Icon name="plus" /> Reservar cita
              </Link>
              <Link
                to="/mis-citas"
                className="inline-flex min-h-11 items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-900 hover:bg-slate-50"
              >
                Mis citas y tickets
              </Link>
              <Link
                to="/mis-referencias"
                className="inline-flex min-h-11 items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-900 hover:bg-slate-50"
              >
                Mis referencias
              </Link>
            </nav>
          )}
        </div>
        <img src="/art/calendar-3d.png" alt="" width="132" height="132" />
      </header>

      {state.status === 'checking' && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-800"
        >
          Verificando tu sesión de paciente…
        </div>
      )}

      {(state.status === 'anonymous' ||
        state.status === 'mfa-pending' ||
        state.status === 'unavailable') && (
        <div className="space-y-4 rounded-xl border border-slate-300 bg-white p-6 shadow-xs">
          <h2 className="text-lg font-bold text-slate-900">Acceso requerido</h2>
          <p className="text-sm leading-relaxed text-slate-700">
            {liveMode
              ? 'Inicia sesión con tu cuenta de paciente verificada para consultar tu perfil hospitalario, citas, referencias y preferencias de notificación.'
              : 'Inicia sesión con tu cuenta de paciente verificada para consultar tu perfil hospitalario sintético, citas, referencias y preferencias de notificación.'}
          </p>
          <div>
            <Link
              to="/login"
              className="inline-flex min-h-11 items-center rounded-md bg-sky-900 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-800"
            >
              Iniciar sesión
            </Link>
          </div>
        </div>
      )}

      {state.status === 'authenticated' && !isPatient && (
        <div
          role="alert"
          className="space-y-3 rounded-xl border border-amber-700 bg-amber-50 p-6 text-sm text-amber-950"
        >
          <p className="font-semibold">Vista exclusiva para titulares con rol de paciente</p>
          <p>
            Tu sesión actual corresponde a un rol laboral del HRA. Utiliza las vistas operativas
            correspondientes en la navegación superior.
          </p>
        </div>
      )}

      {isPatient && loading && !summary && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-800"
        >
          {liveMode
            ? 'Cargando tu resumen hospitalario…'
            : 'Cargando tu resumen hospitalario sintético…'}
        </div>
      )}

      {isPatient && errorMessage && (
        <div
          role="alert"
          className="space-y-3 rounded-xl border border-red-700 bg-red-50 p-5 text-sm text-red-950"
        >
          <p className="font-semibold">{errorMessage}</p>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => void loadSummary()}
              className="inline-flex min-h-11 items-center rounded-md bg-red-900 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800"
            >
              Reintentar carga
            </button>
            <Link
              to="/login"
              className="inline-flex min-h-11 items-center rounded-md border border-red-800 bg-white px-4 py-2 text-sm font-semibold text-red-900 hover:bg-red-100"
            >
              Ir a mi sesión
            </Link>
          </div>
        </div>
      )}

      {isPatient && summary && (
        <div className="space-y-6">
          {summary.account.hasLinkedHospitalRecord && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <section
                aria-labelledby="portal-appointments-heading"
                className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 id="portal-appointments-heading" className="text-lg font-bold text-slate-900">
                    Tus próximas citas confirmadas
                  </h2>
                  <Link
                    to="/mis-citas"
                    className="inline-flex min-h-11 items-center text-sm font-semibold text-sky-900 underline"
                  >
                    Ver historial completo
                  </Link>
                </div>

                {summary.activity.pendingImpactsCount > 0 && (
                  <div
                    role="status"
                    className="rounded-lg border border-amber-700 bg-amber-50 p-3 text-sm font-medium text-amber-950"
                  >
                    Tienes {summary.activity.pendingImpactsCount} afectación(es) de horario
                    pendiente(s). Revísalas en «Mis citas y tickets».
                  </div>
                )}

                {summary.activity.upcomingConfirmedAppointments.length === 0 ? (
                  <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-800">
                    <p className="font-semibold text-slate-900">
                      Aún no tienes citas próximas confirmadas.
                    </p>
                    <p>
                      {liveMode
                        ? 'Puedes revisar las especialidades activas y los horarios publicados del HRA para sacar tu cita.'
                        : 'Puedes revisar las especialidades activas y la disponibilidad publicada del HRA para solicitar un cupo sintético.'}
                    </p>
                    <Link
                      to="/disponibilidad"
                      className="inline-flex min-h-11 items-center rounded-md bg-sky-900 px-3.5 py-2 text-sm font-semibold text-white hover:bg-sky-800"
                    >
                      {liveMode ? 'Sacar cita ahora' : 'Buscar disponibilidad ahora'}
                    </Link>
                  </div>
                ) : (
                  <ul className="space-y-3">
                    {summary.activity.upcomingConfirmedAppointments.map((appt) => (
                      <li
                        key={appt.appointmentId}
                        className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-bold text-slate-950">{appt.specialty}</span>
                          <span className="inline-flex items-center rounded border border-emerald-800 bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-950">
                            {formatAppointmentStateLabel(appt.state)}
                          </span>
                        </div>
                        <p className="text-slate-800">
                          Fecha y hora (Lima): {formatLimaDateTime(appt.startsAt)}
                        </p>
                        {appt.impactPending && (
                          <p className="font-semibold text-amber-900">
                            Aviso: esta cita presenta una afectación pendiente de atención.
                          </p>
                        )}
                        <div>
                          <Link
                            to={`/mis-citas/${appt.appointmentId}/tickets/${appt.ticketId}`}
                            className="inline-flex min-h-11 items-center rounded-md border border-sky-900 bg-white px-3 py-1.5 text-sm font-semibold text-sky-950 hover:bg-sky-50"
                          >
                            Ver ticket
                          </Link>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section
                aria-labelledby="portal-referrals-heading"
                className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 id="portal-referrals-heading" className="text-lg font-bold text-slate-900">
                    Tus referencias recientes
                  </h2>
                  <Link
                    to="/mis-referencias"
                    className="inline-flex min-h-11 items-center text-sm font-semibold text-sky-900 underline"
                  >
                    Ir a Mis referencias
                  </Link>
                </div>

                {summary.activity.latestReferrals.length === 0 ? (
                  <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-800">
                    <p className="font-semibold text-slate-900">
                      Aún no tienes referencias registradas en el HRA.
                    </p>
                    <p>
                      Cuando un establecimiento de origen remita una referencia a tu nombre, podrás
                      consultar su estado y confirmar programación asistida desde aquí.
                    </p>
                  </div>
                ) : (
                  <ul className="space-y-3">
                    {summary.activity.latestReferrals.map((ref) => {
                      const status = formatReferralProgrammingLabel(ref);
                      return (
                        <li
                          key={ref.referralId}
                          className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono font-bold break-all text-slate-950">
                              {ref.folio}
                            </span>
                            <span className="inline-flex items-center rounded border border-slate-500 bg-white px-2.5 py-0.5 text-xs font-semibold text-slate-900">
                              {formatReferralStateLabel(ref.state)}
                            </span>
                          </div>
                          <p className="font-semibold text-slate-900">{status.headline}</p>
                          <p className="text-slate-700">{status.explanation}</p>
                          <div className="flex flex-wrap gap-2">
                            <Link
                              to={`/mis-referencias/${ref.referralId}`}
                              className="inline-flex min-h-11 items-center rounded-md border border-slate-500 bg-white px-3 py-1.5 text-sm font-semibold text-slate-900 hover:bg-slate-100"
                            >
                              Ver detalle de referencia
                            </Link>
                            {ref.appointmentId && ref.ticketId && (
                              <Link
                                to={`/mis-citas/${ref.appointmentId}/tickets/${ref.ticketId}`}
                                className="inline-flex min-h-11 items-center rounded-md border border-sky-900 bg-white px-3 py-1.5 text-sm font-semibold text-sky-950 hover:bg-sky-50"
                              >
                                Ver ticket asociado
                              </Link>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            </div>
          )}

          <section
            aria-labelledby="portal-activity-heading"
            className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6"
          >
            <h2 id="portal-activity-heading" className="text-lg font-bold text-slate-900">
              Resumen de tus trámites en el HRA
            </h2>

            <dl className="grid grid-cols-2 gap-3 text-sm lg:grid-cols-4">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <dt className="text-xs font-semibold text-slate-700 uppercase">Citas totales</dt>
                <dd className="mt-1 text-2xl font-bold text-slate-950">
                  {summary.activity.totalAppointmentsCount}
                </dd>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <dt className="text-xs font-semibold text-slate-700 uppercase">
                  Afectaciones pendientes
                </dt>
                <dd className="mt-1 text-2xl font-bold text-slate-950">
                  {summary.activity.pendingImpactsCount}
                </dd>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <dt className="text-xs font-semibold text-slate-700 uppercase">
                  Referencias activas
                </dt>
                <dd className="mt-1 text-2xl font-bold text-slate-950">
                  {summary.activity.activeReferralsCount}
                </dd>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <dt className="text-xs font-semibold text-slate-700 uppercase">
                  Aceptadas sin cita / Por comprobar
                </dt>
                <dd className="mt-1 text-lg font-bold text-slate-950">
                  {summary.activity.acceptedWithoutAppointmentCount} sin cita ·{' '}
                  {summary.activity.pendingVerificationReferralsCount} por comprobar
                </dd>
              </div>
            </dl>
          </section>
          <details
            open={!summary.account.hasLinkedHospitalRecord}
            className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs"
          >
            <summary className="min-h-11 cursor-pointer py-2 font-semibold text-slate-900">
              Tu identificación y registro hospitalario
            </summary>
            <section
              aria-labelledby="portal-profile-heading"
              className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <h2 id="portal-profile-heading" className="text-lg font-bold text-slate-900">
                  Identificación y registro hospitalario HRA
                </h2>
                <span className="inline-flex items-center rounded-md border border-slate-400 bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-900">
                  {summary.account.hasLinkedHospitalRecord
                    ? 'Registro vinculado'
                    : 'Sin registro vinculado'}
                </span>
              </div>

              {summary.account.hasLinkedHospitalRecord && summary.hospitalRecord ? (
                <div className="space-y-4">
                  <dl className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
                    <div className="min-w-0 rounded-lg border border-slate-200 bg-slate-50 p-3">
                      <dt className="text-xs font-semibold tracking-wide text-slate-700 uppercase">
                        Titular
                      </dt>
                      <dd className="mt-1 font-semibold break-words text-slate-950">
                        {summary.hospitalRecord.fullName}
                      </dd>
                    </div>
                    <div className="min-w-0 rounded-lg border border-slate-200 bg-slate-50 p-3">
                      <dt className="text-xs font-semibold tracking-wide text-slate-700 uppercase">
                        {liveMode ? 'Historia clínica HRA' : 'Historia clínica sintética HRA'}
                      </dt>
                      <dd className="mt-1 font-mono font-semibold break-all text-slate-950">
                        {summary.hospitalRecord.hraHistoryCode}
                      </dd>
                    </div>
                    <div className="min-w-0 rounded-lg border border-slate-200 bg-slate-50 p-3">
                      <dt className="text-xs font-semibold tracking-wide text-slate-700 uppercase">
                        {liveMode ? 'DNI (enmascarado)' : 'DNI sintético (enmascarado)'}
                      </dt>
                      <dd className="mt-1 font-mono font-semibold text-slate-950">
                        {summary.hospitalRecord.maskedSyntheticDni}
                      </dd>
                    </div>
                    <div className="min-w-0 rounded-lg border border-slate-200 bg-slate-50 p-3">
                      <dt className="text-xs font-semibold tracking-wide text-slate-700 uppercase">
                        Correo verificado
                      </dt>
                      <dd className="mt-1 break-all text-slate-900">
                        {summary.account.verifiedEmail}
                      </dd>
                    </div>
                    <div className="min-w-0 rounded-lg border border-slate-200 bg-slate-50 p-3">
                      <dt className="text-xs font-semibold tracking-wide text-slate-700 uppercase">
                        Procedencia del registro
                      </dt>
                      <dd className="mt-1 text-slate-900">
                        {formatDataSourceLabel(summary.hospitalRecord.dataSource, liveMode)}
                      </dd>
                    </div>
                    <div className="min-w-0 rounded-lg border border-slate-200 bg-slate-50 p-3">
                      <dt className="text-xs font-semibold tracking-wide text-slate-700 uppercase">
                        Fecha de registro / última corrección
                      </dt>
                      <dd className="mt-1 text-slate-900">
                        {formatLimaDateTime(summary.hospitalRecord.dataRecordedAt)}
                        {summary.hospitalRecord.lastCorrectedAt
                          ? ` · Corregido: ${formatLimaDateTime(summary.hospitalRecord.lastCorrectedAt)}`
                          : ''}
                      </dd>
                    </div>
                  </dl>

                  <div className="rounded-lg border border-amber-700 bg-amber-50 p-4 text-sm text-amber-950">
                    <p className="font-bold">
                      Cobertura SIS simulada: {summary.hospitalRecord.sisCoverage.label}
                    </p>
                    <p className="mt-1">
                      {summary.hospitalRecord.sisCoverage.simulationDisclaimer}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="space-y-4 rounded-lg border border-amber-700 bg-amber-50 p-4 text-sm text-amber-950">
                  <p className="font-bold">Cuenta verificada sin registro hospitalario vinculado</p>
                  <p>{summary.linkingGuidance}</p>
                  <p>
                    Correo verificado de tu cuenta:{' '}
                    <strong className="break-all">{summary.account.verifiedEmail}</strong>
                  </p>
                  <div className="flex flex-wrap gap-3">
                    <Link
                      to="/catalogos"
                      className="inline-flex min-h-11 items-center rounded-md bg-sky-900 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-800"
                    >
                      Ver catálogos activos
                    </Link>
                    <Link
                      to="/disponibilidad"
                      className="inline-flex min-h-11 items-center rounded-md border border-slate-600 bg-white px-4 py-2 text-sm font-semibold text-slate-900 hover:bg-slate-100"
                    >
                      Consultar disponibilidad
                    </Link>
                  </div>
                </div>
              )}
            </section>
          </details>

          {summary.account.hasLinkedHospitalRecord && (
            <details
              aria-labelledby="portal-assisted-consents-heading"
              className="space-y-3 rounded-xl border border-slate-300 bg-white p-5 shadow-xs sm:p-6"
            >
              <summary className="min-h-11 cursor-pointer py-2 text-sm font-semibold text-slate-950">
                <h2 id="portal-assisted-consents-heading" className="inline text-sm font-semibold">
                  Conformidades puntuales de atención asistida
                </h2>
              </summary>
              <p className="text-sm leading-relaxed text-slate-700">
                Si necesitas apoyo presencial o guiado de Admisión HRA para una reserva o
                programación específica, puedes emitir o revocar conformidades temporales puntuales
                en los flujos de citas y referencias. Estas conformidades son totalmente
                independientes de tus preferencias de notificaciones informativas (opt-in) y no
                permiten que el personal actúe en tu nombre fuera del trámite autorizado.
              </p>
              <div className="flex flex-wrap gap-2">
                <Link
                  to="/disponibilidad"
                  className="inline-flex min-h-11 items-center rounded-md border border-slate-400 bg-white px-3.5 py-2 text-sm font-semibold text-slate-900 hover:bg-slate-100"
                >
                  Solicitar asistencia al reservar
                </Link>
                <Link
                  to="/mis-citas"
                  className="inline-flex min-h-11 items-center rounded-md border border-slate-400 bg-white px-3.5 py-2 text-sm font-semibold text-slate-900 hover:bg-slate-100"
                >
                  Gestionar conformidades en Mis citas
                </Link>
                <Link
                  to="/mis-referencias"
                  className="inline-flex min-h-11 items-center rounded-md border border-slate-400 bg-white px-3.5 py-2 text-sm font-semibold text-slate-900 hover:bg-slate-100"
                >
                  Gestionar conformidades de referencias
                </Link>
              </div>
            </details>
          )}

          <NotificationConsentPanel
            initialSummary={summary.notificationConsent}
            onUpdated={handleConsentUpdated}
            liveMode={liveMode}
          />
        </div>
      )}
    </section>
  );
}
