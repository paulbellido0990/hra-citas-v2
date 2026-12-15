import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { useAuth } from '../../app/AuthContext';
import {
  clearChatbotSessionApi,
  confirmChatbotDraftApi,
  createCancellationDraftApi,
  fetchChatbotFaq,
  postChatbotAssist,
  postChatbotTurn,
  type AssistantProfile,
  type ChatbotLocale,
  type FaqListResponse,
} from './chatbot.api';
import {
  broadcastChatbotClear,
  subscribeChatbotClear,
  trimEphemeralWindow,
  type EphemeralChatMessage,
} from './chatbot-privacy';
import {
  createSpeechRecognition,
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  speakText,
  stopSpeaking,
  type BrowserSpeechRecognition,
} from './voice-support';

const PROFILE_META: Record<
  AssistantProfile,
  { badge: string; hint: string; placeholder: string; prompts: string[] }
> = {
  PUBLIC: {
    badge: 'Orientación pública',
    hint: 'Te ayudo a crear tu cuenta, consultar tu DNI con consentimiento Ley N.° 29733 o verificar tu correo.',
    placeholder: 'Ej.: ¿Cómo creo mi cuenta y verifico mi correo?',
    prompts: ['¿Cómo me registro paso a paso?', '¿Cómo funciona la consulta de DNI?'],
  },
  PATIENT: {
    badge: 'Panel Paciente',
    hint: 'Pregúntame cómo usar el portal, consultar especialidades/cupos o revisar tus citas y referencias.',
    placeholder: 'Ej.: ¿Qué especialidades tienen cupos disponibles?',
    prompts: [
      '¿Cómo saco una cita paso a paso?',
      '¿Qué especialidades tienen cupos disponibles?',
      'Resume mis citas y referencias',
    ],
  },
  ADMISSION_ADMIN: {
    badge: 'Panel Admisión HRA (MFA)',
    hint: 'Interpreto métricas de demanda, ocupación, referencias y notificaciones, y te guío en la gestión diaria.',
    placeholder: 'Ej.: Interpreta la demanda por especialidad y referencias pendientes',
    prompts: [
      'Interpreta las métricas de citas y demanda',
      '¿Cómo están las referencias y notificaciones?',
      '¿Cómo registro una excepción de horario?',
    ],
  },
  SECURITY_ADMIN: {
    badge: 'Panel Admin Seguridad (MFA)',
    hint: 'Interpreto latencia, caché Redis, cuotas de IA/DNI y eventos de auditoría anonimizados.',
    placeholder: 'Ej.: Analiza las métricas técnicas y eventos de seguridad de hoy',
    prompts: [
      'Interpreta latencia, caché y cuotas de hoy',
      'Resume los eventos de seguridad de las últimas 24 h',
      '¿Cómo restablezco el MFA de una cuenta?',
    ],
  },
};

function resolveUiProfile(
  state: ReturnType<typeof useAuth>['state'],
  pathname: string,
): AssistantProfile {
  if (state.status !== 'authenticated') return 'PUBLIC';
  const roles = state.identity.account.roles;
  const mfaOk = state.identity.authLevel === 'MFA_VERIFIED';
  const isSecurity = mfaOk && roles.includes('ADMIN_SEGURIDAD');
  const isAdmission = mfaOk && roles.includes('ADMISION_HRA');
  const isPatient = roles.includes('PACIENTE');

  if (isSecurity && isAdmission) {
    if (
      [
        '/admin/pacientes',
        '/admin/citas',
        '/admin/referencias',
        '/admin/programacion',
        '/admin/notificaciones',
      ].some((prefix) => pathname.startsWith(prefix))
    ) {
      return 'ADMISSION_ADMIN';
    }
    return 'SECURITY_ADMIN';
  }
  if (isSecurity) return 'SECURITY_ADMIN';
  if (isAdmission) return 'ADMISSION_ADMIN';
  if (isPatient) return 'PATIENT';
  return 'PUBLIC';
}

export function ChatbotWidget() {
  const { state } = useAuth();
  const location = useLocation();
  const isAuthenticated = state.status === 'authenticated';
  const accountId = isAuthenticated ? state.identity.account.id : null;
  const uiProfile = resolveUiProfile(state, location.pathname);
  const profileMeta = PROFILE_META[uiProfile];

  const [open, setOpen] = useState(false);
  const [locale, setLocale] = useState<ChatbotLocale>('es');
  const [faq, setFaq] = useState<FaqListResponse | null>(null);
  const [messages, setMessages] = useState<EphemeralChatMessage[]>([]);
  const [draftInput, setDraftInput] = useState('');
  const [optIn, setOptIn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [activeDraft, setActiveDraft] = useState<Record<string, unknown> | null>(null);
  const [listening, setListening] = useState(false);
  const [autoSpeak, setAutoSpeak] = useState(false);
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);

  const speechInSupported = isSpeechRecognitionSupported();
  const speechOutSupported = isSpeechSynthesisSupported();

  const requestSeqRef = useRef(0);
  const toggleBtnRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const prevAccountRef = useRef<string | null>(accountId);
  const panelWasOpenRef = useRef(false);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);

  function stopVoiceActivity() {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.abort();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    }
    setListening(false);
    stopSpeaking();
    setSpeakingMessageId(null);
  }

  // Clear ephemeral memory and stop voice immediately on logout or account switch (Q2)
  useEffect(() => {
    if (prevAccountRef.current !== accountId) {
      if (prevAccountRef.current !== null) broadcastChatbotClear();
      prevAccountRef.current = accountId;
      requestSeqRef.current += 1;
      stopVoiceActivity();
      setMessages([]);
      setActiveDraft(null);
      setBusy(false);
      setDraftInput('');
      setOptIn(false);
      setAnnouncement('Contexto temporal del asistente limpiado por cambio de sesión.');
    }
  }, [accountId]);

  useEffect(() => {
    if (!open) {
      stopVoiceActivity();
    }
  }, [open]);

  useEffect(() => {
    return () => {
      stopVoiceActivity();
    };
  }, []);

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

  function toggleVoiceInput() {
    if (!speechInSupported || busy) return;
    if (listening) {
      stopVoiceActivity();
      setAnnouncement('Dictado por voz detenido.');
      return;
    }
    stopSpeaking();
    setSpeakingMessageId(null);
    const rec = createSpeechRecognition(locale);
    if (!rec) return;
    recognitionRef.current = rec;
    setListening(true);
    setAnnouncement('Escuchando tu consulta por micrófono...');
    rec.onresult = (event) => {
      let transcript = '';
      for (let i = 0; i < event.results.length; i += 1) {
        transcript += event.results[i]?.[0]?.transcript ?? '';
      }
      if (transcript.trim()) {
        setDraftInput(transcript.trim().slice(0, 1000));
      }
    };
    rec.onerror = (event) => {
      setListening(false);
      recognitionRef.current = null;
      if (event.error === 'not-allowed') {
        setAnnouncement('Permiso de micrófono denegado por el navegador.');
      } else {
        setAnnouncement('No se pudo capturar audio. Puedes escribir tu consulta.');
      }
    };
    rec.onend = () => {
      setListening(false);
      recognitionRef.current = null;
      inputRef.current?.focus();
    };
    try {
      rec.start();
    } catch {
      setListening(false);
      recognitionRef.current = null;
    }
  }

  function handleSpeakMessage(msgId: string, text: string) {
    if (!speechOutSupported) return;
    if (speakingMessageId === msgId) {
      stopSpeaking();
      setSpeakingMessageId(null);
      return;
    }
    speakText(text, {
      onStart: () => setSpeakingMessageId(msgId),
      onEnd: () => setSpeakingMessageId((current) => (current === msgId ? null : current)),
    });
  }

  async function handleSend(customMessage?: string, selectedOpaqueHandles?: string[]) {
    const text = (customMessage ?? draftInput).trim();
    if (!text || busy) return;
    if (text.length > 1000) {
      setAnnouncement('El mensaje no puede superar 1000 caracteres.');
      return;
    }

    if (listening) {
      stopVoiceActivity();
    }

    const seq = ++requestSeqRef.current;
    const recentHistory = messages.slice(-6).map((m) => ({
      role: m.role,
      text: m.text.slice(0, 800),
    }));
    setBusy(true);
    setDraftInput('');
    setMessages((prev) => trimEphemeralWindow([...prev, { id: `u-${seq}`, role: 'user', text }]));

    const shouldUseStructuredTurn =
      isAuthenticated &&
      (Boolean(selectedOpaqueHandles?.length) ||
        (uiProfile === 'PATIENT' && /\b(reservar|borrador|cancelar\s+mi\s+cita)\b/i.test(text)));

    try {
      if (shouldUseStructuredTurn) {
        const resp = await postChatbotTurn({
          message: text,
          locale,
          externalProviderOptIn: optIn,
          selectedOpaqueHandles,
        });
        if (seq !== requestSeqRef.current) return;
        const msgId = `a-${seq}`;
        setMessages((prev) =>
          trimEphemeralWindow([
            ...prev,
            {
              id: msgId,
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
        if (autoSpeak && speechOutSupported) {
          handleSpeakMessage(msgId, resp.message);
        }
      } else {
        const resp = await postChatbotAssist({
          message: text,
          locale,
          currentRoute: location.pathname || '/',
          history: recentHistory,
        });
        if (seq !== requestSeqRef.current) return;
        const msgId = `a-${seq}`;
        setMessages((prev) =>
          trimEphemeralWindow([
            ...prev,
            {
              id: msgId,
              role: 'assistant',
              text: resp.replyText,
              operationalMode: resp.operationalMode,
              clinicalRefusal: resp.clinicalRefusal,
              fallbackActivated: resp.fallbackActivated,
              traditionalFormLinks: resp.suggestedLinks,
            },
          ]),
        );
        setAnnouncement(`Respuesta del asistente: ${resp.replyText}`);
        if (autoSpeak && speechOutSupported) {
          handleSpeakMessage(msgId, resp.replyText);
        }
      }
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
    stopVoiceActivity();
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
          className="inline-flex min-h-11 items-center gap-2 rounded-full border border-[#c5d1c8] bg-white px-4 py-2.5 text-sm font-semibold text-[#075b56] shadow-lg hover:bg-[#edf3eb] focus:ring-2 focus:ring-[#075b56] focus:ring-offset-2 focus:outline-none"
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
          className="flex max-h-[80vh] w-[min(24rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-[22px] border border-[#dde4dc] bg-white shadow-2xl"
        >
          <header className="flex items-center justify-between gap-2 bg-[#075b56] px-4 py-3 text-white">
            <div>
              <h2 className="text-sm font-bold">Asistente Administrativo HRA</h2>
              <p className="text-xs text-emerald-100">
                {profileMeta.badge} · Aislado por rol · Sin diagnóstico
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
                className="min-h-9 rounded-lg bg-[#054743] px-2 py-1 text-xs font-medium text-white"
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
                className="min-h-9 min-w-9 rounded-lg bg-[#054743] px-2 text-xs font-semibold text-white hover:bg-[#043b38]"
              >
                Cerrar
              </button>
            </div>
          </header>

          <div className="flex-1 space-y-3 overflow-y-auto p-3 text-sm">
            <div className="rounded-xl border border-[#dde4dc] bg-[#f8faf6] p-2.5 text-xs text-[#173c38]">
              <p className="font-semibold text-[#075b56]">{profileMeta.badge}</p>
              <p className="mt-0.5 text-[#52675e]">{profileMeta.hint}</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {profileMeta.prompts.map((promptText) => (
                  <button
                    key={promptText}
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSend(promptText)}
                    className="min-h-9 rounded-lg border border-[#075b56] bg-white px-2.5 py-1 text-left text-xs font-medium text-[#075b56] hover:bg-[#edf3eb] disabled:opacity-50"
                  >
                    {promptText}
                  </button>
                ))}
              </div>
            </div>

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
                    ? 'ml-6 rounded-xl bg-[#edf3eb] p-2.5 text-[#173c38]'
                    : 'mr-4 rounded-xl border border-[#dde4dc] bg-white p-2.5 text-[#173c38]'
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
                            className="min-h-9 rounded-lg bg-[#075b56] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#054743]"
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
                        className="text-xs font-semibold text-[#075b56] underline"
                      >
                        {lnk.label}
                      </Link>
                    ))}
                  </div>
                )}

                {msg.role === 'assistant' && speechOutSupported && (
                  <div className="mt-2 flex justify-end">
                    <button
                      type="button"
                      onClick={() => handleSpeakMessage(msg.id, msg.text)}
                      className="min-h-9 rounded border border-slate-300 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-900 hover:bg-slate-200"
                    >
                      {speakingMessageId === msg.id ? 'Detener audio' : 'Escuchar respuesta'}
                    </button>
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
            {!isAuthenticated && (
              <p className="mb-2 text-xs text-slate-700">
                Orientación disponible sin sesión. Para citas o paneles privados:{' '}
                <Link to="/login" className="font-semibold text-[#075b56] underline">
                  Ir a Iniciar sesión
                </Link>
              </p>
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSend();
              }}
              className="space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                {isAuthenticated && (
                  <label className="flex items-center gap-2 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={optIn}
                      onChange={(e) => setOptIn(e.target.checked)}
                      className="h-4 w-4"
                    />
                    <span>Privacidad administrativa (sin datos clínicos ni DNI).</span>
                  </label>
                )}
                {speechOutSupported && (
                  <label className="flex items-center gap-1.5 text-xs font-medium text-slate-800">
                    <input
                      type="checkbox"
                      checked={autoSpeak}
                      onChange={(e) => {
                        setAutoSpeak(e.target.checked);
                        if (!e.target.checked) {
                          stopSpeaking();
                          setSpeakingMessageId(null);
                        }
                      }}
                      className="h-4 w-4"
                    />
                    <span>Leer respuestas en voz alta</span>
                  </label>
                )}
              </div>
              {listening && (
                <p className="text-xs font-semibold text-rose-800" role="status">
                  Escuchando por micrófono... habla con claridad y detén o envía cuando termines.
                </p>
              )}
              <div className="flex gap-1.5">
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
                  placeholder={profileMeta.placeholder}
                  className="min-h-11 flex-1 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                />
                {speechInSupported && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={toggleVoiceInput}
                    aria-pressed={listening}
                    aria-label={listening ? 'Detener dictado por voz' : 'Voz: hablar por micrófono'}
                    className={`min-h-11 rounded-md border px-3 py-2 text-xs font-semibold ${
                      listening
                        ? 'border-rose-800 bg-rose-800 text-white'
                        : 'border-[#075b56] bg-white text-[#075b56] hover:bg-[#edf3eb]'
                    } disabled:opacity-50`}
                  >
                    {listening ? 'Detener' : 'Voz'}
                  </button>
                )}
                <button
                  type="submit"
                  disabled={busy || !draftInput.trim()}
                  className="min-h-11 rounded-lg bg-[#075b56] px-3.5 py-2 text-sm font-semibold text-white hover:bg-[#054743] disabled:opacity-50"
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
          </footer>
        </section>
      )}
    </aside>
  );
}
