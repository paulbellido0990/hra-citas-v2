import { useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { httpClient, ApiClientError } from '../../shared/api/httpClient';
import { registrationError } from './RegisterPage';

export function VerifyContactPage() {
  const [searchParams] = useSearchParams();
  const initialToken = searchParams.get('token') ?? '';
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const result = useRef<HTMLParagraphElement>(null);
  async function submit(event: FormEvent<HTMLFormElement>, resend: boolean) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    try {
      const response = await httpClient.post<{ message: string }>(
        resend ? '/auth/verify-contact/resend' : '/auth/verify-contact',
        resend ? { email: data.get('email') } : { token: data.get('token') },
      );
      setMessage(response.data.message);
      form.reset();
    } catch (error) {
      setMessage(
        !resend && error instanceof ApiClientError && error.status === 400
          ? 'El código no es válido o ha caducado. Puedes solicitar otro.'
          : registrationError(error),
      );
    } finally {
      setBusy(false);
      result.current?.focus();
    }
  }
  const inputClass =
    'min-h-11 w-full rounded border border-slate-500 bg-white px-3 py-2 text-slate-950';
  const buttonClass =
    'min-h-11 rounded bg-sky-900 px-4 py-2 font-semibold text-white disabled:opacity-70';
  return (
    <section aria-labelledby="verify-title" className="mx-auto max-w-lg space-y-4">
      <h1 id="verify-title" className="text-2xl font-bold">
        Verificar contacto
      </h1>
      <p>Introduce el código que recibiste en el canal sintético.</p>
      <form className="space-y-3" onSubmit={(event) => void submit(event, false)}>
        <label className="block">
          Código de verificación
          <input
            className={inputClass}
            name="token"
            defaultValue={initialToken}
            autoComplete="one-time-code"
            spellCheck={false}
            minLength={32}
            maxLength={128}
            required
          />
        </label>
        <button className={buttonClass} disabled={busy}>
          Verificar código
        </button>
      </form>
      <h2 className="text-xl font-semibold">Solicitar otro código</h2>
      <form className="space-y-3" onSubmit={(event) => void submit(event, true)}>
        <label className="block">
          Correo sintético
          <input
            className={inputClass}
            name="email"
            type="email"
            autoComplete="email"
            maxLength={254}
            required
          />
        </label>
        <button className={buttonClass} disabled={busy}>
          Reenviar código
        </button>
      </form>
      <p ref={result} tabIndex={-1} role="status" aria-live="polite">
        {message}
      </p>
    </section>
  );
}
