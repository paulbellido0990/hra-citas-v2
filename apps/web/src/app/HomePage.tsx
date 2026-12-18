import { useState, type CSSProperties, type PointerEvent } from 'react';
import { Link, useOutletContext } from 'react-router';
import { useAuth } from './AuthContext';
import type { LayoutOutletContext } from './Layout';
import { Icon } from '../shared/ui/Icon';
import { ServiceRibbon } from './ServiceRibbon';

export function HomePage() {
  const outletContext = useOutletContext<LayoutOutletContext | null>();
  const liveMode = Boolean(outletContext?.liveMode);
  const { state } = useAuth();
  const [tilt, setTilt] = useState({ rx: 0, ry: 0, gx: 50, gy: 50 });
  const signedIn = state.status === 'authenticated';
  const patient = signedIn && state.identity.account.roles.includes('PACIENTE');
  const admission = signedIn && state.identity.account.roles.includes('ADMISION_HRA');
  const primary = patient
    ? '/mi-portal'
    : admission
      ? '/admin/citas'
      : signedIn
        ? '/admin/account-access'
        : '/login';

  function handleArtMove(event: PointerEvent<HTMLDivElement>) {
    if (
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ) {
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const px = (event.clientX - rect.left) / rect.width;
    const py = (event.clientY - rect.top) / rect.height;
    setTilt({
      rx: Number(((0.5 - py) * 9).toFixed(2)),
      ry: Number(((px - 0.5) * 9).toFixed(2)),
      gx: Math.round(px * 100),
      gy: Math.round(py * 100),
    });
  }

  function handleArtLeave() {
    setTilt({ rx: 0, ry: 0, gx: 50, gy: 50 });
  }

  const artStyle = {
    '--hra-tilt-rx': `${tilt.rx}deg`,
    '--hra-tilt-ry': `${tilt.ry}deg`,
    '--hra-glare-x': `${tilt.gx}%`,
    '--hra-glare-y': `${tilt.gy}%`,
  } as CSSProperties;

  return (
    <section aria-labelledby="shell-home-heading" className="hra-landing">
      <div className="hra-aurora-orb hra-aurora-orb--a" aria-hidden="true" />
      <div className="hra-aurora-orb hra-aurora-orb--b" aria-hidden="true" />
      <div className="hra-hero">
        <div className="hra-hero-copy">
          <span className="hra-hero-pill">
            <span className="hra-hero-pill-dot" aria-hidden="true" />
            <span className="hra-eyebrow">TU ATENCIÓN, MÁS CERCA</span>
          </span>
          <h1 id="shell-home-heading">
            Un camino más simple hacia <em>tu próxima atención.</em>
          </h1>
          <p className="hra-hero-description">
            Gestiona tus citas y consulta tus referencias del Hospital Regional de Ayacucho.
            Información clara y acompañamiento en cada paso.
          </p>
          <div className="hra-hero-actions">
            <Link to={primary} className="hra-button hra-button-pill">
              <Icon name="calendar" />
              {signedIn ? 'Ir a mi espacio' : 'Iniciar sesión'}
              <Icon name="arrow" />
            </Link>
            <Link
              to={signedIn ? '/catalogos' : '/register'}
              className="hra-button-secondary hra-button-pill"
            >
              {signedIn ? 'Ver especialidades' : 'Crear cuenta'}
            </Link>
          </div>
          <p className="hra-hero-proof">
            <Icon name="shield" />
            {liveMode
              ? 'Plataforma en línea · Verificación por correo y protección Ley N.° 29733'
              : 'Entorno de demostración · Solo datos sintéticos'}
          </p>
        </div>
        <div
          className="hra-hero-art"
          style={artStyle}
          onPointerMove={handleArtMove}
          onPointerLeave={handleArtLeave}
          aria-hidden="true"
        >
          <div className="hra-hero-art-frame">
            <img src="/art/hospital-3d.png" alt="" width="640" height="640" fetchPriority="high" />
            <div className="hra-hero-glare" />
          </div>
          <div className="hra-art-label">
            <span className="hra-art-label-icon">
              <Icon name="calendar" />
            </span>
            <div>
              <strong>Todo empieza con tu próxima cita</strong>
              <small>Consulta, elige y confirma</small>
            </div>
          </div>
        </div>
      </div>
      <ServiceRibbon
        services={[
          {
            icon: 'calendar',
            title: 'Citas a tu alcance',
            description:
              'Consulta las especialidades y los cupos publicados. Revisa los datos antes de confirmar tu reserva.',
            action: liveMode ? 'Sacar Cita' : 'Buscar una atención',
            to: signedIn ? '/disponibilidad' : '/login',
          },
          {
            icon: 'file',
            title: 'Tus referencias, paso a paso',
            description:
              'Conoce el estado de tus referencias recibidas por el HRA y consulta su programación.',
            action: 'Consultar referencias',
            to: patient ? '/mis-referencias' : admission ? '/admin/referencias' : '/login',
          },
          {
            icon: 'help',
            title: 'Orientación cuando la necesitas',
            description:
              'Encuentra ayuda para tus trámites administrativos. El asistente te orienta sin realizar diagnósticos.',
            action: 'Navegar con facilidad',
            to: '/accesibilidad',
          },
        ]}
      />
      <section className="hra-home-guide" aria-labelledby="guide-title">
        <div>
          <span className="hra-eyebrow">ASÍ DE SENCILLO</span>
          <h2 id="guide-title" className="mt-3">
            Tu atención, en tres pasos.
          </h2>
        </div>
        <ol>
          <li>
            <strong>Accede a tu cuenta</strong>Usa tu correo verificado para entrar a tu espacio.
          </li>
          <li>
            <strong>Encuentra una cita</strong>Consulta la especialidad y el cupo disponible.
          </li>
          <li>
            <strong>Confirma y consulta tu ticket</strong>Revisa la información de tu atención en el
            portal.
          </li>
        </ol>
      </section>
      <section aria-labelledby="explore-hra-title" className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <span className="hra-eyebrow">COMUNIDAD HRA</span>
            <h2 id="explore-hra-title" className="mt-1 text-xl font-bold text-slate-950">
              Conoce más de nuestro hospital
            </h2>
          </div>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[
            {
              to: '/medicos',
              icon: 'people' as const,
              title: 'Médicos y especialidades',
              desc: 'Conoce a nuestros especialistas y saca cita directa con tu doctor preferido.',
            },
            {
              to: '/testimonios',
              icon: 'star' as const,
              title: 'Referencias de pacientes',
              desc: 'Lee experiencias reales de ciudadanos atendidos en el HRA.',
            },
            {
              to: '/sobre-nosotros',
              icon: 'location' as const,
              title: 'Sobre nosotros',
              desc: 'Nuestra misión, visión, horarios de consulta y canales de contacto.',
            },
            {
              to: '/distracciones',
              icon: 'spark' as const,
              title: 'Distracciones',
              desc: 'Relájate mientras esperas con nuestros mini-juegos saludables.',
            },
          ].map((card) => (
            <Link
              key={card.to}
              to={card.to}
              className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs transition hover:-translate-y-0.5 hover:border-emerald-700/40 hover:shadow-md"
            >
              <div className="space-y-2">
                <span className="inline-flex size-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-900">
                  <Icon name={card.icon} />
                </span>
                <h3 className="text-base font-bold text-slate-950">{card.title}</h3>
                <p className="text-xs leading-relaxed text-slate-700">{card.desc}</p>
              </div>
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-900">
                Explorar <Icon name="arrow" />
              </span>
            </Link>
          ))}
        </div>
      </section>
    </section>
  );
}
