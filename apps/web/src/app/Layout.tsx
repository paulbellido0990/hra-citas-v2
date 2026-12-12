import { useEffect, useRef, useState } from 'react';
import { Link, Outlet, useLocation } from 'react-router';

import { useAuth } from './AuthContext';
import { ChatbotWidget } from '../features/chatbot/ChatbotWidget';
import { readReportCapabilities, type ReportAction } from '../features/reports/report-capabilities';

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
  const { state } = useAuth();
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
    ...(canManageCatalogs ? [{ to: '/admin/catalogos', label: 'Administrar catálogos' }] : []),
    ...(canBook ? [{ to: '/mi-portal', label: 'Mi portal' }] : []),
    ...(canBook ? [{ to: '/mis-citas', label: 'Mis citas' }] : []),
    ...(canBook ? [{ to: '/mis-referencias', label: 'Mis referencias' }] : []),
    ...(canSchedule ? [{ to: '/admin/pacientes', label: 'Pacientes HRA' }] : []),
    ...(canSchedule ? [{ to: '/admin/notificaciones', label: 'Notificaciones DEMO' }] : []),
    ...(canSchedule ? [{ to: '/admin/citas', label: 'Citas de Admisión' }] : []),
    ...(canSchedule ? [{ to: '/admin/referencias', label: 'Referencias recibidas' }] : []),
    ...(canViewAvailability ? [{ to: '/disponibilidad', label: 'Disponibilidad' }] : []),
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
      ? [{ to: '/admin/reportes/citas', label: 'Reportes de citas' }]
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

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-md focus:bg-sky-900 focus:px-4 focus:py-2.5 focus:text-sm focus:font-semibold focus:text-white focus:shadow-lg"
      >
        Saltar al contenido principal
      </a>

      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1480px] items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <Link
            to="/"
            className="flex min-h-11 items-center gap-3 rounded-lg font-bold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-sky-700"
          >
            <span
              aria-hidden="true"
              className="grid size-10 place-items-center rounded-xl bg-sky-950 text-lg text-white"
            >
              +
            </span>
            <span>
              HRA Citas V2
              <span className="block text-xs font-normal text-slate-600">
                Atención administrativa
              </span>
            </span>
          </Link>
          <div className="flex items-center gap-2">
            <span className="hidden rounded-full border border-sky-200 bg-sky-50 px-3 py-1 text-xs font-semibold text-sky-950 sm:inline-flex">
              Entorno con datos sintéticos
            </span>
            <button
              type="button"
              aria-expanded={menuOpen}
              aria-controls="app-navigation"
              onClick={() => setMenuOpen((open) => !open)}
              className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-900 md:hidden"
            >
              {menuOpen ? 'Cerrar menú' : 'Abrir menú'}
            </button>
          </div>
        </div>
      </header>

      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {routeAnnouncement}
      </div>

      <div className="mx-auto grid w-full max-w-[1480px] flex-1 gap-6 px-4 py-5 sm:px-6 md:grid-cols-[15.5rem_minmax(0,1fr)] md:gap-8 md:py-7">
        <aside id="app-navigation" className={`${menuOpen ? 'block' : 'hidden'} min-w-0 md:block`}>
          <nav
            aria-label="Navegación principal"
            className="rounded-2xl bg-slate-950 p-3 text-slate-100 shadow-sm md:sticky md:top-24 md:max-h-[calc(100vh-7rem)] md:overflow-y-auto"
          >
            <p className="px-3 py-3 text-xs font-medium tracking-wide text-slate-300">
              SOLO DATOS SINTÉTICOS
            </p>
            {groups.map((group) => (
              <details
                key={group.label}
                open
                className="border-t border-slate-800 py-2 first:border-0"
              >
                <summary className="min-h-11 cursor-pointer rounded-lg px-3 py-3 text-xs font-semibold tracking-wide text-slate-300 hover:text-white focus-visible:outline-2 focus-visible:outline-sky-300">
                  {group.label}
                </summary>
                <ul className="space-y-1">
                  {group.items.map((item) => (
                    <li key={item.to}>
                      <Link
                        to={item.to}
                        onClick={() => setMenuOpen(false)}
                        aria-current={activeItem?.to === item.to ? 'page' : undefined}
                        className={`flex min-h-11 items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300 ${activeItem?.to === item.to ? 'bg-sky-100 text-sky-950' : 'text-slate-200 hover:bg-slate-800 hover:text-white'}`}
                      >
                        <svg
                          aria-hidden="true"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.7"
                          className="size-5 shrink-0"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            d={
                              item.to.includes('report') || item.to.includes('diagnostico')
                                ? 'M4 20V10m6 10V4m6 16v-8m4 8H2'
                                : item.to.includes('citas') ||
                                    item.to.includes('programacion') ||
                                    item.to.includes('disponibilidad')
                                  ? 'M5 5h14v15H5zM8 3v4m8-4v4M5 10h14M8 14h3m-3 3h6'
                                  : item.to.includes('referencia')
                                    ? 'M6 3h9l4 4v14H6zM14 3v5h5M9 12h7m-7 4h5'
                                    : 'M4 10l8-7 8 7v10h-6v-6h-4v6H4z'
                            }
                          />
                        </svg>
                        <span>{item.label}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </details>
            ))}
          </nav>
        </aside>
        <main
          id="main-content"
          ref={mainRef}
          tabIndex={-1}
          className="min-w-0 pb-20 outline-none md:pb-8"
        >
          <p className="mb-4 text-xs font-medium text-slate-500">
            HRA / {activeItem?.label ?? 'Atención administrativa'}
          </p>
          <Outlet />
        </main>
      </div>

      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-1 px-4 py-4 text-sm text-slate-700 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p>Hospital Regional de Ayacucho — Plataforma administrativa de citas.</p>
          <p>Cumplimiento base WCAG 2.2 AA · Sin datos personales reales.</p>
        </div>
      </footer>
      <ChatbotWidget />
    </div>
  );
}
