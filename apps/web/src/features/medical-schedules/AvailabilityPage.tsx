import { Link, useOutletContext, useSearchParams } from 'react-router';
import type { LayoutOutletContext } from '../../app/Layout';
import { Journey } from '../../shared/ui/Journey';
import { Icon } from '../../shared/ui/Icon';
import { useAuth } from '../../app/AuthContext';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { catalogsApi, type SpecialtyDto } from '../catalogs/catalogs.api';
import {
  all,
  get,
  routes,
  type Offer,
  type PublicPhysician,
  type PublicPhysicianDirectory,
} from './scheduling.api';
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
  const outletContext = useOutletContext<LayoutOutletContext | null>();
  const liveMode = Boolean(outletContext?.liveMode);
  const [searchParams] = useSearchParams();
  const initialDate = searchParams.get('date') ?? '';
  const initialSpecialtyId = searchParams.get('specialtyId') ?? '';
  const initialPhysicianId = searchParams.get('physicianId') ?? '';

  const { state } = useAuth();
  const canBook =
    state.status === 'authenticated' && state.identity.account.roles.includes('PACIENTE');
  const [offer, setOffer] = useState<Offer>();
  const [specialties, setSpecialties] = useState<SpecialtyDto[]>([]);
  const [physicians, setPhysicians] = useState<PublicPhysician[]>([]);
  const [selectedSpecialtyId, setSelectedSpecialtyId] = useState(initialSpecialtyId);
  const [selectedPhysicianId, setSelectedPhysicianId] = useState(initialPhysicianId);
  const [filters, setFilters] = useState({
    date: initialDate,
    specialtyId: initialSpecialtyId,
    physicianId: initialPhysicianId,
  });
  const results = useRef<HTMLHeadingElement>(null);
  const autoSearchedRef = useRef(false);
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
    void get<PublicPhysicianDirectory>(routes.publicPhysicians)
      .then((directory) => {
        if (active) setPhysicians(directory.items);
      })
      .catch(() => {
        /* Physician directory optional fallback. */
      });
    return () => {
      active = false;
    };
  }, []);

  const visiblePhysicians = useMemo(() => {
    if (!selectedSpecialtyId) return physicians;
    return physicians.filter((doc) =>
      doc.specialties.some((spec) => spec.id === selectedSpecialtyId),
    );
  }, [physicians, selectedSpecialtyId]);

  async function search(next: typeof filters, cursor?: string) {
    await feedback.run(async () => {
      const page = await get<Offer>(routes.availability, { ...next, cursor });
      setOffer(page);
      setFilters(next);
      requestAnimationFrame(() => results.current?.focus());
    });
  }

  useEffect(() => {
    if (autoSearchedRef.current) return;
    if (initialSpecialtyId || initialPhysicianId || initialDate) {
      autoSearchedRef.current = true;
      void search({
        date: initialDate,
        specialtyId: initialSpecialtyId,
        physicianId: initialPhysicianId,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialDate, initialSpecialtyId, initialPhysicianId]);

  function submit(event: FormEvent<HTMLFormElement>) {
    const value = formValues(event);
    void search({
      date: value('date'),
      specialtyId: liveMode ? selectedSpecialtyId : value('specialtyId'),
      physicianId: liveMode ? selectedPhysicianId : value('physicianId'),
    });
  }

  return (
    <section className="space-y-5">
      {canBook && <Journey current={1} />}
      <h1 className="text-2xl font-bold">
        {liveMode ? 'Sacar Cita' : 'Disponibilidad de atención'}
      </h1>
      <p>
        {liveMode
          ? 'Elige la fecha, la especialidad o el médico de tu preferencia para ver los horarios libres del Hospital Regional de Ayacucho (hora de Lima).'
          : 'Consulta los cupos publicados del HRA. La disponibilidad se muestra en hora de Lima y no constituye una reserva.'}
      </p>
      <form onSubmit={submit} className={panel}>
        <div className={grid}>
          <Label title="Fecha">
            <input type="date" name="date" defaultValue={initialDate} className={field} />
          </Label>
          {liveMode ? (
            <Select
              name="specialtyId"
              title="Especialidad"
              required={false}
              value={selectedSpecialtyId}
              onChange={(nextSpec) => {
                setSelectedSpecialtyId(nextSpec);
                if (
                  selectedPhysicianId &&
                  nextSpec &&
                  !physicians.some(
                    (doc) =>
                      doc.id === selectedPhysicianId &&
                      doc.specialties.some((spec) => spec.id === nextSpec),
                  )
                ) {
                  setSelectedPhysicianId('');
                }
              }}
              options={specialties.map((item) => [item.id, item.name])}
            />
          ) : (
            <Select
              name="specialtyId"
              title="Especialidad"
              required={false}
              options={specialties.map((item) => [item.id, item.name])}
            />
          )}
          {liveMode ? (
            <Select
              name="physicianId"
              title="Médico (opcional)"
              required={false}
              value={selectedPhysicianId}
              onChange={setSelectedPhysicianId}
              options={visiblePhysicians.map((doc) => {
                const specNames = doc.specialties.map((s) => s.name).join(', ');
                return [doc.id, specNames ? `${doc.displayName} — ${specNames}` : doc.displayName];
              })}
            />
          ) : (
            <Label title="Identificador del médico (opcional)">
              <input
                className={field}
                name="physicianId"
                maxLength={36}
                pattern="[0-9a-fA-F-]{36}"
                title="Identificador de 36 caracteres"
              />
            </Label>
          )}
        </div>
        <button className={button} disabled={feedback.busy}>
          {liveMode ? 'Buscar horarios disponibles' : 'Consultar disponibilidad'}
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
