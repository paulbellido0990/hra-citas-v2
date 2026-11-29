import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../app/AuthContext';
import { ApiClientError } from '../../shared/api/httpClient';

const inputClass =
  'min-h-11 w-full rounded border border-slate-500 bg-white px-3 py-2 text-slate-950';
const buttonClass =
  'min-h-11 rounded bg-sky-900 px-4 py-2 font-semibold text-white disabled:opacity-70';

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
  const result = useRef<HTMLParagraphElement>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  const hasSession = state.status === 'authenticated' || state.status === 'mfa-pending';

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
    void run(() => login(String(data.get('email') ?? ''), password));
  }

  return (
    <section aria-labelledby="login-title" className="mx-auto max-w-lg space-y-4">
      <h1 id="login-title" className="text-2xl font-bold">
        {hasSession ? 'Tu sesión' : 'Iniciar sesión'}
      </h1>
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
                required
              />
            </label>
            <label className="block">
              Contraseña
              <input
                ref={passwordField}
                name="password"
                className={inputClass}
                type="password"
                autoComplete="current-password"
                maxLength={128}
                required
              />
            </label>
            <button className={buttonClass} disabled={busy}>
              Iniciar sesión
            </button>
          </form>
          <Link
            to="/recovery/request"
            className="inline-flex min-h-11 items-center text-sky-900 underline"
          >
            Recuperar acceso
          </Link>
          <Link to="/register" className="inline-flex min-h-11 items-center text-sky-900 underline">
            Crear cuenta
          </Link>
        </>
      ) : null}
    </section>
  );
}
