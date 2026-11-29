import { useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { useAuth } from '../../app/AuthContext';
import { ApiClientError } from '../../shared/api/httpClient';

export const mfaButton =
  'min-h-11 rounded bg-sky-900 px-4 py-2 font-semibold text-white disabled:opacity-70';
export const mfaInput =
  'block min-h-11 w-full rounded border border-slate-500 bg-white px-3 py-2 text-slate-950';

export function mfaMessage(error: unknown) {
  if (error instanceof ApiClientError) {
    if (error.status === 429)
      return 'Demasiados intentos. Espera antes de volver a iniciar sesión.';
    if (error.status === 401) return 'Código no válido o sesión vencida. Usa un código nuevo.';
    if (error.status === 403) return 'La operación no está disponible para esta sesión.';
  }
  return 'No se pudo completar la solicitud. Vuelve a intentar.';
}

export function MfaCodeForm({ enrolling }: { enrolling: boolean }) {
  const { completeMfa } = useAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const result = useRef<HTMLParagraphElement>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const code = String(new FormData(form).get('code') ?? '');
    form.reset();
    setBusy(true);
    setMessage('');
    try {
      await completeMfa(enrolling, code);
      void navigate('/login');
    } catch (error) {
      setMessage(mfaMessage(error));
      result.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <label className="block">
        Código de seis dígitos
        <input
          className={mfaInput}
          name="code"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          required
        />
      </label>
      <button className={mfaButton} disabled={busy}>
        {enrolling ? 'Confirmar enrolamiento' : 'Verificar código'}
      </button>
      <p ref={result} tabIndex={-1} role="status">
        {message}
      </p>
    </form>
  );
}

export function MfaVerifyPage() {
  const { state } = useAuth();
  return (
    <section className="mx-auto max-w-lg space-y-4" aria-labelledby="mfa-verify-title">
      <h1 id="mfa-verify-title" className="text-2xl font-bold">
        Verificar segundo factor
      </h1>
      {state.status === 'mfa-pending' ? (
        <>
          <p>Ingresa el código actual de tu aplicación autenticadora.</p>
          <MfaCodeForm enrolling={false} />
        </>
      ) : (
        <p>Inicia sesión para verificar tu segundo factor.</p>
      )}
      <Link to="/login" className="inline-flex min-h-11 items-center text-sky-900 underline">
        Volver a sesión
      </Link>
    </section>
  );
}
