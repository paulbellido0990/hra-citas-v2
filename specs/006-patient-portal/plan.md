# Implementation Plan: Portal integral del paciente del HRA y acceso asistido

**Branch**: `006-patient-portal` | **Date**: 2026-11-30 (America/Lima) | **Spec**: [SPEC-006](spec.md)

**Input**: [Especificación ratificada](spec.md) tras Clarify (`4d546e0`), correcciones `OBS-006-01`–`03` (`763275a`) y refinamiento de Plan `OBS-006-04`–`08`, sobre `main` integrada en `4f0b9f4a22f794febaed38ce5c5c0d2242878b39` (`SPEC-001`–`SPEC-005`, 85 operaciones HTTP, 197 pruebas backend, 21 E2E y 15 migraciones).

## Summary

Entregar el portal integral del paciente (`/mi-portal`) y la gestión administrativa controlada de registros hospitalarios sintéticos (`/admin/pacientes`) dentro del monolito modular React/Express/TypeScript/Prisma/PostgreSQL del HRA, reutilizando integralmente los motores y contratos vigentes de `SPEC-001`–`SPEC-005`:

- **Portal unificado del titular (`US1`, `US2`, `US4`, `US6`)**: incorpora `GET /api/v1/patient-portal/summary` (exclusivo de rol `PACIENTE`, transacción `REPEATABLE READ`, verificación explícita de permisos por cada recurso proyectado y reutilización directa de `inspectReferralScheduling` y las proyecciones de `SPEC-004`/`SPEC-005`), eliminando toda entrada manual de UUID y derivando el estado SIS desde la autoridad única `appointment_demo_eligibility`.
- **Alta manual, consulta puntual protegida y corrección controlada (`US3`, `US5`)**: extiende aditivamente `HospitalRecord` (`0016`–`0017`) separando procedencia original (`data_source`, `data_recorded_at`, `created_by_account_id`) de la procedencia de última corrección (`last_correction_source`, `last_corrected_at`), con backfill por pares exactos, siembra consciente del corte de esquema (`0001`–`0002`, `0001`–`0004`, `0001`–`0010`, `0001`–`0015` y `0001`–`0017`) estrictamente no destructiva (cero `digital_accounts` y cero `hospital_record_scopes` sembrados globalmente, ajuste quirúrgico `select: { id: true }` en `referrals-foundation.test.ts` sin alterar checksums `0001`–`0015`), filtro obligatorio `is_synthetic = true` en todas las operaciones nuevas (`404` tras autorización ante fixtures negativas heredadas), inmutabilidad física SQL de DNI y código HRA, compatibilidad con todas las fixtures heredadas de `SPEC-001`–`005`, orden de bloqueos y primitivas transaccionales de idempotencia alineadas con `appointment-transaction.ts` (`parseRequiredIdempotencyKey` → `400 INVALID_IDEMPOTENCY_KEY`, `deriveAdvisoryLockKey`, `computeIdempotencyRequestHash`, `lockSchedulingEstablishment` `FOR UPDATE` + reloj autoritativo post-espera + revalidación previa a replay), rechazo determinista `409 COVERAGE_PERIOD_CONFLICT` ante reloj coincidente o período futuro sobre `DemoEligibility` (`appointment_demo_eligibility`, sin updates in-place ni borrado físico), cuota anti-abuso compartida fuera de transacción (`AbuseAuditScope: 'patient_portal'`) entre `POST .../lookup` y `GET .../hospital-records/{recordId}*`, normalización `req.path` en `createHttpLogger` para `/api/v1/(?:admin/)?hospital-records`, redacción exacta de `value`/nombres/DNI y cursores HMAC ligados a actor/registro/ámbito.
- **Consentimiento opt-in de notificaciones (`US4`, `RF-015`)**: `patient_notification_consents` y `patient_notification_consent_events` exclusivamente sobre el correo sintético verificado de `SPEC-001`, con `Idempotency-Key` obligatoria, `consentVersion` validada contra la versión del servidor (`optin-v1`), manejo idempotente sin duplicar eventos ante otorgamiento/revocación repetidos, independencia frente a sesiones y conformidades asistidas (`SPEC-004`/`SPEC-005`), y frontera de revalidación documentada para `SPEC-007` (`deliveryActive=false`, cero envíos).

## Technical Context

**Language/Version**: Node.js 24 LTS, TypeScript 5.x (estricto), React 19, Express 5, Prisma 7, Zod 4 (lockfile existente sin nuevas dependencias).

**Primary Dependencies**: Express 5, Helmet, cookie-parser, csrf-csrf, rate-limiter-flexible (`RateLimiterPostgres`), Prisma Client 7, `pg`, Pino, Tailwind CSS 4, React Router 7 (todas presentes en `package-lock.json`).

**Storage**: PostgreSQL 16 (base única transaccional). Migraciones aditivas `0016_patient_portal_audit_actions` y `0017_patient_portal_records_and_consent`, preservando checksums exactos de `0001`–`0015`.

**Testing**: Vitest, Supertest, Ajv 2020 (OpenAPI 3.1.1), PostgreSQL TEST aislado efímero, Playwright/Chromium y `@axe-core/playwright` (WCAG 2.2 AA en escritorio, 360 CSS px y reflujo a 320 CSS px), más una única revisión humana compacta (teclado + Narrador) al cierre de Implement.

**Target Platform**: Windows/PowerShell en laboratorio local y Ubuntu/GitHub Actions en CI; datos exclusivamente sintéticos y bases TEST efímeras.

**Project Type**: Monolito modular full-stack (`apps/api` + `apps/web`).

**Performance Goals**: Objetivos de diseño (por medir en Implement, sin presentar estimaciones como resultados): `GET /api/v1/patient-portal/summary` p95 < 500 ms, renderizado `/mi-portal` < 2 000 ms, meta humana `SC-001` < 15 s separada de la latencia HTTP y preservación de p95 < 1 500 ms de reserva de `SPEC-004`/`SPEC-005`.

**Constraints**: Frontera exclusiva HRA, datos sintéticos rotulados, cero DNI/nombres en URLs/logs/auditoría general, cero directorios abiertos, cero duplicación de motores, cero adelanto de `SPEC-007` ni `SPEC-011`.

**Scale/Scope**: 8 operaciones nuevas OpenAPI (`85 + 8 = 93` acumuladas), 19 esquemas, 2 nuevas vistas principales (`/mi-portal`, `/admin/pacientes`), 2 migraciones aditivas, 5 nuevos permisos RBAC y 5 nuevas acciones de auditoría.

## Constitution Check

*GATE: Evaluado antes de Fase 0 y reevaluado tras Fase 1 y resolución `OBS-006-04`–`08`.*

| Principio | Puerta previa a Fase 0 | Reevaluación posterior a Fase 1 (`OBS-006-04`–`08`) |
| --- | --- | --- |
| I. Alcance HRA, datos sintéticos y asistencia administrativa | PASA. Alcance HRA único; sin clínica, REFCON, API Perú ni datos reales. | PASA. `CHECK` sintético en `MANUAL_HRA` compatible con fixtures heredadas, rotulado explícito y exclusiones preservadas (`SPEC-007`–`012`). |
| II. Monolito modular, autoridad única y evolución progresiva | PASA. Express + PostgreSQL como autoridad única; sin FastAPI ni Redis. | PASA. `appointment_demo_eligibility` como autoridad única SIS, `REPEATABLE READ` + `inspectReferralScheduling` en resumen agregado y cero duplicación de motores. |
| III. SDD e incrementos atómicos | PASA. `spec.md` clarificado (`16/16`) y `OBS-006-01`–`03` en commit separado (`763275a`). | PASA. Correcciones `OBS-006-04`–`08` consolidadas en commit documental separado antes de `tasks.md`. |
| IV. Seguridad por diseño, privacidad e integridad ACID | PASA. MFA, RBAC mínimo privilegio, separación de consentimientos y anti-abuso DNI. | PASA. Rol `PACIENTE` + permisos por recurso en summary, cuota compartida fuera de transacción contra `POST .../lookup` y `GET /{recordId}*`, `Idempotency-Key` obligatoria en las 3 escrituras, orden de bloqueos alineado con `appointment-transaction.ts`, redacción ampliada en `logger.ts` y triggers SQL inmutables. |
| V. Simplicidad, soluciones maduras y cero redundancia | PASA. Cero nuevas dependencias ni rediseño global. | PASA. 8 operaciones nuevas exactas, reutilización de políticas de abuso existentes sin nuevas variables `.env` y siembra no destructiva (`update: {}`). |
| VI. Calidad verificable, accesibilidad WCAG 2.2 AA y CI | PASA. Matriz TDD + WCAG 2.2 AA escritorio/360px/320px reflujo. | PASA. `quickstart.md` cubre `A`–`F`, `E2E-01`–`03`, `E2E-006-01`–`04`, carreras SIS↔reserva en ambos órdenes, regresión de privacidad, protocolo `SC-001` y revisión humana compacta única. |
| VII. Criterios de aceptación estables y revisión proporcional | PASA. Decisiones `A, A, A` y `AC-001`–`021` conservados. | PASA. Ninguna regla de negocio modificada; riesgos residuales de `SPEC-004`/`005` preservados. |

**Resultado de puertas**: **APROBADO (0 excepciones constitucionales)**.

## Project Structure

### Documentation (this feature)

```text
specs/006-patient-portal/
├── spec.md                                   # Especificación ratificada (Clarify + OBS-006-01–03)
├── checklists/
│   └── requirements.md                       # Checklist documental 16/16
├── plan.md                                   # Este documento
├── research.md                               # Decisiones técnicas R01–R06 (incluye OBS-006-04–08)
├── data-model.md                             # Migraciones 0016–0017, triggers, backfill, permisos y locks
├── contracts/
│   └── patient-portal-openapi.yaml           # Contrato OpenAPI 3.1.1 (8 operaciones, 19 esquemas)
├── quickstart.md                             # Guía de validación A–F, E2E, SC-001 y regresión
└── tasks.md                                  # Generado en fase Tasks (/speckit-tasks)
```

### Source Code (repository root — módulos afectados y reutilizados en Implement)

```text
apps/api/
├── prisma/
│   ├── schema.prisma                         # Extensión aditiva HospitalRecord + nuevas tablas
│   ├── migrations/
│   │   ├── 0016_patient_portal_audit_actions/
│   │   └── 0017_patient_portal_records_and_consent/
│   └── seeds/synthetic.seed.ts               # +5 permisos (excluidos pre-0017), siembra no destructiva consciente de esquema, 0 scopes globales
├── src/
│   ├── app.ts                                # Montaje de rutas patient-portal y hospital-records
│   ├── shared/
│   │   ├── observability/logger.ts           # Redacción aditiva (fullName/previous/new, ^value$) + normalización req.path hospital-records
│   │   └── security/abuse-protection.ts      # AbuseAuditScope 'patient_portal' + política compartida hospital_record_lookup (sin env nuevo)
│   └── modules/
│       ├── access-control/rbac-policy.ts     # +5 permisos (3 Admisión, 2 Paciente)
│       ├── audit/audit.repository.ts         # +scope 'patient_portal' y metadatos permitidos
│       ├── hospital-records/                 # Alta manual, lookup protegido, corrección, historial y scopes
│       └── patient-portal/                   # Summary REPEATABLE READ + consentimiento opt-in (RF-015)
└── tests/
    ├── unit/                                 # Validadores sintéticos, enmascarado DNI, proyección SIS, logger
    ├── contract/                             # Ajv 2020 sobre patient-portal-openapi.yaml + auditoría
    └── integration/                          # PostgreSQL real, concurrencia SIS↔reserva, anti-abuso, privacidad

apps/web/
├── src/
│   ├── app/
│   │   ├── App.tsx                           # Rutas /mi-portal y /admin/pacientes
│   │   └── Layout.tsx                        # Enlace condicional Mi portal / Pacientes HRA + aria-live
│   └── features/
│       ├── auth/MyHospitalRecordPage.tsx     # Compatible SPEC-001 + enlace guiado a /mi-portal
│       └── patient-portal/
│           ├── patient-portal.api.ts         # Cliente tipado sobre httpClient (CSRF + Idempotency-Key)
│           ├── PatientPortalPage.tsx         # Portal unificado (/mi-portal) + estados vacíos/sin vínculo
│           ├── NotificationConsentPanel.tsx  # Control opt-in correo verificado (RF-015)
│           └── AdminPatientsPage.tsx         # Alta manual, lookup protegido y corrección (/admin/pacientes)
└── tests/e2e/
    └── spec006-patient-portal.spec.ts        # E2E-01–03 D4 + E2E-006-01–04 + axe-core + 360/320 px
```

**Structure Decision**: Se mantiene el monolito modular existente (`apps/api` + `apps/web`). `hospital-records` gobierna el ciclo administrativo de `HospitalRecord`, `hospital_record_scopes` y `hospital_record_corrections`; `patient-portal` gobierna el resumen agregado propio (`REPEATABLE READ`) y el consentimiento opt-in (`RF-015`), reutilizando sin duplicación `appointments` (`demo-eligibility.ts`, `assistance.service.ts`), `referrals` (`inspectReferralScheduling`), `medical-schedules`, `catalogs` y `auth`.

## Fronteras de autorización, contratos y experiencia web

1. **Separación estricta de roles, permisos y concesiones (`OBS-006-04`, `OBS-006-07`)**:
   - `GET /patient-portal/summary`: exige rol `PACIENTE` + `digital_account:read_own` + `notification_consent:read_own` y, si está vinculado, `hospital_record:read_own_linked`, `appointment:read_own` y `referral:read_own`.
   - `GET/PUT /patient-portal/notification-consent`: exige rol `PACIENTE` + `notification_consent:read_own` / `notification_consent:manage_own`.
   - `POST /admin/hospital-records`, `POST /admin/hospital-records/lookup`, `GET/PATCH /admin/hospital-records/{recordId}`, `GET /admin/hospital-records/{recordId}/corrections`: exigen rol `ADMISION_HRA`, MFA verificado, permiso específico (`create_manual`, `lookup` o `correct`) y concesión individual vigente en `hospital_record_scopes`. `POST /admin/hospital-record-links` (`SPEC-001`) permanece intacto.
2. **Contratos y compatibilidad (`85 + 8 = 93` operaciones)**:
   - [patient-portal-openapi.yaml](contracts/patient-portal-openapi.yaml) define exactamente 8 operaciones nuevas y 19 esquemas, con `Idempotency-Key` obligatoria en las 3 escrituras y `429` en las 3 consultas administrativas de registro/historial.
   - Durante Plan no se modifican los contratos integrados `SPEC-001`–`SPEC-005`. En Implement se extenderá aditivamente únicamente el enum `AuditAction` en `specs/001-auth-roles/contracts/auth-openapi.yaml` (+5 acciones) y `AuditLogsPage.tsx`.
3. **Experiencia del paciente y estados de interfaz (`/mi-portal`)**:
   - Estados explícitos y accesibles: carga, titular vinculado, cuenta verificada sin vínculo (modo limitado + guía Admisión sin autovinculación), estados vacíos (citas, referencias, disponibilidad), error sanitizado y sesión expirada/revocada.
   - Cero entrada manual de UUID para el paciente; estética institucional sobria sin rediseño global ni pretensión oficial HRA.

## Complexity Tracking

Sin excepciones ni violaciones constitucionales que justificar. Todas las garantías (aislamiento `REPEATABLE READ`, inmutabilidad SQL, autoridad única SIS, cuota anti-abuso persistente compartida, cursores HMAC y consentimiento opt-in) se resuelven con PostgreSQL 16, Express 5 y las bibliotecas del lockfile vigente.
