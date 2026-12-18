import { AppointmentBookingPage } from '../features/appointments/AppointmentBookingPage';
import { MyAppointmentsPage } from '../features/appointments/MyAppointmentsPage';
import { AdmissionAppointmentsPage } from '../features/appointments/AdmissionAppointmentsPage';
import { ReferralIntakePage } from '../features/referrals/ReferralIntakePage';
import { ReferralWorkPage } from '../features/referrals/ReferralWorkPage';
import { OwnReferralsPage } from '../features/referrals/OwnReferralsPage';
import { AssignedReferredSchedulingPage } from '../features/referrals/ReferredSchedulingPanel';
import { Link, Route, Routes } from 'react-router';
import { MfaEnrollPage } from '../features/mfa/MfaEnrollPage';
import { MfaVerifyPage } from '../features/mfa/MfaVerifyPage';
import { AuditLogsPage } from '../features/admin-security/AuditLogsPage';
import { DiagnosticsPage } from '../features/reports/DiagnosticsPage';
import { AppointmentReportsPage } from '../features/reports/AppointmentReportsPage';
import { AnalyticsDashboardPage } from '../features/reports/AnalyticsDashboardPage';
import { ReferralReportsPage } from '../features/reports/ReferralReportsPage';
import { MfaResetPanel } from '../features/admin-security/MfaResetPanel';
import { AccountAccessPage } from '../features/admin-security/AccountAccessPage';
import { MyHospitalRecordPage } from '../features/auth/MyHospitalRecordPage';
import { RecoveryRequestPage } from '../features/auth/RecoveryRequestPage';
import { RecoveryConfirmPage } from '../features/auth/RecoveryConfirmPage';
import { ActiveCatalogsPage } from '../features/catalogs/ActiveCatalogsPage';
import { AdminCatalogsPage } from '../features/catalogs/AdminCatalogsPage';
import { AdminPatientsPage } from '../features/patient-portal/AdminPatientsPage';
import { AdministrativeNotificationsPage } from '../features/notifications/AdministrativeNotificationsPage';
import { PatientPortalPage } from '../features/patient-portal/PatientPortalPage';
import { LoginPage } from '../features/auth/LoginPage';
import { AuthProvider } from './AuthContext';
import { RegisterPage } from '../features/auth/RegisterPage';
import { VerifyContactPage } from '../features/auth/VerifyContactPage';
import { Layout } from './Layout';
import { HomePage } from './HomePage';
import { DoctorsDirectoryPage } from '../features/community/DoctorsDirectoryPage';
import { PatientTestimonialsPage } from '../features/community/PatientTestimonialsPage';
import { AboutUsPage } from '../features/community/AboutUsPage';
import { DistractionsPage } from '../features/community/DistractionsPage';
import { AvailabilityPage } from '../features/medical-schedules/AvailabilityPage';
import {
  SchedulingAdminPage,
  SchedulingPolicyPage,
  SchedulingAuditPage,
} from '../features/medical-schedules/SchedulingAdminPage';

function AccessibilityInfoPage() {
  return (
    <section aria-labelledby="a11y-heading" className="space-y-6">
      <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
        <h1
          id="a11y-heading"
          className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl"
        >
          Accesibilidad y navegación por teclado
        </h1>
        <p className="mt-3 max-w-2xl text-base leading-relaxed text-slate-700">
          Esta estructura base implementa puntos de referencia semánticos, enlace de salto al
          contenido principal, foco visible de alto contraste, anuncios de estado accesibles y áreas
          interactivas compatibles con WCAG 2.2 nivel AA.
        </p>

        <ul className="mt-4 list-disc space-y-2 pl-5 text-sm text-slate-800">
          <li>Use la tecla Tab para desplazarse por todos los controles interactivos.</li>
          <li>
            El enlace «Saltar al contenido principal» aparece al enfocar al inicio de la página.
          </li>
          <li>
            No se almacenan credenciales ni tokens de sesión en el almacenamiento local del
            navegador.
          </li>
        </ul>

        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex min-h-11 items-center rounded-md bg-sky-900 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-800"
          >
            Volver al inicio
          </Link>
        </div>
      </div>
    </section>
  );
}

function NotFoundPage() {
  return (
    <section aria-labelledby="not-found-heading" className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
        <h1 id="not-found-heading" className="text-2xl font-bold tracking-tight text-slate-900">
          Página no encontrada
        </h1>
        <p className="mt-2 text-base text-slate-700">
          No encontramos esta página. Puedes volver al inicio para continuar con tus trámites.
        </p>
        <div className="mt-5">
          <Link
            to="/"
            className="inline-flex min-h-11 items-center rounded-md bg-sky-900 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-800"
          >
            Volver al inicio
          </Link>
        </div>
      </div>
    </section>
  );
}

export function App() {
  return (
    <AuthProvider>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<HomePage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/recovery/request" element={<RecoveryRequestPage />} />
          <Route path="/recovery/confirm" element={<RecoveryConfirmPage />} />
          <Route path="/admin/audit-logs" element={<AuditLogsPage />} />
          <Route path="/admin/diagnostico" element={<DiagnosticsPage />} />
          <Route path="/admin/reportes/estadisticas" element={<AnalyticsDashboardPage />} />
          <Route path="/admin/reportes/citas" element={<AppointmentReportsPage />} />
          <Route path="/admin/reportes/referencias" element={<ReferralReportsPage />} />
          <Route path="/admin/account-access" element={<AccountAccessPage />} />
          <Route path="/admin/pacientes" element={<AdminPatientsPage />} />
          <Route path="/admin/notificaciones" element={<AdministrativeNotificationsPage />} />
          <Route path="/admin/catalogos" element={<AdminCatalogsPage />} />
          <Route path="/catalogos" element={<ActiveCatalogsPage />} />
          <Route path="/mi-portal" element={<PatientPortalPage />} />
          <Route path="/reservar" element={<AppointmentBookingPage />} />
          <Route path="/mis-citas" element={<MyAppointmentsPage />} />
          <Route path="/mis-referencias" element={<OwnReferralsPage />} />
          <Route path="/mis-referencias/:referralId" element={<OwnReferralsPage />} />
          <Route
            path="/mis-citas/:appointmentId/tickets/:ticketId"
            element={<MyAppointmentsPage />}
          />
          <Route path="/admin/citas" element={<AdmissionAppointmentsPage />} />
          <Route path="/admin/referencias" element={<ReferralWorkPage />} />
          <Route path="/admin/referencias/recepcion" element={<ReferralIntakePage />} />
          <Route
            path="/admin/referencias/conformidades"
            element={<AssignedReferredSchedulingPage />}
          />
          <Route path="/admin/referencias/:referralId" element={<ReferralWorkPage />} />
          <Route path="/disponibilidad" element={<AvailabilityPage />} />
          <Route path="/admin/programacion" element={<SchedulingAdminPage />} />
          <Route path="/admin/programacion/politica" element={<SchedulingPolicyPage />} />
          <Route path="/admin/programacion/auditoria/:eventId" element={<SchedulingAuditPage />} />
          <Route path="/my-hospital-record" element={<MyHospitalRecordPage />} />
          <Route path="/mfa/enroll" element={<MfaEnrollPage />} />
          <Route path="/mfa/verify" element={<MfaVerifyPage />} />
          <Route path="/admin/mfa-reset" element={<MfaResetPanel />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/verify-contact" element={<VerifyContactPage />} />
          <Route path="/medicos" element={<DoctorsDirectoryPage />} />
          <Route path="/testimonios" element={<PatientTestimonialsPage />} />
          <Route path="/sobre-nosotros" element={<AboutUsPage />} />
          <Route path="/distracciones" element={<DistractionsPage />} />
          <Route path="/accesibilidad" element={<AccessibilityInfoPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </AuthProvider>
  );
}
