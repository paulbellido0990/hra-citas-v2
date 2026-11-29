import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../app/AuthContext';
import { ApiClientError } from '../../shared/api/httpClient';
import {
  catalogsApi,
  createIdempotencyKey,
  type CatalogStatusFilter,
  type ConsultationRoomDto,
  type EstablishmentDto,
  type EstablishmentOperationalStatus,
  type SpecialtyDto,
} from './catalogs.api';

const fieldClass =
  'mt-1 block min-h-11 w-full rounded-md border border-slate-400 bg-white px-3 py-2 text-sm text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-900';

const primaryButtonClass =
  'inline-flex min-h-11 items-center justify-center rounded-md bg-sky-900 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-60';

const secondaryButtonClass =
  'inline-flex min-h-11 items-center justify-center rounded-md border border-slate-400 bg-white px-3.5 py-2 text-sm font-semibold text-slate-900 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60';

const dangerButtonClass =
  'inline-flex min-h-11 items-center justify-center rounded-md border border-red-700 bg-white px-3.5 py-2 text-sm font-semibold text-red-900 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-60';

function AdminCatalogsPanel() {
  const [establishment, setEstablishment] = useState<EstablishmentDto | null>(null);
  const [estName, setEstName] = useState('');
  const [estAddress, setEstAddress] = useState('');
  const [estContact, setEstContact] = useState('');
  const [estHours, setEstHours] = useState('');
  const [estStatus, setEstStatus] = useState<EstablishmentOperationalStatus>('OPERATIONAL');

  const [specialties, setSpecialties] = useState<SpecialtyDto[]>([]);
  const [specialtyCursor, setSpecialtyCursor] = useState<string | null>(null);
  const [activeSpecialties, setActiveSpecialties] = useState<SpecialtyDto[]>([]);
  const [optionCursor, setOptionCursor] = useState<string | null>(null);
  const [specFilter, setSpecFilter] = useState<CatalogStatusFilter>('ALL');
  const [editingSpecialtyId, setEditingSpecialtyId] = useState<string | null>(null);
  const [specCode, setSpecCode] = useState('');
  const [specName, setSpecName] = useState('');
  const [specDescription, setSpecDescription] = useState('');

  const [rooms, setRooms] = useState<ConsultationRoomDto[]>([]);
  const [roomCursor, setRoomCursor] = useState<string | null>(null);
  const [roomFilter, setRoomFilter] = useState<CatalogStatusFilter>('ALL');
  const [editingRoom, setEditingRoom] = useState<ConsultationRoomDto | null>(null);
  const [roomSpecialtyId, setRoomSpecialtyId] = useState('');
  const [roomCode, setRoomCode] = useState('');
  const [roomName, setRoomName] = useState('');
  const [roomLocation, setRoomLocation] = useState('');

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');

  const errorRef = useRef<HTMLDivElement>(null);
  const specialtyHeadingRef = useRef<HTMLHeadingElement>(null);
  const roomHeadingRef = useRef<HTMLHeadingElement>(null);
  const specialtySelectRef = useRef<HTMLSelectElement>(null);
  const pendingPageFocus = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    if (busy || !pendingPageFocus.current) return;
    const focus = pendingPageFocus.current;
    pendingPageFocus.current = null;
    focus();
  }, [busy]);

  const reportError = useCallback((cause: unknown, fallback: string) => {
    const message = cause instanceof ApiClientError ? cause.message : fallback;
    setError(message);
    setFeedback('');
    requestAnimationFrame(() => {
      errorRef.current?.focus();
    });
  }, []);

  const refreshCatalogs = useCallback(
    async (nextSpecFilter: CatalogStatusFilter, nextRoomFilter: CatalogStatusFilter) => {
      const [estRes, specRes, roomRes, optionsRes] = await Promise.all([
        catalogsApi.getEstablishment(),
        catalogsApi.listAdminSpecialties({ status: nextSpecFilter, limit: 100 }),
        catalogsApi.listAdminConsultationRooms({ status: nextRoomFilter, limit: 100 }),
        catalogsApi.listActiveSpecialties({ limit: 100 }),
      ]);
      setEstablishment(estRes.data);
      setEstName(estRes.data.name);
      setEstAddress(estRes.data.address);
      setEstContact(estRes.data.contactChannel);
      setEstHours(estRes.data.generalHours);
      setEstStatus(estRes.data.operationalStatus);
      setSpecialties(specRes.data.items);
      setSpecialtyCursor(specRes.data.nextCursor);
      setRooms(roomRes.data.items);
      setRoomCursor(roomRes.data.nextCursor);
      setActiveSpecialties(optionsRes.data.items);
      setOptionCursor(optionsRes.data.nextCursor);
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    async function init() {
      setLoading(true);
      setError('');
      try {
        await refreshCatalogs('ALL', 'ALL');
      } catch (cause) {
        if (!cancelled) {
          reportError(cause, 'No fue posible cargar la administración de catálogos del HRA.');
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, [refreshCatalogs, reportError]);

  const selectedRoomSpecialtyId = activeSpecialties.some(({ id }) => id === roomSpecialtyId)
    ? roomSpecialtyId
    : (editingRoom?.specialtyId ?? activeSpecialties[0]?.id ?? '');
  const showAssignedSpecialty =
    editingRoom && !activeSpecialties.some(({ id }) => id === editingRoom.specialtyId);

  async function handleEstablishmentSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const res = await catalogsApi.updateEstablishment(
        {
          name: estName,
          address: estAddress,
          contactChannel: estContact,
          generalHours: estHours,
          operationalStatus: estStatus,
        },
        createIdempotencyKey('ui-est-update'),
      );
      setEstablishment(res.data);
      setFeedback('Configuración del establecimiento HRA actualizada y auditada.');
    } catch (cause) {
      reportError(cause, 'No fue posible actualizar la configuración del establecimiento.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSpecialtySubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const trimmedDesc = specDescription.trim();
      if (editingSpecialtyId) {
        await catalogsApi.updateSpecialty(
          editingSpecialtyId,
          {
            code: specCode,
            name: specName,
            description: trimmedDesc.length > 0 ? trimmedDesc : null,
          },
          createIdempotencyKey('ui-spec-update'),
        );
        setFeedback('Especialidad actualizada y auditada correctamente.');
      } else {
        await catalogsApi.createSpecialty(
          {
            code: specCode,
            name: specName,
            description: trimmedDesc.length > 0 ? trimmedDesc : null,
          },
          createIdempotencyKey('ui-spec-create'),
        );
        setFeedback('Especialidad registrada en estado activo y auditada.');
      }
      setEditingSpecialtyId(null);
      setSpecCode('');
      setSpecName('');
      setSpecDescription('');
      await refreshCatalogs(specFilter, roomFilter);
    } catch (cause) {
      reportError(cause, 'No fue posible guardar la especialidad del HRA.');
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleSpecialty(spec: SpecialtyDto) {
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      if (spec.isActive) {
        await catalogsApi.deactivateSpecialty(spec.id, createIdempotencyKey('ui-spec-deact'));
        setFeedback(`Especialidad "${spec.name}" desactivada lógicamente.`);
      } else {
        await catalogsApi.reactivateSpecialty(spec.id, createIdempotencyKey('ui-spec-react'));
        setFeedback(`Especialidad "${spec.name}" reactivada correctamente.`);
      }
      await refreshCatalogs(specFilter, roomFilter);
    } catch (cause) {
      reportError(cause, 'No fue posible cambiar el estado de la especialidad.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRoomSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      if (editingRoom) {
        await catalogsApi.updateConsultationRoom(
          editingRoom.id,
          {
            ...(editingRoom.specialtyId === selectedRoomSpecialtyId
              ? {}
              : { specialtyId: selectedRoomSpecialtyId }),
            code: roomCode,
            name: roomName,
            internalLocation: roomLocation,
          },
          createIdempotencyKey('ui-room-update'),
        );
        setFeedback('Consultorio actualizado y auditado correctamente.');
      } else {
        await catalogsApi.createConsultationRoom(
          {
            specialtyId: selectedRoomSpecialtyId,
            code: roomCode,
            name: roomName,
            internalLocation: roomLocation,
          },
          createIdempotencyKey('ui-room-create'),
        );
        setFeedback('Consultorio registrado en estado activo y auditado.');
      }
      setEditingRoom(null);
      setRoomCode('');
      setRoomName('');
      setRoomLocation('');
      await refreshCatalogs(specFilter, roomFilter);
    } catch (cause) {
      reportError(cause, 'No fue posible guardar el consultorio del HRA.');
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleRoom(room: ConsultationRoomDto) {
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      if (room.isActive) {
        await catalogsApi.deactivateConsultationRoom(
          room.id,
          createIdempotencyKey('ui-room-deact'),
        );
        setFeedback(`Consultorio "${room.name}" desactivado lógicamente.`);
      } else {
        await catalogsApi.reactivateConsultationRoom(
          room.id,
          createIdempotencyKey('ui-room-react'),
        );
        setFeedback(`Consultorio "${room.name}" reactivado correctamente.`);
      }
      await refreshCatalogs(specFilter, roomFilter);
    } catch (cause) {
      reportError(cause, 'No fue posible cambiar el estado del consultorio.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSpecFilterChange(next: CatalogStatusFilter) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await catalogsApi.listAdminSpecialties({ status: next, limit: 100 });
      setSpecFilter(next);
      setSpecialties(res.data.items);
      setSpecialtyCursor(res.data.nextCursor);
    } catch (cause) {
      reportError(cause, 'No fue posible filtrar las especialidades.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRoomFilterChange(next: CatalogStatusFilter) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await catalogsApi.listAdminConsultationRooms({ status: next, limit: 100 });
      setRoomFilter(next);
      setRooms(res.data.items);
      setRoomCursor(res.data.nextCursor);
    } catch (cause) {
      reportError(cause, 'No fue posible filtrar los consultorios.');
    } finally {
      setBusy(false);
    }
  }

  async function loadNextPage<T extends { id: string }>(
    load: () => Promise<{ data: { items: T[]; nextCursor: string | null } }>,
    append: (items: T[]) => void,
    setCursor: (cursor: string | null) => void,
    label: string,
    focus: () => void,
  ) {
    if (busy) return;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const { data } = await load();
      append(data.items);
      setCursor(data.nextCursor);
      setFeedback(`Se cargaron ${data.items.length} ${label}.`);
      if (!data.nextCursor) pendingPageFocus.current = focus;
    } catch (cause) {
      reportError(cause, `No fue posible cargar más ${label}.`);
    } finally {
      setBusy(false);
    }
  }

  function appendPage<T extends { id: string }>(current: T[], page: T[]) {
    return [...current, ...page.filter((item) => !current.some(({ id }) => id === item.id))];
  }

  if (loading) {
    return (
      <p role="status" className="text-sm text-slate-700">
        Cargando administración de establecimiento y catálogos del HRA…
      </p>
    );
  }

  return (
    <div className="space-y-8">
      {error && (
        <div
          ref={errorRef}
          tabIndex={-1}
          role="alert"
          className="rounded-lg border border-red-400 bg-red-50 px-4 py-3 text-sm font-semibold text-red-950 outline-none"
        >
          {error}
        </div>
      )}

      {feedback && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-lg border border-emerald-400 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-950"
        >
          {feedback}
        </div>
      )}

      {/* 1. Configuración del establecimiento único HRA */}
      <section
        aria-labelledby="admin-establishment-heading"
        className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="admin-establishment-heading" className="text-xl font-bold text-slate-900">
            Establecimiento hospitalario HRA (sede única)
          </h2>
          {establishment && (
            <span className="rounded-md border border-slate-300 bg-slate-100 px-2.5 py-1 font-mono text-xs font-semibold text-slate-900">
              {establishment.institutionalCode}
            </span>
          )}
        </div>

        <form onSubmit={handleEstablishmentSubmit} className="mt-4 space-y-4">
          <fieldset disabled={busy} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <legend className="sr-only">Datos configurables del establecimiento HRA</legend>
            <div>
              <label htmlFor="est-name" className="block text-sm font-medium text-slate-900">
                Nombre institucional
              </label>
              <input
                id="est-name"
                className={fieldClass}
                value={estName}
                onChange={(e) => setEstName(e.target.value)}
                minLength={3}
                maxLength={160}
                required
              />
            </div>

            <div>
              <label htmlFor="est-status" className="block text-sm font-medium text-slate-900">
                Estado operativo
              </label>
              <select
                id="est-status"
                className={fieldClass}
                value={estStatus}
                onChange={(e) => setEstStatus(e.target.value as EstablishmentOperationalStatus)}
              >
                <option value="OPERATIONAL">Operativo</option>
                <option value="SCHEDULED_MAINTENANCE">Mantenimiento programado</option>
              </select>
            </div>

            <div>
              <label htmlFor="est-address" className="block text-sm font-medium text-slate-900">
                Dirección institucional
              </label>
              <input
                id="est-address"
                className={fieldClass}
                value={estAddress}
                onChange={(e) => setEstAddress(e.target.value)}
                minLength={5}
                maxLength={255}
                required
              />
            </div>

            <div>
              <label htmlFor="est-contact" className="block text-sm font-medium text-slate-900">
                Canal de contacto institucional
              </label>
              <input
                id="est-contact"
                className={fieldClass}
                value={estContact}
                onChange={(e) => setEstContact(e.target.value)}
                minLength={5}
                maxLength={160}
                required
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="est-hours" className="block text-sm font-medium text-slate-900">
                Horario general de atención
              </label>
              <input
                id="est-hours"
                className={fieldClass}
                value={estHours}
                onChange={(e) => setEstHours(e.target.value)}
                minLength={5}
                maxLength={160}
                required
              />
            </div>
          </fieldset>

          <button type="submit" className={primaryButtonClass} disabled={busy}>
            Guardar configuración del establecimiento
          </button>
        </form>
      </section>

      {/* 2. Administración de especialidades */}
      <section
        aria-labelledby="admin-specialties-heading"
        className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs"
      >
        <div className="flex flex-wrap items-end justify-between gap-4">
          <h2
            id="admin-specialties-heading"
            ref={specialtyHeadingRef}
            tabIndex={-1}
            className="text-xl font-bold text-slate-900"
          >
            Especialidades del HRA
          </h2>
          <div>
            <label
              htmlFor="spec-status-filter"
              className="block text-xs font-semibold text-slate-800"
            >
              Filtrar por estado
            </label>
            <select
              id="spec-status-filter"
              className={fieldClass}
              disabled={busy}
              value={specFilter}
              onChange={(e) => void handleSpecFilterChange(e.target.value as CatalogStatusFilter)}
            >
              <option value="ALL">Todas</option>
              <option value="ACTIVE">Activas</option>
              <option value="INACTIVE">Inactivas</option>
            </select>
          </div>
        </div>

        <form
          onSubmit={handleSpecialtySubmit}
          className="mt-4 space-y-4 rounded-lg border border-slate-200 bg-slate-50 p-4"
        >
          <h3 className="text-base font-semibold text-slate-900">
            {editingSpecialtyId ? 'Editar especialidad' : 'Nueva especialidad'}
          </h3>
          <fieldset disabled={busy} className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <legend className="sr-only">Formulario de especialidad del HRA</legend>
            <div>
              <label htmlFor="spec-code" className="block text-sm font-medium text-slate-900">
                Código de especialidad
              </label>
              <input
                id="spec-code"
                className={fieldClass}
                value={specCode}
                onChange={(e) => setSpecCode(e.target.value)}
                minLength={2}
                maxLength={32}
                placeholder="Ej. CARD-SYN"
                required
              />
            </div>
            <div>
              <label htmlFor="spec-name" className="block text-sm font-medium text-slate-900">
                Nombre de especialidad
              </label>
              <input
                id="spec-name"
                className={fieldClass}
                value={specName}
                onChange={(e) => setSpecName(e.target.value)}
                minLength={3}
                maxLength={120}
                placeholder="Ej. Cardiología Sintética"
                required
              />
            </div>
            <div>
              <label htmlFor="spec-desc" className="block text-sm font-medium text-slate-900">
                Descripción breve (opcional)
              </label>
              <input
                id="spec-desc"
                className={fieldClass}
                value={specDescription}
                onChange={(e) => setSpecDescription(e.target.value)}
                maxLength={300}
              />
            </div>
          </fieldset>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={primaryButtonClass} disabled={busy}>
              {editingSpecialtyId ? 'Guardar cambios de especialidad' : 'Crear especialidad'}
            </button>
            {editingSpecialtyId && (
              <button
                type="button"
                className={secondaryButtonClass}
                onClick={() => {
                  setEditingSpecialtyId(null);
                  setSpecCode('');
                  setSpecName('');
                  setSpecDescription('');
                }}
              >
                Cancelar edición
              </button>
            )}
          </div>
        </form>

        <div
          className="mt-4 overflow-x-auto"
          role="region"
          aria-label="Tabla administrativa de especialidades"
          tabIndex={0}
        >
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <caption className="sr-only">Listado administrativo de especialidades del HRA</caption>
            <thead className="bg-slate-50">
              <tr>
                <th scope="col" className="px-3 py-2 font-semibold text-slate-900">
                  Código
                </th>
                <th scope="col" className="px-3 py-2 font-semibold text-slate-900">
                  Nombre
                </th>
                <th scope="col" className="px-3 py-2 font-semibold text-slate-900">
                  Estado
                </th>
                <th scope="col" className="px-3 py-2 font-semibold text-slate-900">
                  Acciones
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 bg-white">
              {specialties.map((spec) => (
                <tr key={spec.id}>
                  <td className="px-3 py-2.5 font-mono text-xs font-semibold text-slate-900">
                    {spec.code}
                  </td>
                  <td className="px-3 py-2.5">
                    <p className="font-medium text-slate-900">{spec.name}</p>
                    {spec.description && (
                      <p className="text-xs text-slate-700">{spec.description}</p>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-slate-900">
                    {spec.isActive ? 'Activa' : 'Inactiva'}
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        className={secondaryButtonClass}
                        aria-label={`Editar especialidad ${spec.name}`}
                        disabled={busy}
                        onClick={() => {
                          setEditingSpecialtyId(spec.id);
                          setSpecCode(spec.code);
                          setSpecName(spec.name);
                          setSpecDescription(spec.description ?? '');
                        }}
                      >
                        Editar
                      </button>
                      <button
                        type="button"
                        className={spec.isActive ? dangerButtonClass : secondaryButtonClass}
                        aria-label={
                          spec.isActive
                            ? `Desactivar especialidad ${spec.name}`
                            : `Reactivar especialidad ${spec.name}`
                        }
                        disabled={busy}
                        onClick={() => void handleToggleSpecialty(spec)}
                      >
                        {spec.isActive ? 'Desactivar' : 'Reactivar'}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {specialtyCursor && (
          <button
            type="button"
            className={secondaryButtonClass + ' mt-4'}
            aria-disabled={busy}
            onClick={() =>
              void loadNextPage(
                () =>
                  catalogsApi.listAdminSpecialties({
                    status: specFilter,
                    limit: 100,
                    cursor: specialtyCursor,
                  }),
                (items) => setSpecialties((current) => appendPage(current, items)),
                setSpecialtyCursor,
                'especialidades',
                () => specialtyHeadingRef.current?.focus(),
              )
            }
          >
            Cargar más especialidades
          </button>
        )}
      </section>

      {/* 3. Administración de consultorios */}
      <section
        aria-labelledby="admin-rooms-heading"
        className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs"
      >
        <div className="flex flex-wrap items-end justify-between gap-4">
          <h2
            id="admin-rooms-heading"
            ref={roomHeadingRef}
            tabIndex={-1}
            className="text-xl font-bold text-slate-900"
          >
            Consultorios del HRA
          </h2>
          <div>
            <label
              htmlFor="room-status-filter"
              className="block text-xs font-semibold text-slate-800"
            >
              Filtrar por estado
            </label>
            <select
              id="room-status-filter"
              className={fieldClass}
              disabled={busy}
              value={roomFilter}
              onChange={(e) => void handleRoomFilterChange(e.target.value as CatalogStatusFilter)}
            >
              <option value="ALL">Todos</option>
              <option value="ACTIVE">Activos</option>
              <option value="INACTIVE">Inactivos</option>
            </select>
          </div>
        </div>

        <form
          onSubmit={handleRoomSubmit}
          className="mt-4 space-y-4 rounded-lg border border-slate-200 bg-slate-50 p-4"
        >
          <h3 className="text-base font-semibold text-slate-900">
            {editingRoom ? 'Editar consultorio' : 'Nuevo consultorio'}
          </h3>
          <fieldset disabled={busy} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <legend className="sr-only">Formulario de consultorio del HRA</legend>
            <div>
              <label htmlFor="room-specialty" className="block text-sm font-medium text-slate-900">
                Especialidad asociada (activa)
              </label>
              <select
                id="room-specialty"
                className={fieldClass}
                ref={specialtySelectRef}
                value={selectedRoomSpecialtyId}
                onChange={(e) => setRoomSpecialtyId(e.target.value)}
                required
              >
                <option value="" disabled>
                  Seleccione una especialidad activa
                </option>
                {showAssignedSpecialty && (
                  <option value={editingRoom.specialtyId}>
                    {editingRoom.specialtyName} ({editingRoom.specialtyCode}) — asignada
                  </option>
                )}
                {activeSpecialties.map((spec) => (
                  <option key={spec.id} value={spec.id}>
                    {spec.name} ({spec.code})
                  </option>
                ))}
              </select>
              {optionCursor && (
                <button
                  type="button"
                  className={secondaryButtonClass + ' mt-2'}
                  aria-disabled={busy}
                  onClick={() =>
                    void loadNextPage(
                      () => catalogsApi.listActiveSpecialties({ limit: 100, cursor: optionCursor }),
                      (items) => setActiveSpecialties((current) => appendPage(current, items)),
                      setOptionCursor,
                      'opciones de especialidad',
                      () => specialtySelectRef.current?.focus(),
                    )
                  }
                >
                  Cargar más opciones de especialidad
                </button>
              )}
            </div>
            <div>
              <label htmlFor="room-code" className="block text-sm font-medium text-slate-900">
                Código de consultorio
              </label>
              <input
                id="room-code"
                className={fieldClass}
                value={roomCode}
                onChange={(e) => setRoomCode(e.target.value)}
                minLength={2}
                maxLength={32}
                placeholder="Ej. CONS-301"
                required
              />
            </div>
            <div>
              <label htmlFor="room-name" className="block text-sm font-medium text-slate-900">
                Nombre de consultorio
              </label>
              <input
                id="room-name"
                className={fieldClass}
                value={roomName}
                onChange={(e) => setRoomName(e.target.value)}
                minLength={3}
                maxLength={120}
                placeholder="Ej. Consultorio 301 Cardiología"
                required
              />
            </div>
            <div>
              <label htmlFor="room-location" className="block text-sm font-medium text-slate-900">
                Ubicación física interna
              </label>
              <input
                id="room-location"
                className={fieldClass}
                value={roomLocation}
                onChange={(e) => setRoomLocation(e.target.value)}
                minLength={3}
                maxLength={160}
                placeholder="Ej. Pabellón Sintético C, Piso 3"
                required
              />
            </div>
          </fieldset>
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              className={primaryButtonClass}
              disabled={busy || !selectedRoomSpecialtyId}
            >
              {editingRoom ? 'Guardar cambios de consultorio' : 'Crear consultorio'}
            </button>
            {editingRoom && (
              <button
                type="button"
                className={secondaryButtonClass}
                onClick={() => {
                  setEditingRoom(null);
                  setRoomCode('');
                  setRoomName('');
                  setRoomLocation('');
                }}
              >
                Cancelar edición
              </button>
            )}
          </div>
        </form>

        <div
          className="mt-4 overflow-x-auto"
          role="region"
          aria-label="Tabla administrativa de consultorios"
          tabIndex={0}
        >
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <caption className="sr-only">Listado administrativo de consultorios del HRA</caption>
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
                  Ubicación
                </th>
                <th scope="col" className="px-3 py-2 font-semibold text-slate-900">
                  Estado
                </th>
                <th scope="col" className="px-3 py-2 font-semibold text-slate-900">
                  Acciones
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
                  <td className="px-3 py-2.5 text-slate-900">
                    {room.isActive ? 'Activo' : 'Inactivo'}
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        className={secondaryButtonClass}
                        aria-label={`Editar consultorio ${room.name}`}
                        disabled={busy}
                        onClick={() => {
                          setEditingRoom(room);
                          setRoomSpecialtyId(room.specialtyId);
                          setRoomCode(room.code);
                          setRoomName(room.name);
                          setRoomLocation(room.internalLocation);
                        }}
                      >
                        Editar
                      </button>
                      <button
                        type="button"
                        className={room.isActive ? dangerButtonClass : secondaryButtonClass}
                        aria-label={
                          room.isActive
                            ? `Desactivar consultorio ${room.name}`
                            : `Reactivar consultorio ${room.name}`
                        }
                        disabled={busy}
                        onClick={() => void handleToggleRoom(room)}
                      >
                        {room.isActive ? 'Desactivar' : 'Reactivar'}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {roomCursor && (
          <button
            type="button"
            className={secondaryButtonClass + ' mt-4'}
            aria-disabled={busy}
            onClick={() =>
              void loadNextPage(
                () =>
                  catalogsApi.listAdminConsultationRooms({
                    status: roomFilter,
                    limit: 100,
                    cursor: roomCursor,
                  }),
                (items) => setRooms((current) => appendPage(current, items)),
                setRoomCursor,
                'consultorios',
                () => roomHeadingRef.current?.focus(),
              )
            }
          >
            Cargar más consultorios
          </button>
        )}
      </section>

      <div className="flex flex-wrap gap-4">
        <Link to="/catalogos" className="inline-flex min-h-11 items-center text-sky-900 underline">
          Ver vista de catálogos activos
        </Link>
        <Link
          to="/admin/audit-logs"
          className="inline-flex min-h-11 items-center text-sky-900 underline"
        >
          Ver bitácora de auditoría
        </Link>
      </div>
    </div>
  );
}

export function AdminCatalogsPage() {
  const { state } = useAuth();
  const account =
    state.status === 'authenticated' &&
    state.identity.authLevel === 'MFA_VERIFIED' &&
    state.identity.account.roles.includes('ADMIN_SEGURIDAD')
      ? state.identity.account
      : undefined;

  return (
    <section aria-labelledby="admin-catalogs-title" className="space-y-6">
      <div>
        <h1
          id="admin-catalogs-title"
          className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl"
        >
          Administración de establecimiento y catálogos HRA
        </h1>
        <p className="mt-2 text-sm text-slate-700">
          Gestión protegida con MFA y auditoría de la sede única del HRA, sus especialidades y
          consultorios (desactivación lógica únicamente).
        </p>
      </div>

      {account ? (
        <AdminCatalogsPanel key={account.id} />
      ) : state.status === 'checking' ? (
        <p role="status" className="text-sm text-slate-700">
          Comprobando la sesión administrativa…
        </p>
      ) : (
        <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-800">
          <p>
            Acceso reservado a administración de seguridad del HRA con verificación MFA vigente.
          </p>
          <Link
            to="/login"
            className="mt-3 inline-flex min-h-11 items-center font-semibold text-sky-900 underline"
          >
            Ir a sesión
          </Link>
        </div>
      )}
    </section>
  );
}
