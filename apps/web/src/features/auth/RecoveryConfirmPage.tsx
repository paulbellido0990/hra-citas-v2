import { useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useAuth } from '../../app/AuthContext';
import { ApiClientError, httpClient } from '../../shared/api/httpClient';
import { registrationError } from './RegisterPage';

const fieldClass =
  'block min-h-11 w-full rounded border border-slate-500 bg-white px-3 py-2 text-slate-950';

export function RecoveryConfirmPage() {
  const [searchParams] = useSearchParams();
  const initialToken = searchParams.get('token') ?? '';
  const { refresh } = useAuth();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const status = useRef<HTMLParagraphElement>(null);
  const password = useRef<HTMLInputElement>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const input = new FormData(form);
    const token = String(input.get('token') ?? '').trim();
    const newPassword = String(input.get('newPassword') ?? '');
    if (password.current) password.current.value = '';
    setBusy(true);
    setMessage('');
    try {
      const response = await httpClient.post<{ message: string }>('/auth/recovery/confirm', {
        token,
        newPassword,
      });
      form.reset();
      httpClient.invalidateCsrfToken();
      setMessage(response.data.message);
      await refresh();
    } catch (error) {
      setMessage(
        error instanceof ApiClientError && error.status === 400
          ? 'Revisa la contraseña y el código. Si el código venció, solicita uno nuevo.'
          : registrationError(error),
      );
    } finally {
      setBusy(false);
      status.current?.focus();
    }
  }

  return (
    <section aria-labelledby="recovery-confirm-title" className="mx-auto max-w-lg space-y-4">
      <h1 id="recovery-confirm-title" className="text-2xl font-bold">
        Actualizar contraseña
      </h1>
      <form onSubmit={submit} className="space-y-4">
        <label className="block">
          Código de recuperación
          <input
            name="token"
            type="password"
            defaultValue={initialToken}
            autoComplete="one-time-code"
            minLength={32}
            maxLength={128}
            required
            className={fieldClass}
          />
        </label>
        <label className="block">
          Nueva contraseña
          <input
            ref={password}
            name="newPassword"
            type="password"
            autoComplete="new-password"
            minLength={12}
            maxLength={128}
            required
            className={fieldClass}
            aria-describedby="recovery-password-help"
          />
        </label>
        <p id="recovery-password-help">
          Usa de 12 a 128 caracteres, con mayúsculas, minúsculas y al menos un número o símbolo.
          Evita incluir tu correo o DNI.
        </p>
        <button
          disabled={busy}
          className="min-h-11 rounded bg-sky-900 px-4 py-2 font-semibold text-white disabled:opacity-70"
        >
          Actualizar contraseña
        </button>
      </form>
      <p ref={status} tabIndex={-1} role="status">
        {message}
      </p>
      <div className="flex flex-wrap gap-x-5">
        <Link
          className="inline-flex min-h-11 items-center text-sky-900 underline"
          to="/recovery/request"
        >
          Solicitar otro código
        </Link>
        <Link className="inline-flex min-h-11 items-center text-sky-900 underline" to="/login">
          Volver a iniciar sesión
        </Link>
      </div>
    </section>
  );
}
