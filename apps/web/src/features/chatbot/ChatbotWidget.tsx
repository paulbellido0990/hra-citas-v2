import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../app/AuthContext';
import {
  clearChatbotSessionApi,
  confirmChatbotDraftApi,
  createCancellationDraftApi,
  fetchChatbotFaq,
  postChatbotTurn,
  type ChatbotLocale,
  type FaqListResponse,
} from './chatbot.api';
import {
  broadcastChatbotClear,
  subscribeChatbotClear,
  trimEphemeralWindow,
  type EphemeralChatMessage,
} from './chatbot-privacy';

export function ChatbotWidget() {
  const { state } = useAuth();
  const isAuthenticated = state.status === 'authenticated';
  const accountId = isAuthenticated ? state.identity.account.id : null;

  const [open, setOpen] = useState(false);
  const [locale, setLocale] = useState<ChatbotLocale>('es');
  const [faq, setFaq] = useState<FaqListResponse | null>(null);
  const [messages, setMessages] = useState<EphemeralChatMessage[]>([]);
  const [draftInput, setDraftInput] = useState('');
  const [optIn, setOptIn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [activeDraft, setActiveDraft] = useState<Record<string, unknown> | null>(null);

  const requestSeqRef = useRef(0);
  const toggleBtnRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const prevAccountRef = useRef<string | null>(accountId);
  const panelWasOpenRef = useRef(false);

  // Clear ephemeral memory immediately on logout or account switch (Q2)
  useEffect(() => {
    if (prevAccountRef.current !== accountId) {
      if (prevAccountRef.current !== null) broadcastChatbotClear();
      prevAccountRef.current = accountId;
      requestSeqRef.current += 1;
      setMessages([]);
      setActiveDraft(null);
      setBusy(false);
      setDraftInput('');
      setOptIn(false);
      setAnnouncement('Contexto temporal del asistente limpiado por cambio de sesión.');
    }
  }, [accountId]);

  // Multi-tab cleanup via BroadcastChannel
  useEffect(() => {
    return subscribeChatbotClear(() => {
      requestSeqRef.current += 1;
      setMessages([]);
      setActiveDraft(null);
      setBusy(false);
      setDraftInput('');
      setOptIn(false);
      setAnnouncement('Conversación limpiada en otra pestaña.');
    });
  }, []);

  // Load public curated FAQ when opened or locale changed
  useEffect(() => {
    if (!open) return;
    let active = true;
    void fetchChatbotFaq(locale)
      .then((data) => {
        if (active) setFaq(data);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [open, locale]);

  // Keyboard Escape closes panel and restores focus to launcher button (WCAG 2.2 AA)
  useEffect(() => {
    if (!open) {
      if (panelWasOpenRef.current) toggleBtnRef.current?.focus();
      panelWasOpenRef.current = false;
      return;
    }
    panelWasOpenRef.current = true;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        toggleBtnRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  async function handleSend(customMessage?: string, selectedOpaqueHandles?: string[]) {
    const text = (customMessage ?? draftInput).trim();
    if (!text || busy) return;
    if (text.length > 1000) {
      setAnnouncement('El mensaje no puede superar 1000 caracteres.');
      return;
    }

    const seq = ++requestSeqRef.current;
    setBusy(true);
    setDraftInput('');
    setMessages((prev) => trimEphemeralWindow([...prev, { id: `u-${seq}`, role: 'user', text }]));

    try {
      const resp = await postChatbotTurn({
        message: text,
        locale,
        externalProviderOptIn: optIn,
        selectedOpaqueHandles,
      });
      if (seq !== requestSeqRef.current) return; // Discard late response
      setMessages((prev) =>
        trimEphemeralWindow([
          ...prev,
          {
            id: `a-${seq}`,
            role: 'assistant',
            text: resp.message,
            operationalMode: resp.operationalMode,
            clinicalRefusal: resp.clinicalRefusal,
            fallbackActivated: resp.fallbackActivated,
            procedureSource: resp.procedureSource,
            traditionalFormLinks: resp.traditionalFormLinks,
            authoritativeResult: resp.authoritativeResult,
            pendingDraft: resp.pendingDraft,
          },
        ]),
      );
      if (resp.pendingDraft) {
        setActiveDraft(resp.pendingDraft);
      }
      setAnnouncement(`Respuesta del asistente: ${resp.message}`);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      const errMsg = err instanceof Error ? err.message : 'Error comunicando con el asistente.';
      setMessages((prev) =>
        trimEphemeralWindow([
          ...prev,
          {
            id: `e-${seq}`,
            role: 'assistant',
            text: `${errMsg} Puede continuar mediante la guía FAQ o los formularios tradicionales.`,
            operationalMode: 'faq_fallback',
            fallbackActivated: true,
          },
        ]),
      );
      setAnnouncement(errMsg);
    } finally {
      if (seq === requestSeqRef.current) setBusy(false);
    }
  }

  async function handleConfirmActiveDraft() {
    if (!activeDraft || busy) return;
    const draftId = String(activeDraft.draftId ?? '');
    const paramsSha256 = String(activeDraft.paramsSha256 ?? '');
    const summarySha256 = String(activeDraft.summarySha256 ?? '');
    if (!draftId || !paramsSha256 || !summarySha256) return;

    const seq = ++requestSeqRef.current;
    setBusy(true);
    try {
      const idemKey = `ui-confirm-${crypto.randomUUID()}`;
      const result = await confirmChatbotDraftApi({
        draftId,
        paramsSha256,
        summarySha256,
        idempotencyKey: idemKey,
      });
      if (seq !== requestSeqRef.current) return;
      setActiveDraft(null);
      const confirmationText =
        result.operationType === 'CONFIRM_APPOINTMENT'
          ? `Cita confirmada por Express. Ticket: ${result.ticketCode ?? result.appointmentId}.`
          : `Cita cancelada por Express (${result.appointmentId}).`;
      setMessages((prev) =>
        trimEphemeralWindow([
          ...prev,
          {
            id: `c-${Date.now()}`,
            role: 'assistant',
            text: confirmationText,
            operationalMode: 'stub',
          },
        ]),
      );
      setAnnouncement(confirmationText);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      const msg = err instanceof Error ? err.message : 'No se pudo confirmar la operación.';
      setAnnouncement(msg);
      setMessages((prev) =>
        trimEphemeralWindow([
          ...prev,
          { id: `ce-${Date.now()}`, role: 'assistant', text: msg, operationalMode: 'faq_fallback' },
        ]),
      );
    } finally {
      if (seq === requestSeqRef.current) setBusy(false);
    }
  }

  async function handlePrepareCancel(opaqueHandle: string) {
    if (busy) return;
    const seq = ++requestSeqRef.current;
    setBusy(true);
    try {
      const draft = await createCancellationDraftApi(opaqueHandle);
      if (seq !== requestSeqRef.current) return;
      setActiveDraft(draft);
      setAnnouncement('Borrador de cancelación preparado. Confirme explícitamente para cancelar.');
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      const msg = err instanceof Error ? err.message : 'Error preparando cancelación.';
      setAnnouncement(msg);
    } finally {
      if (seq === requestSeqRef.current) setBusy(false);
    }
  }

  async function handleClear() {
    const seq = ++requestSeqRef.current;
    setBusy(false);
    setDraftInput('');
    setMessages([]);
    setActiveDraft(null);
    broadcastChatbotClear();
    if (isAuthenticated) {
      await clearChatbotSessionApi().catch(() => undefined);
    }
    if (seq !== requestSeqRef.current) return;
    setAnnouncement('Conversación y borradores temporales limpiados.');
  }

  const draftSummary =
    activeDraft?.summary && typeof activeDraft.summary === 'object'
      ? (activeDraft.summary as Record<string, unknown>)
      : {};

  return (
    <aside
      aria-label="Asistente Virtual Administrativo HRA"
      className="hra-chatbot fixed right-4 bottom-4 z-40"
    >
      {open && (
        <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
          {announcement}
        </div>
      )}

      {!open ? (
        <button
          ref={toggleBtnRef}
          type="button"
          onClick={() => {
            setOpen(true);
            setTimeout(() => inputRef.current?.focus(), 0);
          }}
          className="inline-flex min-h-11 items-center gap-2 rounded-full bg-sky-900 px-4 py-2.5 text-sm font-semibold text-white shadow-lg hover:bg-sky-950 focus:ring-2 focus:ring-sky-600 focus:ring-offset-2 focus:outline-none"
          aria-expanded={false}
          aria-controls="hra-chatbot-panel"
          aria-label="Asistente Administrativo HRA"
        >
          <span className="sm:hidden" aria-hidden="true">
            Asistente
          </span>
          <span className="hidden sm:inline" aria-hidden="true">
            Asistente Administrativo HRA
          </span>
        </button>
      ) : (
        <section
          id="hra-chatbot-panel"
          role="dialog"
          aria-label="Panel del Asistente Virtual Administrativo HRA"
          className="flex max-h-[80vh] w-[min(24rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-slate-300 bg-white shadow-2xl"
        >
          <header className="flex items-center justify-between gap-2 bg-sky-900 px-4 py-3 text-white">
            <div>
              <h2 className="text-sm font-bold">Asistente Administrativo HRA</h2>
              <p className="text-xs text-sky-100">
                Solo orientación administrativa · Sin diagnóstico
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <label htmlFor="chatbot-locale" className="sr-only">
                Idioma
              </label>
              <select
                id="chatbot-locale"
                value={locale}
                onChange={(e) => setLocale(e.target.value as ChatbotLocale)}
                className="min-h-9 rounded bg-sky-800 px-2 py-1 text-xs font-medium text-white"
              >
                <option value="es">ES</option>
                <option value="qu">QU (Piloto)</option>
              </select>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  toggleBtnRef.current?.focus();
                }}
                aria-label="Cerrar asistente"
                className="min-h-9 min-w-9 rounded bg-sky-800 px-2 text-xs font-semibold text-white hover:bg-sky-700"
              >
                Cerrar
              </button>
            </div>
          </header>

          <div className="flex-1 space-y-3 overflow-y-auto p-3 text-sm">
            {faq && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-xs text-slate-800">
                <p className="font-semibold text-slate-900">Guía FAQ curada del prototipo</p>
                <p className="mt-1 text-slate-700">{faq.prototypeDisclaimer}</p>
                {locale === 'qu' && !faq.pilotLanguageAvailable ? (
                  <p className="mt-1.5 font-medium text-amber-900">
                    Piloto en quechua ayacuchano pendiente de revisión por hablantes competentes
                    (RF-055).
                  </p>
                ) : (
                  <ul className="mt-2 space-y-1.5">
                    {faq.items.slice(0, 3).map((item) => (
                      <li key={item.id} className="rounded border border-slate-200 bg-white p-2">
                        <p className="font-semibold text-slate-900">{item.title}</p>
                        <p className="mt-0.5 text-slate-700">{item.answer}</p>
                        <p className="mt-1 text-[11px] text-slate-600">
                          Fuente: {item.procedureSource}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {messages.map((msg) => (
              <div
                key={msg.id}
                className={
                  msg.role === 'user'
                    ? 'ml-6 rounded-lg bg-sky-50 p-2.5 text-slate-900'
                    : 'mr-4 rounded-lg border border-slate-200 bg-white p-2.5 text-slate-900'
                }
              >
                {msg.operationalMode && (
                  <span className="mb-1 inline-block rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-700 uppercase">
                    Modo: {msg.operationalMode}
                  </span>
                )}
                <p className="whitespace-pre-wrap">{msg.text}</p>

                {msg.authoritativeResult &&
                  msg.authoritativeResult.kind === 'AVAILABLE_SLOTS' &&
                  Array.isArray(msg.authoritativeResult.items) && (
                    <ul className="mt-2 space-y-1.5">
                      {(
                        msg.authoritativeResult.items as Array<{
                          opaqueHandle: string;
                          specialtyName: string;
                          startsAt: string;
                          modality: string;
                        }>
                      ).map((slot) => (
                        <li
                          key={slot.opaqueHandle}
                          className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 bg-slate-50 p-2 text-xs"
                        >
                          <span>
                            <strong>{slot.specialtyName}</strong> · {slot.startsAt.slice(0, 16)} (
                            {slot.modality})
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              void handleSend(`Preparar borrador modalidad ${slot.modality}`, [
                                slot.opaqueHandle,
                              ])
                            }
                            className="min-h-9 rounded bg-sky-900 px-2.5 py-1 text-xs font-semibold text-white"
                          >
                            Preparar borrador
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}

                {msg.authoritativeResult &&
                  msg.authoritativeResult.kind === 'MY_APPOINTMENTS' &&
                  Array.isArray(msg.authoritativeResult.items) && (
                    <ul className="mt-2 space-y-1.5">
                      {(
                        msg.authoritativeResult.items as Array<{
                          opaqueHandle: string;
                          specialtyName: string;
                          startsAt: string;
                          status: string;
                          cancellable: boolean;
                        }>
                      ).map((appt) => (
                        <li
                          key={appt.opaqueHandle}
                          className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 bg-slate-50 p-2 text-xs"
                        >
                          <span>
                            <strong>{appt.specialtyName}</strong> · {appt.status}
                          </span>
                          {appt.cancellable && (
                            <button
                              type="button"
                              onClick={() => void handlePrepareCancel(appt.opaqueHandle)}
                              className="min-h-9 rounded bg-rose-800 px-2.5 py-1 text-xs font-semibold text-white"
                            >
                              Preparar cancelación
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}

                {msg.traditionalFormLinks && msg.traditionalFormLinks.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {msg.traditionalFormLinks.map((lnk) => (
                      <Link
                        key={lnk.route + lnk.label}
                        to={lnk.route}
                        className="text-xs font-semibold text-sky-900 underline"
                      >
                        {lnk.label}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            ))}

            {activeDraft && (
              <div className="rounded-lg border-2 border-amber-700 bg-amber-50 p-3 text-xs text-slate-900">
                <p className="font-bold text-amber-950">
                  Confirmación humana obligatoria ({String(activeDraft.operationType)})
                </p>
                {typeof activeDraft.doesNotReserveSlotNotice === 'string' && (
                  <p className="mt-1 text-amber-900">{activeDraft.doesNotReserveSlotNotice}</p>
                )}
                <dl className="mt-2 space-y-1">
                  {[
                    ['establishmentName', 'Establecimiento'],
                    ['specialtyName', 'Especialidad'],
                    ['physicianOrRoom', 'Profesional o consultorio'],
                    ['startsAt', 'Fecha y hora'],
                    ['modality', 'Modalidad'],
                    ['fictionalTariffNotice', 'Aviso de tarifa'],
                  ].map(([key, label]) =>
                    typeof draftSummary[key!] === 'string' ? (
                      <div key={key}>
                        <dt className="font-semibold">{label}</dt>
                        <dd className="break-words">{String(draftSummary[key!])}</dd>
                      </div>
                    ) : null,
                  )}
                </dl>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleConfirmActiveDraft()}
                    className="min-h-10 rounded bg-emerald-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-900"
                  >
                    Confirmar explícitamente
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setActiveDraft(null)}
                    className="min-h-10 rounded border border-slate-400 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800"
                  >
                    Descartar borrador
                  </button>
                </div>
              </div>
            )}
          </div>

          <footer className="border-t border-slate-200 bg-slate-50 p-3">
            {!isAuthenticated ? (
              <p className="text-xs text-slate-700">
                Inicie sesión en el portal HRA para consultar especialidades, cupos o gestionar sus
                citas.{' '}
                <Link to="/login" className="font-semibold text-sky-900 underline">
                  Ir a Iniciar sesión
                </Link>
              </p>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSend();
                }}
                className="space-y-2"
              >
                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={optIn}
                    onChange={(e) => setOptIn(e.target.checked)}
                    className="h-4 w-4"
                  />
                  <span>
                    Acepto el aviso de privacidad administrativa (sin datos clínicos ni DNI).
                  </span>
                </label>
                <div className="flex gap-2">
                  <label htmlFor="chatbot-message-input" className="sr-only">
                    Consulta administrativa
                  </label>
                  <input
                    id="chatbot-message-input"
                    ref={inputRef}
                    type="text"
                    maxLength={1000}
                    value={draftInput}
                    onChange={(e) => setDraftInput(e.target.value)}
                    placeholder="Ej.: Ver especialidades disponibles"
                    className="min-h-11 flex-1 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                  />
                  <button
                    type="submit"
                    disabled={busy || !draftInput.trim()}
                    className="min-h-11 rounded-md bg-sky-900 px-3.5 py-2 text-sm font-semibold text-white disabled:opacity-50"
                  >
                    Enviar
                  </button>
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => void handleClear()}
                    className="min-h-9 text-xs font-semibold text-slate-700 underline"
                  >
                    Limpiar conversación
                  </button>
                </div>
              </form>
            )}
          </footer>
        </section>
      )}
    </aside>
  );
}
