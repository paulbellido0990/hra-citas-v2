import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useOutletContext } from 'react-router';
import type { LayoutOutletContext } from '../../app/Layout';
import { useAuth } from '../../app/AuthContext';
import { ApiClientError } from '../../shared/api/httpClient';
import {
  catalogsApi,
  type ConsultationRoomDto,
  type EstablishmentDto,
  type SpecialtyDto,
} from './catalogs.api';

const OPERATIONAL_STATUS_LABEL: Record<EstablishmentDto['operationalStatus'], string> = {
  OPERATIONAL: 'Operativo',
  SCHEDULED_MAINTENANCE: 'Mantenimiento programado',
};

const fieldClass =
  'mt-1 block min-h-11 w-full rounded-md border border-slate-400 bg-white px-3 py-2 text-sm text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-900';

const buttonClass =
  'inline-flex min-h-11 items-center justify-center rounded-md bg-sky-900 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-60';

const secondaryButtonClass =
  'inline-flex min-h-11 items-center justify-center rounded-md border border-slate-400 bg-white px-4 py-2 text-sm font-semibold text-slate-900 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60';

function ActiveCatalogsContent() {
  const outletContext = useOutletContext<LayoutOutletContext | null>();
  const liveMode = Boolean(outletContext?.liveMode);
  const [establishment, setEstablishment] = useState<EstablishmentDto | null>(null);
  const [specialties, setSpecialties] = useState<SpecialtyDto[]>([]);
  const [specialtyCursor, setSpecialtyCursor] = useState<string | null>(null);
  const [loadingSpecialties, setLoadingSpecialties] = useState(false);
  const specialtiesHeadingRef = useRef<HTMLHeadingElement>(null);
  const [rooms, setRooms] = useState<ConsultationRoomDto[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [selectedSpecialtyId, setSelectedSpecialtyId] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [loadingRooms, setLoadingRooms] = useState(false);
  const [error, setError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const roomsHeadingRef = useRef<HTMLHeadingElement>(null);

  const loadRooms = useCallback(
    async (options: {
      specialtyId?: string;
      search?: string;
      cursor?: string;
      append?: boolean;
      focusResults?: boolean;
    }) => {
      setLoadingRooms(true);
      setError('');
      try {
        const res = await catalogsApi.listActiveConsultationRooms({
          specialtyId: options.specialtyId || undefined,
          search: options.search || undefined,
          cursor: options.cursor,
          limit: 20,
        });
        setRooms((prev) =>
          options.append
            ? [...prev, ...res.data.items.filter((item) => !prev.some(({ id }) => id === item.id))]
            : res.data.items,
        );
        setNextCursor(res.data.nextCursor);
        const count = res.data.items.length;
        setStatusMessage(
          count === 0
            ? 'No se encontraron consultorios activos para el filtro seleccionado.'
            : `Se cargaron ${count} consultorios activos del HRA.`,
        );
        if (options.focusResults || (options.append && !res.data.nextCursor)) {
          roomsHeadingRef.current?.focus();
        }
      } catch (cause) {
        setError(
          cause instanceof ApiClientError
            ? cause.message
            : 'No fue posible consultar los consultorios activos del HRA.',
        );
      } finally {
        setLoadingRooms(false);
      }
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    async function bootstrap() {
      setLoadingInitial(true);
      setError('');
      try {
        const [estRes, specRes, roomRes] = await Promise.all([
          catalogsApi.getEstablishment(),
          catalogsApi.listActiveSpecialties({ limit: 100 }),
          catalogsApi.listActiveConsultationRooms({ limit: 20 }),
        ]);
        if (cancelled) return;
        setEstablishment(estRes.data);
        setSpecialties(specRes.data.items);
        setSpecialtyCursor(specRes.data.nextCursor);
        setRooms(roomRes.data.items);
        setNextCursor(roomRes.data.nextCursor);
        setStatusMessage(
          `Catálogos activos cargados: ${specRes.data.items.length} especialidades y ${roomRes.data.items.length} consultorios.`,
        );
      } catch (cause) {
        if (cancelled) return;
        setError(
          cause instanceof ApiClientError
            ? cause.message
            : 'No fue posible cargar la información del establecimiento y catálogos activos.',
        );
      } finally {
        if (!cancelled) {
          setLoadingInitial(false);
        }
      }
    }
    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, []);

  async function loadMoreSpecialties() {
    if (!specialtyCursor || loadingSpecialties) return;
    setLoadingSpecialties(true);
    setError('');
    try {
      const { data } = await catalogsApi.listActiveSpecialties({
        cursor: specialtyCursor,
        limit: 100,
      });
      setSpecialties((current) => [
        ...current,
        ...data.items.filter((item) => !current.some(({ id }) => id === item.id)),
      ]);
      setSpecialtyCursor(data.nextCursor);
      setStatusMessage(`Se cargaron ${data.items.length} especialidades activas del HRA.`);
      if (!data.nextCursor) specialtiesHeadingRef.current?.focus();
    } catch (cause) {
      setError(
        cause instanceof ApiClientError
          ? cause.message
          : 'No fue posible cargar más especialidades activas.',
      );
    } finally {
      setLoadingSpecialties(false);
    }
  }

  function handleFilterSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleaned = searchInput.trim();
    setAppliedSearch(cleaned);
    void loadRooms({
      specialtyId: selectedSpecialtyId,
      search: cleaned,
      focusResults: true,
    });
  }

  function handleSpecialtySelect(specialtyId: string) {
    setSelectedSpecialtyId(specialtyId);
    void loadRooms({
      specialtyId,
      search: appliedSearch,
      focusResults: true,
    });
  }

  return (
    <div className="space-y-8">
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {statusMessage}
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm font-medium text-red-900"
        >
          {error}
        </div>
      )}

      {loadingInitial ? (
        <p role="status" className="text-sm text-slate-700">
          Cargando información del establecimiento y catálogos activos del HRA…
        </p>
      ) : (
        <>
          {establishment && (
            <section
              aria-labelledby="hra-establishment-heading"
              className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2
                  id="hra-establishment-heading"
                  className="text-xl font-bold tracking-tight text-slate-900"
                >
                  {establishment.name}
                </h2>
                <span className="inline-flex items-center rounded-full border border-emerald-800 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-950">
                  {OPERATIONAL_STATUS_LABEL[establishment.operationalStatus]}
                </span>
              </div>

              <dl className="mt-4 grid grid-cols-1 gap-4 text-sm sm:grid-cols-2">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <dt className="text-xs font-semibold tracking-wide text-slate-700 uppercase">
                    {liveMode ? 'Código institucional' : 'Código institucional sintético'}
                  </dt>
                  <dd className="mt-1 font-medium text-slate-900">
                    {establishment.institutionalCode}
                  </dd>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <dt className="text-xs font-semibold tracking-wide text-slate-700 uppercase">
                    Horario general de atención
                  </dt>
                  <dd className="mt-1 font-medium text-slate-900">{establishment.generalHours}</dd>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <dt className="text-xs font-semibold tracking-wide text-slate-700 uppercase">
                    Dirección institucional
                  </dt>
                  <dd className="mt-1 font-medium text-slate-900">{establishment.address}</dd>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <dt className="text-xs font-semibold tracking-wide text-slate-700 uppercase">
                    Canal de contacto institucional
                  </dt>
                  <dd className="mt-1 font-medium text-slate-900">
                    {establishment.contactChannel}
                  </dd>
                </div>
              </dl>
            </section>
          )}

          <section
            aria-labelledby="active-specialties-heading"
            className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs"
          >
            <h2
              id="active-specialties-heading"
              ref={specialtiesHeadingRef}
              tabIndex={-1}
              className="text-xl font-bold tracking-tight text-slate-900"
            >
              Especialidades activas del HRA
            </h2>
            {specialties.length === 0 ? (
              <p className="mt-3 text-sm text-slate-700">
                No hay especialidades activas disponibles actualmente.
              </p>
            ) : (
              <ul className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                {specialties.map((spec) => (
                  <li
                    key={spec.id}
                    className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-semibold text-slate-900">{spec.name}</p>
                        <p className="text-xs font-medium text-slate-700">Código: {spec.code}</p>
                      </div>
                      <button
                        type="button"
                        className={secondaryButtonClass}
                        disabled={loadingRooms}
                        onClick={() => handleSpecialtySelect(spec.id)}
                        aria-pressed={selectedSpecialtyId === spec.id}
                      >
                        Ver consultorios
                      </button>
                    </div>
                    {spec.description && <p className="mt-2 text-slate-700">{spec.description}</p>}
                  </li>
                ))}
              </ul>
            )}
            {specialtyCursor && (
              <button
                type="button"
                className={secondaryButtonClass + ' mt-4'}
                aria-disabled={loadingSpecialties}
                onClick={() => void loadMoreSpecialties()}
              >
                Cargar más especialidades
              </button>
            )}
          </section>

          <section
            aria-labelledby="active-rooms-heading"
            className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs"
          >
            <h2
              id="active-rooms-heading"
              ref={roomsHeadingRef}
              tabIndex={-1}
              className="text-xl font-bold tracking-tight text-slate-900 outline-none"
            >
              Consultorios activos del HRA
            </h2>

            <form
              onSubmit={handleFilterSubmit}
              className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3 sm:items-end"
            >
              <div>
                <label
                  htmlFor="catalog-specialty-filter"
                  className="block text-sm font-medium text-slate-900"
                >
                  Filtrar por especialidad activa
                </label>
                <select
                  id="catalog-specialty-filter"
                  className={fieldClass}
                  disabled={loadingRooms}
                  value={selectedSpecialtyId}
                  onChange={(e) => handleSpecialtySelect(e.target.value)}
                >
                  <option value="">Todas las especialidades activas</option>
                  {specialties.map((spec) => (
                    <option key={spec.id} value={spec.id}>
                      {spec.name} ({spec.code})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="catalog-room-search"
                  className="block text-sm font-medium text-slate-900"
                >
                  Buscar consultorio o ubicación
                </label>
                <input
                  id="catalog-room-search"
                  type="search"
                  className={fieldClass}
                  maxLength={80}
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Ej. CONS-101 o Pabellón A"
                />
              </div>

              <div className="flex flex-wrap gap-2">
                <button type="submit" className={buttonClass} disabled={loadingRooms}>
                  Aplicar filtro
                </button>
                <button
                  type="button"
                  className={secondaryButtonClass}
                  disabled={loadingRooms}
                  onClick={() => {
                    setSelectedSpecialtyId('');
                    setSearchInput('');
                    setAppliedSearch('');
                    void loadRooms({ focusResults: true });
                  }}
                >
                  Limpiar
                </button>
              </div>
            </form>

            {loadingRooms ? (
              <p role="status" className="mt-4 text-sm text-slate-700">
                Actualizando listado de consultorios activos…
              </p>
            ) : rooms.length === 0 ? (
              <p className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
                No hay consultorios activos disponibles para los criterios seleccionados.
              </p>
            ) : (
              <div
                className="mt-4 overflow-x-auto"
                role="region"
                aria-label="Tabla de consultorios activos"
                tabIndex={0}
              >
                <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                  <caption className="sr-only">
                    Listado de consultorios activos del Hospital Regional de Ayacucho
                  </caption>
                  <thead className="bg-slate-50">
                    <tr>
                      <th scope="col" className="px-3 py-2 font-semibold text-slate-900">
                        Código
                      </th>
                      <th scope="col" className="px-3 py-2 font-semibold text-slate-900">
                        Consultorio
                      </th>
                      <th scope="col" className="px-3 py-2 font-semibold text-slate-900">
                        Especialidad
                      </th>
                      <th scope="col" className="px-3 py-2 font-semibold text-slate-900">
                        Ubicación interna
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 bg-white">
                    {rooms.map((room) => (
                      <tr key={room.id}>
                        <td className="px-3 py-2.5 font-mono text-xs font-semibold text-slate-900">
                          {room.code}
                        </td>
                        <td className="px-3 py-2.5 font-medium text-slate-900">{room.name}</td>
                        <td className="px-3 py-2.5 text-slate-800">
                          {room.specialtyName} ({room.specialtyCode})
                        </td>
                        <td className="px-3 py-2.5 text-slate-800">{room.internalLocation}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {nextCursor && (
              <div className="mt-4">
                <button
                  type="button"
                  className={secondaryButtonClass}
                  disabled={loadingRooms}
                  onClick={() =>
                    void loadRooms({
                      specialtyId: selectedSpecialtyId,
                      search: appliedSearch,
                      cursor: nextCursor,
                      append: true,
                    })
                  }
                >
                  Cargar más consultorios
                </button>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

export function ActiveCatalogsPage() {
  const { state } = useAuth();

  return (
    <section aria-labelledby="active-catalogs-title" className="space-y-6">
      <div>
        <h1
          id="active-catalogs-title"
          className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl"
        >
          Establecimiento y catálogos activos del HRA
        </h1>
        <p className="mt-2 text-sm text-slate-700">
          Consulta de solo lectura de la sede única del Hospital Regional de Ayacucho, sus
          especialidades y consultorios activos.
        </p>
      </div>

      {state.status === 'checking' ? (
        <p role="status" className="text-sm text-slate-700">
          Comprobando la sesión vigente…
        </p>
      ) : state.status === 'mfa-pending' ? (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-6 text-sm text-amber-950">
          <p className="font-semibold">Verificación MFA pendiente.</p>
          <p className="mt-1">
            Completa el segundo factor de autenticación para consultar los catálogos activos.
          </p>
          <Link
            to="/mfa/verify"
            className="mt-3 inline-flex min-h-11 items-center font-semibold text-sky-900 underline"
          >
            Ir a verificación MFA
          </Link>
        </div>
      ) : state.status !== 'authenticated' ? (
        <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-800">
          <p>
            Inicia sesión para consultar la información del establecimiento y los catálogos activos.
          </p>
          <Link
            to="/login"
            className="mt-3 inline-flex min-h-11 items-center font-semibold text-sky-900 underline"
          >
            Iniciar sesión
          </Link>
        </div>
      ) : (
        <ActiveCatalogsContent key={state.identity.account.id} />
      )}
    </section>
  );
}
