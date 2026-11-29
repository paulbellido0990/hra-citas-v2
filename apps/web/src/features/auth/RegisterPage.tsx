import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { ApiClientError, httpClient } from '../../shared/api/httpClient';

export function registrationError(error: unknown): string {
  if (error instanceof ApiClientError) {
    if (error.status === 429) return 'Demasiados intentos. Espera antes de volver a intentar.';
    if (error.status === 403) return 'La comprobación de seguridad caducó. Vuelve a intentar.';
    if (error.status === 400) return 'Revisa los datos y vuelve a intentar.';
  }
  return 'No pudimos completar la solicitud. Vuelve a intentar más tarde.';
}

const inputClass =
  'min-h-11 w-full rounded border border-slate-500 bg-white px-3 py-2 text-slate-950';
const buttonClass =
  'min-h-11 rounded bg-sky-900 px-4 py-2 font-semibold text-white disabled:opacity-70';

export function RegisterPage() {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const result = useRef<HTMLParagraphElement>(null);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const form = event.currentTarget;
    setBusy(true);
    try {
      const response = await httpClient.post<{ message: string }>('/auth/register', {
        email: data.get('email'),
        password: data.get('password'),
      });
      setMessage(response.data.message);
      form.reset();
    } catch (error) {
      setMessage(registrationError(error));
    } finally {
      setBusy(false);
      result.current?.focus();
    }
  }
  return (
    <section aria-labelledby="register-title" className="mx-auto max-w-lg space-y-4">
      <h1 id="register-title" className="text-2xl font-bold">
        Crear cuenta
      </h1>
      <p>
        Usa un correo sintético autorizado. El registro no vincula historias ni registros
        hospitalarios.
      </p>
      <form onSubmit={submit} className="space-y-4">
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
        <label className="block">
          Contraseña
          <input
            className={inputClass}
            name="password"
            type="password"
            autoComplete="new-password"
            minLength={12}
            maxLength={128}
            aria-describedby="password-help"
            required
          />
        </label>
        <p id="password-help">
          Usa de 12 a 128 caracteres, con mayúsculas, minúsculas y al menos un número o símbolo.
          Evita incluir tu correo o DNI.
        </p>
        <button className={buttonClass} disabled={busy}>
          Solicitar registro
        </button>
      </form>
      <p ref={result} tabIndex={-1} role="status" aria-live="polite">
        {message}
      </p>
      <Link
        to="/verify-contact"
        className="inline-flex min-h-11 items-center text-sky-900 underline"
      >
        Verificar mi contacto
      </Link>
    </section>
  );
}
