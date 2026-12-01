import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../app/AuthContext';
import { ApiClientError, httpClient } from '../../shared/api/httpClient';

interface RecordSummary {
  id: string;
  hraHistoryCode: string;
  fullName: string;
}

function RecordLookup() {
  const { refresh } = useAuth();
  const [record, setRecord] = useState<RecordSummary>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const status = useRef<HTMLParagraphElement>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const id = String(new FormData(event.currentTarget).get('recordId') ?? '');
    setRecord(undefined);
    setMessage('');
    setBusy(true);
    try {
      const result = await httpClient.get<RecordSummary>(
        '/hospital-records/' + encodeURIComponent(id),
      );
      setRecord(result.data);
      setMessage('Registro disponible.');
    } catch (error) {
      if (error instanceof ApiClientError && error.status === 403) {
        setMessage('No tienes acceso a este registro.');
      } else if (error instanceof ApiClientError && error.status === 401) {
        void refresh();
        setMessage('Inicia sesión para consultar tu registro.');
      } else {
        setMessage('No pudimos consultar el registro. Vuelve a intentar.');
      }
    } finally {
      setBusy(false);
      status.current?.focus();
    }
  }

  return (
    <>
      <form onSubmit={submit} className="space-y-4">
        <label className="block">
          Identificador del registro
          <input
            name="recordId"
            className="block min-h-11 w-full rounded border border-slate-500 bg-white px-3 py-2 text-slate-950"
            pattern="[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
            maxLength={36}
            required
          />
        </label>
        <button
          className="min-h-11 rounded bg-sky-900 px-4 py-2 font-semibold text-white disabled:opacity-70"
          disabled={busy}
        >
          Consultar registro
        </button>
      </form>
      <p ref={status} tabIndex={-1} role="status">
        {message}
      </p>
      {record && (
        <dl className="space-y-2 rounded border border-slate-500 p-4">
          <dt className="font-semibold">Código de historia del HRA</dt>
          <dd>{record.hraHistoryCode}</dd>
          <dt className="font-semibold">Nombre completo</dt>
          <dd>{record.fullName}</dd>
        </dl>
      )}
    </>
  );
}

export function MyHospitalRecordPage() {
  const { state } = useAuth();
  const account =
    state.status === 'authenticated' && state.identity.account.roles.includes('PACIENTE')
      ? state.identity.account
      : undefined;
  return (
    <section aria-labelledby="my-record-heading" className="mx-auto max-w-lg space-y-4">
      <h1 id="my-record-heading" className="text-2xl font-bold">
        Mi registro hospitalario
      </h1>
      {!account ? (
        <p>Inicia sesión para consultar tu registro.</p>
      ) : account.hasLinkedHospitalRecord ? (
        <RecordLookup key={account.id} />
      ) : (
        <p>Tu cuenta aún no tiene un registro hospitalario vinculado.</p>
      )}
      <div className="flex flex-wrap items-center gap-4">
        {account && (
          <Link
            to="/mi-portal"
            className="inline-flex min-h-11 items-center rounded-md bg-sky-900 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-800"
          >
            Ir a Mi portal del paciente
          </Link>
        )}
        <Link to="/login" className="inline-flex min-h-11 items-center text-sky-900 underline">
          Volver a sesión
        </Link>
      </div>
    </section>
  );
}
