import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Icon } from '../../shared/ui/Icon';

interface PatientTestimonial {
  id: string;
  patientName: string;
  district: string;
  specialty: string;
  physician: string;
  modality: 'SIS' | 'Particular' | 'Referida';
  rating: number;
  dateLabel: string;
  quote: string;
  highlight: string;
}

const TESTIMONIALS: ReadonlyArray<PatientTestimonial> = [
  {
    id: 'ref-1',
    patientName: 'María Elena Quispe H.',
    district: 'San Juan Bautista, Ayacucho',
    specialty: 'Cardiología',
    physician: 'Dra. Elena Cárdenas Alarcón',
    modality: 'SIS',
    rating: 5,
    dateLabel: 'Diciembre 2026',
    quote:
      'Antes tenía que hacer cola desde las 5 de la mañana para conseguir un cupo en Cardiología para mi papá. Ahora saqué la cita desde mi celular en menos de dos minutos y llegamos directo con nuestro ticket.',
    highlight: 'Sin madrugadas ni colas',
  },
  {
    id: 'ref-2',
    patientName: 'José Luis Palomino C.',
    district: 'Carmen Alto, Ayacucho',
    specialty: 'Pediatría',
    physician: 'Dr. Luis Paredes Gamboa',
    modality: 'SIS',
    rating: 5,
    dateLabel: 'Diciembre 2026',
    quote:
      'La atención en Pediatría fue súper puntual. Pude escoger el turno de la tarde para no faltar al trabajo y me llegó la confirmación directamente a mi correo electrónico.',
    highlight: 'Puntualidad y turno tarde',
  },
  {
    id: 'ref-3',
    patientName: 'Ana Sofía Sulca B.',
    district: 'Huamanga, Ayacucho',
    specialty: 'Ginecología y Obstetricia',
    physician: 'Dra. Rosa Huamán Flores',
    modality: 'SIS',
    rating: 5,
    dateLabel: 'Diciembre 2026',
    quote:
      'Me encantó poder ver qué días y horas exactas tenía libre la doctora antes de confirmar. También tuve que reprogramar una consulta y el cambio fue inmediato sin perder mi atención.',
    highlight: 'Reprogramación sencilla',
  },
  {
    id: 'ref-4',
    patientName: 'Carlos Alberto Medina F.',
    district: 'Jesús Nazareno, Ayacucho',
    specialty: 'Oftalmología',
    physician: 'Dr. Miguel Ángel Rojas Medina',
    modality: 'Particular',
    rating: 5,
    dateLabel: 'Diciembre 2026',
    quote:
      'Consulté disponibilidad en Oftalmología y elegí al especialista directamente. El asistente virtual con voz me orientó paso a paso para ubicar el pabellón y el consultorio.',
    highlight: 'Orientación clara con voz',
  },
  {
    id: 'ref-5',
    patientName: 'Rosa Angélica Condori T.',
    district: 'Huanta, Ayacucho',
    specialty: 'Traumatología',
    physician: 'Dr. Jorge Salazar Sulca',
    modality: 'Referida',
    rating: 5,
    dateLabel: 'Noviembre 2026',
    quote:
      'Me derivaron desde el centro de salud de Huanta y desde el portal pude ver cuándo fue aceptada mi referencia antes de viajar a Huamanga. Me ahorró tiempo y pasajes.',
    highlight: 'Seguimiento de referencia',
  },
  {
    id: 'ref-6',
    patientName: 'Pedro Antonio Gamboa P.',
    district: 'Andrés Avelino Cáceres, Ayacucho',
    specialty: 'Gastroenterología',
    physician: 'Dr. Ernesto Villavicencio Prado',
    modality: 'SIS',
    rating: 4,
    dateLabel: 'Diciembre 2026',
    quote:
      'Muy ordenado el sistema de cupos de 20 minutos. Llegué 15 minutos antes con mi código de ticket y pasé a consulta sin confusiones en admisión.',
    highlight: 'Orden en admisión',
  },
  {
    id: 'ref-7',
    patientName: 'Lucía Fernanda Rojas S.',
    district: 'Huamanga, Ayacucho',
    specialty: 'Dermatología',
    physician: 'Dra. Lucía Quispe Sulca',
    modality: 'Particular',
    rating: 5,
    dateLabel: 'Diciembre 2026',
    quote:
      'La página es súper fácil de usar desde el teléfono. Todo está claro, sin formularios complicados, y el comprobante queda guardado en Mis Citas.',
    highlight: 'Fácil desde el celular',
  },
  {
    id: 'ref-8',
    patientName: 'Diego Armando Chávez A.',
    district: 'San Juan Bautista, Ayacucho',
    specialty: 'Odontología',
    physician: 'Dr. César Augusto Llantoy Vega',
    modality: 'SIS',
    rating: 5,
    dateLabel: 'Diciembre 2026',
    quote:
      'Excelente iniciativa del Hospital Regional. Pude elegir horario en la mañana para Odontología y ver exactamente el piso y consultorio al que debía acercarme.',
    highlight: 'Información transparente',
  },
];

function renderStars(count: number) {
  return '★'.repeat(count) + '☆'.repeat(Math.max(0, 5 - count));
}

export function PatientTestimonialsPage() {
  const [selectedSpecialty, setSelectedSpecialty] = useState('');

  const specialties = useMemo(
    () =>
      [...new Set(TESTIMONIALS.map((t) => t.specialty))].sort((a, b) => a.localeCompare(b, 'es')),
    [],
  );

  const visible = useMemo(
    () =>
      selectedSpecialty
        ? TESTIMONIALS.filter((t) => t.specialty === selectedSpecialty)
        : TESTIMONIALS,
    [selectedSpecialty],
  );

  const averageRating = (
    TESTIMONIALS.reduce((acc, item) => acc + item.rating, 0) / TESTIMONIALS.length
  ).toFixed(1);

  return (
    <section aria-labelledby="testimonials-heading" className="space-y-6">
      <header className="rounded-2xl border border-emerald-900/15 bg-gradient-to-br from-emerald-950 via-teal-900 to-emerald-800 p-6 text-white shadow-md sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="max-w-2xl space-y-2">
            <span className="inline-flex items-center rounded-full bg-white/15 px-3 py-1 text-xs font-semibold tracking-wide text-emerald-50 uppercase">
              Voces de nuestra comunidad · Ayacucho
            </span>
            <h1 id="testimonials-heading" className="text-2xl font-bold sm:text-3xl">
              Referencias de nuestros pacientes
            </h1>
            <p className="text-sm leading-relaxed text-emerald-50/90 sm:text-base">
              Conoce la experiencia de ciudadanos de Huamanga y provincias que gestionan sus citas y
              referencias en línea en el Hospital Regional de Ayacucho.
            </p>
          </div>
          <div className="rounded-2xl bg-white/15 px-5 py-4 text-center backdrop-blur-xs">
            <div className="text-3xl font-bold">{averageRating} / 5</div>
            <div
              className="text-sm text-amber-300"
              aria-label={`Calificación promedio ${averageRating} de 5`}
            >
              ★★★★★
            </div>
            <div className="mt-0.5 text-xs text-emerald-100">
              Satisfacción reportada ({TESTIMONIALS.length} experiencias)
            </div>
          </div>
        </div>
      </header>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
        <div
          className="flex flex-wrap gap-2"
          role="group"
          aria-label="Filtrar referencias por especialidad"
        >
          <button
            type="button"
            onClick={() => setSelectedSpecialty('')}
            className={`min-h-9 rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
              selectedSpecialty === ''
                ? 'bg-emerald-900 text-white'
                : 'border border-slate-300 bg-slate-50 text-slate-800 hover:bg-slate-100'
            }`}
          >
            Todas ({TESTIMONIALS.length})
          </button>
          {specialties.map((spec) => (
            <button
              key={spec}
              type="button"
              onClick={() => setSelectedSpecialty((prev) => (prev === spec ? '' : spec))}
              className={`min-h-9 rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                selectedSpecialty === spec
                  ? 'bg-emerald-900 text-white'
                  : 'border border-slate-300 bg-slate-50 text-slate-800 hover:bg-slate-100'
              }`}
            >
              {spec}
            </button>
          ))}
        </div>

        <Link
          to="/disponibilidad"
          className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-emerald-900 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
        >
          <Icon name="calendar" /> Sacar cita ahora
        </Link>
      </div>

      <ul className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {visible.map((item) => (
          <li
            key={item.id}
            className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs transition hover:shadow-md"
          >
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center rounded-full border border-emerald-800/30 bg-emerald-50 px-3 py-0.5 text-xs font-semibold text-emerald-950">
                  {item.highlight}
                </span>
                <span
                  className="text-sm font-bold text-amber-600"
                  aria-label={`${item.rating} de 5 estrellas`}
                >
                  {renderStars(item.rating)}
                </span>
              </div>

              <blockquote className="text-sm leading-relaxed text-slate-800">
                «{item.quote}»
              </blockquote>
            </div>

            <footer className="space-y-1 border-t border-slate-100 pt-3 text-xs text-slate-600">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <strong className="text-sm text-slate-950">{item.patientName}</strong>
                <span>{item.dateLabel}</span>
              </div>
              <p>
                {item.district} · Atendido en{' '}
                <strong className="text-slate-800">{item.specialty}</strong> ({item.modality})
              </p>
              <p className="text-slate-500">Especialista: {item.physician}</p>
            </footer>
          </li>
        ))}
      </ul>
    </section>
  );
}
