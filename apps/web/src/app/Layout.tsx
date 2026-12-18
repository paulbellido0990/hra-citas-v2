import { useEffect, useRef, useState } from 'react';
import { Link, Outlet, useLocation } from 'react-router';

import { useAuth } from './AuthContext';
import { ChatbotWidget } from '../features/chatbot/ChatbotWidget';
import { Icon, routeIcon } from '../shared/ui/Icon';
import { accessPresentation, routePresentation } from './routePresentation';
import { readReportCapabilities, type ReportAction } from '../features/reports/report-capabilities';
import { httpClient } from '../shared/api/httpClient';

export interface LayoutOutletContext {
  liveMode: boolean;
}

interface NavigationItem {
  to: string;
  label: string;
  end?: boolean;
}

const NAVIGATION_ITEMS: ReadonlyArray<NavigationItem> = [
  { to: '/', label: 'Inicio', end: true },
  { to: '/accesibilidad', label: 'Accesibilidad' },
];

export function Layout() {
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [liveMode, setLiveMode] = useState(false);
  const { state } = useAuth();
  useEffect(() => {
    let active = true;
    void httpClient
      .get<{ allowRealEmails: boolean }>('/auth/registration-config')
      .then((res) => {
        if (active) setLiveMode(Boolean(res.data.allowRealEmails));
      })
      .catch(() => {
        // Keep safe default synthetic mode when unavailable.
      });
    return () => {
      active = false;
    };
  }, []);
  const sessionLabel =
    state.status === 'authenticated' || state.status === 'mfa-pending'
      ? 'Mi sesión'
      : 'Iniciar sesión';
  const canManageCatalogs =
    state.status === 'authenticated' &&
    state.identity.authLevel === 'MFA_VERIFIED' &&
    state.identity.account.roles.includes('ADMIN_SEGURIDAD');
  const canSchedule =
    state.status === 'authenticated' &&
    state.identity.authLevel === 'MFA_VERIFIED' &&
    state.identity.account.roles.includes('ADMISION_HRA');
  const reportAccount =
    (canManageCatalogs || canSchedule) && state.status === 'authenticated'
      ? state.identity.account.id
      : undefined;
  const [capabilities, setCapabilities] = useState<{ account: string; actions: ReportAction[] }>();
  useEffect(() => {
    if (!reportAccount) return;
    const abort = new AbortController();
    function store(actions: ReportAction[]) {
      if (!abort.signal.aborted && reportAccount)
        setCapabilities({ account: reportAccount, actions });
    }
    void readReportCapabilities(abort.signal)
      .then(store)
      .catch(() => store([]));
    return () => abort.abort();
  }, [reportAccount, location.key]);
  const canBook =
    state.status === 'authenticated' && state.identity.account.roles.includes('PACIENTE');
  const canViewAvailability =
    state.status === 'authenticated' &&
    state.identity.account.roles.some((role) =>
      ['PACIENTE', 'ADMISION_HRA', 'ADMIN_SEGURIDAD'].includes(role),
    );
  const navItems: NavigationItem[] = [
    ...NAVIGATION_ITEMS,
    ...(state.status === 'authenticated' ? [{ to: '/catalogos', label: 'Catálogos HRA' }] : []),
    ...(canManageCatalogs
      ? [
          { to: '/admin/catalogos', label: 'Administrar catálogos' },
          { to: '/admin/account-access', label: 'Cuentas y accesos' },
          { to: '/admin/audit-logs', label: 'Auditoría' },
          { to: '/admin/mfa-reset', label: 'Recuperación MFA' },
        ]
      : []),
    ...(canBook ? [{ to: '/mi-portal', label: 'Mi portal' }] : []),
    ...(canBook ? [{ to: '/mis-citas', label: 'Mis citas' }] : []),
    ...(canBook ? [{ to: '/mis-referencias', label: 'Mis referencias' }] : []),
    ...(canSchedule ? [{ to: '/admin/pacientes', label: 'Pacientes HRA' }] : []),
    ...(canSchedule
      ? [
          {
            to: '/admin/notificaciones',
            label: liveMode ? 'Notificaciones' : 'Notificaciones DEMO',
          },
        ]
      : []),
    ...(canSchedule ? [{ to: '/admin/citas', label: 'Citas de Admisión' }] : []),
    ...(canSchedule ? [{ to: '/admin/referencias', label: 'Referencias recibidas' }] : []),
    ...(canViewAvailability
      ? [{ to: '/disponibilidad', label: liveMode ? 'Sacar Cita' : 'Disponibilidad' }]
      : []),
    { to: '/medicos', label: 'Médicos y especialidades' },
    { to: '/testimonios', label: 'Referencias de pacientes' },
    { to: '/sobre-nosotros', label: 'Sobre nosotros' },
    { to: '/distracciones', label: 'Distracciones' },
    ...(canSchedule ? [{ to: '/admin/programacion', label: 'Programación médica' }] : []),
    ...(canManageCatalogs
      ? [{ to: '/admin/programacion/politica', label: 'Política de programación' }]
      : []),
    ...(capabilities?.account === reportAccount &&
    capabilities?.actions.includes('diagnostics_read')
      ? [{ to: '/admin/diagnostico', label: 'Diagnóstico técnico' }]
      : []),
    ...(capabilities?.account === reportAccount &&
    capabilities?.actions.includes('appointments_read')
      ? [
          { to: '/admin/reportes/estadisticas', label: 'Estadísticas y predicciones' },
          { to: '/admin/reportes/citas', label: 'Reportes de citas' },
        ]
      : []),
    ...(capabilities?.account === reportAccount && capabilities?.actions.includes('referrals_read')
      ? [{ to: '/admin/reportes/referencias', label: 'Reportes de referencias' }]
      : []),
    { to: '/login', label: sessionLabel, end: true },
  ];
  const activeItem = navItems
    .filter(
      (item) =>
        location.pathname === item.to ||
        (item.to !== '/' && location.pathname.startsWith(item.to + '/')),
    )
    .sort((a, b) => b.to.length - a.to.length)[0];
  const groups = [
    {
      label: 'Mi atención',
      test: (to: string) =>
        ['/mi-portal', '/mis-citas', '/mis-referencias', '/disponibilidad'].includes(to),
    },
    {
      label: 'Gestión HRA',
      test: (to: string) =>
        to.startsWith('/admin/') &&
        !to.includes('/reportes/') &&
        !to.includes('/diagnostico') &&
        !to.includes('/catalogos') &&
        !to.includes('/politica'),
    },
    {
      label: 'Reportes y seguimiento',
      test: (to: string) => to.includes('/reportes/') || to.includes('/diagnostico'),
    },
    {
      label: 'Configuración',
      test: (to: string) => to.includes('/admin/catalogos') || to.includes('/politica'),
    },
    {
      label: 'Comunidad HRA',
      test: (to: string) =>
        ['/medicos', '/testimonios', '/sobre-nosotros', '/distracciones'].includes(to),
    },
    {
      label: 'General',
      test: (to: string) => ['/', '/accesibilidad', '/catalogos', '/login'].includes(to),
    },
  ]
    .map((group) => ({ ...group, items: navItems.filter((item) => group.test(item.to)) }))
    .filter((group) => group.items.length > 0);
  const mainRef = useRef<HTMLElement>(null);
  const previousPathnameRef = useRef(location.pathname);

  useEffect(() => {
    if (previousPathnameRef.current !== location.pathname) {
      previousPathnameRef.current = location.pathname;
      mainRef.current?.focus();
    }
  }, [location.pathname]);

  const routeAnnouncement =
    location.pathname === '/accesibilidad'
      ? 'Sección de accesibilidad WCAG 2.2 AA cargada.'
      : location.pathname === '/'
        ? 'Página principal de HRA Citas V2 cargada.'
        : location.pathname === '/catalogos'
          ? 'Vista de establecimiento y catálogos activos del HRA cargada.'
          : location.pathname === '/admin/catalogos'
            ? 'Administración de establecimiento y catálogos del HRA cargada.'
            : (navItems.find((item) => item.to === location.pathname)?.label ??
              'Página de HRA Citas V2.');

  const workspace = state.status === 'authenticated' || state.status === 'mfa-pending';
  const accessPage = [
    '/login',
    '/register',
    '/verify-contact',
    '/recovery/request',
    '/recovery/confirm',
    '/mfa/enroll',
    '/mfa/verify',
  ].includes(location.pathname);
  const presentation = routePresentation(location.pathname);
  const access = accessPresentation(location.pathname);
  const accountLabel = canManageCatalogs
    ? 'Seguridad HRA'
    : canSchedule
      ? 'Admisión HRA'
      : canBook
        ? 'Paciente'
        : 'Acceso HRA';
  const mobileLinks = [
    { to: '/mi-portal', label: 'Portal', icon: 'home' as const },
    { to: '/mis-citas', label: 'Citas', icon: 'calendar' as const },
    { to: '/mis-referencias', label: 'Referencias', icon: 'file' as const },
    { to: '/my-hospital-record', label: 'Perfil', icon: 'user' as const },
  ];

  return (
    <div className="hra-shell">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-xl focus:bg-sky-900 focus:px-4 focus:py-3 focus:text-white"
      >
        Saltar al contenido principal
      </a>
      <header className="hra-topbar">
        <div className="hra-topbar-inner">
          <Link to="/" className="hra-brand">
            <span className="hra-brand-mark">
              <svg aria-hidden="true" viewBox="0 0 28 28" fill="none">
                <rect
                  x="4"
                  y="4"
                  width="20"
                  height="20"
                  rx="4"
                  stroke="currentColor"
                  strokeWidth="1.6"
                />
                <path d="M12 8h4v4h4v4h-4v4h-4v-4H8v-4h4z" fill="currentColor" />
              </svg>
            </span>
            <span>
              <strong>HRA Citas V2</strong>
              <small>Hospital Regional de Ayacucho</small>
            </span>
          </Link>
          <div className="hra-topbar-actions">
            <span className="hra-demo">
              {liveMode ? 'Portal en línea · HRA' : 'DEMO · Datos ficticios'}
            </span>
            <Link className="hra-button" to="/login">
              <Icon name={workspace ? 'user' : 'arrow'} />
              {workspace ? accountLabel : 'Iniciar sesión'}
            </Link>
            <button
              type="button"
              className="hra-menu-toggle"
              aria-expanded={menuOpen}
              aria-controls="app-navigation"
              onClick={() => setMenuOpen((open) => !open)}
            >
              <Icon name={menuOpen ? 'close' : 'menu'} />
              {menuOpen ? 'Cerrar menú' : 'Abrir menú'}
            </button>
          </div>
        </div>
      </header>
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {routeAnnouncement}
      </div>
      <div className={workspace ? 'hra-workspace' : 'contents'}>
        <aside
          id="app-navigation"
          className={
            (workspace ? 'hra-sidebar' : 'hra-public-navigation') + (menuOpen ? ' is-open' : '')
          }
        >
          <nav aria-label="Navegación principal">
            {groups.map((group) => (
              <details key={group.label} open>
                <summary>{group.label}</summary>
                <ul>
                  {group.items.map((item) => (
                    <li key={item.to}>
                      <Link
                        className="hra-nav-link"
                        to={item.to}
                        onClick={() => setMenuOpen(false)}
                        aria-current={activeItem?.to === item.to ? 'page' : undefined}
                      >
                        <Icon name={routeIcon(item.to)} />
                        <span>{item.label}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </details>
            ))}
            <div className="hra-sidebar-note">
              <Icon name="shield" />
              <strong>Un espacio para tu atención</strong>
              {liveMode
                ? 'Gestiona tus citas y trámites en línea con protección Ley N.° 29733.'
                : 'Gestiona tus trámites con claridad. Solo datos sintéticos en este entorno.'}
            </div>
          </nav>
        </aside>
        <main
          id="main-content"
          ref={mainRef}
          tabIndex={-1}
          className={
            'hra-main' + (!workspace ? ' hra-main-public' : '') + (canBook ? ' has-bottom-nav' : '')
          }
        >
          {location.pathname !== '/' && !accessPage && (
            <>
              <div className="hra-breadcrumb">
                <Icon name="home" />
                <span>HRA</span>
                <span aria-hidden="true">/</span>
                <span>{activeItem?.label ?? presentation.section}</span>
              </div>
              <div className="hra-page-caption">
                <div>
                  <span className="hra-eyebrow">{presentation.section}</span>
                  <p>{presentation.description}</p>
                </div>
                <span className="hra-page-caption-icon">
                  <Icon name={routeIcon(location.pathname)} />
                </span>
              </div>
            </>
          )}
          {accessPage ? (
            <div className="hra-auth-layout">
              <aside className="hra-auth-story" aria-label="Orientación para el acceso">
                <div className="hra-auth-story-top">
                  <span className="hra-auth-story-badge">
                    <Icon name="shield" />
                    Acceso seguro
                  </span>
                  <span className="hra-eyebrow">{access.eyebrow}</span>
                </div>
                <h2>{access.title}</h2>
                <p>{access.description}</p>
                <div className="hra-auth-art-wrap" aria-hidden="true">
                  <img src="/art/calendar-3d.png" width="320" height="320" alt="" />
                </div>
                <ol>
                  {access.steps.map((step) => (
                    <li key={step}>
                      <span>{step}</span>
                    </li>
                  ))}
                </ol>
              </aside>
              <div className="hra-auth-form">
                <Outlet context={{ liveMode } satisfies LayoutOutletContext} />
              </div>
            </div>
          ) : (
            <Outlet context={{ liveMode } satisfies LayoutOutletContext} />
          )}
        </main>
      </div>
      <footer className="hra-footer">
        <p>Hospital Regional de Ayacucho · Plataforma administrativa de citas.</p>
        <p>
          {liveMode
            ? 'Plataforma en línea · Protección de datos Ley N.° 29733 · '
            : 'Entorno de demostración · Sin datos personales reales · '}
          <Link to="/accesibilidad">Accesibilidad</Link>
        </p>
      </footer>
      {canBook && (
        <nav className="hra-bottom-nav" aria-label="Accesos rápidos móviles">
          {mobileLinks.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              aria-current={location.pathname.startsWith(item.to) ? 'page' : undefined}
            >
              <Icon name={item.icon} />
              <span>{item.label}</span>
            </Link>
          ))}
        </nav>
      )}
      <ChatbotWidget />
    </div>
  );
}
