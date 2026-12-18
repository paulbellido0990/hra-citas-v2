import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Icon } from '../../shared/ui/Icon';
import {
  get,
  routes,
  type PublicPhysician,
  type PublicPhysicianDirectory,
} from '../medical-schedules/scheduling.api';

function initials(name: string): string {
  const cleaned = name.replace(/^(Dr\.|Dra\.)\s+/i, '').trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  const first = parts[0];
  const second = parts[1];
  if (!first) return 'MD';
  if (!second) return first.slice(0, 2).toUpperCase();
  return `${first[0] ?? ''}${second[0] ?? ''}`.toUpperCase();
}

export function DoctorsDirectoryPage() {
  const [physicians, setPhysicians] = useState<PublicPhysician[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [selectedSpecialtyId, setSelectedSpecialtyId] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    void get<PublicPhysicianDirectory>(routes.publicPhysicians)
      .then((res) => {
        if (active) {
          setPhysicians(res.items);
          setError('');
        }
      })
      .catch(() => {
        if (active) setError('No pudimos cargar el directorio médico en este momento.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const specialties = useMemo(() => {
    const map = new Map<string, { id: string; name: string; code: string; count: number }>();
    for (const doc of physicians) {
      for (const spec of doc.specialties) {
        const current = map.get(spec.id);
        if (current) {
          current.count += 1;
        } else {
          map.set(spec.id, { id: spec.id, name: spec.name, code: spec.code, count: 1 });
        }
      }
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, 'es'));
  }, [physicians]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return physicians.filter((doc) => {
      const matchesSpec =
        !selectedSpecialtyId || doc.specialties.some((s) => s.id === selectedSpecialtyId);
      if (!matchesSpec) return false;
      if (!q) return true;
      return (
        doc.displayName.toLowerCase().includes(q) ||
        doc.specialties.some((s) => s.name.toLowerCase().includes(q))
      );
    });
  }, [physicians, search, selectedSpecialtyId]);

  return (
    <section aria-labelledby="doctors-directory-heading" className="space-y-6">
      <header className="rounded-2xl border border-emerald-900/15 bg-gradient-to-br from-emerald-950 via-teal-900 to-emerald-800 p-6 text-white shadow-md sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl space-y-2">
            <span className="inline-flex items-center rounded-full bg-white/15 px-3 py-1 text-xs font-semibold tracking-wide text-emerald-50 uppercase">
              Staff Médico · Hospital Regional de Ayacucho
            </span>
            <h1 id="doctors-directory-heading" className="text-2xl font-bold sm:text-3xl">
              Médicos y sus especialidades
            </h1>
            <p className="text-sm leading-relaxed text-emerald-50/90 sm:text-base">
              Conoce a nuestros profesionales especialistas en consulta externa, revisa su
              consultorio asignado y saca tu cita directamente con el médico que necesites.
            </p>
          </div>
          <div className="flex gap-3">
            <div className="rounded-xl bg-white/15 px-4 py-3 text-center backdrop-blur-xs">
              <div className="text-2xl font-bold">{physicians.length}</div>
              <div className="text-xs text-emerald-100">Médicos activos</div>
            </div>
            <div className="rounded-xl bg-white/15 px-4 py-3 text-center backdrop-blur-xs">
              <div className="text-2xl font-bold">{specialties.length}</div>
              <div className="text-xs text-emerald-100">Especialidades</div>
            </div>
          </div>
        </div>
      </header>

      <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label htmlFor="doctor-search" className="block text-sm font-semibold text-slate-900">
              Buscar médico o especialidad
            </label>
            <input
              id="doctor-search"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Ej. Cardiología, Pediatría, Dra. Lucía…"
              className="mt-1 block min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
            />
          </div>
          <div>
            <label
              htmlFor="doctor-specialty-filter"
              className="block text-sm font-semibold text-slate-900"
            >
              Filtrar por especialidad
            </label>
            <select
              id="doctor-specialty-filter"
              value={selectedSpecialtyId}
              onChange={(e) => setSelectedSpecialtyId(e.target.value)}
              className="mt-1 block min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
            >
              <option value="">Todas las especialidades ({specialties.length})</option>
              {specialties.map((spec) => (
                <option key={spec.id} value={spec.id}>
                  {spec.name} ({spec.count})
                </option>
              ))}
            </select>
          </div>
        </div>

        {specialties.length > 0 && (
          <div className="flex flex-wrap gap-2" role="group" aria-label="Filtros rápidos">
            <button
              type="button"
              onClick={() => setSelectedSpecialtyId('')}
              className={`min-h-9 rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                selectedSpecialtyId === ''
                  ? 'bg-emerald-900 text-white'
                  : 'border border-slate-300 bg-slate-50 text-slate-800 hover:bg-slate-100'
              }`}
            >
              Todas
            </button>
            {specialties.map((spec) => (
              <button
                key={spec.id}
                type="button"
                onClick={() => setSelectedSpecialtyId((prev) => (prev === spec.id ? '' : spec.id))}
                className={`min-h-9 rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                  selectedSpecialtyId === spec.id
                    ? 'bg-emerald-900 text-white'
                    : 'border border-slate-300 bg-slate-50 text-slate-800 hover:bg-slate-100'
                }`}
              >
                {spec.name}
              </button>
            ))}
          </div>
        )}
      </div>

      {loading && (
        <div
          role="status"
          className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-700"
        >
          Cargando directorio de médicos especialistas…
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-red-700 bg-red-50 p-5 text-sm font-medium text-red-950"
        >
          {error}
        </div>
      )}

      {!loading && !error && filtered.length === 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-700">
          No encontramos médicos con los filtros seleccionados. Prueba limpiando la búsqueda.
        </div>
      )}

      {!loading && !error && filtered.length > 0 && (
        <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((doc) => {
            const primarySpec = doc.specialties[0];
            const firstRoom = primarySpec?.rooms[0];
            const bookingParams = new URLSearchParams({ physicianId: doc.id });
            if (primarySpec) bookingParams.set('specialtyId', primarySpec.id);
            return (
              <li
                key={doc.id}
                className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs transition hover:-translate-y-0.5 hover:shadow-md"
              >
                <div className="space-y-3">
                  <div className="flex items-start gap-3">
                    <div
                      aria-hidden="true"
                      className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-emerald-900 text-sm font-bold text-white shadow-xs"
                    >
                      {initials(doc.displayName)}
                    </div>
                    <div className="min-w-0">
                      <h2 className="text-base font-bold text-slate-950">{doc.displayName}</h2>
                      <p className="text-xs font-medium text-slate-600">
                        Código profesional: {doc.code}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {doc.specialties.map((spec) => (
                      <span
                        key={spec.id}
                        className="inline-flex items-center rounded-full border border-emerald-800/30 bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-950"
                      >
                        {spec.name}
                      </span>
                    ))}
                  </div>

                  {primarySpec?.description && (
                    <p className="text-xs leading-relaxed text-slate-700">
                      {primarySpec.description}
                    </p>
                  )}

                  <dl className="grid grid-cols-1 gap-1.5 rounded-xl bg-slate-50 p-3 text-xs text-slate-700">
                    <div className="flex items-center justify-between gap-2">
                      <dt className="font-semibold text-slate-800">Turnos:</dt>
                      <dd>Mañana (08:00–12:00) y Tarde (14:00–17:00)</dd>
                    </div>
                    {firstRoom && (
                      <div className="flex items-center justify-between gap-2">
                        <dt className="font-semibold text-slate-800">Ubicación:</dt>
                        <dd className="text-right">
                          {firstRoom.name} · {firstRoom.internalLocation}
                        </dd>
                      </div>
                    )}
                  </dl>
                </div>

                <Link
                  to={`/disponibilidad?${bookingParams.toString()}`}
                  className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-800"
                >
                  <Icon name="calendar" /> Sacar cita con este médico
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
