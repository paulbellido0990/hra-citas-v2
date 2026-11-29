import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../app/AuthContext';
import { httpClient } from '../../shared/api/httpClient';
import { MfaCodeForm, mfaButton, mfaMessage } from './MfaVerifyPage';

interface Enrollment {
  otpauthUri: string;
  manualKey: string;
  periodSeconds: number;
  digits: number;
}

function EnrollmentForm() {
  const [data, setData] = useState<Enrollment>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const result = useRef<HTMLParagraphElement>(null);

  async function start() {
    setBusy(true);
    try {
      const response = await httpClient.post<Enrollment>('/auth/mfa/enroll/start');
      setData(response.data);
      setMessage(
        'Configuración disponible. Guarda la clave en tu autenticador para poder confirmar.',
      );
    } catch (error) {
      setMessage(mfaMessage(error));
    } finally {
      setBusy(false);
      result.current?.focus();
    }
  }

  return (
    <>
      <p ref={result} tabIndex={-1} role="status">
        {message}
      </p>
      {data ? (
        <dl className="space-y-2">
          <dt className="font-semibold">Clave manual</dt>
          <dd>
            <code className="break-all">{data.manualKey}</code>
          </dd>
          <dt className="font-semibold">URI del autenticador</dt>
          <dd>
            <a
              className="block break-all text-sky-900 underline"
              href={data.otpauthUri}
              rel="noreferrer"
            >
              {data.otpauthUri}
            </a>
          </dd>
          <dt className="font-semibold">Configuración</dt>
          <dd>
            {data.digits} dígitos, intervalo de {data.periodSeconds} segundos.
          </dd>
        </dl>
      ) : (
        <>
          <p>Si ya guardaste la clave en tu autenticador, ingresa el código para confirmar.</p>
          <button className={mfaButton} type="button" onClick={() => void start()} disabled={busy}>
            Generar clave de enrolamiento
          </button>
        </>
      )}
      <MfaCodeForm enrolling />
    </>
  );
}

export function MfaEnrollPage() {
  const { state } = useAuth();
  return (
    <section className="mx-auto max-w-lg space-y-4" aria-labelledby="mfa-enroll-title">
      <h1 id="mfa-enroll-title" className="text-2xl font-bold">
        Configurar autenticador
      </h1>
      {state.status === 'mfa-pending' ? (
        <EnrollmentForm />
      ) : (
        <p>Inicia sesión para configurar tu autenticador.</p>
      )}
      <Link to="/login" className="inline-flex min-h-11 items-center text-sky-900 underline">
        Volver a sesión
      </Link>
    </section>
  );
}
