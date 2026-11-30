# Tasks: Portal integral del paciente del HRA y acceso asistido (`SPEC-006`)

**Input**: Documentos de diseño aprobados en `specs/006-patient-portal/` tras resolución de `OBS-006-04`–`08` (`d1967b3`): [spec.md](spec.md), [plan.md](plan.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/patient-portal-openapi.yaml](contracts/patient-portal-openapi.yaml) y [quickstart.md](quickstart.md).
**Prerequisites**: Constitución 1.0.0, `AGENTS.md`, línea base integrada en `main` (`4f0b9f4a22f794febaed38ce5c5c0d2242878b39`: `SPEC-001`–`SPEC-005`, 85 operaciones HTTP, 197 pruebas backend, 21 E2E y 15 migraciones `0001`–`0015`).

**Tests**: Obligatorios en disciplina **TDD estricto (RED → GREEN)** conforme a la Constitución VI y `plan.md` (unitarias, contratos Ajv 2020, integración PostgreSQL TEST aislado, concurrencia/anti-abuso/privacidad y Playwright + `@axe-core/playwright`).

**Organization**: Tareas agrupadas en fases ejecutables y verificables por historia de usuario (`US3`, `US4`, `US1`, `US2`, `US5`, `US6`), precedidas por Preparación y Fundamentos, y cerradas por Integración Transversal, Revisión Humana Compacta Única y Consolidación Final.

## Format: `[ID] [P?] [Story?] Description`

- **`[P]`**: Ejecutable en paralelo únicamente porque opera sobre archivos estrictamente disjuntos y sin dependencia incompleta entre sí.
- **`[USn]`**: Presente solo en fases de historias de usuario (`US1`–`US6`).
- **Rutas exactas**: Todas las tareas incluyen las rutas exactas del repositorio, dependencias (`Depende de`), requisitos (`FR`/`NFR`/`AC`/`SC`/`RF`/`E2E`), `operationId` y citas `Entidad.campo` de `data-model.md` cuando aplican.

---

## Phase 1: Preparación y línea base (Setup)

**Propósito**: Verificar integridad de la línea base `SPEC-001`–`005` y preparar la infraestructura de pruebas aisladas en PostgreSQL TEST sin modificar producción ni introducir dependencias.

- [ ] T001 Registrar inventario de línea base previa a `SPEC-006` en base TEST aislada verificando checksums intactos de `apps/api/prisma/migrations/0001_init_auth_roles`–`0015_referral_return`, `package-lock.json` sin nuevas dependencias, 85 operaciones OpenAPI acumuladas, 197 pruebas backend, 21 pruebas E2E, `scripts/dev/verify-spec001.ps1` y ausencia de dependencias externas de `SPEC-007`/`SPEC-011`. (`NFR-006`, `RF-010`, `FR-005`, `SC-006`)
- [ ] T002 Crear fixture aislada de pruebas de integración `apps/api/tests/integration/patient-portal-fixture.ts` con base PostgreSQL TEST efímera, reloj inyectable (`clock`), Mailpit local y actores sintéticos (`pacienteA` vinculado SIS elegible, `pacienteB` vinculado particular/no verificado, `PACIENTE` verificado sin vínculo, `ADMISION_HRA` con MFA y concesiones `create_manual`/`lookup`/`correct`, `ADMISION_HRA` sin concesiones y `ADMIN_SEGURIDAD` con MFA). Depende de `T001`. (`NFR-003`, `FR-014`)

---

## Phase 2: Fundamentos de persistencia, seguridad, permisos y contratos (Foundational)

**Propósito**: Establecer migraciones aditivas `0016`–`0017`, siembra no destructiva, permisos RBAC, auditoría, política anti-abuso compartida, redacción de logs y arnés contractual OpenAPI 3.1.1 antes de implementar historias de usuario.

**⚠️ CRITICAL**: Ninguna historia de usuario (`US1`–`US6`) puede comenzar hasta completar `T011`.

- [ ] T003 [RED] Crear prueba de integración de persistencia, migraciones y siembra `apps/api/tests/integration/patient-portal-persistence.test.ts` cubriendo: (a) camino limpio `0001`–`0017` y camino upgrade poblado `0001`–`0015` → `0016`–`0017` con checksums intactos de `0001`–`0015`; (b) backfill exacto por pares `(synthetic_dni, hra_history_code)` (`('90000001','HRA-SYN-0001')`, `('90000002','HRA-SYN-0002')`, `('90000003','HRA-SYN-0003')` → `DEMO_SEED`, el resto → `LEGACY_PRE_SPEC006` con `created_by_account_id = NULL`, incluyendo un registro con DNI coincidente y código distinto); (c) compatibilidad de `CHECK` con fixtures heredadas (`HRA-SYN-PAGE-*`, `HRA-SYN-K6-*`, `HRA-SYN-REFLOAD-*`, `HRA-SYN-999` con `is_synthetic = false`) mientras exige formato estricto y `created_by_account_id IS NOT NULL` cuando `data_source = 'MANUAL_HRA'`; (d) siembra no destructiva doble tras corregir `full_name` y cobertura SIS en `HRA-SYN-0001`; (e) triggers físicos `trg_hospital_records_immutable_identity`, `trg_hospital_records_no_delete` y triggers append-only/no-DELETE en `hospital_record_corrections`, `patient_notification_consents` y `patient_notification_consent_events`. Depende de `T002`. (`FR-004`, `FR-007`, `FR-009`, `FR-014`, `NFR-002`, `NFR-003`, `NFR-006`)
- [ ] T004 [P] [RED] Crear pruebas unitarias de fundamentos `apps/api/tests/unit/patient-portal-foundations.unit.test.ts` validando: (a) los 5 nuevos permisos en `HRA_PERMISSIONS` (`notification_consent:read_own`, `notification_consent:manage_own`, `hospital_record:create_manual`, `hospital_record:lookup`, `hospital_record:correct`) y mínimo privilegio entre `PACIENTE`, `ADMISION_HRA` y `ADMIN_SEGURIDAD`; (b) redacción obligatoria en `logger.ts` de `fullName`, `full_name`, `previousFullName`, `previous_full_name`, `newFullName`, `new_full_name`, `value`, `dni`, `syntheticDni` y `synthetic_dni`; (c) configuración de la política `hospital_record_lookup` en `abuse-protection.ts` reutilizando `ABUSE_REGISTER_THRESHOLD`, `ABUSE_REGISTER_WINDOW_MINUTES` y `ABUSE_REGISTER_BLOCK_MINUTES` sin nuevas variables `.env`. Depende de `T001`. (`FR-006`, `FR-013`, `NFR-001`)
- [ ] T005 [P] [RED] Crear arnés contractual Ajv 2020 `apps/api/tests/contract/patient-portal-openapi-contract.ts` y suite base `apps/api/tests/contract/patient-portal-openapi.contract.test.ts` validando `specs/006-patient-portal/contracts/patient-portal-openapi.yaml` (exactamente 8 `operationId`, 19 esquemas, `Idempotency-Key` `required: true` y header `Idempotency-Replayed` en las 3 escrituras, `429` + `Retry-After` en las 3 consultas administrativas, `consentVersion` constante `optin-v1`, `anyOf` + `additionalProperties: false` en `CorrectHospitalRecordRequest`) y la extensión aditiva de los 5 nuevos valores `AuditAction` en `specs/001-auth-roles/contracts/auth-openapi.yaml`. Depende de `T001`. (`FR-006`, `FR-007`, `FR-009`, `FR-013`, `NFR-002`, `NFR-006`)
- [ ] T006 [GREEN] Implementar migraciones aditivas `apps/api/prisma/migrations/0016_patient_portal_audit_actions/migration.sql` (5 nuevos valores de `AuditAction`: `HOSPITAL_RECORD_CREATED`, `HOSPITAL_RECORD_LOOKUP`, `HOSPITAL_RECORD_CORRECTED`, `SIS_COVERAGE_UPDATED`, `NOTIFICATION_CONSENT_UPDATED`) y `apps/api/prisma/migrations/0017_patient_portal_records_and_consent/migration.sql`, actualizando `apps/api/prisma/schema.prisma` con todos los enums (`HospitalRecordDataSource`, `HospitalRecordCorrectionReason`, `SisCoverageDisplayStatus`), columnas, `CHECK`s, backfill por pares exactos, índices y triggers de `data-model.md`: `HospitalRecord` (`id`, `synthetic_dni`, `hra_history_code`, `full_name`, `is_synthetic`, `created_at`, `data_source`, `data_recorded_at`, `created_by_account_id`, `last_correction_source`, `last_corrected_at`, `updated_at`, `version`), `HospitalRecordScope` (`account_id`, `establishment_id`, `action`, `revoked_at`), `HospitalRecordCorrection` (`id`, `hospital_record_id`, `sequence`, `actor_account_id`, `reason_code`, `changed_fields`, `previous_full_name`, `new_full_name`, `sis_status_before`, `sis_status_after`, `data_source`, `occurred_at`, `correlation_id`), `PatientNotificationConsent` (`account_id`, `granted`, `consent_version`, `version`, `granted_at`, `revoked_at`, `updated_at`) y `PatientNotificationConsentEvent` (`id`, `account_id`, `sequence`, `granted`, `consent_version`, `channel`, `occurred_at`, `correlation_id`). Depende de `T003`. (`FR-004`, `FR-007`, `FR-009`, `FR-013`, `NFR-002`, `NFR-003`)
- [ ] T007 [GREEN] Actualizar `apps/api/prisma/seeds/synthetic.seed.ts` para usar `hospitalRecord.upsert` no destructivo (`update: {}`, `create: { ...record, dataSource: 'DEMO_SEED' }`), sembrar los 5 nuevos permisos RBAC con sus asignaciones de rol y las concesiones activas en `hospital_record_scopes` (`create_manual`, `lookup`, `correct`) para la cuenta sintética `ADMISION_HRA`; ejecutar `apps/api/tests/integration/patient-portal-persistence.test.ts` hasta GREEN. Depende de `T006`. (`FR-004`, `FR-011`, `FR-014`, `NFR-002`, `NFR-006`)
- [ ] T008 [P] [GREEN] Extender `apps/api/src/modules/access-control/rbac-policy.ts` con los 5 nuevos permisos (`notification_consent:read_own`, `notification_consent:manage_own`, `hospital_record:create_manual`, `hospital_record:lookup`, `hospital_record:correct`) y `apps/api/src/modules/audit/audit.repository.ts` agregando `scope: 'patient_portal'` y metadatos seguros permitidos (`lookupKind`, `consentGranted`, `sisStatusAfter`), prohibiendo DNI o nombres completos en metadatos de auditoría. Depende de `T004`, `T006`. (`FR-011`, `FR-013`, `NFR-001`)
- [ ] T009 [P] [GREEN] Extender `apps/api/src/shared/security/abuse-protection.ts` con la política compartida `hospital_record_lookup` (reutilizando `ABUSE_REGISTER_THRESHOLD`, `ABUSE_REGISTER_WINDOW_MINUTES` y `ABUSE_REGISTER_BLOCK_MINUTES` sobre `db.pool` fuera de la transacción de negocio) y `apps/api/src/shared/observability/logger.ts` añadiendo redacción de `fullName`, `full_name`, `previousFullName`, `previous_full_name`, `newFullName`, `new_full_name`, `value`, `dni`, `syntheticDni` y `synthetic_dni`. Depende de `T004`. (`FR-006`, `FR-013`, `NFR-001`)
- [ ] T010 [P] [GREEN] Extender aditivamente el enum `AuditAction` (+5 acciones) en `specs/001-auth-roles/contracts/auth-openapi.yaml` y actualizar filtros y etiquetas legibles en `apps/web/src/features/admin-security/AuditLogsPage.tsx` para visualizar los eventos de `SPEC-006`. Depende de `T005`, `T006`. (`FR-013`, `NFR-005`, `NFR-006`)
- [ ] T011 [VERIFICATION] Ejecutar y confirmar en verde las suites fundacionales (`apps/api/tests/integration/patient-portal-persistence.test.ts`, `apps/api/tests/unit/patient-portal-foundations.unit.test.ts`, `apps/api/tests/contract/patient-portal-openapi.contract.test.ts`, `apps/api/tests/unit/observability.unit.test.ts`, `apps/api/tests/unit/rbac-policy.unit.test.ts`, `apps/api/tests/unit/env.unit.test.ts` y `apps/api/tests/contract/auth-openapi.contract.test.ts`). Depende de `T007`, `T008`, `T009`, `T010`. (`NFR-001`, `NFR-002`, `NFR-006`)

**Checkpoint**: Migraciones `0016`–`0017`, siembra no destructiva, permisos RBAC, auditoría, anti-abuso compartido y contrato OpenAPI listos y en verde.

---

## Phase 3: User Story 3 (Priority: P1) — Alta manual sintética, consulta puntual protegida y corrección controlada (`RF-009`, `RF-011`–`RF-014`)

**Goal**: Habilitar para `ADMISION_HRA` con MFA, permisos específicos y concesión individual vigente el alta manual de pacientes sintéticos, la consulta puntual protegida contra búsquedas masivas y la corrección controlada de nombre y cobertura SIS simulada sobre la autoridad única `appointment_demo_eligibility`.

**Independent Test**: Registrar manualmente un paciente sintético con `ADMISION_HRA` (MFA + scope), probar concurrencia e idempotencia, consultar de forma puntual hasta disparar `429` compartido, corregir nombre y cobertura SIS con motivo obligatorio verificando inmutabilidad de DNI/código HRA, carreras SIS↔reserva y privacidad en logs/auditoría.

- [ ] T012 [US3] [RED] Crear pruebas unitarias `apps/api/tests/unit/hospital-record-validation.unit.test.ts` verificando normalización y validación estricta de `HospitalRecord.synthetic_dni` (`^9[0-9]{7}$`), `HospitalRecord.hra_history_code` (`^HRA-SYN-[0-9]{4,}$`), `HospitalRecord.full_name` (3–160 caracteres, rechazo de contenido clínico), enmascarado de DNI, derivación de `SisCoverageDisplayStatus` desde `AppointmentDemoEligibility` (`modality = 'SIS'`, `decision`, `valid_from`, `valid_until`) y firma/verificación HMAC de cursores ligados a `['hospital-record-corrections', actorAccountId, recordId, establishmentId]`. Depende de `T011`. (`FR-004`, `FR-006`, `FR-007`, `FR-008`, `FR-014`, `RF-009`, `RF-011`, `RF-012`, `RF-013`, `RF-014`)
- [ ] T013 [P] [US3] [RED] Crear pruebas contractuales `apps/api/tests/contract/hospital-records-admin.contract.test.ts` validando con Ajv 2020 las 5 operaciones administrativas (`createSyntheticHospitalRecord`, `lookupSyntheticHospitalRecord`, `getAdminHospitalRecord`, `correctSyntheticHospitalRecord`, `listHospitalRecordCorrections`), exigiendo `Idempotency-Key` obligatoria y header `Idempotency-Replayed: true` en `POST` y `PATCH`, `anyOf` + `additionalProperties: false` en `CorrectHospitalRecordRequest` (rechazando `syntheticDni` y `hraHistoryCode`) y respuestas `400`/`401`/`403`/`404`/`409`/`429` + `Retry-After`. Depende de `T011`. (`FR-004`, `FR-006`, `FR-007`, `FR-008`, `AC-009`–`013`)
- [ ] T014 [P] [US3] [RED] Crear pruebas de integración PostgreSQL `apps/api/tests/integration/hospital-records-admin.test.ts` cubriendo: (a) `POST /api/v1/admin/hospital-records` (`201`, `HospitalRecord.data_source = 'MANUAL_HRA'`, `created_by_account_id`, defecto `SIS_UNVERIFIED`, carrera concurrente de mismo DNI o código HRA consolidando exactamente 1 fila sin divulgar datos existentes, replay con `Idempotency-Replayed: true`, payload distinto `409 IDEMPOTENCY_CONFLICT`, cero cuentas digitales ni vínculos automáticos, sin llamadas a servicios externos `RF-010`, rollback ante fallo de auditoría); (b) `PATCH /api/v1/admin/hospital-records/{recordId}` (corrección de `full_name` y/o `sisCoverageStatus`, `reasonCode` + `expectedVersion` + `Idempotency-Key` obligatorios, `last_correction_source = 'MANUAL_HRA'` + `last_corrected_at` preservando `data_source` y `created_by_account_id`, `400 NO_EFFECTIVE_CHANGE`, `409 VERSION_CONFLICT`, `409 COVERAGE_PERIOD_CONFLICT` ante `valid_from = now` y ante fila SIS futura `valid_from > now`, cero updates in-place de `AppointmentDemoEligibility.decision` y cero `DELETE` físico, rechazo de alteración de `synthetic_dni`/`hra_history_code`, `PARTICULAR`/`REFERRED` y citas/tickets/referencias consolidadas intactas, fila append-only en `hospital_record_corrections` y auditoría `HOSPITAL_RECORD_CORRECTED` + `SIS_COVERAGE_UPDATED`); (c) **ambas intercalaciones deterministas** entre `PATCH /admin/hospital-records/{recordId}` (cambio SIS) y reserva SIS (`POST /api/v1/appointments` en `appointment-transaction.ts`) validando cero deadlocks y consistencia con `lockSchedulingEstablishment` + reloj autoritativo post-espera. Depende de `T011`. (`FR-004`, `FR-005`, `FR-007`, `FR-008`, `FR-013`, `FR-014`, `NFR-002`, `AC-009`–`012`, `SC-003`, `SC-006`, `RF-009`–`014`)
- [ ] T015 [P] [US3] [RED] Crear pruebas de integración de seguridad, anti-abuso y privacidad `apps/api/tests/integration/hospital-records-security.test.ts` cubriendo: (a) cuota anti-abuso compartida `hospital_record_lookup` por actor (`actor:<accountId>`) entre `POST /admin/hospital-records/lookup` (`SYNTHETIC_DNI` y `HRA_HISTORY_CODE`), `GET /admin/hospital-records/{recordId}` y `GET /admin/hospital-records/{recordId}/corrections`, confirmando que misses `404` y bloqueos `429` (+ `Retry-After`) no revierten el consumo de cuota; (b) auditoría exacta por resultado (`200` → `HOSPITAL_RECORD_LOOKUP` `SUCCESS`/`LOOKUP_MATCHED`; `404` → `HOSPITAL_RECORD_LOOKUP` `DENIED`/`LOOKUP_NOT_FOUND` con `targetId: null`; `401`/`403` → `AUTHORIZATION_DENIED`; `429` → `ABUSE_LIMIT_TRIGGERED` `BLOCKED`); (c) denegación `403` a `PACIENTE`, `ADMIN_SEGURIDAD`, `ADMISION_HRA` sin MFA y `ADMISION_HRA` sin fila activa en `hospital_record_scopes`; ausencia de listado abierto o búsqueda por prefijo/comodín; (d) cursores HMAC inválidos, manipulados o de otro actor/registro/ámbito → `400`; (e) regresión de privacidad inspirada en `apps/api/tests/integration/referrals-privacy.test.ts` verificando cero `synthetic_dni`, `value`, `full_name`, `previous_full_name`, `new_full_name` o segmentos inválidos de URL en logs Pino, respuestas HTTP de error y `security_audit_logs`. Depende de `T011`. (`FR-006`, `FR-011`, `FR-013`, `NFR-001`, `AC-013`, `SC-004`, `RF-012`)
- [ ] T016 [US3] [GREEN] Implementar validadores, enmascarado de DNI y cursores HMAC en `apps/api/src/modules/hospital-records/hospital-record-validation.ts` y el adaptador de autoridad única SIS en `apps/api/src/modules/hospital-records/hospital-record-sis.ts` (lectura y transiciones deterministas sobre `appointment_demo_eligibility` `modality = 'SIS'` reutilizando `demo-eligibility.ts` y `lockSchedulingEstablishment`, sin updates in-place ni `DELETE` y sin tocar `PARTICULAR`/`REFERRED`). Depende de `T012`. (`FR-004`, `FR-007`, `FR-008`, `FR-014`, `NFR-002`, `NFR-006`)
- [ ] T017 [US3] [GREEN] Implementar servicio administrativo `apps/api/src/modules/hospital-records/hospital-record-admin.service.ts` para `createSyntheticHospitalRecord`, `lookupSyntheticHospitalRecord`, `getAdminHospitalRecord`, `correctSyntheticHospitalRecord` y `listHospitalRecordCorrections`, aplicando el orden exacto de bloqueos (`pg_advisory_xact_lock` → `digital_accounts` → `sessions`/RBAC → `hospital_record_scopes FOR SHARE` → `lockSchedulingEstablishment` `FOR UPDATE` → reloj autoritativo post-espera + `authorizeInTransaction` → `hospital_records FOR UPDATE` → `appointment_demo_eligibility FOR UPDATE` → `hospital_record_corrections` → `security_audit_logs`), cuota `hospital_record_lookup` fuera de transacción y consolidación indivisible de auditoría. Depende de `T014`, `T015`, `T016`. (`FR-004`–`008`, `FR-011`, `FR-013`, `NFR-001`, `NFR-002`)
- [ ] T018 [US3] [GREEN] Implementar rutas `apps/api/src/modules/hospital-records/hospital-record-admin.routes.ts` y montar `/api/v1/admin/hospital-records*` en `apps/api/src/app.ts` conservando intacto `apps/api/src/modules/hospital-records/hospital-records.routes.ts` (`POST /admin/hospital-record-links` y `GET /hospital-records/{recordId}`), CSRF centralizado e `Idempotency-Key` obligatoria; verificar `T012`–`T015` en verde. Depende de `T013`, `T017`. (`FR-004`, `FR-006`, `FR-007`, `FR-013`, `NFR-001`, `NFR-002`, `NFR-006`)
- [ ] T019 [P] [US3] [GREEN] Crear cliente tipado `apps/web/src/features/patient-portal/patient-portal.api.ts` sobre `apps/web/src/shared/api/httpClient.ts` para las 8 operaciones de `patient-portal-openapi.yaml`, inyectando `X-CSRF-Token` e `Idempotency-Key` obligatoria en las 3 escrituras y mapeando errores sanitizados (`VERSION_CONFLICT`, `COVERAGE_PERIOD_CONFLICT`, `NO_EFFECTIVE_CHANGE`, `429` con `Retry-After`). Depende de `T011`. (`FR-001`, `FR-004`, `FR-006`, `FR-007`, `FR-009`, `NFR-001`)
- [ ] T020 [US3] [RED] Crear prueba Playwright E2E `apps/web/tests/e2e/spec006-admin-patients.spec.ts` para `E2E-006-03` verificando desde `/admin/pacientes` (con `ADMISION_HRA` + MFA + scopes): alta manual sintética, búsqueda puntual exacta por DNI y por código HRA (sin listado abierto), corrección controlada de nombre y cobertura SIS con motivo obligatorio, comprobación de DNI y código HRA inmutables, paginación del historial de correcciones, aviso comprensible ante límite `429` y bloqueo de acceso a `PACIENTE`. Depende de `T018`, `T019`. (`AC-009`–`013`, `SC-003`, `SC-004`, `SC-006`, `E2E-006-03`)
- [ ] T021 [US3] [GREEN] Implementar vista administrativa `apps/web/src/features/patient-portal/AdminPatientsPage.tsx` (rotulado sintético y aviso explícito de no consulta externa `RF-010`, formulario de alta manual, búsqueda puntual exacta, ficha de procedencia original/última corrección y estado SIS derivado, formulario de corrección controlada con `reasonCode` e historial paginado con `aria-live`/`role="alert"`) y registrar ruta `/admin/pacientes` y enlace condicional para `ADMISION_HRA` en `apps/web/src/app/App.tsx` y `apps/web/src/app/Layout.tsx`; verificar `T020` en verde. Depende de `T020`. (`FR-004`–`008`, `FR-014`, `NFR-003`, `NFR-005`, `AC-009`–`013`, `E2E-006-03`)

**Checkpoint**: US3 completo y verificable de extremo a extremo (`E2E-006-03` + seguridad + concurrencia SIS↔reserva en verde).

---

## Phase 4: User Story 4 (Priority: P1) — Consentimiento opt-in de notificaciones administrativas (`RF-015`)

**Goal**: Permitir exclusivamente al `PACIENTE` autenticado revisar su correo sintético verificado (`SPEC-001`) y otorgar o revocar expresamente su consentimiento opt-in para notificaciones administrativas futuras (`SPEC-007`), de forma auditable, idempotente e independiente de sesiones y conformidades asistidas.

**Independent Test**: Como `PACIENTE` autenticado comprobar estado inicial `granted = false`, activar opt-in sobre correo verificado con `optin-v1`, verificar no-op repetido y revocación sin alterar sesiones/citas/referencias/`AssistanceGrant`, y comprobar rechazo `403` para `ADMISION_HRA`/`ADMIN_SEGURIDAD` y cero envíos en Mailpit.

- [ ] T022 [US4] [RED] Crear pruebas contractuales `apps/api/tests/contract/notification-consent.contract.test.ts` validando con Ajv 2020 `getOwnNotificationConsent` y `updateOwnNotificationConsent` (`granted` por defecto `false`, `deliveryActive: false`, `channel: 'VERIFIED_ACCOUNT_EMAIL'`, rechazo `400` ante `consentVersion` distinta de `'optin-v1'`, `Idempotency-Key` obligatoria, `Idempotency-Replayed: true`, `401`/`403`/`409`). Depende de `T011`. (`FR-009`, `FR-010`, `AC-014`–`016`, `RF-015`)
- [ ] T023 [P] [US4] [RED] Crear pruebas de integración PostgreSQL `apps/api/tests/integration/notification-consent.test.ts` cubriendo: (a) lectura inicial con `PatientNotificationConsent` ausente devolviendo `granted: false`, `version: 0`, `deliveryActive: false` y correo verificado de `SPEC-001`; (b) otorgamiento y revocación registrando `PatientNotificationConsent` (`granted`, `consent_version`, `version`, `granted_at`, `revoked_at`, `updated_at`), fila append-only en `PatientNotificationConsentEvent` (`sequence`, `granted`, `consent_version`, `channel`, `occurred_at`, `correlation_id`) y auditoría `NOTIFICATION_CONSENT_UPDATED`; (c) otorgamiento o revocación repetidos con nueva `Idempotency-Key` y `expectedVersion` vigente devolviendo `200` sin incrementar `version` ni duplicar eventos ni auditoría `SUCCESS`; (d) replay con misma clave devolviendo `Idempotency-Replayed: true`, payload distinto `409 IDEMPOTENCY_CONFLICT` y `expectedVersion` obsoleta `409 VERSION_CONFLICT`; (e) rechazo `403` para `ADMISION_HRA`, `ADMIN_SEGURIDAD` y cuentas no verificadas; (f) independencia total frente a sesiones activas, citas, referencias y `AssistanceGrant` (`SPEC-004`/`SPEC-005`), rollback ante fallo de auditoría y cero correos enviados a Mailpit. Depende de `T011`. (`FR-009`, `FR-010`, `FR-011`, `FR-013`, `NFR-001`, `NFR-002`, `AC-014`–`016`, `AC-018`, `SC-005`, `SC-006`, `RF-015`)
- [ ] T024 [US4] [GREEN] Implementar `apps/api/src/modules/patient-portal/notification-consent.service.ts` imponiendo rol `PACIENTE`, `notification_consent:read_own`/`manage_own`, constante de servidor `CURRENT_CONSENT_VERSION = 'optin-v1'`, validación de `expectedVersion`, no-op limpio ante estado repetido, eventos append-only, auditoría indivisible, `deliveryActive = false` y la función/frontera de revalidación para `SPEC-007` (`granted = true`, cuenta `ACTIVE` y `contact_verified_at IS NOT NULL`). Depende de `T022`, `T023`. (`FR-009`, `FR-010`, `FR-013`, `NFR-002`)
- [ ] T025 [US4] [GREEN] Crear `apps/api/src/modules/patient-portal/patient-portal.routes.ts` montando `GET/PUT /api/v1/patient-portal/notification-consent` y registrar el router en `apps/api/src/app.ts`; verificar `T022`–`T023` en verde. Depende de `T018`, `T024`. (`FR-009`, `FR-010`, `FR-013`)
- [ ] T026 [US4] [RED] Crear prueba Playwright E2E `apps/web/tests/e2e/spec006-notification-consent.spec.ts` para `E2E-006-02` comprobando opt-in desactivado por defecto sobre el correo verificado de la cuenta, otorgamiento expreso, persistencia tras recarga, revocación sin afectar sesión/citas/conformidades asistidas, aviso claro de que el envío automático corresponde a `SPEC-007` y separación visual/textual respecto del correo de acceso (`SPEC-001`) y las conformidades de asistencia (`SPEC-004`/`005`). Depende de `T019`, `T025`. (`AC-014`–`016`, `SC-005`, `SC-006`, `E2E-006-02`)
- [ ] T027 [US4] [GREEN] Implementar componente accesible `apps/web/src/features/patient-portal/NotificationConsentPanel.tsx` (estado nunca preseleccionado, correo verificado de solo lectura, control explícito de otorgar/revocar con `Idempotency-Key`, historial reciente y separación clara respecto de recuperación de cuenta y conformidades asistidas) e integrarlo en ruta verificable para validar `T026` en verde. Depende de `T026`. (`FR-009`, `FR-010`, `FR-014`, `NFR-005`, `AC-014`–`016`, `E2E-006-02`)

**Checkpoint**: US4 completo y verificable independientemente (`E2E-006-02` + integración opt-in en verde).

---

## Phase 5: User Story 1 (Priority: P1 — MVP del titular) — Portal unificado del paciente y perfil propio (`RF-011`, `RF-014`)

**Goal**: Entregar el portal unificado `/mi-portal` respaldado por `GET /api/v1/patient-portal/summary` en transacción `REPEATABLE READ`, con autorización estricta por rol `PACIENTE` y permiso por recurso, derivación de estado SIS desde `appointment_demo_eligibility`, reutilización de `inspectReferralScheduling` y modo limitado claro para cuentas verificadas sin vínculo.

**Independent Test**: Ingresar a `/mi-portal` con `pacienteA` vinculado (sin UUID manual) comprobando perfil, DNI enmascarado, procedencia/momento, cobertura SIS derivada, resumen coherente y conciliación `PENDING_VERIFICATION`; ingresar con cuenta verificada sin vínculo comprobando modo limitado sin autovinculación; verificar `403` para `ADMISION_HRA`/`ADMIN_SEGURIDAD` y ante permisos revocados.

- [ ] T028 [US1] [RED] Crear pruebas contractuales `apps/api/tests/contract/patient-portal-summary.contract.test.ts` validando con Ajv 2020 `getPatientPortalSummary` (`GET /api/v1/patient-portal/summary`) para titular vinculado (`hospitalRecord`, `sisCoverage`, `dataSource`, `lastCorrectionSource`, `appointments`, `referrals`, `pendingVerificationReferralsCount`, `acceptedWithoutAppointmentCount`, `notificationConsent`), titular verificado sin vínculo (`linked: false`, `hospitalRecord: null`, guía de vinculación), headers `Cache-Control: no-store` y `X-Correlation-Id`, y respuestas `401`/`403`. Depende de `T011`. (`FR-001`, `FR-002`, `FR-003`, `FR-008`, `AC-001`–`004`)
- [ ] T029 [P] [US1] [RED] Crear pruebas de integración PostgreSQL `apps/api/tests/integration/patient-portal-summary.test.ts` cubriendo: (a) proyección automática propia de `pacienteA` sin UUID, con DNI enmascarado, `HospitalRecord.data_source`, `data_recorded_at`, `last_correction_source`, `last_corrected_at` y estado SIS derivado exclusivamente desde `appointment_demo_eligibility` (`SIS_SIMULATED_ELIGIBLE`, `SIS_UNVERIFIED`, `SIS_SIMULATED_INELIGIBLE`); (b) cuenta verificada sin vínculo devolviendo `linked: false` sin autovinculación ni fuga de registros; (c) autorización estricta (`OBS-006-04`): `ADMISION_HRA` y `ADMIN_SEGURIDAD` reciben `403` pese a poseer `digital_account:read_own`; revocar individualmente `hospital_record:read_own_linked`, `appointment:read_own`, `referral:read_own` o `notification_consent:read_own` devuelve `403` fail-closed sin ampliar permisos; sesión expirada/revocada/no verificada devuelve `401`/`403`; aislamiento total entre `pacienteA` y `pacienteB`; (d) consistencia de instantánea `REPEATABLE READ` (con reintento acotado ante `40001`/`P2034`); (e) conciliación reutilizando `inspectReferralScheduling` (`apps/api/src/modules/referrals/referral-own.service.ts`): intento `PENDING` o evidencia incompatible proyecta `programming: 'PENDING_VERIFICATION'`, `appointmentId: null`, `ticketId: null`, incrementa `pendingVerificationReferralsCount` y se excluye de `acceptedWithoutAppointmentCount`. Depende de `T011`. (`FR-001`–`003`, `FR-008`, `FR-013`, `NFR-001`, `NFR-006`, `AC-001`–`004`, `SC-001`, `SC-004`, `RF-011`, `RF-014`)
- [ ] T030 [US1] [GREEN] Implementar `apps/api/src/modules/patient-portal/patient-portal-summary.service.ts` ejecutando en `Prisma.TransactionIsolationLevel.RepeatableRead` (máximo 1 reintento ante `40001`/`P2034`), validando rol `PACIENTE`, cuenta activa/verificada, ámbito HRA y permisos exactos por recurso proyectado, reutilizando `hospital-record-sis.ts`, consultas propias de `appointments`, `inspectReferralScheduling`/`projectOwn` de `referrals` y `notification-consent.service.ts`. Depende de `T016`, `T024`, `T028`, `T029`. (`FR-001`–`003`, `FR-008`, `FR-013`, `NFR-001`, `NFR-006`)
- [ ] T031 [US1] [GREEN] Registrar `GET /api/v1/patient-portal/summary` en `apps/api/src/modules/patient-portal/patient-portal.routes.ts`; verificar `T028`–`T029` en verde. Depende de `T025`, `T030`. (`FR-001`–`003`, `FR-008`, `NFR-001`)
- [ ] T032 [US1] [RED] Crear prueba Playwright E2E `apps/web/tests/e2e/spec006-patient-portal.spec.ts` para `E2E-006-01` cubriendo: ingreso de `pacienteA` vinculado a `/mi-portal` sin UUID (perfil, DNI enmascarado, procedencia/momento `RF-011`, estado SIS derivado `RF-014` con advertencia no oficial, rotulado sintético HRA), cuenta verificada sin vínculo en modo limitado con guía hacia Admisión HRA (sin autovinculación y con acceso a `/catalogos`), redirección/aviso comprensible ante sesión no autenticada o expirada (`AC-004`), y aislamiento frente a `pacienteB`. Depende de `T027`, `T031`. (`AC-001`–`004`, `SC-001`, `SC-004`, `SC-006`, `E2E-006-01`)
- [ ] T033 [US1] [GREEN] Implementar `apps/web/src/features/patient-portal/PatientPortalPage.tsx` (integrando `NotificationConsentPanel`, estados explícitos de carga, vinculado, sin vínculo, vacíos, error sanitizado y sesión expirada, más rotulado sintético HRA), registrar `/mi-portal` y enlace «Mi portal» condicional para `PACIENTE` en `apps/web/src/app/App.tsx` y `apps/web/src/app/Layout.tsx`, y añadir CTA guiado no disruptivo hacia `/mi-portal` en `apps/web/src/features/auth/MyHospitalRecordPage.tsx` preservando `SPEC-001`; verificar `T032` en verde. Depende de `T021`, `T032`. (`FR-001`–`003`, `FR-008`, `FR-012`, `FR-014`, `NFR-003`, `NFR-005`, `NFR-006`, `AC-001`–`004`, `E2E-006-01`)

**Checkpoint**: MVP del titular (`/mi-portal` + `E2E-006-01` + `E2E-006-02` + `E2E-006-03`) funcional y verificado.

---

## Phase 6: User Story 2 (Priority: P1) — Trámites propios integrados y preservación de D4 `E2E-01`–`03` (`RF-034`)

**Goal**: Integrar en `/mi-portal` los accesos directos, estados comprensibles y estados vacíos hacia las capacidades existentes de `SPEC-002`–`005` sin duplicar motores de negocio, preservando expresamente los escenarios originales de D4 `E2E-01`, `E2E-02` y `E2E-03`.

**Independent Test**: Recorrer desde `/mi-portal` especialidades activas (`E2E-01`), reserva SIS con ticket (`E2E-02`), reserva particular con condición de prueba (`E2E-03`), historial propio de citas (`RF-034`), afectaciones y referencias propias diferenciando «Referencia aceptada» de «Cita confirmada».

- [ ] T034 [US2] [RED] Crear prueba Playwright E2E `apps/web/tests/e2e/spec006-patient-journeys.spec.ts` cubriendo explícitamente: (a) **`E2E-01`** (D4): `PACIENTE` inicia sesión, accede a `/mi-portal` y navega al listado accesible de especialidades activas (`/catalogos`); (b) **`E2E-02`** (D4): paciente SIS sintético elegible reserva un cupo habilitado desde `/mi-portal` → `/disponibilidad` → `/reservar`, verificando ticket vigente y estado confirmado coherente con `appointment_demo_eligibility`; (c) **`E2E-03`** (D4): paciente particular selecciona modalidad y reserva un cupo con tarifa/condición de prueba marcada (sin afirmar cobro) y estado confirmado coherente; (d) historial propio de citas (`RF-034`), tickets, avisos de afectación, referencias propias con etiquetas claras diferenciando referencia aceptada sin cita, programación pendiente de comprobación (`PENDING_VERIFICATION`) y cita confirmada, más estados vacíos orientados a acción (`AC-005`–`008`). Depende de `T033`. (`FR-001`, `FR-012`, `NFR-006`, `AC-005`–`008`, `SC-002`, `SC-006`, `RF-034`, `E2E-01`, `E2E-02`, `E2E-03`)
- [ ] T035 [US2] [GREEN] Crear módulo de etiquetas claras `apps/web/src/features/patient-portal/portal-status-labels.ts` y completar en `apps/web/src/features/patient-portal/PatientPortalPage.tsx` los accesos directos hacia `/catalogos`, `/disponibilidad`, `/reservar`, `/mis-citas` y `/mis-referencias`, las tarjetas de citas próximas/afectaciones/referencias con distinción explícita entre referencia aceptada y cita confirmada y los estados vacíos sin duplicar rutas ni reglas de `SPEC-002`–`005`; verificar `T034` en verde. Depende de `T034`. (`FR-001`, `FR-012`, `FR-014`, `NFR-005`, `NFR-006`, `AC-005`–`008`, `E2E-01`–`03`)
- [ ] T036 [US2] [VERIFICATION] Ejecutar regresión backend de integración sobre `apps/api/tests/integration/appointments-*.test.ts`, `apps/api/tests/integration/referrals-*.test.ts`, `apps/api/tests/integration/spec002-catalogs.integration.test.ts` y `apps/api/tests/integration/patient-portal-summary.test.ts`, confirmando 0 motores duplicados y 0 regresiones sobre `SPEC-002`–`005`. Depende de `T035`. (`FR-001`, `NFR-006`, `SC-002`, `SC-006`)

**Checkpoint**: `E2E-01`, `E2E-02`, `E2E-03` y la integración del portal con `SPEC-002`–`005` verificados sin duplicación.

---

## Phase 7: User Story 5 (Priority: P2) — Acceso asistido acotado y trazabilidad diferenciada

**Goal**: Garantizar la cohesión y límites estrictos del acceso asistido de `ADMISION_HRA` (alta/lookup/corrección + vinculación `SPEC-001` + reserva asistida `SPEC-004`/`005` únicamente con conformidad vigente), con atribución diferenciada actor/titular y controles separados para el titular.

**Independent Test**: Comprobar que `ADMISION_HRA` con MFA puede asistir únicamente dentro de sus permisos y con conformidad vigente del titular (`E2E-006-04`), queda bloqueado sin conformidad/MFA/permiso, nunca puede alterar el opt-in `RF-015` y que el titular gestiona sus conformidades temporales por separado desde `/mi-portal`.

- [ ] T037 [US5] [RED] Crear pruebas de integración `apps/api/tests/integration/patient-portal-assisted.test.ts` y Playwright E2E `apps/web/tests/e2e/spec006-assisted-access.spec.ts` (`E2E-006-04`) verificando: (a) flujo asistido completo acotado (`ADMISION_HRA` con MFA: alta manual → vinculación `SPEC-001` → trámite asistido en `SPEC-004`/`005` únicamente tras conformidad vigente del titular); (b) denegación y auditoría cuando falta conformidad, está revocada/expirada o falta MFA/permiso/scope; (c) prohibición de suplantar al titular, alterar `PUT /patient-portal/notification-consent` o abrir directorios masivos; (d) atribución diferenciada entre actor ejecutante y titular beneficiario en `security_audit_logs`; (e) acceso claro desde `/mi-portal` a los controles de conformidades temporales (`SPEC-004`/`005`) diferenciados del opt-in de notificaciones. Depende de `T021`, `T035`. (`FR-010`, `FR-011`, `FR-013`, `NFR-001`, `AC-017`–`019`, `SC-004`, `SC-005`, `E2E-006-04`)
- [ ] T038 [US5] [GREEN] Integrar enlaces contextuales acotados en `apps/web/src/features/patient-portal/AdminPatientsPage.tsx` (hacia `/admin/account-access`, `/admin/citas` y `/admin/referencias/conformidades` sin duplicar lógica) y sección diferenciada de conformidades puntuales temporales en `apps/web/src/features/patient-portal/PatientPortalPage.tsx` (separada visual y textualmente de `NotificationConsentPanel`, enlazando a los controles de `SPEC-004`/`005`); verificar `T037` en verde. Depende de `T037`. (`FR-010`, `FR-011`, `NFR-005`, `NFR-006`, `AC-017`–`019`, `E2E-006-04`)
- [ ] T039 [US5] [VERIFICATION] Confirmar en verde `apps/api/tests/integration/us4-rbac-object-authz.integration.test.ts`, `apps/api/tests/integration/appointments-assistance.test.ts`, `apps/api/tests/integration/referrals-scheduling.test.ts` y `apps/api/tests/integration/patient-portal-assisted.test.ts`. Depende de `T038`. (`FR-011`, `NFR-001`, `NFR-006`, `SC-004`)

**Checkpoint**: Acceso asistido acotado (`US5`, `E2E-006-04`) validado sin debilitar RBAC, MFA ni conformidades.

---

## Phase 8: User Story 6 (Priority: P1) — Accesibilidad WCAG 2.2 AA, reflujo 320 CSS px y rotulado sintético

**Goal**: Verificar cumplimiento automatizado de WCAG 2.2 AA en todas las vistas nuevas e integradas de `SPEC-006` en escritorio (`1280×800`), móvil (`360×800`) y reflujo específico a `320 CSS px`, más la componente técnica automatizada del protocolo `SC-001` (`T_http_summary` y `T_portal_ready`).

**Independent Test**: Ejecutar Playwright + `@axe-core/playwright` (`wcag2a`, `wcag2aa`, `wcag21aa`, `wcag22aa`) y recorrido por teclado en `/mi-portal` y `/admin/pacientes` en escritorio, `360 CSS px` y reflujo `320 CSS px`, verificando 0 violaciones y midiendo `T_http_summary` y `T_portal_ready` (`N = 20`) por separado de `T_humano_SC001`.

- [ ] T040 [US6] [RED] Crear suite Playwright + `@axe-core/playwright` `apps/web/tests/e2e/spec006-accessibility.spec.ts` validando `/mi-portal` (vinculado, sin vínculo, vacío, error) y `/admin/pacientes` (alta, lookup, corrección, historial) en escritorio (`1280×800`), móvil (`360×800`) y comprobación específica de reflujo a `320 CSS px` (criterio WCAG 2.2 AA 1.4.10: sin desplazamiento horizontal innecesario ni pérdida de contenido), navegación íntegra por teclado con foco visible, jerarquía de encabezados, `aria-live`/`role="alert"`, rotulado sintético comprensible sin color y sin pretensión oficial HRA (`AC-020`–`021`), además de la medición técnica automatizada planificada de `SC-001` (`N = 20` ejecuciones registrando `T_http_summary` y `T_portal_ready` por separado, sin sustituir `T_humano_SC001`). Depende de `T038`. (`FR-012`, `FR-014`, `NFR-003`, `NFR-004`, `NFR-005`, `AC-020`–`021`, `SC-001`, `SC-006`, `SC-007`)
- [ ] T041 [US6] [GREEN] Corregir cualquier hallazgo de accesibilidad, foco, etiquetas, asociación `aria-describedby`, anuncios `aria-live`, apilamiento responsivo en `360 CSS px` y reflujo en `320 CSS px`, contraste o rotulado sintético en `apps/web/src/features/patient-portal/PatientPortalPage.tsx`, `NotificationConsentPanel.tsx`, `AdminPatientsPage.tsx` y `apps/web/src/app/Layout.tsx` (sin rediseñar módulos globales ajenos a `SPEC-006`); verificar `T040` con 0 violaciones WCAG 2.2 AA. Depende de `T040`. (`FR-014`, `NFR-004`, `NFR-005`, `AC-020`–`021`, `SC-007`)
- [ ] T042 [US6] [VERIFICATION] Ejecutar en conjunto `apps/web/tests/e2e/accessibility-wcag22.spec.ts`, `apps/web/tests/e2e/spec005-referral-accessibility.spec.ts` y `apps/web/tests/e2e/spec006-accessibility.spec.ts` confirmando 0 regresiones de accesibilidad en el sistema. Depende de `T041`. (`NFR-004`, `NFR-006`, `SC-007`)

**Checkpoint**: Accesibilidad automatizada WCAG 2.2 AA, reflujo `320 CSS px` y mediciones técnicas `SC-001` en verde.

---

## Phase 9: Integración transversal y validación acumulada

**Propósito**: Ejecutar la matriz completa de regresión acumulada (`SPEC-001`–`SPEC-006`), validar ambos caminos de migración y verificar el respeto estricto a fronteras de alcance y riesgos residuales.

- [ ] T043 Validar ambos caminos de base de datos sobre instancias PostgreSQL TEST aisladas: (a) instalación limpia (`npm ci`, `npm run db:generate`, `prisma migrate deploy` `0001`–`0017`, doble `npm run db:seed:synthetic`) y (b) upgrade sobre base poblada `0001`–`0015` con semilla base + registro previo no sembrado + par mixto + fixtures heredadas (`HRA-SYN-PAGE-*`, `HRA-SYN-K6-*`, `HRA-SYN-999`), confirmando checksums intactos de `0001`–`0015` y siembra no destructiva tras corrección administrativa. Depende de `T036`, `T039`, `T042`. (`NFR-002`, `NFR-003`, `NFR-006`, `SC-003`, `SC-006`)
- [ ] T044 Ejecutar puerta integral de calidad y regresión acumulada en el workspace: `npm run lint`, `npm run typecheck`, `npm run build`, suite backend Vitest completa (197 pruebas base + todas las pruebas unitarias, contractuales Ajv 2020 sobre las 93 operaciones acumuladas e integración PostgreSQL de `SPEC-006`), suite Playwright E2E completa (21 pruebas base + todas las specs de `SPEC-006` cubriendo `E2E-01`–`03` y `E2E-006-01`–`04`), `scripts/dev/verify-spec001.ps1` y `git diff --check`. Depende de `T043`. (`NFR-001`–`006`, `SC-001`–`007`, `E2E-01`–`03`, `E2E-006-01`–`04`)
- [ ] T045 Verificar disciplina de alcance y registro de riesgos residuales: confirmar `package-lock.json` sin nuevas dependencias, cero nuevas variables `.env` obligatorias, cero código o llamadas de `SPEC-007` (envío de notificaciones), `SPEC-008` (reportes), `SPEC-009` (Redis), `SPEC-010` (despliegue público), `SPEC-011` (FastAPI/API Perú) o `SPEC-012` (chatbot), y preservación documentada de riesgos residuales conocidos (Prisma–Effect `GHSA-7589-6fvf-x4pw`, contención extrema `SPEC-005` p95 12 301,73 ms, `OBS-005-12`–`15`, aviso Node.js 20 en GitHub Actions y ausencia local de DOCX D1–D5). Depende de `T044`. (`FR-005`, `FR-014`, `NFR-003`, `NFR-006`, `SC-006`)

---

## Phase 10: Revisión humana compacta única

**Propósito**: Ejecutar la única revisión manual planificada al cierre de Implement para cerrar con evidencia real las componentes humanas de `SC-001` y `SC-007` sin presentar estimaciones como resultados.

- [ ] T046 Ejecutar la única revisión humana compacta al cierre de Implement sobre `/mi-portal` y `/admin/pacientes` en entorno local sintético: (a) recorridos esenciales por teclado y Narrador de Windows en escritorio y a `360 CSS px` (foco visible, etiquetas, anuncios `aria-live`/`role="alert"`, contraste y rotulado sintético); (b) comprobación específica de reflujo a `320 CSS px` (WCAG 2.2 AA 1.4.10); (c) 2 recorridos humanos cronometrados externamente midiendo `T_humano_SC001 < 15 s` separado de `T_http_summary` y `T_portal_ready`. Consignar navegador, versión, viewport, operador sintético, fecha/hora y resultados reales en `specs/006-patient-portal/quickstart.md`. Depende de `T045`. (`NFR-004`, `AC-020`–`021`, `SC-001`, `SC-007`)

---

## Phase 11: Consolidación final y convergencia

**Propósito**: Documentar evidencia real verificable, comprobar convergencia total contra la especificación y preparar la rama `006-patient-portal` para auditoría previa a PR sin modificar `main`.

- [ ] T047 Actualizar `specs/006-patient-portal/quickstart.md` con la evidencia real ejecutada (migraciones `0016`–`0017`, conteos reales de pruebas backend/E2E/operaciones, métricas separadas `T_http_summary`/`T_portal_ready`/`T_humano_SC001`, resultados WCAG 2.2 AA escritorio/360 px/reflujo 320 px y riesgos residuales preservados) y confirmar que `specs/006-patient-portal/checklists/requirements.md` permanece `16/16`. Depende de `T046`. (`SC-001`–`007`, `NFR-004`, `NFR-006`)
- [ ] T048 Ejecutar evaluación de convergencia (`/speckit-converge`) verificando cero brechas entre `specs/006-patient-portal/spec.md`, `plan.md`, `data-model.md`, `contracts/patient-portal-openapi.yaml`, `tasks.md` y el código implementado; confirmar `git diff --check` limpio, commits individuales Conventional Commits publicados en `006-patient-portal`, CI de GitHub Actions en verde y `main` intacta en `4f0b9f4a22f794febaed38ce5c5c0d2242878b39`. Depende de `T047`. (`NFR-006`, `SC-001`–`007`)

---

## Dependencies & Execution Order

### Dependencias por fase

- **Phase 1 (Setup: `T001`–`T002`)**: Sin prerrequisitos de código; desbloquea Phase 2.
- **Phase 2 (Foundational: `T003`–`T011`)**: Bloquea todas las historias de usuario; termina en `T011`.
- **Phase 3 (`US3`: `T012`–`T021`)**: Produce `hospital-record-sis.ts` (reutilizado en `T030`), `patient-portal.api.ts` (reutilizado en `T026`/`T032`), montaje base en `app.ts` (`T018`, antes de `T025`) y `/admin/pacientes` (`T021`, antes de `T033` en `App.tsx`/`Layout.tsx`).
- **Phase 4 (`US4`: `T022`–`T027`)**: Sus tests RED (`T022`–`T023`) y servicio (`T024`) pueden prepararse inmediatamente tras `T011`; el montaje en `app.ts` (`T025`) espera `T018` para evitar colisiones de archivo. Produce `notification-consent.service.ts` y `NotificationConsentPanel.tsx`, consumidos en Phase 5 (`T030`, `T032`, `T033`).
- **Phase 5 (`US1` — MVP titular: `T028`–`T033`)**: Sus tests RED (`T028`–`T029`) dependen solo de `T011`; `T030` reutiliza `T016` y `T024`; `T031` extiende `patient-portal.routes.ts` tras `T025`; `T033` extiende `App.tsx`/`Layout.tsx` tras `T021`.
- **Phase 6 (`US2`: `T034`–`T036`)**: Depende de `T033` (`/mi-portal` operativo).
- **Phase 7 (`US5`: `T037`–`T039`)**: Depende de `T021` (`/admin/pacientes`) y `T035` (`/mi-portal` con trámites).
- **Phase 8 (`US6`: `T040`–`T042`)**: Depende de `T038` (todas las vistas de `SPEC-006` ensambladas).
- **Phase 9–11 (`T043`–`T048`)**: Secuenciales al cierre: validación acumulada → revisión humana compacta única → consolidación y convergencia.

### Verificación de aciclicidad y paralelismo (`[P]`)

- **Grafo acíclico (0 ciclos)**: Toda dependencia `Depende de Txxx` apunta estrictamente a un identificador anterior (`xxx < actual`).
- **Lotes paralelos seguros (archivos estrictamente disjuntos)**:
  - Tras `T002`: `T003`, `T004` `[P]` y `T005` `[P]`.
  - Tras `T006`: `T007`, `T008` `[P]`, `T009` `[P]` y `T010` `[P]`.
  - Tras `T011`: `T012`, `T013` `[P]`, `T014` `[P]`, `T015` `[P]`, `T019` `[P]`, `T022` (y `T023` `[P]`), `T028` (y `T029` `[P]`).
- **Archivos compartidos serializados deliberadamente (sin `[P]`)**:
  - `apps/api/src/app.ts`: `T018` → `T025`.
  - `apps/api/src/modules/patient-portal/patient-portal.routes.ts`: `T025` → `T031`.
  - `apps/web/src/app/App.tsx` y `apps/web/src/app/Layout.tsx`: `T021` → `T033` → `T041`.
  - `apps/web/src/features/patient-portal/PatientPortalPage.tsx`: `T033` → `T035` → `T038` → `T041`.
  - `apps/web/src/features/patient-portal/AdminPatientsPage.tsx`: `T021` → `T038` → `T041`.

---

## Implementation Strategy (Incrementos atómicos y MVP)

1. **Bloque Fundacional (`T001`–`T011`)**: Migraciones `0016`–`0017`, semilla no destructiva, RBAC, auditoría, anti-abuso compartido, redacción de logs y contrato OpenAPI.
2. **Bloque `US3` (`T012`–`T021`)**: Alta manual, lookup protegido, corrección controlada y `/admin/pacientes` (`E2E-006-03`).
3. **Bloque `US4` (`T022`–`T027`)**: Consentimiento opt-in `RF-015` (`E2E-006-02`).
4. **Bloque `US1` — MVP del titular (`T028`–`T033`)**: `GET /patient-portal/summary` en `REPEATABLE READ` + `/mi-portal` (`E2E-006-01`).
5. **Bloques `US2`, `US5` y `US6` (`T034`–`T042`)**: Trámites propios integrados + `E2E-01`–`03`, acceso asistido acotado (`E2E-006-04`) y accesibilidad WCAG 2.2 AA + reflujo `320 CSS px`.
6. **Cierre (`T043`–`T048`)**: Regresión acumulada limpia + upgrade, revisión humana compacta única (`SC-001` + `SC-007`), evidencia real en `quickstart.md` y `/speckit-converge`.

Cada incremento debe registrarse en commits individuales, atómicos y con Conventional Commits sobre `006-patient-portal`, sin integrar en `main` sin autorización humana.

---

## Matriz completa de trazabilidad (`SPEC-006`)

### 1. Requisitos funcionales (`FR-001`–`FR-014`) y origen D4 (`RF-009`–`RF-015`, `RF-034`)

| Requisito | Origen D4 | Tareas que lo cubren |
| --- | --- | --- |
| `FR-001` | Portal, `RF-034` | `T019`, `T028`, `T029`, `T030`, `T031`, `T033`, `T034`, `T035`, `T036` |
| `FR-002` | `RF-011`, `RF-014` | `T028`, `T029`, `T030`, `T031`, `T033` |
| `FR-003` | `SPEC-001` (Clarify A) | `T028`, `T029`, `T030`, `T031`, `T033` |
| `FR-004` | `RF-009`, `RF-011`, `RF-014` | `T003`, `T006`, `T007`, `T012`, `T013`, `T014`, `T016`, `T017`, `T018`, `T019`, `T021` |
| `FR-005` | `RF-010`, `RF-011` (frontera `SPEC-011`) | `T001`, `T014`, `T017`, `T021`, `T045` |
| `FR-006` | `RF-012` | `T004`, `T005`, `T009`, `T012`, `T013`, `T015`, `T017`, `T018`, `T019`, `T021` |
| `FR-007` | `RF-013`, `RF-011` (Clarify A) | `T003`, `T005`, `T006`, `T012`, `T013`, `T014`, `T016`, `T017`, `T018`, `T019`, `T021` |
| `FR-008` | `RF-014`, `SPEC-004` | `T012`, `T013`, `T014`, `T016`, `T017`, `T021`, `T028`, `T029`, `T030`, `T031`, `T033` |
| `FR-009` | `RF-015` (Clarify A) | `T003`, `T005`, `T006`, `T019`, `T022`, `T023`, `T024`, `T025`, `T027` |
| `FR-010` | `RF-015`, `SPEC-004`/`005` | `T022`, `T023`, `T024`, `T025`, `T027`, `T037`, `T038` |
| `FR-011` | Acceso asistido | `T007`, `T008`, `T015`, `T017`, `T023`, `T037`, `T038`, `T039` |
| `FR-012` | `RF-034`, `SPEC-002`–`005` | `T033`, `T034`, `T035`, `T040` |
| `FR-013` | Constitución IV, auditoría | `T004`, `T005`, `T006`, `T008`, `T009`, `T010`, `T014`, `T015`, `T017`, `T018`, `T023`, `T024`, `T025`, `T029`, `T030`, `T037` |
| `FR-014` | Constitución I y VI (sintético) | `T002`, `T003`, `T007`, `T012`, `T014`, `T016`, `T021`, `T027`, `T033`, `T035`, `T040`, `T041`, `T045` |

### 2. Requisitos no funcionales (`NFR-001`–`NFR-006`)

| NFR | Tareas que lo cubren |
| --- | --- |
| `NFR-001` | `T004`, `T008`, `T009`, `T011`, `T015`, `T017`, `T018`, `T019`, `T023`, `T029`, `T030`, `T031`, `T037`, `T039`, `T044` |
| `NFR-002` | `T003`, `T005`, `T006`, `T007`, `T011`, `T014`, `T016`, `T017`, `T018`, `T023`, `T024`, `T043`, `T044` |
| `NFR-003` | `T002`, `T003`, `T006`, `T021`, `T033`, `T040`, `T043`, `T044`, `T045` |
| `NFR-004` | `T040`, `T041`, `T042`, `T044`, `T046`, `T047` |
| `NFR-005` | `T010`, `T021`, `T027`, `T033`, `T035`, `T038`, `T040`, `T041`, `T044` |
| `NFR-006` | `T001`, `T003`, `T005`, `T007`, `T010`, `T011`, `T016`, `T018`, `T029`, `T030`, `T033`, `T034`, `T035`, `T036`, `T038`, `T039`, `T042`, `T043`, `T044`, `T045`, `T047`, `T048` |

### 3. Escenarios de aceptación (`AC-001`–`AC-021`), criterios de éxito (`SC-001`–`SC-007`) y escenarios E2E (`E2E-01`–`03`, `E2E-006-01`–`04`)

| Identificador | Tareas verificadoras |
| --- | --- |
| `AC-001`, `AC-002`, `AC-003`, `AC-004` | `T028`, `T029`, `T032`, `T033` |
| `AC-005`, `AC-006`, `AC-007`, `AC-008` | `T034`, `T035` |
| `AC-009`, `AC-010`, `AC-011`, `AC-012` | `T013`, `T014`, `T020`, `T021` |
| `AC-013` | `T013`, `T015`, `T020`, `T021` |
| `AC-014`, `AC-015`, `AC-016` | `T022`, `T023`, `T026`, `T027` |
| `AC-017`, `AC-018`, `AC-019` | `T023` (`AC-018`), `T037`, `T038` |
| `AC-020`, `AC-021` | `T040`, `T041`, `T046` |
| `SC-001` | `T029`, `T032`, `T040` (técnico), `T044`, `T046` (humano < 15 s), `T047`, `T048` |
| `SC-002` | `T034`, `T036`, `T044`, `T047`, `T048` |
| `SC-003` | `T014`, `T020`, `T043`, `T044`, `T047`, `T048` |
| `SC-004` | `T015`, `T020`, `T029`, `T032`, `T037`, `T039`, `T044`, `T047`, `T048` |
| `SC-005` | `T023`, `T026`, `T037`, `T044`, `T047`, `T048` |
| `SC-006` | `T001`, `T014`, `T020`, `T023`, `T026`, `T032`, `T034`, `T036`, `T040`, `T043`, `T044`, `T045`, `T047`, `T048` |
| `SC-007` | `T040`, `T041`, `T042`, `T044`, `T046`, `T047`, `T048` |
| `E2E-01`, `E2E-02`, `E2E-03` *(D4)* | `T034`, `T035`, `T044` |
| `E2E-006-01` | `T032`, `T033`, `T044` |
| `E2E-006-02` | `T026`, `T027`, `T044` |
| `E2E-006-03` | `T020`, `T021`, `T044` |
| `E2E-006-04` | `T037`, `T038`, `T044` |

### 4. Operaciones OpenAPI 3.1.1 (`8` nuevas → `93` acumuladas)

| `operationId` | Método y ruta | Contrato / Integración / Implementación / UI-E2E |
| --- | --- | --- |
| `getPatientPortalSummary` | `GET /api/v1/patient-portal/summary` | `T005`, `T028`, `T029`, `T030`, `T031`, `T019`, `T032`, `T033` |
| `getOwnNotificationConsent` | `GET /api/v1/patient-portal/notification-consent` | `T005`, `T022`, `T023`, `T024`, `T025`, `T019`, `T026`, `T027` |
| `updateOwnNotificationConsent` | `PUT /api/v1/patient-portal/notification-consent` | `T005`, `T022`, `T023`, `T024`, `T025`, `T019`, `T026`, `T027` |
| `createSyntheticHospitalRecord` | `POST /api/v1/admin/hospital-records` | `T005`, `T013`, `T014`, `T016`, `T017`, `T018`, `T019`, `T020`, `T021` |
| `lookupSyntheticHospitalRecord` | `POST /api/v1/admin/hospital-records/lookup` | `T005`, `T013`, `T015`, `T017`, `T018`, `T019`, `T020`, `T021` |
| `getAdminHospitalRecord` | `GET /api/v1/admin/hospital-records/{recordId}` | `T005`, `T013`, `T015`, `T017`, `T018`, `T019`, `T020`, `T021` |
| `correctSyntheticHospitalRecord` | `PATCH /api/v1/admin/hospital-records/{recordId}` | `T005`, `T013`, `T014`, `T016`, `T017`, `T018`, `T019`, `T020`, `T021` |
| `listHospitalRecordCorrections` | `GET /api/v1/admin/hospital-records/{recordId}/corrections` | `T005`, `T013`, `T015`, `T017`, `T018`, `T019`, `T020`, `T021` |
