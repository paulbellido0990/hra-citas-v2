import { Link, useOutletContext } from 'react-router';
import { useAuth } from './AuthContext';
import type { LayoutOutletContext } from './Layout';
import { Icon } from '../shared/ui/Icon';
import { ServiceRibbon } from './ServiceRibbon';

export function HomePage() {
  const outletContext = useOutletContext<LayoutOutletContext | null>();
  const liveMode = Boolean(outletContext?.liveMode);
  const { state } = useAuth();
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
  return (
    <section aria-labelledby="shell-home-heading" className="hra-landing">
      <div className="hra-hero">
        <div>
          <span className="hra-eyebrow">TU ATENCIÓN, MÁS CERCA</span>
          <h1 id="shell-home-heading">
            Un camino más simple hacia <em>tu próxima atención.</em>
          </h1>
          <p className="hra-hero-description">
            Gestiona tus citas y consulta tus referencias del Hospital Regional de Ayacucho.
            Información clara y acompañamiento en cada paso.
          </p>
          <div className="hra-hero-actions">
            <Link to={primary} className="hra-button">
              <Icon name="calendar" />
              {signedIn ? 'Ir a mi espacio' : 'Iniciar sesión'}
              <Icon name="arrow" />
            </Link>
            <Link to={signedIn ? '/catalogos' : '/register'} className="hra-button-secondary">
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
        <div className="hra-hero-art" aria-hidden="true">
          <img src="/art/hospital-3d.png" alt="" width="640" height="640" fetchPriority="high" />
          <div className="hra-art-label">
            <Icon name="calendar" />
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
            action: 'Buscar una atención',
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
    </section>
  );
}
