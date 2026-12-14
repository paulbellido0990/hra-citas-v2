import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { httpClient } from '../../shared/api/httpClient';
import { registrationError } from './RegisterPage';

export function RecoveryRequestPage() {
  const [allowRealEmails, setAllowRealEmails] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const status = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    let active = true;
    void httpClient
      .get<{ allowRealEmails: boolean }>('/auth/registration-config')
      .then((res) => {
        if (active) setAllowRealEmails(Boolean(res.data.allowRealEmails));
      })
      .catch(() => {
        // Keep safe default copy if config endpoint is unavailable.
      });
    return () => {
      active = false;
    };
  }, []);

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
      <p>
        {allowRealEmails
          ? 'Ingresa el correo electrónico de tu cuenta para recibir el enlace y código de recuperación.'
          : 'Usa el correo sintético de tu cuenta para solicitar un código de recuperación.'}
      </p>
      <form onSubmit={submit} className="space-y-4">
        <label className="block">
          Correo de la cuenta
          <input
            name="email"
            type="email"
            autoComplete="email"
            required
            maxLength={254}
            className="block hra-field"
          />
        </label>
        <button disabled={busy} className="hra-button disabled:opacity-70">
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
