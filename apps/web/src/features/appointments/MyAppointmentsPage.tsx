import { AppointmentImpactPanel } from './AppointmentImpactPanel';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { Journey } from '../../shared/ui/Journey';
import { Icon } from '../../shared/ui/Icon';
import { get, type Page } from '../medical-schedules/scheduling.api';
import {
  button,
  Feedback,
  panel,
  SchedulingAccess,
  timeFormat,
  useFeedback,
} from '../medical-schedules/SchedulingControls';

type Entry = {
  appointmentId: string;
  ticketId: string;
  specialty: string;
  localDate: string;
  startsAt: string;
  state: string;
  impactPending: boolean;
};
type Ticket = {
  id: string;
  specialty: string;
  establishment: string;
  localDate: string;
  startsAt: string;
  endsAt: string;
  validity: 'CURRENT' | 'AFFECTED' | 'HISTORICAL';
};
const states: Record<string, string> = {
  CONFIRMED: 'Confirmada',
  CANCELLED: 'Cancelada',
  ATTENDED: 'Atendida',
  NO_SHOW: 'No asistió',
};

function OwnList() {
  const [page, setPage] = useState<Page<Entry>>();
  const feedback = useFeedback();
  async function load(cursor?: string) {
    await feedback.run(async () => {
      setPage(await get<Page<Entry>>('/appointments', { cursor }));
    });
  }
  return (
    <section className={panel}>
      <h1 className="text-2xl font-bold">Mis citas</h1>
      <button className={button} disabled={feedback.busy} onClick={() => void load()}>
        Consultar mis citas
      </button>
      <Feedback {...feedback} />
      {page && !page.items.length && <p role="status">Todavía no tienes citas.</p>}
      <ul className="space-y-3">
        {page?.items.map((a) => (
          <li key={a.appointmentId} className="hra-appointment-card">
            <p>
              {a.specialty} · {a.localDate} · {timeFormat.format(new Date(a.startsAt))}
            </p>
            <p>
              {states[a.state]}
              {a.impactPending && ' · Afectación pendiente'}
            </p>
            <Link
              className="inline-flex min-h-11 items-center text-sky-900 underline"
              to={`/mis-citas/${a.appointmentId}/tickets/${a.ticketId}`}
            >
              Consultar ticket de {a.specialty} del {a.localDate}
            </Link>
            {a.state === 'CONFIRMED' && (
              <AppointmentImpactPanel appointmentId={a.appointmentId} onChanged={load} />
            )}
          </li>
        ))}
      </ul>
      {page?.nextCursor && (
        <button className={button} onClick={() => void load(page.nextCursor!)}>
          Página siguiente
        </button>
      )}
    </section>
  );
}
function TicketView() {
  const { appointmentId, ticketId } = useParams();
  const [ticket, setTicket] = useState<Ticket>();
  const feedback = useFeedback();
  async function load() {
    await feedback.run(async () => {
      setTicket(
        await get<Ticket>(
          `/appointments/${encodeURIComponent(appointmentId!)}/tickets/${encodeURIComponent(ticketId!)}`,
        ),
      );
    });
  }
  const labels = {
    CURRENT: 'Ticket vigente',
    AFFECTED: 'Ticket afectado',
    HISTORICAL: 'Ticket histórico',
  };
  return (
    <section className={panel}>
      <h1 className="text-2xl font-bold">Ticket de cita</h1>
      <Journey current={3} />
      <button className={button} onClick={() => void load()}>
        Consultar ticket
      </button>
      <Feedback {...feedback} />
      {ticket && (
        <div role="status" className="hra-ticket break-words">
          <p>
            <strong>{labels[ticket.validity]}</strong>
          </p>
          <p>
            Referencia del ticket <code className="break-all">{ticket.id}</code>
          </p>
          <p>
            {ticket.establishment} · {ticket.specialty}
          </p>
          <p>
            {ticket.localDate} · {timeFormat.format(new Date(ticket.startsAt))}–
            {timeFormat.format(new Date(ticket.endsAt))}
          </p>
        </div>
      )}
      {ticket && (
        <button type="button" className="hra-button-secondary" onClick={() => window.print()}>
          <Icon name="print" />
          Imprimir ticket
        </button>
      )}
      <Link className="inline-flex min-h-11 items-center text-sky-900 underline" to="/mis-citas">
        Volver a mis citas
      </Link>
    </section>
  );
}
export function MyAppointmentsPage() {
  const { ticketId } = useParams();
  return (
    <SchedulingAccess roles={['PACIENTE']}>
      {ticketId ? <TicketView key={ticketId} /> : <OwnList />}
    </SchedulingAccess>
  );
}
