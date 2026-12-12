import { useEffect, useRef, useState, type FormEvent } from 'react';
import { catalogsApi, createIdempotencyKey, type SpecialtyDto } from '../catalogs/catalogs.api';
import { httpClient } from '../../shared/api/httpClient';
import {
  button,
  field,
  Feedback,
  grid,
  Label,
  Select,
  useFeedback,
} from '../medical-schedules/SchedulingControls';
import {
  receiptSources,
  referralRoot,
  referralStates,
  type Page,
  type WorkDetail,
} from './referrals.api';

const actionNames: Record<string, string> = {
  RECEIVE: 'Recepción',
  START_REVIEW: 'Inicio de evaluación',
  OBSERVE: 'Observación',
  CORRECT: 'Corrección',
  RESUBMIT: 'Reenvío',
  ACCEPT: 'Aceptación',
  REJECT: 'Rechazo',
  SCHEDULE: 'Programación referida',
  RECORD_RETURN: 'Contrarreferencia simulada',
  CLOSE: 'Cierre',
};
type HistoryItem = {
  sequence: number;
  action: string;
  occurredAt: string;
  toState: keyof typeof referralStates;
  reasonCode: string | null;
  revision: { ordinal: number; sourceRef: string } | null;
};

export function ReferralReviewPanel({
  detail,
  refresh,
}: {
  detail: WorkDetail;
  refresh: () => Promise<void>;
}) {
  const [history, setHistory] = useState<Page<HistoryItem>>();
  const [specialties, setSpecialties] = useState<SpecialtyDto[]>([]);
  const [specialtyCursor, setSpecialtyCursor] = useState<string | null>(null);
  const [specialtyError, setSpecialtyError] = useState(false);
  useEffect(() => {
    if (detail.item.state !== 'OBSERVED') return;
    let active = true;
    void catalogsApi
      .listActiveSpecialties({ limit: 50 })
      .then(({ data }) => {
        if (active) {
          setSpecialties(data.items);
          setSpecialtyCursor(data.nextCursor);
          setSpecialtyError(false);
        }
      })
      .catch(() => {
        if (active) setSpecialtyError(true);
      });
    return () => {
      active = false;
    };
  }, [detail.item.state]);
  const previous = useRef<{ intent: string; key: string } | null>(null);
  const feedback = useFeedback();
  const { run } = feedback;
  const { state, version, referralId, requestedSpecialtyId } = detail.item;
  const root = referralRoot + '/' + encodeURIComponent(referralId);

  async function command(step: string, options: Record<string, unknown>, status: string) {
    const payload = { ...options, expectedVersion: version };
    const intent = JSON.stringify([step, payload]);
    if (previous.current?.intent !== intent)
      previous.current = { intent, key: createIdempotencyKey('ref-review') };
    const key = previous.current.key;
    await run(async () => {
      await httpClient.post(root + '/' + step, payload, { idempotencyKey: key });
      await refresh();
      setHistory(undefined);
    }, status);
  }
  async function loadHistory(cursor?: string) {
    const query = new URLSearchParams({ limit: '25' });
    if (cursor) query.set('cursor', cursor);
    await run(async () => {
      const { data } = await httpClient.get<Page<HistoryItem>>(root + '/history?' + query);
      setHistory((current) => ({
        ...data,
        items: cursor ? [...(current?.items ?? []), ...data.items] : data.items,
      }));
    }, 'Historial actualizado.');
  }
  function observe(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void command('observe', { reasonCode: data.get('reasonCode') }, 'Observación registrada.');
  }
  function correct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const sourceTime = Date.parse(String(form.get('sourceReceivedAt')) + 'Z');
    const payload = {
      issueDate: form.get('issueDate'),
      requestedSpecialtyId: form.get('requestedSpecialtyId'),
      sourceRef: form.get('sourceRef'),
      sourceReceivedAt: Number.isFinite(sourceTime) ? new Date(sourceTime).toISOString() : '',
      reasonCode: 'ADMINISTRATIVE_INFORMATION_CORRECTED',
    };
    void command('correct', payload, 'Corrección registrada.');
  }
  const show = (label: string, step: string, options: Record<string, unknown>, status: string) => (
    <button
      type="button"
      className={button}
      disabled={feedback.busy}
      onClick={() => void command(step, options, status)}
    >
      {label}
    </button>
  );
  return (
    <section className="min-w-0 space-y-4" aria-labelledby="referral-review-title">
      <h2 id="referral-review-title" className="text-xl font-semibold">
        Trámite administrativo
      </h2>
      {state === 'RECEIVED' &&
        show('Iniciar evaluación', 'start-review', {}, 'Evaluación iniciada.')}
      {state === 'IN_REVIEW' && (
        <>
          <form className={grid} onSubmit={observe}>
            <Select
              name="reasonCode"
              title="Motivo de observación"
              options={[
                ['ADMINISTRATIVE_INFORMATION_INCOMPLETE', 'Información administrativa incompleta'],
                ['IDENTITY_ERROR', 'Error de identidad'],
              ]}
            />
            <button className={button} disabled={feedback.busy}>
              Observar referencia
            </button>
          </form>
          <div className="flex flex-wrap gap-2">
            {show(
              'Aceptar referencia',
              'decide',
              { decision: 'ACCEPT', reasonCode: 'ADMINISTRATIVE_REQUIREMENTS_MET' },
              'Referencia aceptada.',
            )}
            {show(
              'Rechazar referencia',
              'decide',
              { decision: 'REJECT', reasonCode: 'ADMINISTRATIVE_REQUIREMENTS_NOT_MET' },
              'Referencia rechazada.',
            )}
          </div>
        </>
      )}
      {state === 'OBSERVED' && (
        <>
          <form className={grid} onSubmit={correct}>
            <Label title="Fecha de emisión corregida">
              <input
                type="date"
                name="issueDate"
                defaultValue={detail.revision.issueDate}
                className={field}
                required
              />
            </Label>
            <Label title="Especialidad solicitada corregida">
              <select
                name="requestedSpecialtyId"
                defaultValue={requestedSpecialtyId}
                className={field}
                required
              >
                {!specialties.some((item) => item.id === requestedSpecialtyId) && (
                  <option value={requestedSpecialtyId}>Especialidad actual de la referencia</option>
                )}
                {specialties.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </Label>
            {specialtyError && (
              <p role="status">
                No se pudieron cargar las especialidades. Se conserva la selección actual.
              </p>
            )}
            {specialtyCursor && (
              <button
                type="button"
                className={button}
                onClick={() => {
                  void catalogsApi
                    .listActiveSpecialties({ limit: 50, cursor: specialtyCursor })
                    .then(({ data }) => {
                      setSpecialties((current) => [...current, ...data.items]);
                      setSpecialtyCursor(data.nextCursor);
                      setSpecialtyError(false);
                    })
                    .catch(() => setSpecialtyError(true));
                }}
              >
                Cargar más especialidades para corregir
              </button>
            )}
            <Select
              name="sourceRef"
              title="Fuente administrativa de corrección"
              defaultValue={detail.revision.sourceRef}
              options={receiptSources}
            />
            <Label title="Recepción de la corrección (UTC)">
              <input
                type="datetime-local"
                name="sourceReceivedAt"
                defaultValue={detail.revision.sourceReceivedAt.slice(0, 16)}
                className={field}
                required
              />
            </Label>
            <p>Motivo: información administrativa rectificada.</p>
            <button className={button} disabled={feedback.busy}>
              Registrar corrección
            </button>
          </form>
          {detail.identityError ? (
            <p role="status">El error de identidad impide reenviar la referencia.</p>
          ) : (
            show('Reenviar corrección', 'resubmit', {}, 'Corrección reenviada.')
          )}
        </>
      )}
      <button
        type="button"
        className={button}
        disabled={feedback.busy}
        onClick={() => void loadHistory()}
      >
        Consultar historial
      </button>
      {history && (
        <ol aria-label="Historial administrativo" className="space-y-2">
          {history.items.map((item) => (
            <li key={item.sequence} className="break-words">
              {actionNames[item.action] ?? item.action} · {referralStates[item.toState]} ·{' '}
              <time dateTime={item.occurredAt}>
                {new Date(item.occurredAt).toLocaleString('es-PE', { timeZone: 'America/Lima' })}
              </time>
              {item.reasonCode && <p>{item.reasonCode}</p>}
              {item.revision && (
                <p>
                  Revisión {item.revision.ordinal} · {item.revision.sourceRef}
                </p>
              )}
            </li>
          ))}
        </ol>
      )}
      {history?.nextCursor && (
        <button
          type="button"
          className={button}
          disabled={feedback.busy}
          onClick={() => void loadHistory(history.nextCursor ?? undefined)}
        >
          Cargar más historial
        </button>
      )}
      <Feedback {...feedback} />
    </section>
  );
}
