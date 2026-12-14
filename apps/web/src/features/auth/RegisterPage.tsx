import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { ApiClientError, httpClient } from '../../shared/api/httpClient';

export function registrationError(error: unknown): string {
  if (error instanceof ApiClientError) {
    if (error.status === 429) return 'Demasiados intentos. Espera antes de volver a intentar.';
    if (error.status === 403)
      return error.message || 'La comprobación de seguridad caducó. Vuelve a intentar.';
    if (error.status === 400) return error.message || 'Revisa los datos y vuelve a intentar.';
  }
  return 'No pudimos completar la solicitud. Vuelve a intentar más tarde.';
}

interface RegistrationConfig {
  allowRealEmails: boolean;
  dniAutofillEnabled: boolean;
  turnstileSiteKey: string | null;
}

interface DniAutofillResult {
  status: 'MATCHED' | 'NOT_FOUND';
  lpdpNotice: string;
  normalizedIdentity?: {
    fullName: string;
    givenNames?: string;
    paternalSurname?: string;
    maternalSurname?: string;
  };
}

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      callback: (token: string) => void;
      'expired-callback'?: () => void;
      'error-callback'?: () => void;
      language?: string;
    },
  ) => string;
  reset: (widgetId?: string) => void;
  remove?: (widgetId?: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const inputClass = 'hra-field';
const buttonClass = 'hra-button disabled:opacity-70';
const secondaryButtonClass = 'hra-button-secondary disabled:opacity-70';

export function RegisterPage() {
  const [config, setConfig] = useState<RegistrationConfig>({
    allowRealEmails: false,
    dniAutofillEnabled: false,
    turnstileSiteKey: null,
  });
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [turnstileToken, setTurnstileToken] = useState('');
  const [dniInput, setDniInput] = useState('');
  const [lpdpConsent, setLpdpConsent] = useState(false);
  const [dniBusy, setDniBusy] = useState(false);
  const [dniMessage, setDniMessage] = useState('');
  const [resolvedFullName, setResolvedFullName] = useState('');
  const result = useRef<HTMLParagraphElement>(null);
  const turnstileHostRef = useRef<HTMLDivElement>(null);
  const turnstileWidgetIdRef = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    void httpClient
      .get<RegistrationConfig>('/auth/registration-config')
      .then((res) => {
        if (active) setConfig(res.data);
      })
      .catch(() => {
        // Keep safe default synthetic mode if config endpoint is unavailable.
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const siteKey = config.turnstileSiteKey;
    if (!siteKey || !turnstileHostRef.current) return;

    let cancelled = false;
    const renderWidget = () => {
      if (cancelled || !window.turnstile || !turnstileHostRef.current) return;
      if (turnstileWidgetIdRef.current) {
        window.turnstile.remove?.(turnstileWidgetIdRef.current);
        turnstileWidgetIdRef.current = null;
      }
      turnstileWidgetIdRef.current = window.turnstile.render(turnstileHostRef.current, {
        sitekey: siteKey,
        language: 'es',
        callback: (token) => setTurnstileToken(token),
        'expired-callback': () => setTurnstileToken(''),
        'error-callback': () => setTurnstileToken(''),
      });
    };

    if (window.turnstile) {
      renderWidget();
    } else {
      const existingScript = document.querySelector<HTMLScriptElement>(
        'script[data-hra-turnstile="true"]',
      );
      if (existingScript) {
        existingScript.addEventListener('load', renderWidget, { once: true });
      } else {
        const script = document.createElement('script');
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        script.async = true;
        script.defer = true;
        script.dataset.hraTurnstile = 'true';
        script.addEventListener('load', renderWidget, { once: true });
        document.head.appendChild(script);
      }
    }

    return () => {
      cancelled = true;
      if (turnstileWidgetIdRef.current && window.turnstile?.remove) {
        window.turnstile.remove(turnstileWidgetIdRef.current);
        turnstileWidgetIdRef.current = null;
      }
    };
  }, [config.turnstileSiteKey]);

  async function lookupDni() {
    if (dniBusy) return;
    if (!/^[0-9]{8}$/.test(dniInput.trim())) {
      setDniMessage('Ingresa un DNI válido de 8 dígitos numéricos.');
      return;
    }
    if (!lpdpConsent) {
      setDniMessage(
        'Debes marcar el consentimiento informado (Ley N.° 29733) para consultar tu DNI.',
      );
      return;
    }
    if (!turnstileToken) {
      setDniMessage('Completa primero la verificación anti-bot de Cloudflare Turnstile.');
      return;
    }

    setDniBusy(true);
    setDniMessage('');
    try {
      const response = await httpClient.post<DniAutofillResult>('/auth/register/dni-lookup', {
        dni: dniInput.trim(),
        lpdpConsent: true,
        turnstileToken,
      });
      if (response.data.status === 'MATCHED' && response.data.normalizedIdentity) {
        setResolvedFullName(response.data.normalizedIdentity.fullName);
      } else {
        setResolvedFullName('');
      }
      setDniMessage(response.data.lpdpNotice);
    } catch (error) {
      setResolvedFullName('');
      if (error instanceof ApiClientError && error.message) {
        setDniMessage(error.message);
      } else {
        setDniMessage(
          'No fue posible consultar el DNI en este momento. Puedes continuar tu registro manualmente.',
        );
      }
    } finally {
      setDniBusy(false);
      // Turnstile tokens are single-use; reset widget so the subsequent submit gets a fresh token.
      setTurnstileToken('');
      if (turnstileWidgetIdRef.current && window.turnstile) {
        window.turnstile.reset(turnstileWidgetIdRef.current);
      }
    }
  }

  const emailLocalPart = emailInput.trim().toLowerCase().split('@')[0] ?? '';
  const pwChecks = {
    length: passwordInput.length >= 12 && passwordInput.length <= 128,
    upper: /[A-Z]/.test(passwordInput),
    lower: /[a-z]/.test(passwordInput),
    digitOrSymbol: /[0-9]|[^A-Za-z0-9]/.test(passwordInput),
    noEmail:
      !passwordInput ||
      (emailLocalPart.length < 4 ? true : !passwordInput.toLowerCase().includes(emailLocalPart)),
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (!pwChecks.length) {
      setMessage('La contraseña debe tener entre 12 y 128 caracteres.');
      result.current?.focus();
      return;
    }
    if (!pwChecks.upper) {
      setMessage('La contraseña debe incluir al menos una letra mayúscula (A-Z).');
      result.current?.focus();
      return;
    }
    if (!pwChecks.lower) {
      setMessage('La contraseña debe incluir al menos una letra minúscula (a-z).');
      result.current?.focus();
      return;
    }
    if (!pwChecks.digitOrSymbol) {
      setMessage('La contraseña debe incluir al menos un número o símbolo.');
      result.current?.focus();
      return;
    }
    if (!pwChecks.noEmail) {
      setMessage('La contraseña no puede contener tu correo electrónico.');
      result.current?.focus();
      return;
    }
    if (config.turnstileSiteKey && !turnstileToken) {
      setMessage('Completa la verificación anti-bot antes de solicitar tu registro.');
      result.current?.focus();
      return;
    }
    const data = new FormData(event.currentTarget);
    const form = event.currentTarget;
    setBusy(true);
    try {
      const payload: Record<string, unknown> = {
        email: data.get('email'),
        password: data.get('password'),
      };
      if (config.turnstileSiteKey && turnstileToken) {
        payload.turnstileToken = turnstileToken;
      }
      const response = await httpClient.post<{ message: string }>('/auth/register', payload);
      setMessage(response.data.message);
      form.reset();
      setEmailInput('');
      setPasswordInput('');
      setDniInput('');
      setLpdpConsent(false);
      setResolvedFullName('');
      setDniMessage('');
    } catch (error) {
      setMessage(registrationError(error));
    } finally {
      setBusy(false);
      if (config.turnstileSiteKey) {
        setTurnstileToken('');
        if (turnstileWidgetIdRef.current && window.turnstile) {
          window.turnstile.reset(turnstileWidgetIdRef.current);
        }
      }
      result.current?.focus();
    }
  }

  return (
    <section aria-labelledby="register-title" className="mx-auto max-w-lg space-y-4">
      <h1 id="register-title" className="text-2xl font-bold">
        Crear cuenta
      </h1>
      <p>
        {config.allowRealEmails
          ? 'Usa tu correo electrónico personal para recibir el enlace de verificación. El registro digital no vincula historias ni registros hospitalarios.'
          : 'Usa un correo sintético autorizado. El registro no vincula historias ni registros hospitalarios.'}
      </p>

      {config.dniAutofillEnabled && config.turnstileSiteKey && (
        <fieldset className="space-y-3 rounded border border-slate-400 bg-slate-50 p-4">
          <legend className="px-1 text-base font-semibold text-slate-950">
            Consulta informativa por DNI (opcional — Ley N.° 29733)
          </legend>
          <p className="text-sm text-slate-800">
            Conforme a la Ley N.° 29733 (Ley de Protección de Datos Personales del Perú), esta
            consulta es opcional, requiere tu consentimiento expreso y solo se usa para verificar
            tus nombres en pantalla sin almacenar tu DNI en este paso.
          </p>
          <label className="block">
            Número de DNI (8 dígitos)
            <input
              className={inputClass}
              name="dniLookup"
              inputMode="numeric"
              pattern="[0-9]{8}"
              maxLength={8}
              value={dniInput}
              onChange={(event) => setDniInput(event.target.value.replace(/\D/g, '').slice(0, 8))}
            />
          </label>
          <label className="flex min-h-11 items-start gap-2 text-sm text-slate-900">
            <input
              type="checkbox"
              className="mt-1 h-5 w-5 shrink-0"
              checked={lpdpConsent}
              onChange={(event) => setLpdpConsent(event.target.checked)}
            />
            <span>
              Autorizo expresamente consultar mi DNI únicamente para autocompletar mis nombres en
              este formulario (Ley N.° 29733). Puedo continuar manualmente sin usar esta opción.
            </span>
          </label>
          <button
            type="button"
            className={secondaryButtonClass}
            disabled={dniBusy}
            onClick={() => void lookupDni()}
          >
            {dniBusy ? 'Consultando DNI...' : 'Consultar DNI'}
          </button>
          {resolvedFullName && (
            <label className="block">
              Nombres y apellidos consultados (solo referencia visual)
              <input className={inputClass} value={resolvedFullName} readOnly />
            </label>
          )}
          {dniMessage && (
            <p role="status" aria-live="polite" className="text-sm text-slate-900">
              {dniMessage}
            </p>
          )}
        </fieldset>
      )}

      <form onSubmit={submit} className="space-y-4">
        <label className="block">
          {config.allowRealEmails ? 'Correo electrónico' : 'Correo sintético'}
          <input
            className={inputClass}
            name="email"
            type="email"
            autoComplete="email"
            maxLength={254}
            value={emailInput}
            onChange={(event) => setEmailInput(event.target.value)}
            required
          />
        </label>
        <label className="block">
          Contraseña
          <input
            className={inputClass}
            name="password"
            type="password"
            autoComplete="new-password"
            minLength={12}
            maxLength={128}
            value={passwordInput}
            onChange={(event) => setPasswordInput(event.target.value)}
            aria-describedby="password-help"
            required
          />
        </label>
        <div id="password-help" className="space-y-1 text-sm text-[#355249]">
          <p>
            Usa de 12 a 128 caracteres, con mayúsculas, minúsculas y al menos un número o símbolo.
            Evita incluir tu correo o DNI.
          </p>
          {passwordInput.length > 0 && (
            <ul className="grid gap-1 rounded-xl border border-[#dde4dc] bg-[#f8faf6] p-3 text-xs sm:grid-cols-2">
              <li className={pwChecks.length ? 'font-semibold text-[#075b56]' : 'text-[#52675e]'}>
                {pwChecks.length ? '✓' : '○'} 12 a 128 caracteres ({passwordInput.length})
              </li>
              <li className={pwChecks.upper ? 'font-semibold text-[#075b56]' : 'text-[#52675e]'}>
                {pwChecks.upper ? '✓' : '○'} Al menos una mayúscula (A-Z)
              </li>
              <li className={pwChecks.lower ? 'font-semibold text-[#075b56]' : 'text-[#52675e]'}>
                {pwChecks.lower ? '✓' : '○'} Al menos una minúscula (a-z)
              </li>
              <li
                className={
                  pwChecks.digitOrSymbol ? 'font-semibold text-[#075b56]' : 'text-[#52675e]'
                }
              >
                {pwChecks.digitOrSymbol ? '✓' : '○'} Al menos un número o símbolo
              </li>
              <li
                className={
                  pwChecks.noEmail
                    ? 'font-semibold text-[#075b56] sm:col-span-2'
                    : 'font-semibold text-rose-800 sm:col-span-2'
                }
              >
                {pwChecks.noEmail ? '✓' : '✕'} No contiene parte de tu correo electrónico
              </li>
            </ul>
          )}
        </div>

        {config.turnstileSiteKey && (
          <div className="space-y-1">
            <p className="text-sm font-medium text-slate-900">Verificación anti-bot</p>
            <div ref={turnstileHostRef} />
          </div>
        )}

        <button className={buttonClass} disabled={busy}>
          Solicitar registro
        </button>
      </form>
      <p ref={result} tabIndex={-1} role="status" aria-live="polite">
        {message}
      </p>
      <div className="flex flex-wrap gap-x-5">
        <Link
          to="/verify-contact"
          className="inline-flex min-h-11 items-center text-sky-900 underline"
        >
          Verificar mi contacto
        </Link>
        <Link to="/login" className="inline-flex min-h-11 items-center text-sky-900 underline">
          Ya tengo cuenta · Iniciar sesión
        </Link>
      </div>
    </section>
  );
}
