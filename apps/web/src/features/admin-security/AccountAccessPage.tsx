import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../app/AuthContext';
import { ApiClientError, httpClient } from '../../shared/api/httpClient';
import {
  changeReportScope,
  readReportScopes,
  reportActionLabels,
  type ReportScopeView,
} from '../reports/report-capabilities';

const uuidPattern = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const fieldClass =
  'block min-h-11 w-full rounded border border-slate-500 bg-white px-3 py-2 text-slate-950';
const roles = [
  { code: 'PACIENTE', label: 'Paciente' },
  { code: 'ADMISION_HRA', label: 'Admisión HRA' },
  { code: 'ADMIN_SEGURIDAD', label: 'Administración de seguridad' },
] as const;
const labels = {
  roles: 'Actualizar roles',
  status: 'Actualizar estado',
  link: 'Vincular registro',
};
type Operation = keyof typeof labels;

function errorMessage(error: unknown) {
  if (error instanceof ApiClientError) {
    if (error.status === 401) return 'Tu sesión ya no está vigente. Vuelve a iniciar sesión.';
    if (error.status === 403)
      return 'La operación no está autorizada. Comprueba tus permisos y el destino.';
    if (error.status === 404) return 'No se encontró la cuenta indicada.';
    if (error.status === 409) return 'El estado actual o un vínculo existente impide el cambio.';
    if (error.status === 400) return 'Revisa los identificadores, el motivo y los demás datos.';
  }
  return 'No pudimos completar el cambio. Vuelve a intentar.';
}

function AccountAccessForm({ admin, canLink }: { admin: boolean; canLink: boolean }) {
  const { refresh } = useAuth();
  const [operation, setOperation] = useState<Operation>(admin ? 'roles' : 'link');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const result = useRef<HTMLParagraphElement>(null);
  const retry = useRef<{ request: string; key: string } | undefined>(undefined);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const accountId = String(data.get('accountId') ?? '').toLowerCase();
    const reason = String(data.get('reason') ?? '').trim();
    const selected = data.getAll('role').map(String);
    if (operation === 'roles' && selected.length === 0) {
      setMessage('Selecciona al menos un rol.');
      result.current?.focus();
      return;
    }
    const path =
      operation === 'link'
        ? '/admin/hospital-record-links'
        : '/admin/accounts/' + accountId + '/' + operation;
    const method = operation === 'link' ? 'POST' : operation === 'roles' ? 'PUT' : 'PATCH';
    const body =
      operation === 'link'
        ? { accountId, hospitalRecordId: String(data.get('recordId') ?? '').toLowerCase(), reason }
        : operation === 'roles'
          ? { roles: selected, reason }
          : { status: String(data.get('status') ?? ''), reason };
    const request = JSON.stringify({ path, method, body });
    if (retry.current?.request !== request) retry.current = { request, key: crypto.randomUUID() };
    setBusy(true);
    setMessage('');
    try {
      const response = await httpClient.request<{ message: string }>(path, {
        method,
        body,
        idempotencyKey: retry.current.key,
      });
      retry.current = undefined;
      setMessage(response.data.message);
      form.reset();
    } catch (error) {
      if (error instanceof ApiClientError && error.status < 500) retry.current = undefined;
      setMessage(errorMessage(error));
      if (error instanceof ApiClientError && error.status === 401) void refresh();
    } finally {
      setBusy(false);
      result.current?.focus();
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <label className="block">
        Operación
        <select
          className={fieldClass}
          value={operation}
          onChange={(event) => setOperation(event.target.value as Operation)}
          disabled={busy}
        >
          {admin && (
            <>
              <option value="roles">Asignar o revocar roles</option>
              <option value="status">Cambiar estado</option>
            </>
          )}
          {canLink && <option value="link">Vincular registro hospitalario</option>}
        </select>
      </label>
      <label className="block">
        Identificador de cuenta
        <input
          className={fieldClass}
          name="accountId"
          pattern={uuidPattern}
          maxLength={36}
          required
        />
      </label>
      {operation === 'roles' && (
        <fieldset className="rounded border border-slate-500 px-3">
          <legend className="px-1">Roles que conservará la cuenta</legend>
          {roles.map(({ code, label }) => (
            <label key={code} className="flex min-h-11 items-center gap-3">
              <input type="checkbox" name="role" value={code} />
              {label}
            </label>
          ))}
        </fieldset>
      )}
      {operation === 'status' && (
        <label className="block">
          Estado de la cuenta
          <select className={fieldClass} name="status" required>
            <option value="ACTIVE">Activa</option>
            <option value="SUSPENDED">Suspendida</option>
            <option value="DEACTIVATED">Desactivada</option>
          </select>
        </label>
      )}
      {operation === 'link' && (
        <label className="block">
          Registro hospitalario del HRA
          <input
            className={fieldClass}
            name="recordId"
            pattern={uuidPattern}
            maxLength={36}
            required
          />
        </label>
      )}
      <label className="block">
        Motivo
        <textarea
          className={fieldClass}
          name="reason"
          required
          minLength={10}
          maxLength={255}
          aria-describedby="access-reason-help"
        />
      </label>
      <p id="access-reason-help">Describe el sustento administrativo sin incluir credenciales.</p>
      <button
        className="min-h-11 rounded bg-sky-900 px-4 py-2 font-semibold text-white disabled:opacity-70"
        disabled={busy}
      >
        {labels[operation]}
      </button>
      <p ref={result} tabIndex={-1} role="status">
        {message}
      </p>
    </form>
  );
}

function ReportScopesPanel() {
  const { refresh } = useAuth();
  const [accountId, setAccountId] = useState('');
  const [views, setViews] = useState<ReportScopeView[]>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const retry = useRef<{ intent: string; key: string }>(undefined);
  const result = useRef<HTMLParagraphElement>(null);

  async function load(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const id = accountId.trim();
    setBusy(true);
    setViews(undefined);
    setMessage('');
    try {
      setViews(await readReportScopes(id));
      setMessage('Permisos consultados.');
    } catch (error) {
      setMessage(errorMessage(error));
      if (error instanceof ApiClientError && error.status === 401) void refresh();
    } finally {
      setBusy(false);
      result.current?.focus();
    }
  }

  async function mutate(view: ReportScopeView) {
    if (busy) return;
    const id = accountId.trim();
    const intent = JSON.stringify([id, view.action, !view.enabled, view.revision]);
    if (retry.current?.intent !== intent) retry.current = { intent, key: crypto.randomUUID() };
    setBusy(true);
    setMessage('');
    try {
      await changeReportScope(id, view, retry.current.key);
      retry.current = undefined;
      setViews(undefined);
      setViews(await readReportScopes(id));
      setMessage('Permisos actualizados.');
    } catch (error) {
      if (error instanceof ApiClientError && error.status < 500) {
        retry.current = undefined;
        setViews(undefined);
        if (error.status === 401) void refresh();
      }
      setMessage(
        error instanceof ApiClientError && error.status === 409
          ? 'La concesión cambió. Consulta los permisos otra vez.'
          : errorMessage(error),
      );
    } finally {
      setBusy(false);
      result.current?.focus();
    }
  }

  return (
    <section
      aria-labelledby="report-scopes-heading"
      className="space-y-3 border-t border-slate-400 pt-4"
    >
      <h2 id="report-scopes-heading" className="text-xl font-semibold">
        Permisos de reportes
      </h2>
      <form className="space-y-3" onSubmit={load}>
        <label className="block">
          Cuenta para permisos de reportes
          <input
            className={fieldClass}
            value={accountId}
            disabled={busy}
            required
            pattern={uuidPattern}
            maxLength={36}
            onChange={(event) => {
              setAccountId(event.target.value);
              setViews(undefined);
              setMessage('');
              retry.current = undefined;
            }}
          />
        </label>
        <button className="min-h-11 rounded border border-slate-600 px-3" disabled={busy}>
          Consultar permisos
        </button>
      </form>
      {views?.map((view) => (
        <fieldset key={view.action} className="rounded border border-slate-500 p-3">
          <legend>{reportActionLabels[view.action]}</legend>
          <span>{view.enabled ? 'Concedido' : 'Sin concesión'}</span>{' '}
          <button
            type="button"
            className="min-h-11 rounded border border-slate-600 px-3"
            disabled={busy}
            onClick={() => void mutate(view)}
          >
            {view.enabled ? 'Revocar' : 'Conceder'}
          </button>
        </fieldset>
      ))}
      <p ref={result} tabIndex={-1} role="status">
        {message}
      </p>
    </section>
  );
}

export function AccountAccessPage() {
  const { state } = useAuth();
  const identity = state.status === 'authenticated' ? state.identity : undefined;
  const verified = identity?.authLevel === 'MFA_VERIFIED';
  const admin = verified && identity.account.roles.includes('ADMIN_SEGURIDAD');
  const canLink = verified && (admin || identity.account.roles.includes('ADMISION_HRA'));

  return (
    <section aria-labelledby="account-access-heading" className="mx-auto max-w-lg space-y-4">
      <h1 id="account-access-heading" className="text-2xl font-bold">
        Acceso a cuentas
      </h1>
      {identity && (admin || canLink) ? (
        <AccountAccessForm key={identity.account.id} admin={admin} canLink={canLink} />
      ) : (
        <p>Inicia sesión con un rol autorizado y verifica tu segundo factor.</p>
      )}
      {admin && <ReportScopesPanel key={identity.account.id} />}
      <Link to="/login" className="inline-flex min-h-11 items-center text-sky-900 underline">
        Volver a sesión
      </Link>
    </section>
  );
}
