import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../app/AuthContext';
import { ApiClientError } from '../../shared/api/httpClient';
import { HraAuthMascot, type MascotMode } from '../../shared/ui/HraAuthMascot';

const inputClass = 'hra-field';
const buttonClass = 'hra-button disabled:opacity-70';

function loginError(error: unknown): string {
  if (error instanceof ApiClientError) {
    if (error.status === 401) return 'Correo o contraseña no válidos.';
    if (error.status === 429) return 'Demasiados intentos. Espera antes de volver a intentar.';
    if (error.status === 403) return 'La comprobación de seguridad caducó. Vuelve a intentar.';
  }
  return 'No pudimos completar la solicitud. Vuelve a intentar.';
}

export function LoginPage() {
  const { state, notice, login, logout, refresh } = useAuth();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [emailInput, setEmailInput] = useState('');
  const [emailFocused, setEmailFocused] = useState(false);
  const [passwordFocused, setPasswordFocused] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const result = useRef<HTMLParagraphElement>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  const hasSession = state.status === 'authenticated' || state.status === 'mfa-pending';

  const mascotMode: MascotMode = passwordFocused
    ? showPassword
      ? 'peek'
      : 'password'
    : emailFocused
      ? 'email'
      : 'idle';
  const lookProgress = Math.min(1, emailInput.length / 28);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      await action();
      result.current?.focus();
    } catch (error) {
      setMessage(loginError(error));
      result.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const password = String(data.get('password') ?? '');
    if (passwordField.current) passwordField.current.value = '';
    setShowPassword(false);
    void run(() => login(String(data.get('email') ?? ''), password));
  }

  return (
    <section aria-labelledby="login-title" className="mx-auto max-w-lg space-y-5">
      {!hasSession && state.status === 'anonymous' && (
        <HraAuthMascot mode={mascotMode} lookProgress={lookProgress} />
      )}
      <div className={!hasSession && state.status === 'anonymous' ? 'text-center' : ''}>
        <h1 id="login-title" className="text-2xl font-bold text-[#073b35]">
          {hasSession ? 'Tu sesión' : 'Iniciar sesión'}
        </h1>
        {!hasSession && state.status === 'anonymous' && (
          <p className="mt-1 text-sm text-[#40594e]">
            Ingresa con tu correo verificado y contraseña registrados.
          </p>
        )}
      </div>
      <p ref={result} tabIndex={-1} role="status" aria-live="polite">
        {message || notice || (state.status === 'checking' ? 'Comprobando sesión…' : '')}
      </p>
      {hasSession ? (
        <div className="space-y-4">
          {state.status === 'authenticated' ? (
            <p>
              Sesión iniciada como{' '}
              <strong className="break-all">{state.identity.account.email}</strong>.
            </p>
          ) : (
            <p>Tu cuenta requiere verificación multifactor para acceder a funciones protegidas.</p>
          )}
          {state.status === 'mfa-pending' && (
            <ul className="space-y-2">
              <li>
                <Link
                  className="inline-flex min-h-11 items-center text-sky-900 underline"
                  to="/mfa/enroll"
                >
                  Configurar autenticador
                </Link>
              </li>
              <li>
                <Link
                  className="inline-flex min-h-11 items-center text-sky-900 underline"
                  to="/mfa/verify"
                >
                  Verificar segundo factor
                </Link>
              </li>
            </ul>
          )}
          {state.status === 'authenticated' &&
            state.identity.authLevel === 'MFA_VERIFIED' &&
            state.identity.account.roles.includes('ADMIN_SEGURIDAD') && (
              <>
                <Link
                  className="flex min-h-11 items-center text-sky-900 underline"
                  to="/admin/mfa-reset"
                >
                  Restablecer MFA
                </Link>
                <Link
                  className="flex min-h-11 items-center text-sky-900 underline"
                  to="/admin/audit-logs"
                >
                  Bitácora de auditoría
                </Link>
              </>
            )}
          {state.status === 'authenticated' &&
            state.identity.authLevel === 'MFA_VERIFIED' &&
            state.identity.account.roles.some(
              (role) => role === 'ADMIN_SEGURIDAD' || role === 'ADMISION_HRA',
            ) && (
              <Link
                className="flex min-h-11 items-center text-sky-900 underline"
                to="/admin/account-access"
              >
                Gestionar acceso a cuentas
              </Link>
            )}
          {state.status === 'authenticated' &&
            state.identity.account.roles.includes('PACIENTE') && (
              <Link
                className="flex min-h-11 items-center text-sky-900 underline"
                to="/my-hospital-record"
              >
                Mi registro hospitalario
              </Link>
            )}
          <button
            type="button"
            className={buttonClass}
            disabled={busy}
            onClick={() => void run(logout)}
          >
            Cerrar sesión
          </button>
        </div>
      ) : state.status === 'unavailable' ? (
        <div className="space-y-4">
          <p>No pudimos comprobar tu sesión.</p>
          <button
            type="button"
            className={buttonClass}
            disabled={busy}
            onClick={() => void run(refresh)}
          >
            Volver a comprobar
          </button>
        </div>
      ) : state.status === 'anonymous' ? (
        <>
          <form onSubmit={submit} className="space-y-4">
            <label className="block">
              Correo verificado
              <input
                name="email"
                className={inputClass}
                type="email"
                autoComplete="username"
                maxLength={254}
                value={emailInput}
                onChange={(event) => setEmailInput(event.target.value)}
                onFocus={() => setEmailFocused(true)}
                onBlur={() => setEmailFocused(false)}
                required
              />
            </label>
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="login-password-input" className="block font-medium text-[#173c38]">
                  Contraseña
                </label>
                <Link
                  to="/recovery/request"
                  className="inline-flex min-h-11 items-center text-sm font-semibold text-[#075b56] underline underline-offset-4 hover:text-[#087f78]"
                >
                  Recuperar acceso
                </Link>
              </div>
              <div className="relative">
                <input
                  id="login-password-input"
                  ref={passwordField}
                  name="password"
                  className={`${inputClass} pr-24`}
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  maxLength={128}
                  onFocus={() => setPasswordFocused(true)}
                  onBlur={() => setPasswordFocused(false)}
                  required
                />
                <button
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Ocultar clave' : 'Mostrar clave'}
                  aria-pressed={showPassword}
                  className="absolute top-1/2 right-2 inline-flex min-h-9 -translate-y-1/2 items-center gap-1 rounded-lg px-2.5 text-xs font-semibold text-[#075b56] transition hover:bg-[#edf3eb] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#075b56]"
                >
                  {showPassword ? 'Ocultar' : 'Mostrar'}
                </button>
              </div>
            </div>
            <button className={`${buttonClass} hra-button-pill`} disabled={busy}>
              Iniciar sesión
            </button>
          </form>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1 text-sm text-[#40594e]">
            <span>¿Aún no tienes cuenta?</span>
            <Link
              to="/register"
              className="inline-flex min-h-11 items-center font-semibold text-[#075b56] underline underline-offset-4 hover:text-[#087f78]"
            >
              Crear cuenta
            </Link>
          </div>
        </>
      ) : null}
    </section>
  );
}
