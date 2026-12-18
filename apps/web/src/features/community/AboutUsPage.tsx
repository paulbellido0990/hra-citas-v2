import { Link } from 'react-router';
import { Icon } from '../../shared/ui/Icon';

const VALUES = [
  {
    title: 'Atención cercana y humana',
    description:
      'Reducimos barreras tecnológicas y presenciales para que adultos mayores, familias y pacientes de provincias accedan a sus consultas con tranquilidad.',
  },
  {
    title: 'Transparencia en tiempo real',
    description:
      'Cada cupo publicado refleja exactamente la disponibilidad vigente de nuestros consultorios externos, evitando filas innecesarias y duplicidades.',
  },
  {
    title: 'Seguridad y privacidad (Ley N.º 29733)',
    description:
      'Resguardamos la información personal de cada ciudadano bajo principios de mínimo privilegio, trazabilidad auditada y consentimiento explícito.',
  },
  {
    title: 'Accesibilidad universal',
    description:
      'Nuestra plataforma está diseñada para funcionar en computadora y celular bajo estándares WCAG 2.2 nivel AA, incluyendo asistencia por voz y audio.',
  },
] as const;

export function AboutUsPage() {
  return (
    <section aria-labelledby="about-us-heading" className="space-y-6">
      <header className="rounded-2xl border border-emerald-900/15 bg-gradient-to-br from-emerald-950 via-teal-900 to-emerald-800 p-6 text-white shadow-md sm:p-8">
        <div className="max-w-3xl space-y-3">
          <span className="inline-flex items-center rounded-full bg-white/15 px-3 py-1 text-xs font-semibold tracking-wide text-emerald-50 uppercase">
            Hospital Regional de Ayacucho · Miguel Ángel Mariscal Llerena
          </span>
          <h1 id="about-us-heading" className="text-2xl font-bold sm:text-3xl">
            Sobre nosotros
          </h1>
          <p className="text-sm leading-relaxed text-emerald-50/90 sm:text-base">
            Somos el establecimiento de salud de referencia de la región Ayacucho. A través de HRA
            Citas V2 acercamos la consulta externa y el seguimiento de referencias médicas a toda la
            población mediante un portal digital ágil, seguro y transparente.
          </p>
        </div>
      </header>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { value: '18', label: 'Especialidades médicas' },
          { value: '20', label: 'Médicos especialistas' },
          { value: '20', label: 'Consultorios activos' },
          { value: 'Lun–Sáb', label: 'Turnos Mañana y Tarde' },
        ].map((stat) => (
          <div
            key={stat.label}
            className="rounded-2xl border border-slate-200 bg-white p-4 text-center shadow-xs"
          >
            <div className="text-2xl font-extrabold text-emerald-900">{stat.value}</div>
            <div className="mt-1 text-xs font-medium text-slate-700">{stat.label}</div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <article className="space-y-2 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
          <h2 className="text-lg font-bold text-slate-950">Nuestra Misión</h2>
          <p className="text-sm leading-relaxed text-slate-700">
            Brindar acceso oportuno, ordenado y equitativo a la atención ambulatoria especializada
            del Hospital Regional de Ayacucho, simplificando la reserva de citas y la coordinación
            de referencias recibidas desde todos los establecimientos de la región.
          </p>
        </article>
        <article className="space-y-2 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
          <h2 className="text-lg font-bold text-slate-950">Nuestra Visión</h2>
          <p className="text-sm leading-relaxed text-slate-700">
            Consolidarnos como un hospital regional referente en transformación digital en salud
            pública, eliminando las colas presenciales de madrugada y garantizando una experiencia
            digna, inclusiva y confiable para cada paciente.
          </p>
        </article>
      </div>

      <section aria-labelledby="values-heading" className="space-y-3">
        <h2 id="values-heading" className="text-lg font-bold text-slate-950">
          Nuestros pilares de servicio
        </h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {VALUES.map((val) => (
            <div
              key={val.title}
              className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
            >
              <h3 className="text-base font-bold text-emerald-950">{val.title}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-slate-700">{val.description}</p>
            </div>
          ))}
        </div>
      </section>

      <section
        aria-labelledby="contact-hra-heading"
        className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs"
      >
        <h2 id="contact-hra-heading" className="text-lg font-bold text-slate-950">
          Información de contacto y horarios
        </h2>
        <dl className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-3">
          <div className="rounded-xl bg-slate-50 p-4">
            <dt className="text-xs font-semibold tracking-wide text-slate-600 uppercase">
              Ubicación
            </dt>
            <dd className="mt-1 font-medium text-slate-900">
              Av. Independencia · Huamanga, Ayacucho, Perú
            </dd>
          </div>
          <div className="rounded-xl bg-slate-50 p-4">
            <dt className="text-xs font-semibold tracking-wide text-slate-600 uppercase">
              Horarios de consulta externa
            </dt>
            <dd className="mt-1 font-medium text-slate-900">
              Lunes a Sábado · Mañana 08:00–12:00 / Tarde 14:00–17:00
            </dd>
          </div>
          <div className="rounded-xl bg-slate-50 p-4">
            <dt className="text-xs font-semibold tracking-wide text-slate-600 uppercase">
              Soporte en línea
            </dt>
            <dd className="mt-1 font-medium text-slate-900">soporte@hracitas.app</dd>
          </div>
        </dl>

        <div className="flex flex-wrap gap-3 pt-2">
          <Link
            to="/disponibilidad"
            className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-emerald-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800"
          >
            <Icon name="calendar" /> Sacar cita ahora
          </Link>
          <Link
            to="/medicos"
            className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-900 hover:bg-slate-50"
          >
            Conocer a nuestros médicos
          </Link>
        </div>
      </section>
    </section>
  );
}
