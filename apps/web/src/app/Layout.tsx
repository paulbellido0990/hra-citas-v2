import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router';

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

      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-lg font-bold tracking-tight text-slate-900">HRA Citas V2</span>
            <span className="inline-flex items-center rounded-full border border-sky-800 bg-sky-50 px-2.5 py-0.5 text-xs font-semibold text-sky-900">
              Entorno con datos sintéticos
            </span>
          </div>

          <nav aria-label="Navegación principal">
            <ul className="flex flex-wrap items-center gap-2">
              {navItems.map((item) => (
                <li key={item.to}>
                  <NavLink
                    to={item.to}
                    end={item.end}
                    className={({ isActive }) =>
                      [
                        'inline-flex min-h-11 items-center rounded-md px-3.5 py-2 text-sm font-medium',
                        isActive
                          ? 'bg-sky-900 text-white'
                          : 'bg-white text-slate-800 hover:bg-slate-100 hover:text-slate-950',
                      ].join(' ')
                    }
                  >
                    {item.label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>
        </div>
      </header>

      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {routeAnnouncement}
      </div>

      <main
        id="main-content"
        ref={mainRef}
        tabIndex={-1}
        className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 outline-none sm:px-6 sm:py-10"
      >
        <Outlet />
      </main>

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
