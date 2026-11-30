# Implementation Plan: Portal integral del paciente del HRA y acceso asistido

**Branch**: `006-patient-portal` | **Date**: 2026-11-30 (America/Lima) | **Spec**: [SPEC-006](spec.md)

**Input**: [Especificación ratificada](spec.md) tras Clarify (`4d546e0`) y correcciones `OBS-006-01`–`03` (`763275a`), sobre `main` integrada en `4f0b9f4a22f794febaed38ce5c5c0d2242878b39` (`SPEC-001`–`SPEC-005`, 85 operaciones HTTP, 197 pruebas backend, 21 E2E y 15 migraciones).

## Summary

Entregar el portal integral del paciente (`/mi-portal`) y la gestión administrativa controlada de registros hospitalarios sintéticos (`/admin/pacientes`) dentro del monolito modular React/Express/TypeScript/Prisma/PostgreSQL del HRA, reutilizando integralmente los motores y contratos vigentes de `SPEC-001`–`SPEC-005`:

- **Portal unificado del titular (`US1`, `US2`, `US4`, `US6`)**: agrega una única operación de solo lectura (`GET /api/v1/patient-portal/summary`) que proyecta automáticamente el perfil vinculado (sin entrada manual de UUID), procedencia y momento de datos (`RF-011`), cobertura SIS derivada directamente de la autoridad única `appointment_demo_eligibility` (`OBS-006-02`), resumen de citas/afectaciones/referencias y consentimiento opt-in (`RF-015`). Todos los trámites de catálogos, disponibilidad, citas, tickets, conformidades y referencias enlazan y reutilizan las páginas y servicios existentes de `SPEC-002`–`SPEC-005`.
- **Alta manual, consulta puntual protegida y corrección controlada (`US3`, `US5`)**: extiende aditivamente `HospitalRecord` (`0016`–`0017`) con procedencia honesta (`MANUAL_HRA`, `DEMO_SEED`, `LEGACY_PRE_SPEC006`), marcas temporales, versión optimista, inmutabilidad física SQL de DNI sintético y código HRA, historial inmutable de correcciones (`hospital_record_corrections`), concesiones individuales HRA (`hospital_record_scopes`), consulta puntual por cuerpo JSON (`POST /api/v1/admin/hospital-records/lookup`) sin DNI en URL y política anti-abuso compartida entre DNI y código HRA.
- **Consentimiento opt-in de notificaciones (`US4`, `RF-015`)**: `patient_notification_consents` y `patient_notification_consent_events` exclusivamente sobre el correo sintético verificado de `SPEC-001` (Opción A), desactivado por defecto, exclusivo del titular, independiente de sesiones y conformidades asistidas (`SPEC-004`/`SPEC-005`), dejando lista la frontera de lectura para `SPEC-007` sin implementar envíos.

## Technical Context

**Language/Version**: Node.js 24 LTS, TypeScript 5.x (estricto), React 19, Express 5, Prisma 7, Zod 4 (lockfile existente sin nuevas dependencias).

**Primary Dependencies**: Express 5, Helmet, cookie-parser, csrf-csrf, rate-limiter-flexible (`RateLimiterPostgres`), Prisma Client 7, `pg`, Pino, Tailwind CSS 4, React Router 7 (todas ya presentes en `package-lock.json`).

**Storage**: PostgreSQL 16 (base única transaccional). Migraciones aditivas desde `0016` (`0016_patient_portal_audit_actions`, `0017_patient_portal_records_and_consent`), preservando checksums exactos de `0001`–`0015`.

**Testing**: Vitest, Supertest, Ajv 2020 (validación OpenAPI 3.1.1), PostgreSQL TEST aislado efímero, Playwright/Chromium y `@axe-core/playwright` (WCAG 2.2 AA en escritorio, 360 CSS px y reflujo a 320 CSS px), más una única revisión humana compacta (teclado + Narrador) al cierre de Implement.

**Target Platform**: Windows/PowerShell en laboratorio local y Ubuntu/GitHub Actions en CI; datos exclusivamente sintéticos y bases TEST efímeras.

**Project Type**: Monolito modular full-stack (`apps/api` + `apps/web`).

**Performance Goals**: `GET /api/v1/patient-portal/summary` p95 < 500 ms y renderizado de `/mi-portal` < 2 000 ms en laboratorio; objetivo humano `SC-001` < 15 s medido por separado de la latencia HTTP; preservación del p95 < 1 500 ms de reserva de `SPEC-004`/`SPEC-005`.

**Constraints**: Frontera exclusiva HRA, datos sintéticos rotulados, cero DNI en URLs/logs/auditoría, cero directorios abiertos, cero duplicación de motores de negocio, cero adelanto de `SPEC-007` (envíos) ni `SPEC-011` (FastAPI/API Perú).

**Scale/Scope**: 8 nuevas operaciones OpenAPI (`85 + 8 = 93` acumuladas), 2 nuevas vistas principales (`/mi-portal`, `/admin/pacientes`), 2 migraciones aditivas, 5 nuevos permisos RBAC y 5 nuevas acciones de auditoría.

## Constitution Check

*GATE: Evaluado antes de Fase 0 y reevaluado tras Fase 1.*

| Principio | Puerta previa a Fase 0 | Reevaluación posterior a Fase 1 |
| --- | --- | --- |
| I. Alcance HRA, datos sintéticos y asistencia administrativa | PASA. Alcance acotado al HRA único; sin clínica, REFCON, API Perú ni datos reales. | PASA. Validaciones físicas `CHECK` sintéticas, rotulado explícito en respuestas/UI y exclusiones preservadas (`SPEC-007`–`012`). |
| II. Monolito modular, autoridad única y evolución progresiva | PASA. Express + PostgreSQL como autoridad única; sin FastAPI ni Redis. | PASA. `appointment_demo_eligibility` conservada como autoridad única SIS (`OBS-006-02`); lectura agregada sin duplicar motores de citas ni referencias. |
| III. SDD e incrementos atómicos | PASA. `spec.md` clarificado (`16/16`) y `OBS-006-01`–`03` resueltas en commit separado (`763275a`). | PASA. `plan.md`, `research.md`, `data-model.md`, `contracts/patient-portal-openapi.yaml` y `quickstart.md` generados mediante flujo nativo. |
| IV. Seguridad por diseño, privacidad e integridad ACID | PASA. MFA, RBAC mínimo privilegio, separación de consentimientos y anti-abuso DNI. | PASA. Permisos separados + `hospital_record_scopes`, `POST .../lookup` sin DNI en URL, cuota compartida DNI/HRA, triggers SQL de inmutabilidad/append-only, autorización antes de replay y auditoría transaccional. |
| V. Simplicidad, soluciones maduras y cero redundancia | PASA. Cero nuevas dependencias ni rediseño global. | PASA. Solo 8 operaciones mínimas nuevas; reutilización total de `SPEC-001`–`005`; sin tablas paralelas de cobertura SIS ni vinculación alterna. |
| VI. Calidad verificable, accesibilidad WCAG 2.2 AA y CI | PASA. Matriz TDD + WCAG 2.2 AA escritorio/360px/320px reflujo. | PASA. `quickstart.md` define recorridos A–F, `E2E-01`–`03` originales + `E2E-006-01`–`04`, método reproducible para `SC-001` y revisión humana compacta única. |
| VII. Criterios de aceptación estables y revisión proporcional | PASA. Decisiones `A, A, A` y `AC-001`–`021` conservados. | PASA. Ninguna regla de negocio alterada ni ampliada; riesgos residuales de `SPEC-004`/`005` preservados explícitamente. |

**Resultado de puertas**: **APROBADO (0 excepciones constitucionales)**.

## Project Structure

### Documentation (this feature)

```text
specs/006-patient-portal/
├── spec.md                                   # Especificación ratificada (Clarify + OBS-006-01–03)
├── checklists/
│   └── requirements.md                       # Checklist documental 16/16
├── plan.md                                   # Este documento
├── research.md                               # Decisiones técnicas R01–R06 y alternativas
├── data-model.md                             # Migraciones 0016–0017, triggers, permisos y locks
├── contracts/
│   └── patient-portal-openapi.yaml           # Contrato OpenAPI 3.1.1 (8 operaciones nuevas)
└── quickstart.md                             # Guía de validación A–F, E2E, SC-001 y regresión
```

### Source Code (repository root — módulos afectados y reutilizados en Implement)

```text
apps/api/
├── prisma/
│   ├── schema.prisma                         # Extensión aditiva HospitalRecord + nuevas tablas
│   ├── migrations/
│   │   ├── 0016_patient_portal_audit_actions/
│   │   └── 0017_patient_portal_records_and_consent/
│   └── seeds/synthetic.seed.ts               # +5 permisos, grants de roles y scopes sintéticos
├── src/
│   ├── app.ts                                # Montaje de rutas patient-portal y hospital-records
│   ├── shared/
│   │   ├── observability/logger.ts           # Redacción aditiva de fullName/full_name
│   │   └── security/abuse-protection.ts      # Política compartida hospital_record_lookup
│   └── modules/
│       ├── access-control/rbac-policy.ts     # +5 permisos (3 Admisión, 2 Paciente)
│       ├── audit/audit.repository.ts         # +scope 'patient_portal' y metadatos permitidos
│       ├── hospital-records/                 # Alta manual, lookup protegido, corrección, historial y scopes
│       └── patient-portal/                   # Summary agregado + consentimiento opt-in (RF-015)
└── tests/
    ├── unit/                                 # Validadores sintéticos, enmascarado DNI, proyección SIS
    ├── contract/                             # Ajv 2020 sobre patient-portal-openapi.yaml + auditoría
    └── integration/                          # PostgreSQL real, concurrencia, anti-abuso, rollback y privacidad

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

**Structure Decision**: Se mantiene la estructura existente del monolito modular (`apps/api` + `apps/web`). `hospital-records` gobierna el ciclo administrativo del `HospitalRecord` sintético y sus correcciones; `patient-portal` gobierna la lectura agregada del titular y el consentimiento opt-in de notificaciones (`RF-015`), reutilizando sin duplicación `appointments` (`demo-eligibility.ts`, `assistance.service.ts`), `referrals`, `medical-schedules`, `catalogs` y `auth`.

## Fronteras de autorización, contratos y experiencia web

1. **Separación estricta de permisos y concesiones (`R04`)**:
   - `PACIENTE`: `digital_account:read_own`, `hospital_record:read_own_linked`, `notification_consent:read_own`, `notification_consent:manage_own` (más permisos ya otorgados de `SPEC-002`–`005`).
   - `ADMISION_HRA`: `hospital_record:create_manual`, `hospital_record:lookup`, `hospital_record:correct`, todos con MFA obligatorio y concesión individual vigente en `hospital_record_scopes`. `hospital_record:link_account` (`POST /admin/hospital-record-links`) se conserva sin cambios desde `SPEC-001`.
   - `ADMIN_SEGURIDAD`: mantiene fiscalización de auditoría sin heredar operaciones laborales de admisión ni consentimientos de pacientes.
2. **Contratos y compatibilidad (`85 + 8 = 93` operaciones)**:
   - [patient-portal-openapi.yaml](contracts/patient-portal-openapi.yaml) define únicamente las 8 operaciones nuevas.
   - Durante Plan **no** se modifican los contratos integrados de `SPEC-001`–`SPEC-005`.
   - Durante Implement se extenderá aditivamente únicamente el enum `AuditAction` en `specs/001-auth-roles/contracts/auth-openapi.yaml` (+5 acciones nuevas) y la lista de filtros en `AuditLogsPage.tsx`, conservando intactas todas las 85 operaciones previas y validando la conformidad cruzada con Ajv 2020.
3. **Experiencia del paciente y estados de interfaz (`/mi-portal`)**:
   - Estados explícitos y accesibles (`role="status"` / `role="alert"`): **carga**, **titular vinculado** (perfil + SIS + origen/momento + citas/afectaciones/referencias + consentimiento opt-in + accesos a catálogos/disponibilidad/reservas/conformidades), **cuenta verificada sin vínculo** (modo limitado con acceso a establecimiento/catálogos y guía clara para coordinar con Admisión HRA, sin formulario de autovinculación), **estados vacíos** (sin citas, sin referencias, sin disponibilidad), **error sanitizado** y **sesión expirada/revocada** con recuperación ordenada hacia `/login` o `/recovery/request`.
   - Cero entrada manual de UUID en recorridos del paciente; estética sobria coherente con el shell vigente sin rediseño global ni pretensión de portal oficial del HRA.

## Fases de diseño y validación

| Fase | Artefacto | Propósito |
| --- | --- | --- |
| Fase 0 | [research.md](research.md) | Decisiones R01–R06, autoridad única SIS (`OBS-006-02`), cuota compartida anti-abuso, evaluación de `SC-001` y riesgos residuales. |
| Fase 1 | [data-model.md](data-model.md), [patient-portal-openapi.yaml](contracts/patient-portal-openapi.yaml), [quickstart.md](quickstart.md) | Migraciones `0016`–`0017`, invariantes SQL, 8 operaciones OpenAPI 3.1.1 y estrategia TDD/E2E/WCAG/regresión. |
| Posterior | `tasks.md` (`/speckit-tasks`) | Descomposición en incrementos atómicos TDD tras auditoría externa de este Plan. |

## Complexity Tracking

Sin excepciones ni violaciones constitucionales que justificar. Todas las garantías (inmutabilidad de identidad, autoridad única SIS, anti-abuso compartido, historial append-only y consentimiento opt-in) se resuelven con PostgreSQL 16, Express 5 y las bibliotecas ya presentes en el repositorio.
