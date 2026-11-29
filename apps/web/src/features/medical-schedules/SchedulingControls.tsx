import { useCallback, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../app/AuthContext';
import { ApiClientError } from '../../shared/api/httpClient';

export const field = 'min-h-11 w-full rounded-md border border-slate-500 bg-white px-3 py-2';
export const button =
  'min-h-11 rounded-md bg-sky-900 px-4 py-2 font-semibold text-white disabled:opacity-60';
export const panel = 'min-w-0 space-y-4 rounded-lg border border-slate-300 bg-white p-4';
export const grid = 'grid gap-4 sm:grid-cols-2';
export const timeFormat = new Intl.DateTimeFormat('es-PE', {
  timeZone: 'America/Lima',
  hour: '2-digit',
  minute: '2-digit',
});
export const states = { PREPARED: 'Preparada', PUBLISHED: 'Publicada', WITHDRAWN: 'Retirada' };

export function Label({ title, children }: { title: string; children: ReactNode }) {
  return (
    <label className="block min-w-0 space-y-1 font-medium">
      <span>{title}</span>
      {children}
    </label>
  );
}

export function Select({
  name,
  title,
  options,
  value,
  defaultValue,
  onChange,
  required = true,
}: {
  name: string;
  title: string;
  options: ReadonlyArray<readonly [string, string]>;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  required?: boolean;
}) {
  return (
    <Label title={title}>
      <select
        className={field}
        name={name}
        required={required}
        value={value}
        defaultValue={defaultValue}
        onChange={onChange ? (event) => onChange(event.currentTarget.value) : undefined}
      >
        <option value="">{required ? 'Selecciona una opción' : 'Todos'}</option>
        {options.map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </select>
    </Label>
  );
}

export function IntervalFields({
  initial,
}: {
  initial?: { date: string; startLocal: string; endLocal: string };
}) {
  return (
    <>
      <Label title="Fecha (Lima)">
        <input className={field} name="date" type="date" defaultValue={initial?.date} required />
      </Label>
      <Label title="Hora de inicio">
        <input
          className={field}
          name="startLocal"
          type="time"
          defaultValue={initial?.startLocal}
          required
        />
      </Label>
      <Label title="Hora de fin">
        <input
          className={field}
          name="endLocal"
          type="time"
          defaultValue={initial?.endLocal}
          required
        />
      </Label>
    </>
  );
}
export function formValues(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  return (name: string) => String(data.get(name) ?? '');
}
export function reasonOptions() {
  return [
    ['SCHEDULE_CORRECTION', 'Corrección de agenda'],
    ['CAPACITY_ADJUSTMENT', 'Ajuste de capacidad'],
    ['ABSENCE', 'Ausencia'],
    ['RESOURCE_UNAVAILABLE', 'Recurso no disponible'],
    ['DEMO_CONFIGURATION', 'Configuración de la demostración'],
    ['OTHER_ADMINISTRATIVE', 'Otro motivo administrativo'],
  ] as const;
}

export function useFeedback() {
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const run = useCallback(async (job: () => Promise<void>, success = '') => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      await job();
      setStatus(success);
    } catch (cause) {
      setError(
        cause instanceof ApiClientError
          ? cause.message
          : 'No fue posible completar la operación. Vuelve a intentarlo.',
      );
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, []);
  return { status, error, busy, run };
}

export function Feedback({
  status,
  error,
  busy,
}: Pick<ReturnType<typeof useFeedback>, 'status' | 'error' | 'busy'>) {
  return (
    <>
      <p role="status" aria-live="polite">
        {busy ? 'Procesando…' : status}
      </p>
      {error && (
        <p role="alert" className="font-semibold text-red-800">
          {error}
        </p>
      )}
    </>
  );
}

export function SchedulingAccess({
  roles,
  admin,
  children,
}: {
  roles: string[];
  admin?: boolean;
  children: ReactNode;
}) {
  const { state } = useAuth();
  if (state.status === 'checking') return <p role="status">Comprobando sesión…</p>;
  if (state.status === 'mfa-pending')
    return (
      <p>
        Completa la verificación en{' '}
        <Link to="/login" className="underline">
          Mi sesión
        </Link>
        .
      </p>
    );
  if (state.status !== 'authenticated')
    return (
      <p>
        <Link to="/login" className="underline">
          Inicia sesión
        </Link>{' '}
        para acceder.
      </p>
    );
  if (
    !roles.some((role) => state.identity.account.roles.includes(role)) ||
    (admin && state.identity.authLevel !== 'MFA_VERIFIED')
  ) {
    return <p role="alert">Tu sesión no tiene permiso para esta operación.</p>;
  }
  return children;
}
