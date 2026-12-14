import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { createIdempotencyKey } from '../catalogs/catalogs.api';
import { httpClient } from '../../shared/api/httpClient';
import {
  button,
  field,
  Feedback,
  grid,
  Label,
  panel,
  SchedulingAccess,
  Select,
  useFeedback,
} from '../medical-schedules/SchedulingControls';
import { ReferralSimulationLabel } from './ReferralFeedback';
import { referralRoot, type Page, type WorkDetail } from './referrals.api';

const dateTime = new Intl.DateTimeFormat('es-PE', {
  timeZone: 'America/Lima',
  dateStyle: 'medium',
  timeStyle: 'short',
});
const formatted = (value: string) => dateTime.format(new Date(value));
type Recipient = { recipientOption: string; alias: string };
type Options = Page<Recipient> & { referenceVersion: number; requestedSpecialtyId: string };
type Slot = { id: string; startsAt: string; endsAt: string };
type Consent = { grantId: string; expiresAt: string };
type Assigned = {
  referralId: string;
  version: number;
  grantId: string;
  startsAt: string;
  endsAt: string;
  expiresAt: string;
};
type AssignedSchedulingContext = Assigned & {
  requestedSpecialtyId: string;
  modality: string;
  simulationLabel: string;
};
type Attempt = {
  attemptId: string;
  referralId: string;
  status: 'PENDING' | 'COMMITTED' | 'NOT_COMMITTED';
};

export function ReferredConsentPanel({
  referralId,
  version,
}: {
  referralId: string;
  version: number;
}) {
  const root = '/referrals/' + encodeURIComponent(referralId);
  const [options, setOptions] = useState<Options>();
  const [slots, setSlots] = useState<Page<Slot>>();
  const [date, setDate] = useState('');
  const [grant, setGrant] = useState<Consent>();
  const previous = useRef<{ intent: string; key: string } | undefined>(undefined);
  const revokeKey = useRef(createIdempotencyKey('referred-revoke'));
  const feedback = useFeedback();
  const { run } = feedback;
  async function recipients(cursor?: string) {
    const query = new URLSearchParams({ expectedVersion: String(version), limit: '25' });
    if (cursor) query.set('cursor', cursor);
    await run(async () => {
      const { data } = await httpClient.get<Options>(root + '/scheduling-options?' + query);
      setOptions((current) => ({
        ...data,
        items: cursor ? [...(current?.items ?? []), ...data.items] : data.items,
      }));
    }, 'Destinatarios consultados.');
  }
  async function search(cursor?: string) {
    if (!options || !date) return;
    const query = new URLSearchParams({
      date,
      specialtyId: options.requestedSpecialtyId,
      limit: '25',
    });
    if (cursor) query.set('cursor', cursor);
    await run(async () => {
      const { data } = await httpClient.get<Page<Slot>>('/scheduling/availability?' + query);
      setSlots((current) => ({
        ...data,
        items: cursor ? [...(current?.items ?? []), ...data.items] : data.items,
      }));
    }, 'Cupos consultados.');
  }
  async function authorize(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (!form.has('confirmed')) return;
    const input = {
      expectedVersion: version,
      recipientOption: String(form.get('recipient')),
      targetSlotId: String(form.get('slot')),
      confirmed: true,
    };
    const intent = JSON.stringify(input);
    if (previous.current?.intent !== intent)
      previous.current = { intent, key: createIdempotencyKey('referred-consent') };
    const idempotencyKey = previous.current.key;
    await run(async () => {
      const { data } = await httpClient.post<Consent>(root + '/scheduling-grants', input, {
        idempotencyKey,
      });
      setGrant(data);
    }, 'Conformidad emitida.');
  }
  async function revoke() {
    if (!grant) return;
    await run(async () => {
      await httpClient.post(root + '/scheduling-grants/' + grant.grantId + '/revoke', undefined, {
        idempotencyKey: revokeKey.current,
      });
      setGrant(undefined);
      previous.current = undefined;
      revokeKey.current = createIdempotencyKey('referred-revoke');
    }, 'Conformidad revocada.');
  }
  return (
    <section className="space-y-4" aria-labelledby="referred-consent-title">
      <h2 id="referred-consent-title" className="text-xl font-semibold">
        Autorizar programación referida
      </h2>
      {!grant && (
        <button
          className={button}
          type="button"
          disabled={feedback.busy}
          onClick={() => void recipients()}
        >
          Consultar destinatarios
        </button>
      )}
      {options?.items.length === 0 && (
        <p role="status">No hay personal de Admisión habilitado para este trámite.</p>
      )}
      {!!options?.items.length && !grant && (
        <>
          <form
            className={grid}
            onSubmit={(event) => {
              event.preventDefault();
              void search();
            }}
          >
            <Label title="Fecha del cupo">
              <input
                className={field}
                type="date"
                required
                value={date}
                onChange={(event) => {
                  setDate(event.target.value);
                  setSlots(undefined);
                }}
              />
            </Label>
            <button className={button} disabled={feedback.busy}>
              Buscar cupos para la referencia
            </button>
          </form>
          {slots?.items.length === 0 && (
            <p role="status">No hay cupos disponibles para esta fecha.</p>
          )}
          <form className="space-y-3" onSubmit={(event) => void authorize(event)}>
            <Select
              name="recipient"
              title="Destinatario de Admisión"
              options={options.items.map(({ recipientOption, alias }) => [recipientOption, alias])}
            />
            <Select
              name="slot"
              title="Cupo exacto"
              options={(slots?.items ?? []).map(({ id, startsAt, endsAt }) => [
                id,
                formatted(startsAt) + ' a ' + formatted(endsAt),
              ])}
            />
            <Label title="Confirmo el trámite con el destinatario y cupo seleccionados">
              <input type="checkbox" name="confirmed" required className="size-6" />
            </Label>
            <button className={button} disabled={feedback.busy || !slots?.items.length}>
              Autorizar programación
            </button>
          </form>
          {options.nextCursor && (
            <button
              className={button}
              type="button"
              disabled={feedback.busy}
              onClick={() => void recipients(options.nextCursor ?? undefined)}
            >
              Cargar más destinatarios
            </button>
          )}
          {slots?.nextCursor && (
            <button
              className={button}
              type="button"
              disabled={feedback.busy}
              onClick={() => void search(slots.nextCursor ?? undefined)}
            >
              Cargar más cupos
            </button>
          )}
        </>
      )}
      {grant && (
        <>
          <p>
            Vigente hasta {formatted(grant.expiresAt)}. La conformidad permite a Admisión tramitar
            la reserva.
          </p>
          <button
            className={button}
            type="button"
            disabled={feedback.busy}
            onClick={() => void revoke()}
          >
            Revocar conformidad
          </button>
        </>
      )}
      <Feedback {...feedback} />
    </section>
  );
}

function AssignedQueue() {
  const [page, setPage] = useState<Page<Assigned>>();
  const [contexts, setContexts] = useState<Record<string, AssignedSchedulingContext>>({});
  const [outcomes, setOutcomes] = useState<Record<string, Attempt>>({});
  const keys = useRef(new Map<string, string>());
  const feedback = useFeedback();
  const { run } = feedback;
  async function load(cursor?: string) {
    const query = new URLSearchParams({ limit: '25' });
    if (cursor) query.set('cursor', cursor);
    await run(async () => {
      const { data } = await httpClient.get<Page<Assigned>>(
        referralRoot + '/assigned-scheduling-grants?' + query,
      );
      setPage((current) => ({
        ...data,
        items: cursor ? [...(current?.items ?? []), ...data.items] : data.items,
      }));
    });
  }
  async function inspectContext(item: Assigned) {
    const query = new URLSearchParams({ grantId: item.grantId });
    await run(async () => {
      const { data } = await httpClient.get<AssignedSchedulingContext>(
        referralRoot + '/' + encodeURIComponent(item.referralId) + '/scheduling-context?' + query,
      );
      setContexts((current) => ({ ...current, [item.grantId]: data }));
    }, 'Contexto de programación consultado.');
  }
  async function schedule(event: FormEvent<HTMLFormElement>, item: Assigned) {
    event.preventDefault();
    if (!new FormData(event.currentTarget).has('confirmed')) return;
    const key = keys.current.get(item.grantId) ?? createIdempotencyKey('referred-booking');
    keys.current.set(item.grantId, key);
    await run(async () => {
      const { data } = await httpClient.post<Attempt>(
        referralRoot + '/' + item.referralId + '/schedule',
        {
          expectedVersion: item.version,
          grantId: item.grantId,
          confirmed: true,
        },
        { idempotencyKey: key },
      );
      setOutcomes((current) => ({ ...current, [item.grantId]: data }));
    });
  }
  async function verify(item: Assigned, attempt: Attempt) {
    await run(async () => {
      const { data } = await httpClient.get<Attempt>(
        referralRoot + '/' + item.referralId + '/scheduling-attempts/' + attempt.attemptId,
      );
      setOutcomes((current) => ({ ...current, [item.grantId]: data }));
    });
  }
  return (
    <section className={panel}>
      <h1 className="text-2xl font-bold">Conformidades recibidas</h1>
      <ReferralSimulationLabel />
      <button className={button} disabled={feedback.busy} onClick={() => void load()}>
        Consultar conformidades
      </button>
      {page?.items.length === 0 && (
        <p role="status">No hay conformidades vigentes dirigidas a tu cuenta.</p>
      )}
      <ul className="space-y-4" aria-label="Conformidades vigentes">
        {page?.items.map((item) => {
          const attempt = outcomes[item.grantId];
          const context = contexts[item.grantId];
          return (
            <li key={item.grantId} className={panel}>
              <p>
                Cupo del {formatted(item.startsAt)} al {formatted(item.endsAt)}.
              </p>
              <p>Conformidad vigente hasta {formatted(item.expiresAt)}.</p>
              <div className="flex flex-wrap gap-2">
                <button
                  className="hra-button-secondary"
                  type="button"
                  disabled={feedback.busy}
                  onClick={() => void inspectContext(item)}
                >
                  {context ? 'Actualizar contexto' : 'Ver contexto de programación'}
                </button>
              </div>
              {context && (
                <dl className="grid gap-2 rounded-xl border border-[#dde4dc] bg-[#f8faf6] p-3 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="font-medium text-[#52675e]">Modalidad</dt>
                    <dd className="font-semibold text-[#173c38]">{context.modality}</dd>
                  </div>
                  <div>
                    <dt className="font-medium text-[#52675e]">Versión de referencia</dt>
                    <dd className="font-semibold text-[#173c38]">v{context.version}</dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className="font-medium text-[#52675e]">Especialidad solicitada</dt>
                    <dd className="break-all font-medium text-[#173c38]">
                      {context.requestedSpecialtyId}
                    </dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className="font-medium text-[#52675e]">Referencia</dt>
                    <dd className="break-all text-xs text-[#52675e]">
                      {context.referralId} · {context.simulationLabel}
                    </dd>
                  </div>
                </dl>
              )}
              {attempt?.status === 'COMMITTED' ? (
                <p role="status">Cita referida confirmada.</p>
              ) : attempt?.status === 'NOT_COMMITTED' ? (
                <p role="status">La programación no se consolidó.</p>
              ) : (
                <>
                  {attempt && (
                    <>
                      <p role="status">Programación pendiente de comprobación.</p>
                      <button
                        className={button}
                        disabled={feedback.busy}
                        type="button"
                        onClick={() => void verify(item, attempt)}
                      >
                        Comprobar resultado
                      </button>
                    </>
                  )}
                  <form className="space-y-3" onSubmit={(event) => void schedule(event, item)}>
                    <Label title="Confirmo la programación solicitada">
                      <input type="checkbox" name="confirmed" required className="size-6" />
                    </Label>
                    <button className={button} disabled={feedback.busy}>
                      Confirmar cita referida
                    </button>
                  </form>
                </>
              )}
            </li>
          );
        })}
      </ul>
      {page?.nextCursor && (
        <button className={button} onClick={() => void load(page.nextCursor ?? undefined)}>
          Cargar más conformidades
        </button>
      )}
      <Feedback {...feedback} />
      <Link
        to="/admin/referencias"
        className="inline-flex min-h-11 items-center text-sky-900 underline"
      >
        Volver a referencias recibidas
      </Link>
    </section>
  );
}

export function AssignedReferredSchedulingPage() {
  return (
    <SchedulingAccess roles={['ADMISION_HRA']} admin>
      <AssignedQueue />
    </SchedulingAccess>
  );
}

export function ReferredReconciliationPanel({
  detail,
  refresh,
}: {
  detail: WorkDetail;
  refresh: () => Promise<void>;
}) {
  const command = useRef<{ id: string; key: string } | undefined>(undefined);
  const feedback = useFeedback();
  const id = detail.pendingAttemptId;
  if (!id) return null;
  async function reconcile() {
    if (!id) return;
    if (command.current?.id !== id)
      command.current = { id, key: createIdempotencyKey('referral-check') };
    const key = command.current.key;
    await feedback.run(async () => {
      await httpClient.post(
        referralRoot + '/' + detail.item.referralId + '/scheduling-attempts/' + id + '/reconcile',
        {},
        { idempotencyKey: key },
      );
      await refresh();
    }, 'Comprobación registrada.');
  }
  return (
    <section className="space-y-3" aria-labelledby="referred-reconcile-title">
      <h2 id="referred-reconcile-title" className="text-xl font-semibold">
        Programación pendiente
      </h2>
      <p>Comprueba el resultado antes de iniciar otra programación.</p>
      <button
        type="button"
        className={button}
        disabled={feedback.busy}
        onClick={() => void reconcile()}
      >
        Conciliar programación
      </button>
      <Feedback {...feedback} />
    </section>
  );
}
