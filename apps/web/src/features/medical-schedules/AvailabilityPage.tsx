import { Link } from 'react-router';
import { Journey } from '../../shared/ui/Journey';
import { Icon } from '../../shared/ui/Icon';
import { useAuth } from '../../app/AuthContext';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { catalogsApi, type SpecialtyDto } from '../catalogs/catalogs.api';
import { all, get, routes, type Offer } from './scheduling.api';
import {
  button,
  field,
  Feedback,
  formValues,
  grid,
  Label,
  panel,
  SchedulingAccess,
  Select,
  timeFormat,
  useFeedback,
} from './SchedulingControls';

function Availability() {
  const { state } = useAuth();
  const canBook =
    state.status === 'authenticated' && state.identity.account.roles.includes('PACIENTE');
  const [offer, setOffer] = useState<Offer>();
  const [specialties, setSpecialties] = useState<SpecialtyDto[]>([]);
  const [filters, setFilters] = useState({ date: '', specialtyId: '', physicianId: '' });
  const results = useRef<HTMLHeadingElement>(null);
  const feedback = useFeedback();
  useEffect(() => {
    let active = true;
    void all((cursor) => catalogsApi.listActiveSpecialties({ cursor }).then(({ data }) => data))
      .then((items) => {
        if (active) setSpecialties(items);
      })
      .catch(() => {
        /* The availability query remains usable by date and physician. */
      });
    return () => {
      active = false;
    };
  }, []);
  async function search(next: typeof filters, cursor?: string) {
    await feedback.run(async () => {
      const page = await get<Offer>(routes.availability, { ...next, cursor });
      setOffer(page);
      setFilters(next);
      requestAnimationFrame(() => results.current?.focus());
    });
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    const value = formValues(event);
    void search({
      date: value('date'),
      specialtyId: value('specialtyId'),
      physicianId: value('physicianId'),
    });
  }
  return (
    <section className="space-y-5">
      {canBook && <Journey current={1} />}
      <h1 className="text-2xl font-bold">Disponibilidad de atención</h1>
      <p>
        Consulta los cupos publicados del HRA. La disponibilidad se muestra en hora de Lima y no
        constituye una reserva.
      </p>
      <form onSubmit={submit} className={panel}>
        <div className={grid}>
          <Label title="Fecha">
            <input type="date" name="date" className={field} />
          </Label>
          <Select
            name="specialtyId"
            title="Especialidad"
            required={false}
            options={specialties.map((item) => [item.id, item.name])}
          />
          <Label title="Identificador del médico (opcional)">
            <input
              className={field}
              name="physicianId"
              maxLength={36}
              pattern="[0-9a-fA-F-]{36}"
              title="Identificador de 36 caracteres"
            />
          </Label>
        </div>
        <button className={button} disabled={feedback.busy}>
          Consultar disponibilidad
        </button>
      </form>
      <Feedback {...feedback} />
      <div className={panel} aria-busy={feedback.busy}>
        <h2 ref={results} tabIndex={-1} className="text-lg font-semibold">
          Cupos publicados
        </h2>
        <p role="status">
          {offer
            ? offer.total === 1
              ? '1 cupo disponible.'
              : offer.total
                ? `${offer.total} cupos disponibles.`
                : 'No hay cupos para estos filtros.'
            : 'Selecciona los filtros y consulta la disponibilidad.'}
        </p>
        {offer && (
          <p>
            Consulta HRA ·{' '}
            <time dateTime={offer.asOf}>
              {new Intl.DateTimeFormat('es-PE', {
                timeZone: 'America/Lima',
                dateStyle: 'medium',
                timeStyle: 'short',
              }).format(new Date(offer.asOf))}
            </time>
          </p>
        )}
        {!!offer?.items.length && (
          <ul className="hra-slot-grid">
            {offer.items.map((slot) => (
              <li key={slot.id} className="hra-slot">
                <Icon name="calendar" />
                <strong>{slot.specialtyName}</strong>
                <p>{slot.physicianName}</p>
                <p>
                  {slot.date} · {timeFormat.format(new Date(slot.startsAt))}–
                  {timeFormat.format(new Date(slot.endsAt))}
                </p>
                {canBook && (
                  <p>
                    <Link
                      className="text-sky-900 underline"
                      to={'/reservar?cupo=' + slot.id}
                      state={{ selectedSlot: slot }}
                    >
                      Reservar cupo de {slot.specialtyName} a las{' '}
                      {timeFormat.format(new Date(slot.startsAt))}
                      <Icon name="arrow" />
                    </Link>
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
        {offer?.nextCursor && (
          <button
            className={button}
            disabled={feedback.busy}
            onClick={() => void search(filters, offer.nextCursor ?? undefined)}
          >
            Página siguiente
          </button>
        )}
      </div>
    </section>
  );
}

export function AvailabilityPage() {
  return (
    <SchedulingAccess roles={['PACIENTE', 'ADMISION_HRA', 'ADMIN_SEGURIDAD']}>
      <Availability />
    </SchedulingAccess>
  );
}
