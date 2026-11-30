import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { httpClient } from '../../shared/api/httpClient';
import {
  button,
  Feedback,
  panel,
  SchedulingAccess,
  useFeedback,
} from '../medical-schedules/SchedulingControls';
import { referralStates, type Page } from './referrals.api';
import { ReferralSimulationLabel } from './ReferralFeedback';
import { ReferredConsentPanel } from './ReferredSchedulingPanel';

const ownPath = '/mis-referencias';
const link = 'inline-flex min-h-11 items-center text-sky-900 underline break-all';
const programmingText = {
  NOT_SCHEDULED: 'Sin cita programada.',
  PENDING_VERIFICATION: 'La programación está pendiente de comprobación.',
  CONFIRMED: 'Cita confirmada.',
  CANCELLED: 'Cita cancelada.',
  ATTENDED: 'Cita atendida.',
  NO_SHOW: 'No asistió a la cita.',
};
type OwnItem = {
  referralId: string;
  folio: string;
  state: keyof typeof referralStates;
  referenceVersion: number;
  programming: keyof typeof programmingText;
  appointmentId: string | null;
  ticketId: string | null;
};

function OwnList() {
  const [rows, setRows] = useState<Page<OwnItem>>();
  const feedback = useFeedback();
  const { run } = feedback;
  useEffect(() => {
    void run(async () => setRows((await httpClient.get<Page<OwnItem>>('/referrals')).data));
  }, [run]);
  function next() {
    const cursor = rows?.nextCursor;
    if (!cursor) return;
    void run(async () => {
      const { data } = await httpClient.get<Page<OwnItem>>(
        '/referrals?cursor=' + encodeURIComponent(cursor),
      );
      setRows((current) => ({ ...data, items: [...(current?.items ?? []), ...data.items] }));
    }, 'Se cargaron más referencias.');
  }
  return (
    <section className={panel}>
      <h1 className="text-2xl font-bold">Mis referencias</h1>
      <ReferralSimulationLabel />
      <Feedback {...feedback} />
      {rows?.items.length === 0 && <p role="status">No tienes referencias para consultar.</p>}
      {!!rows?.items.length && (
        <ul aria-label="Mis trámites" className="divide-y divide-slate-300">
          {rows.items.map((row) => (
            <li key={row.referralId} className="py-2">
              <Link className={link} to={ownPath + '/' + row.referralId}>
                {row.folio}
              </Link>
              <p>
                {referralStates[row.state]} · {programmingText[row.programming]}
              </p>
            </li>
          ))}
        </ul>
      )}
      {rows?.nextCursor && (
        <button type="button" className={button} disabled={feedback.busy} onClick={next}>
          Cargar más referencias
        </button>
      )}
    </section>
  );
}

function OwnDetail({ id }: { id: string }) {
  const [item, setItem] = useState<OwnItem>();
  const feedback = useFeedback();
  const { run } = feedback;
  useEffect(() => {
    void run(async () => {
      setItem((await httpClient.get<OwnItem>('/referrals/' + encodeURIComponent(id))).data);
    });
  }, [id, run]);
  return (
    <section className={panel}>
      <h1 className="text-2xl font-bold break-all">
        {item ? 'Referencia ' + item.folio : 'Mi referencia'}
      </h1>
      <ReferralSimulationLabel />
      <Feedback {...feedback} />
      {item && (
        <dl className="space-y-2">
          <div>
            <dt className="font-semibold">Estado administrativo</dt>
            <dd>{referralStates[item.state]}</dd>
          </div>
          <div>
            <dt className="font-semibold">Programación</dt>
            <dd>{programmingText[item.programming]}</dd>
          </div>
        </dl>
      )}
      {item?.appointmentId && item.ticketId && (
        <Link
          className={link}
          to={'/mis-citas/' + item.appointmentId + '/tickets/' + item.ticketId}
        >
          Consultar ticket de la cita
        </Link>
      )}
      <Link className={link} to={ownPath}>
        Volver a mis referencias
      </Link>
      {item?.state === 'ACCEPTED' && ['NOT_SCHEDULED', 'CANCELLED'].includes(item.programming) && (
        <ReferredConsentPanel referralId={item.referralId} version={item.referenceVersion} />
      )}
    </section>
  );
}

export function OwnReferralsPage() {
  const { referralId } = useParams();
  return (
    <SchedulingAccess roles={['PACIENTE']}>
      {referralId ? <OwnDetail key={referralId} id={referralId} /> : <OwnList />}
    </SchedulingAccess>
  );
}
