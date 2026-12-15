import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ReferralReviewPanel } from './ReferralReviewPanel';
import { ReferralReturnPanel } from './ReferralReturnPanel';
import { ReferredReconciliationPanel } from './ReferredSchedulingPanel';
import { ReferralSimulationLabel } from './ReferralFeedback';
import { Link, useParams } from 'react-router';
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
import {
  listReferralOrigins,
  type ReferralOrigin,
  referralRoot,
  referralStates,
  type Page,
  type WorkDetail,
  type WorkItem,
} from './referrals.api';

const workPath = '/admin/referencias';
const link = 'inline-flex min-h-11 items-center text-sky-900 underline';
const dateFormat = new Intl.DateTimeFormat('es-PE', {
  timeZone: 'America/Lima',
  dateStyle: 'medium',
  timeStyle: 'short',
});

function ReferralWorklist() {
  const [rows, setRows] = useState<Page<WorkItem>>();
  const [filters, setFilters] = useState({ state: '', originId: '' });
  const [origins, setOrigins] = useState<Page<ReferralOrigin>>({ items: [], nextCursor: null });
  const [originError, setOriginError] = useState(false);
  useEffect(() => {
    let active = true;
    void listReferralOrigins()
      .then((page) => {
        if (active) setOrigins(page);
      })
      .catch(() => {
        if (active) setOriginError(true);
      });
    return () => {
      active = false;
    };
  }, []);
  const feedback = useFeedback();
  const { run } = feedback;
  useEffect(() => {
    void run(async () => {
      setRows((await httpClient.get<Page<WorkItem>>(referralRoot)).data);
    });
  }, [run]);
  async function load(nextFilters: typeof filters, cursor?: string) {
    const query = new URLSearchParams({ limit: '25' });
    if (nextFilters.state) query.set('state', nextFilters.state);
    if (nextFilters.originId) query.set('originId', nextFilters.originId);
    if (cursor) query.set('cursor', cursor);
    await run(async () => {
      const { data } = await httpClient.get<Page<WorkItem>>(referralRoot + '?' + query);
      setRows((current) => ({
        ...data,
        items: cursor ? [...(current?.items ?? []), ...data.items] : data.items,
      }));
      setFilters(nextFilters);
    });
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void load({
      state: String(data.get('state') ?? ''),
      originId: String(data.get('originId') ?? '').trim(),
    });
  }
  return (
    <section className={panel}>
      <h1 className="text-2xl font-bold">Referencias recibidas</h1>
      <ReferralSimulationLabel />
      <div className="flex flex-wrap gap-3">
        <Link to={workPath + '/recepcion'} className={link}>
          Registrar recepción
        </Link>
        <Link to={workPath + '/conformidades'} className={link}>
          Conformidades recibidas
        </Link>
      </div>
      <form onSubmit={submit} className={grid}>
        <Select
          name="state"
          title="Estado"
          options={Object.entries(referralStates)}
          required={false}
        />
        {!originError && (
          <Select
            name="originId"
            title="Establecimiento remitente (opcional)"
            required={false}
            options={origins.items.map((item) => [item.originId, item.label])}
          />
        )}
        {originError && (
          <>
            <Label title="Identificador de origen (opcional)">
              <input className={field} name="originId" />
            </Label>
            <p role="status" className="text-sm text-slate-700">
              No se pudo cargar el selector de establecimientos con tu acceso actual. Puedes
              conservar el filtro por identificador conocido o consultar las referencias autorizadas
              sin ese filtro.
            </p>
          </>
        )}
        {origins.nextCursor && (
          <button
            type="button"
            className={button}
            onClick={() =>
              void listReferralOrigins(origins.nextCursor)
                .then((page) =>
                  setOrigins((current) => ({ ...page, items: [...current.items, ...page.items] })),
                )
                .catch(() => setOriginError(true))
            }
          >
            Cargar más establecimientos del filtro
          </button>
        )}
        <button className={button} disabled={feedback.busy}>
          Filtrar referencias
        </button>
      </form>
      <Feedback {...feedback} />
      {rows && rows.items.length === 0 && (
        <p role="status">No hay referencias para esta consulta.</p>
      )}
      {rows && rows.items.length > 0 && (
        <ul className="divide-y divide-slate-300">
          {rows.items.map((row) => (
            <li key={row.referralId} className="py-2">
              <Link className={link + ' break-all'} to={workPath + '/' + row.referralId}>
                {row.folio}
              </Link>
              <p>
                {row.originLabel} · {referralStates[row.state]} ·{' '}
                {dateFormat.format(new Date(row.receivedAt))}
              </p>
            </li>
          ))}
        </ul>
      )}
      {rows?.nextCursor && (
        <button
          type="button"
          className={button}
          disabled={feedback.busy}
          onClick={() => void load(filters, rows.nextCursor ?? undefined)}
        >
          Cargar más referencias
        </button>
      )}
    </section>
  );
}

function ReferralDetail({ id }: { id: string }) {
  const [detail, setDetail] = useState<WorkDetail>();
  const feedback = useFeedback();
  const { run } = feedback;
  const refresh = useCallback(async () => {
    setDetail((await httpClient.get<WorkDetail>(referralRoot + '/' + encodeURIComponent(id))).data);
  }, [id]);
  useEffect(() => {
    void run(refresh);
  }, [refresh, run]);
  return (
    <section className={panel}>
      <h1 className="text-2xl font-bold break-all">
        {detail ? 'Referencia ' + detail.item.folio : 'Detalle de referencia'}
      </h1>
      <ReferralSimulationLabel />
      <Feedback {...feedback} />
      {detail && (
        <dl className={grid}>
          <div>
            <dt className="font-semibold">Origen administrativo</dt>
            <dd>{detail.item.originLabel}</dd>
          </div>
          <div>
            <dt className="font-semibold">Estado</dt>
            <dd>{referralStates[detail.item.state]}</dd>
          </div>
          <div>
            <dt className="font-semibold">Fecha de emisión</dt>
            <dd>{detail.revision.issueDate}</dd>
          </div>
          <div>
            <dt className="font-semibold">Revisión</dt>
            <dd>{detail.revision.ordinal}</dd>
          </div>
        </dl>
      )}
      {detail && <ReferralReviewPanel detail={detail} refresh={refresh} />}
      {detail?.consistencyIncident && (
        <p role="alert">La programación requiere verificar la evidencia antes de continuar.</p>
      )}
      {detail && <ReferralReturnPanel detail={detail} refresh={refresh} />}
      {detail && <ReferredReconciliationPanel detail={detail} refresh={refresh} />}
      <Link to={workPath} className={link}>
        Volver a referencias recibidas
      </Link>
    </section>
  );
}

export function ReferralWorkPage() {
  const { referralId } = useParams();
  return (
    <SchedulingAccess roles={['ADMISION_HRA']} admin>
      {referralId ? <ReferralDetail key={referralId} id={referralId} /> : <ReferralWorklist />}
    </SchedulingAccess>
  );
}
