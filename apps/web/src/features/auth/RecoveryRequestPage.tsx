import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { httpClient } from '../../shared/api/httpClient';
import { registrationError } from './RegisterPage';

export function RecoveryRequestPage() {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const status = useRef<HTMLParagraphElement>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const email = String(new FormData(form).get('email') ?? '');
    setBusy(true);
    setMessage('');
    try {
      const response = await httpClient.post<{ message: string }>('/auth/recovery/request', {
        email,
      });
      setMessage(response.data.message);
      form.reset();
    } catch (error) {
      setMessage(registrationError(error));
    } finally {
      setBusy(false);
      status.current?.focus();
    }
  }

  return (
    <section aria-labelledby="recovery-request-title" className="mx-auto max-w-lg space-y-4">
      <h1 id="recovery-request-title" className="text-2xl font-bold">
        Recuperar acceso
      </h1>
      <p>Usa el correo sintético de tu cuenta para solicitar un código de recuperación.</p>
      <form onSubmit={submit} className="space-y-4">
        <label className="block">
          Correo de la cuenta
          <input
            name="email"
            type="email"
            autoComplete="email"
            required
            maxLength={254}
            className="block min-h-11 w-full rounded border border-slate-500 bg-white px-3 py-2 text-slate-950"
          />
        </label>
        <button
          disabled={busy}
          className="min-h-11 rounded bg-sky-900 px-4 py-2 font-semibold text-white disabled:opacity-70"
        >
          Enviar solicitud
        </button>
      </form>
      <p ref={status} tabIndex={-1} role="status">
        {message}
      </p>
      <div className="flex flex-wrap gap-x-5">
        <Link
          className="inline-flex min-h-11 items-center text-sky-900 underline"
          to="/recovery/confirm"
        >
          Usar un código de recuperación
        </Link>
        <Link className="inline-flex min-h-11 items-center text-sky-900 underline" to="/login">
          Volver a iniciar sesión
        </Link>
      </div>
    </section>
  );
}
