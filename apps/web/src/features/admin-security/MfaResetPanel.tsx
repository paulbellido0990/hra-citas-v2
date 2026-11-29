import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../app/AuthContext';
import { ApiClientError, httpClient } from '../../shared/api/httpClient';
import { mfaButton, mfaInput, mfaMessage } from '../mfa/MfaVerifyPage';

export function MfaResetPanel() {
  const { state } = useAuth();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const result = useRef<HTMLParagraphElement>(null);
  const retry = useRef<{ account: string; reason: string; key: string } | undefined>(undefined);
  const authorized =
    state.status === 'authenticated' &&
    state.identity.authLevel === 'MFA_VERIFIED' &&
    state.identity.account.roles.includes('ADMIN_SEGURIDAD');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const account = String(data.get('account') ?? '')
      .trim()
      .toLowerCase();
    const reason = String(data.get('reason') ?? '').trim();
    if (state.status !== 'authenticated' || account === state.identity.account.id) {
      setMessage('Otro administrador debe restablecer el MFA de tu cuenta.');
      result.current?.focus();
      return;
    }
    if (!retry.current || retry.current.account !== account || retry.current.reason !== reason) {
      retry.current = { account, reason, key: crypto.randomUUID() };
    }
    setBusy(true);
    try {
      const response = await httpClient.post<{ message: string }>(
        '/admin/accounts/' + encodeURIComponent(account) + '/mfa-reset',
        { reason },
        { idempotencyKey: retry.current.key },
      );
      setMessage(response.data.message);
      retry.current = undefined;
      form.reset();
    } catch (error) {
      setMessage(
        error instanceof ApiClientError && error.status === 409
          ? 'La solicitud cambió. Envía el restablecimiento nuevamente.'
          : mfaMessage(error),
      );
      if (error instanceof ApiClientError && error.status === 409) retry.current = undefined;
    } finally {
      setBusy(false);
      result.current?.focus();
    }
  }

  return (
    <section className="mx-auto max-w-lg space-y-4" aria-labelledby="mfa-reset-title">
      <h1 id="mfa-reset-title" className="text-2xl font-bold">
        Restablecer MFA
      </h1>
      {authorized ? (
        <form onSubmit={submit} className="space-y-4">
          <label className="block">
            Identificador de la cuenta
            <input
              className={mfaInput}
              name="account"
              type="text"
              required
              maxLength={36}
              pattern="[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
            />
          </label>
          <label className="block">
            Motivo del restablecimiento
            <textarea className={mfaInput} name="reason" minLength={10} maxLength={255} required />
          </label>
          <p>Usa un motivo administrativo breve, sin credenciales ni códigos.</p>
          <button className={mfaButton} disabled={busy}>
            Restablecer MFA de la cuenta
          </button>
        </form>
      ) : (
        <p>Acceso reservado a administradores de seguridad con segundo factor verificado.</p>
      )}
      <p ref={result} tabIndex={-1} role="status">
        {message}
      </p>
      <Link to="/login" className="inline-flex min-h-11 items-center text-sky-900 underline">
        Volver a sesión
      </Link>
    </section>
  );
}
