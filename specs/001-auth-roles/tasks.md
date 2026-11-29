---
description: "Lista de tareas ejecutables para SPEC-001 — Acceso seguro y roles"
---

# Tasks: SPEC-001 — Acceso seguro y roles

**Input**: Design documents from `/specs/001-auth-roles/`

**Prerequisites**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/auth-openapi.yaml](contracts/auth-openapi.yaml), [quickstart.md](quickstart.md)

**Tests**: Incluidas explícitamente por requisito de `SPEC-001` y la constitución (unitarias, integración, contratos OpenAPI 3.1, concurrencia, seguridad, E2E y accesibilidad WCAG 2.2 AA). Dentro de cada historia, las pruebas deben escribirse y fallar antes de implementar el comportamiento correspondiente.

**Organization**: Tareas agrupadas en configuración inicial, fundamentos bloqueantes, historias `US1`–`US6` (incrementos verticales verificables con primer MVP autenticable en `US1 + US2`) y validación transversal. Las restricciones de campos se citan por `Entidad.campo` hacia [data-model.md](data-model.md) sin duplicar sus definiciones; los parámetros numéricos de seguridad se referencian a [research.md](research.md#2-parámetros-canónicos-de-seguridad-fuente-única).

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Ejecutable en paralelo dentro de su ola o subsección (archivos distintos y sin dependencia en tareas incompletas de la misma ola).
- **[Story]**: Etiqueta obligatoria únicamente en fases de historia de usuario (`[US1]`–`[US6]`).
- Todas las tareas especifican rutas exactas del repositorio según [plan.md](plan.md).

## Path Conventions

- Monolito modular en `npm workspaces`: `apps/api/` (Express 5 + TypeScript + Prisma 7), `apps/web/` (React 19 + Vite + TypeScript + Tailwind CSS v4), `docker/`, `scripts/dev/` y `.github/workflows/`.

## Phase 1: Setup (Configuración Inicial)

**Purpose**: Inicializar el monorepo modular, herramientas de calidad, contenedores locales de soporte y CI proporcional a la etapa.

- [X] T001 Inicializar `npm workspaces` (`apps/api`, `apps/web`), `engines >=24.0.0`, TypeScript `strict` y scripts raíz (`lint`, `typecheck`, `build`, `test`) en `package.json`, `tsconfig.base.json`, `apps/api/package.json`, `apps/api/tsconfig.json`, `apps/web/package.json` y `apps/web/tsconfig.json`
- [X] T002 [P] Configurar ESLint, Prettier, Vitest (`apps/api/vitest.config.ts`), Vite + `@tailwindcss/vite` (`apps/web/vite.config.ts`, `apps/web/src/index.css`) y Playwright + `@axe-core/playwright` (`apps/web/playwright.config.ts`)
- [X] T003 [P] Crear entorno Docker Compose con PostgreSQL 16+ y Mailpit (sin Redis, FastAPI ni NGINX) más plantilla sin secretos en `docker/docker-compose.yml` y `.env.example` (incluyendo `TRUST_PROXY=false`)
- [X] T004 [P] Crear scripts PowerShell de arranque/validación local en `scripts/dev/start-local.ps1` y flujo de GitHub Actions proporcional al tipo de cambio (checks documentales en PRs de docs; lint, tipado, build, migraciones y pruebas en código) en `.github/workflows/ci.yml`

---

## Phase 2: Foundational (Fundamentos Bloqueantes)

**Purpose**: Construir el esquema PostgreSQL/Prisma, la auditoría inmutable con correlación, los controles compartidos de seguridad (Argon2id, tokens, TOTP, antiabuso, CSRF ligado a sesión/preautenticación, primitivas de sesión revocable, guardas RBAC/MFA e idempotencia) y la base HTTP/UI antes de iniciar cualquier historia de usuario.

**⚠️ CRITICAL**: Ninguna historia (`US1`–`US6`) puede comenzar antes de completar esta fase.

### Base de datos y configuración

- [X] T005 Definir el esquema Prisma 7 (`apps/api/prisma.config.ts`, `apps/api/prisma/schema.prisma`) y la migración inicial SQL en `apps/api/prisma/migrations/0001_init_auth_roles/migration.sql` incluyendo el trigger `BEFORE UPDATE OR DELETE` append-only sobre `security_audit_logs` y citando las definiciones canónicas en `specs/001-auth-roles/data-model.md` para: `digital_accounts.id`, `digital_accounts.email`, `digital_accounts.password_hash`, `digital_accounts.status`, `digital_accounts.contact_verified_at`, `digital_accounts.mfa_status`, `digital_accounts.created_at`, `digital_accounts.updated_at`, `hospital_records.id`, `hospital_records.synthetic_dni`, `hospital_records.hra_history_code`, `hospital_records.full_name`, `hospital_records.is_synthetic`, `hospital_records.created_at`, `account_hospital_links.id`, `account_hospital_links.account_id`, `account_hospital_links.hospital_record_id`, `account_hospital_links.linked_by_account_id`, `account_hospital_links.reason`, `account_hospital_links.linked_at`, `roles.id`, `roles.code`, `roles.description`, `roles.is_privileged`, `permissions.id`, `permissions.resource`, `permissions.action`, `role_permissions.role_id`, `role_permissions.permission_id`, `account_roles.account_id`, `account_roles.role_id`, `account_roles.assigned_by_account_id`, `account_roles.assigned_at`, `mfa_factors.id`, `mfa_factors.account_id`, `mfa_factors.secret_ciphertext`, `mfa_factors.secret_iv`, `mfa_factors.secret_auth_tag`, `mfa_factors.key_version`, `mfa_factors.last_verified_step`, `mfa_factors.enrolled_at`, `mfa_factors.updated_at`, `sessions.id`, `sessions.account_id`, `sessions.token_hash`, `sessions.auth_level`, `sessions.status`, `sessions.created_at`, `sessions.last_activity_at`, `sessions.idle_expires_at`, `sessions.absolute_expires_at`, `sessions.revoked_at`, `sessions.revoked_reason`, `sessions.ip_address`, `sessions.user_agent`, `one_time_tokens.id`, `one_time_tokens.account_id`, `one_time_tokens.purpose`, `one_time_tokens.token_hash`, `one_time_tokens.expires_at`, `one_time_tokens.consumed_at`, `one_time_tokens.invalidated_at`, `one_time_tokens.created_at`, `security_audit_logs.id`, `security_audit_logs.occurred_at`, `security_audit_logs.correlation_id`, `security_audit_logs.actor_account_id`, `security_audit_logs.action`, `security_audit_logs.target_resource`, `security_audit_logs.target_id`, `security_audit_logs.outcome`, `security_audit_logs.reason_code`, `security_audit_logs.ip_address`, `security_audit_logs.metadata`, `rate_limits.key`, `rate_limits.points`, `rate_limits.expire`, `idempotency_records.idempotency_key`, `idempotency_records.actor_account_id`, `idempotency_records.operation`, `idempotency_records.request_hash`, `idempotency_records.response_status`, `idempotency_records.response_body`, `idempotency_records.expires_at`, `synthetic_outbox.id`, `synthetic_outbox.recipient_email`, `synthetic_outbox.purpose`, `synthetic_outbox.subject`, `synthetic_outbox.payload`, `synthetic_outbox.correlation_id`, `synthetic_outbox.created_at`
- [X] T006 Implementar configuración validada con `zod` (`TRUST_PROXY=false` por defecto, parámetros de `research.md` §2 y bloqueo de `COOKIE_SECURE=false` en producción) en `apps/api/src/config/env.ts` y cliente compartido Prisma 7 (`@prisma/adapter-pg` + `pg` Pool) en `apps/api/src/shared/db/prisma.ts`

### Ola 2A — Servicios base independientes (tras T006)

- [X] T007 [P] Implementar semilla determinista de roles exclusivos del HRA, catálogo de permisos y registros hospitalarios sintéticos (`FR-016`) en `apps/api/prisma/seeds/synthetic.seed.ts`, aplicando las restricciones de `data-model.md` para `roles.code`, `roles.is_privileged`, `permissions.resource`, `permissions.action`, `role_permissions.role_id`, `role_permissions.permission_id`, `hospital_records.synthetic_dni`, `hospital_records.hra_history_code`, `hospital_records.full_name` y `hospital_records.is_synthetic`
- [ ] T008 [P] Implementar observabilidad con `pino` + `pino-http` (redacción de secretos) y propagación de `X-Correlation-Id` vía `AsyncLocalStorage` en `apps/api/src/shared/observability/logger.ts` y `apps/api/src/shared/observability/correlation.ts`, más repositorio append-only `AuditRepository` en `apps/api/src/modules/audit/audit.repository.ts` con escritura en transacción para `SUCCESS` y escritura independiente fuera del rollback para `FAILED`/`DENIED`/`BLOCKED` (`FR-014`, `FR-015`), citando `data-model.md` para `security_audit_logs.correlation_id`, `security_audit_logs.actor_account_id`, `security_audit_logs.action`, `security_audit_logs.target_resource`, `security_audit_logs.target_id`, `security_audit_logs.outcome`, `security_audit_logs.reason_code`, `security_audit_logs.ip_address` y `security_audit_logs.metadata`
- [ ] T009 [P] Implementar utilidades de seguridad sobre bibliotecas maduras en `apps/api/src/shared/security/password.ts` (`argon2` Argon2id, política de contraseña y hash ficticio contra enumeración temporal), `apps/api/src/shared/security/tokens.ts` (tokens opacos 32 bytes + SHA-256 + `timingSafeEqual`) y `apps/api/src/shared/security/totp.ts` (`otpauth` RFC 6238 + cifrado autenticado AES-256-GCM en reposo)

### Ola 2B — Controles dependientes de observabilidad/auditoría y criptografía (tras T008 y T009)

- [ ] T010 Implementar `AbuseProtectionStore` (depende de `T008`) sobre `rate-limiter-flexible` (`RateLimiterPostgres` preparado para futuro intercambio a Redis) con semántica unificada al alcanzar el umbral (`FR-006`, `SC-007`) y auditoría `ABUSE_LIMIT_TRIGGERED` vía `AuditRepository` en `apps/api/src/shared/security/abuse-protection.ts`, citando `data-model.md` para `rate_limits.key`, `rate_limits.points` y `rate_limits.expire`
- [ ] T011 [P] Implementar protección CSRF (depende de `T008`) con `csrf-csrf` + `Origin`/`Sec-Fetch-Site` ligada al contexto de sesión (`getSessionIdentifier`: cookie `HttpOnly` preautenticada `__Host-hra_pre`/`hra_pre` antes del login y cookie de sesión vigente tras autenticarse, con invalidación y renovación tras rotación) y endpoint `GET /api/v1/auth/csrf-token` en `apps/api/src/shared/security/csrf.ts` y `apps/api/src/modules/auth/csrf.routes.ts`
- [ ] T012 [P] Implementar canal sintético controlado `ContactDeliveryPort` (depende de `T008`, `Mailpit` SMTP vía `nodemailer` en desarrollo y `SyntheticOutbox` con `correlationId` en `NODE_ENV=test`) en `apps/api/src/shared/delivery/contact-delivery.ts`, citando `data-model.md` para `synthetic_outbox.recipient_email`, `synthetic_outbox.purpose`, `synthetic_outbox.subject`, `synthetic_outbox.payload` y `synthetic_outbox.correlation_id`
- [ ] T013 [P] Implementar primitivas base de sesiones revocables (depende de `T008` y `T009`: creación, validación de expiración por inactividad/absoluta, rotación y revocación individual o masiva en PostgreSQL) en `apps/api/src/modules/auth/session.service.ts`, citando `data-model.md` para `sessions.account_id`, `sessions.token_hash`, `sessions.auth_level`, `sessions.status`, `sessions.last_activity_at`, `sessions.idle_expires_at`, `sessions.absolute_expires_at`, `sessions.revoked_at`, `sessions.revoked_reason`, `sessions.ip_address` y `sessions.user_agent`

### Ola 2C — Ensamblaje backend y shell frontend (tras T010–T013)

- [ ] T014 Ensamblar backend Express (`apps/api/src/app.ts`, `apps/api/src/server.ts`, `helmet`, `cookie-parser`, `app.set('trust proxy', env.trustProxy)` deshabilitado por defecto, manejador de errores con `correlationId`), middleware de idempotencia en `apps/api/src/shared/http/idempotency.middleware.ts` (citando `data-model.md` para `idempotency_records.idempotency_key`, `idempotency_records.actor_account_id`, `idempotency_records.operation`, `idempotency_records.request_hash`, `idempotency_records.response_status`, `idempotency_records.response_body` y `idempotency_records.expires_at`) y guardas compartidas `requireSession`, `requireMfa` y `requirePermission` en `apps/api/src/modules/access-control/authz.middleware.ts` consumiendo `session.service.ts` (`T013`) y `AuditRepository` (`T008`)
- [ ] T015 [P] Implementar puntos de entrada, enrutador raíz, layout accesible WCAG 2.2 AA y cliente HTTP con gestión de cookies, `X-CSRF-Token` (renovación tras rotación de sesión) y `X-Correlation-Id` en `apps/web/src/main.tsx`, `apps/web/src/app/App.tsx`, `apps/web/src/app/Layout.tsx` y `apps/web/src/shared/api/httpClient.ts`

**Checkpoint**: Base lista — PostgreSQL, migraciones, trigger append-only, auditoría post-rollback, primitivas de sesión revocable, guardas `requireSession`/`requireMfa`/`requirePermission`, CSRF ligado a sesión, antiabuso, canal sintético y shell/router frontend disponibles para todas las historias.

---

## Phase 3: User Story 1 - Registro con verificación de contacto e identidad diferenciada (Priority: P1 — Checkpoint parcial)

**Goal**: Habilitar registro de cuenta digital con correo sintético único, verificación temporal de un solo uso sin alterar cuentas previamente activadas, rechazo estricto de DNI solo y separación explícita frente a `hospital_records` (`RF-001`, `RF-007`; `FR-001`–`FR-004`, `FR-006`, `FR-014`–`FR-016`; `SC-001`, `SC-002`, `SC-007`, `SC-009`).

**Independent Test (Checkpoint parcial antes de US2)**: Ejecutar registro sintético y verificar que antes de confirmar el contacto la cuenta permanece en `status = PENDING_VERIFICATION` con `contact_verified_at = NULL`, 0 sesiones y 0 roles asignados; activar con token de `SyntheticOutbox`/Mailpit; comprobar rechazo `400` de reutilización sin alterar la cuenta ya activada; rechazar entradas solo con DNI en `/register` y `/verify-contact*`; disparar umbral antiabuso y navegar `/register` y `/verify-contact` vía Playwright. *(La verificación HTTP de rechazo en `POST /auth/login` para cuentas pendientes se completa inmediatamente en `US2` como parte del primer MVP autenticable.)*

### Tests for User Story 1 ⚠️

> **NOTE: Escribir estas pruebas primero y comprobar que fallen antes de implementar US1.**

- [ ] T016 [P] [US1] Crear pruebas unitarias de validación de registro, política de contraseña, rechazo de DNI como credencial y dominio sintético en `apps/api/tests/unit/auth-registration.unit.test.ts`
- [ ] T017 [P] [US1] Crear pruebas de contrato, integración y concurrencia (Supertest + PostgreSQL) para `POST /api/v1/auth/register`, `POST /api/v1/auth/verify-contact` y `POST /api/v1/auth/verify-contact/resend` (incluyendo estado `PENDING_VERIFICATION` sin roles/sesiones antes de verificar, consumo único concurrente, cuenta ya activada intacta, correo duplicado no enumerador, auditoría post-rollback y umbral antiabuso) en `apps/api/tests/integration/us1-registration.integration.test.ts`

### Implementation for User Story 1

- [ ] T018 [US1] Implementar servicio de registro, emisión/reenvío y confirmación atómica de verificación de contacto en `apps/api/src/modules/auth/registration.service.ts`, citando `data-model.md` para `digital_accounts.email`, `digital_accounts.password_hash`, `digital_accounts.status`, `digital_accounts.contact_verified_at`, `digital_accounts.mfa_status`, `one_time_tokens.account_id`, `one_time_tokens.purpose`, `one_time_tokens.token_hash`, `one_time_tokens.expires_at`, `one_time_tokens.consumed_at`, `one_time_tokens.invalidated_at`, `account_roles.account_id` y `account_roles.role_id`
- [ ] T019 [US1] Exponer rutas y esquemas `zod` estrictos (`additionalProperties: false`) para `POST /api/v1/auth/register`, `POST /api/v1/auth/verify-contact` y `POST /api/v1/auth/verify-contact/resend` en `apps/api/src/modules/auth/registration.routes.ts` y registrarlas en `apps/api/src/app.ts`
- [ ] T020 [P] [US1] Implementar pantallas accesibles WCAG 2.2 AA de registro y verificación/reenvío de contacto con avisos `aria-live` y manejo de foco en `apps/web/src/features/auth/RegisterPage.tsx` y `apps/web/src/features/auth/VerifyContactPage.tsx`, conectando las rutas `/register` y `/verify-contact` en `apps/web/src/app/App.tsx`
- [ ] T021 [US1] Crear prueba E2E y auditoría WCAG 2.2 AA (`@axe-core/playwright`) del flujo de registro y verificación de contacto en `apps/web/tests/e2e/us1-registration.spec.ts`

**Checkpoint parcial**: US1 completada y verificada en aislamiento (alta segura verificada sin dependencia de login).

---

## Phase 4: User Story 2 - Autenticación segura, cierre y expiración de sesiones (Priority: P1) 🎯 Primer MVP Autenticable (`US1 + US2`)

**Goal**: Permitir inicio de sesión con correo verificado y contraseña (nunca solo DNI), emisión de sesiones opacas revocables con cookies `HttpOnly` (`STANDARD` o `MFA_PENDING` según `roles.is_privileged`), renovación CSRF tras rotación de sesión, cierre explícito y expiración automática por inactividad y duración absoluta (`RF-002`, `RF-003`, `RF-007`; `FR-004`–`FR-008`, `FR-014`–`FR-016`; `SC-001`, `SC-002`, `SC-005`, `SC-007`, `SC-009`).

**Independent Test (Primer MVP autenticable `US1 + US2`)**: Probar login rechazado para cuenta `PENDING_VERIFICATION` (completando Escenario A de `quickstart.md`), login exitoso tras verificación, rechazo de credenciales inválidas/DNI-solo sin enumeración, rechazo `403` de token CSRF previo al login tras rotar sesión, logout con invalidación inmediata, expiración por inactividad/absoluta y bloqueo antiabuso.

### Tests for User Story 2 ⚠️

- [ ] T022 [P] [US2] Crear pruebas unitarias de cálculo de expiración por inactividad/absoluta, rotación de cookies y reglas de `login.service` en `apps/api/tests/unit/session-lifecycle.unit.test.ts`
- [ ] T023 [P] [US2] Crear pruebas de contrato, integración y seguridad (Supertest + PostgreSQL) para `POST /api/v1/auth/login`, `POST /api/v1/auth/logout` y `GET /api/v1/auth/me` (rechazo de cuenta `PENDING_VERIFICATION`, mensajes genéricos sin enumeración, rechazo de DNI-solo, CSRF post-rotación `403`, invalidación inmediata tras logout, expiración con reloj controlado y umbral antiabuso `5`) en `apps/api/tests/integration/us2-auth-sessions.integration.test.ts`

### Implementation for User Story 2

- [ ] T024 [US2] Implementar autenticación primaria en `apps/api/src/modules/auth/login.service.ts` (consumiendo `session.service.ts` de `T013` para emitir `STANDARD` o `MFA_PENDING` según `roles.is_privileged`), citando `data-model.md` para `digital_accounts.email`, `digital_accounts.password_hash`, `digital_accounts.status`, `digital_accounts.mfa_status`, `roles.is_privileged`, `sessions.auth_level` y `sessions.status`
- [ ] T025 [US2] Exponer `POST /api/v1/auth/login`, `POST /api/v1/auth/logout` y `GET /api/v1/auth/me` en `apps/api/src/modules/auth/session.routes.ts` e integrarlas en `apps/api/src/app.ts`
- [ ] T026 [US2] Implementar vista de inicio de sesión, contexto de sesión con renovación automática de `X-CSRF-Token` tras login/logout y cierre explícito en `apps/web/src/features/auth/LoginPage.tsx`, `apps/web/src/app/AuthContext.tsx` y `apps/web/src/app/App.tsx`, más prueba E2E y WCAG 2.2 AA en `apps/web/tests/e2e/us2-auth-sessions.spec.ts`

**Checkpoint MVP (`US1 + US2`)**: Primer MVP autenticable funcional de punta a punta (registro verificado, inicio/cierre de sesión, expiración, CSRF ligado a sesión y antiabuso).

---

## Phase 5: User Story 3 - MFA TOTP obligatorio para roles privilegiados y aprovisionamiento seguro (Priority: P1)

**Goal**: Garantizar aprovisionamiento inicial seguro de `ADMIN_SEGURIDAD` sin secretos en repositorio, enrolamiento y desafío TOTP RFC 6238 obligatorio sobre pre-sesión `MFA_PENDING`, denegación inmediata ante cualquier código inválido/expirado/repetido, umbral antiabuso y restablecimiento administrativo controlado y auditado (`RF-008`, `RF-002`, `RF-005`; `FR-006`, `FR-008`–`FR-010`, `FR-014`–`FR-016`; `SC-003`, `SC-007`).

**Independent Test**: Aprovisionar admin vía CLI sin secretos embebidos, confirmar bloqueo de rutas privilegiadas sin MFA, enrolar TOTP únicamente desde pre-sesión `MFA_PENDING` (`REQUIRED_UNCONFIGURED` → `ENROLLMENT_PENDING` → `ENABLED`), verificar denegación inmediata ante un código inválido y bloqueo al alcanzar el umbral, probar antirrepetición concurrente y ejecutar reset MFA por otro `ADMIN_SEGURIDAD`.

### Tests for User Story 3 ⚠️

- [ ] T027 [P] [US3] Crear pruebas unitarias de TOTP RFC 6238, cifrado AES-256-GCM en reposo y validación antirrepetición por paso temporal en `apps/api/tests/unit/mfa-totp.unit.test.ts`
- [ ] T028 [P] [US3] Crear pruebas de contrato, integración y concurrencia (Supertest + PostgreSQL) para `POST /api/v1/auth/mfa/enroll/start`, `POST /api/v1/auth/mfa/enroll/confirm`, `POST /api/v1/auth/mfa/verify`, `POST /api/v1/admin/accounts/{accountId}/mfa-reset` y CLIs `bootstrap-admin`/`reset-admin-mfa` (incluyendo requisito de pre-sesión `MFA_PENDING` y transiciones `data-model.md` §3, denegación inmediata ante cualquier código inválido, bloqueo al alcanzar umbral `5`, rechazo de auto-reset web, antirrepetición concurrente, rotación de sesión + renovación CSRF e `Idempotency-Key`) en `apps/api/tests/integration/us3-mfa.integration.test.ts`

### Implementation for User Story 3

- [ ] T029 [US3] Implementar CLIs idempotentes sin secretos en código `apps/api/src/cli/bootstrap-admin.ts` y `apps/api/src/cli/reset-admin-mfa.ts` (creando o restableciendo `ADMIN_SEGURIDAD` en estado `REQUIRED_UNCONFIGURED` y auditando `BOOTSTRAP_ADMIN_CREATED`/`MFA_RESET_BY_ADMIN`), citando `data-model.md` para `digital_accounts.email`, `digital_accounts.status`, `digital_accounts.mfa_status`, `account_roles.account_id`, `account_roles.role_id` y `mfa_factors.account_id`
- [ ] T030 [US3] Implementar servicio de enrolamiento (exigiendo pre-sesión `MFA_PENDING` y cuenta privilegiada en `REQUIRED_UNCONFIGURED`/`ENROLLMENT_PENDING` según `data-model.md` §3), verificación transaccional con bloqueo `FOR UPDATE` (`last_verified_step`), rotación `MFA_PENDING` → `MFA_VERIFIED` vía `session.service.ts` (`T013`) y reset administrativo controlado en `apps/api/src/modules/auth/mfa.service.ts`, citando `data-model.md` para `mfa_factors.account_id`, `mfa_factors.secret_ciphertext`, `mfa_factors.secret_iv`, `mfa_factors.secret_auth_tag`, `mfa_factors.key_version`, `mfa_factors.last_verified_step`, `mfa_factors.enrolled_at`, `mfa_factors.updated_at`, `digital_accounts.mfa_status`, `sessions.auth_level`, `sessions.status` y `sessions.revoked_reason`
- [ ] T031 [US3] Exponer `POST /api/v1/auth/mfa/enroll/start`, `POST /api/v1/auth/mfa/enroll/confirm`, `POST /api/v1/auth/mfa/verify` (protegidas para pre-sesión `MFA_PENDING` según `data-model.md` §3) en `apps/api/src/modules/auth/mfa.routes.ts` y `POST /api/v1/admin/accounts/{accountId}/mfa-reset` (con `requireMfa`, `requirePermission('mfa', 'reset_other')` e idempotencia) en `apps/api/src/modules/access-control/admin-mfa.routes.ts`, integrándolas en `apps/api/src/app.ts`
- [ ] T032 [US3] Implementar vistas accesibles WCAG 2.2 AA de enrolamiento TOTP (`otpauth://` + clave manual), verificación de segundo factor con renovación CSRF y acción administrativa de reset MFA en `apps/web/src/features/mfa/MfaEnrollPage.tsx`, `apps/web/src/features/mfa/MfaVerifyPage.tsx`, `apps/web/src/features/admin-security/MfaResetPanel.tsx` y `apps/web/src/app/App.tsx`, más prueba E2E y WCAG 2.2 AA en `apps/web/tests/e2e/us3-mfa.spec.ts`

**Checkpoint**: Todos los roles privilegiados operan únicamente bajo MFA TOTP verificado, con bootstrap seguro y reset auditado.

---

## Phase 6: User Story 4 - Autorización por rol, recurso y acción bajo mínimo privilegio en el HRA (Priority: P1)

**Goal**: Hacer cumplir autorización por `(recurso, acción)` y propiedad de objeto con denegación por defecto dentro del alcance exclusivo del HRA, impidiendo autoescalación, acceso cruzado a registros ajenos y cualquier operación de hospitales remitentes, y revocando sesiones al cambiar roles o estado de cuenta (`RF-004`, `RF-007`; `FR-003`, `FR-004`, `FR-008`, `FR-011`, `FR-012`, `FR-014`–`FR-016`; `SC-002`, `SC-004`, `SC-005`).

**Independent Test**: Ejecutar matriz de permisos por rol (`PACIENTE`, `ADMISION_HRA`, `ADMIN_SEGURIDAD`), comprobar denegación de registros no vinculados o de terceros, autorizar vínculo explícito cuenta–registro hospitalario, impedir autoescalación y confirmar revocación inmediata de sesiones tras revocar rol o suspender cuenta.

### Tests for User Story 4 ⚠️

- [ ] T033 [P] [US4] Crear pruebas unitarias de matriz RBAC por `(recurso, acción)`, denegación por defecto, prohibición de autoescalación y exclusión de recursos de hospitales remitentes en `apps/api/tests/unit/rbac-policy.unit.test.ts`
- [ ] T034 [P] [US4] Crear pruebas de contrato, integración e idempotencia (Supertest + PostgreSQL) para `GET /api/v1/hospital-records/{recordId}`, `POST /api/v1/admin/hospital-record-links`, `PUT /api/v1/admin/accounts/{accountId}/roles` y `PATCH /api/v1/admin/accounts/{accountId}/status` (incluyendo acceso propio vs. tercero, rechazo por DNI solo, revocación inmediata de sesiones activas, transición automática a `REQUIRED_UNCONFIGURED` al asignar rol privilegiado y conflicto `409` en `Idempotency-Key`) en `apps/api/tests/integration/us4-rbac-object-authz.integration.test.ts`

### Implementation for User Story 4

- [ ] T035 [US4] Implementar servicios transaccionales de gestión de roles/estado en `apps/api/src/modules/access-control/account-admin.service.ts` (consumiendo `session.service.ts` de `T013` para revocación inmediata) y de consulta propia + vinculación explícita autorizada en `apps/api/src/modules/hospital-records/hospital-records.service.ts`, citando `data-model.md` para `account_roles.account_id`, `account_roles.role_id`, `account_roles.assigned_by_account_id`, `account_roles.assigned_at`, `digital_accounts.status`, `digital_accounts.mfa_status`, `sessions.status`, `sessions.revoked_reason`, `hospital_records.id`, `hospital_records.hra_history_code`, `hospital_records.full_name`, `account_hospital_links.account_id`, `account_hospital_links.hospital_record_id`, `account_hospital_links.linked_by_account_id`, `account_hospital_links.reason` y `account_hospital_links.linked_at`
- [ ] T036 [US4] Exponer `GET /api/v1/hospital-records/{recordId}` en `apps/api/src/modules/hospital-records/hospital-records.routes.ts` y `POST /api/v1/admin/hospital-record-links`, `PUT /api/v1/admin/accounts/{accountId}/roles`, `PATCH /api/v1/admin/accounts/{accountId}/status` en `apps/api/src/modules/access-control/admin-accounts.routes.ts`, integrándolas en `apps/api/src/app.ts`
- [ ] T037 [US4] Implementar vistas accesibles WCAG 2.2 AA para gestión de roles/estado de cuentas, vinculación explícita cuenta–registro hospitalario y consulta de registro propio vinculado en `apps/web/src/features/admin-security/AccountAccessPage.tsx`, `apps/web/src/features/auth/MyHospitalRecordPage.tsx` y `apps/web/src/app/App.tsx`, más prueba E2E y WCAG 2.2 AA en `apps/web/tests/e2e/us4-rbac-authz.spec.ts`

**Checkpoint**: Matriz RBAC + autorización por objeto del HRA verificada de extremo a extremo sin operaciones de hospitales remitentes.

---

## Phase 7: User Story 5 - Recuperación segura sin revelar existencia de cuentas (Priority: P2)

**Goal**: Permitir restablecimiento de contraseña vía correo sintético con respuestas `202` observablemente idénticas exista o no la cuenta, token temporal de un solo uso, rechazo de recuperación por DNI solo, revocación atómica de todas las sesiones previas y protección antiabuso (`RF-006`, `RF-003`, `RF-005`, `RF-007`; `FR-004`, `FR-006`, `FR-008`, `FR-013`–`FR-016`; `SC-002`, `SC-005`–`SC-007`). En `SPEC-001`, el cambio de credencial con revocación de sesiones (`FR-008`) se canaliza exclusivamente mediante este flujo aprobado de recuperación (`POST /api/v1/auth/recovery/confirm`, `revoked_reason = PASSWORD_RECOVERY`), sin introducir endpoints fuera del contrato.

**Independent Test**: Comparar respuesta ante correo registrado y no registrado (idénticas), completar recuperación con dos sesiones activas comprobando revocación de ambas, validar rechazo de reutilización concurrente y comprobar umbral antiabuso sin revelar existencia de cuenta.

### Tests for User Story 5 ⚠️

- [ ] T038 [P] [US5] Crear pruebas de contrato, integración y concurrencia (Supertest + PostgreSQL) para `POST /api/v1/auth/recovery/request` y `POST /api/v1/auth/recovery/confirm` (no enumeración, consumo único concurrente, revocación masiva de múltiples sesiones activas con `PASSWORD_RECOVERY`, rechazo de DNI solo y umbral antiabuso `3`/`5`) en `apps/api/tests/integration/us5-recovery.integration.test.ts`

### Implementation for User Story 5

- [ ] T039 [US5] Implementar servicio de solicitud y confirmación transaccional de recuperación segura en `apps/api/src/modules/auth/recovery.service.ts` (único flujo de cambio de credencial en `SPEC-001` conforme a `RF-006` y `contracts/auth-openapi.yaml`, revocando sesiones activas vía `session.service.ts` de `T013` con `PASSWORD_RECOVERY`), citando `data-model.md` para `digital_accounts.email`, `digital_accounts.password_hash`, `digital_accounts.status`, `one_time_tokens.account_id`, `one_time_tokens.purpose`, `one_time_tokens.token_hash`, `one_time_tokens.expires_at`, `one_time_tokens.consumed_at`, `one_time_tokens.invalidated_at`, `sessions.account_id`, `sessions.status`, `sessions.revoked_at` y `sessions.revoked_reason`
- [ ] T040 [US5] Exponer `POST /api/v1/auth/recovery/request` y `POST /api/v1/auth/recovery/confirm` en `apps/api/src/modules/auth/recovery.routes.ts` e integrarlas en `apps/api/src/app.ts`
- [ ] T041 [US5] Implementar vistas accesibles WCAG 2.2 AA de solicitud y confirmación de recuperación en `apps/web/src/features/auth/RecoveryRequestPage.tsx`, `apps/web/src/features/auth/RecoveryConfirmPage.tsx` y `apps/web/src/app/App.tsx`, más prueba E2E y WCAG 2.2 AA en `apps/web/tests/e2e/us5-recovery.spec.ts`

**Checkpoint**: Recuperación segura verificada sin enumeración de cuentas y con invalidación total de sesiones previas.

---

## Phase 8: User Story 6 - Auditoría inmutable y consulta filtrada con correlación (Priority: P2)

**Goal**: Habilitar la consulta filtrada y paginada de `security_audit_logs` únicamente para `ADMIN_SEGURIDAD` con sesión `MFA_VERIFIED`, incluyendo filtrado por `correlationId`, registro de la propia consulta (`AUDIT_LOG_QUERIED`) y verificación directa de inmutabilidad en PostgreSQL (`RF-005`; `FR-014`, `FR-015`, `FR-016`; `SC-008`).

**Independent Test**: Generar eventos exitosos y fallidos (incluyendo rollbacks de negocio), consultar `GET /api/v1/admin/audit-logs` filtrando por `correlationId`, actor, acción y resultado, confirmar ausencia de secretos, verificar denegación `403` a no autorizados y comprobar fallo de `UPDATE`/`DELETE` por trigger SQL.

### Tests for User Story 6 ⚠️

- [ ] T042 [P] [US6] Crear pruebas de contrato, integración, inmutabilidad SQL y persistencia post-rollback (Supertest + PostgreSQL) para `GET /api/v1/admin/audit-logs` (filtros `from`, `to`, `actorAccountId`, `action`, `outcome`, `correlationId`, paginación `cursor`, generación de `AUDIT_LOG_QUERIED`, denegación a no privilegiados/sin MFA, 0 secretos en filas y rechazo de `UPDATE`/`DELETE` por trigger) en `apps/api/tests/integration/us6-audit.integration.test.ts`

### Implementation for User Story 6

- [ ] T043 [US6] Implementar servicio de consulta filtrada/paginada con auditoría de lectura en `apps/api/src/modules/audit/audit-query.service.ts`, citando `data-model.md` para `security_audit_logs.id`, `security_audit_logs.occurred_at`, `security_audit_logs.correlation_id`, `security_audit_logs.actor_account_id`, `security_audit_logs.action`, `security_audit_logs.target_resource`, `security_audit_logs.target_id`, `security_audit_logs.outcome` y `security_audit_logs.reason_code`
- [ ] T044 [US6] Exponer `GET /api/v1/admin/audit-logs` (protegido con `requireMfa` y `requirePermission('security_audit', 'read')`) en `apps/api/src/modules/audit/audit.routes.ts` e integrarla en `apps/api/src/app.ts`
- [ ] T045 [US6] Implementar vista accesible WCAG 2.2 AA de consulta y filtrado de bitácora de auditoría (incluyendo búsqueda por `correlationId`) en `apps/web/src/features/admin-security/AuditLogsPage.tsx` y `apps/web/src/app/App.tsx`, más prueba E2E y WCAG 2.2 AA en `apps/web/tests/e2e/us6-audit.spec.ts`

**Checkpoint**: Todas las historias (`US1`–`US6`) completadas, auditadas e independientemente verificables.

---

## Phase 9: Validación Transversal y Cierre (Polish & Cross-Cutting Concerns)

**Purpose**: Validar integralmente el contrato OpenAPI 3.1, la seguridad transversal, la concurrencia bajo cargas paralelas, la accesibilidad WCAG 2.2 AA, los tiempos de `SC-009` y los escenarios de [quickstart.md](quickstart.md) antes del cierre de `SPEC-001`.

- [ ] T046 [P] Implementar suite automatizada de conformidad de contrato OpenAPI 3.1 contra `specs/001-auth-roles/contracts/auth-openapi.yaml` cubriendo los 18 endpoints, cabeceras `X-Correlation-Id`/`Retry-After` y esquemas de error en `apps/api/tests/contract/auth-openapi.contract.test.ts`
- [ ] T047 [P] Implementar suite transversal de seguridad y concurrencia en `apps/api/tests/integration/security-hardening.integration.test.ts` verificando: `X-Forwarded-For` ignorado con `TRUST_PROXY=false`, CSRF preautenticado y renovación post-rotación en todos los cambios de sesión, ráfagas concurrentes de `RateLimiterPostgres`, cero fuga de secretos en `pino` y `security_audit_logs`, y rechazo de datos no sintéticos en semillas/fixtures
- [ ] T048 [P] Consolidar suite E2E de accesibilidad WCAG 2.2 AA (navegación completa por teclado, foco visible, contraste y `@axe-core/playwright` sin violaciones críticas/serias) y verificación de tiempos de flujo (`SC-009`) en `apps/web/tests/e2e/accessibility-wcag22.spec.ts`
- [ ] T049 Implementar y ejecutar el script reproducible de verificación integral `scripts/dev/verify-spec001.ps1` que corra `npm run lint`, `npm run typecheck`, `npm run build`, pruebas de `apps/api`, E2E de `apps/web` y los escenarios A–F de `specs/001-auth-roles/quickstart.md` (reportando resultados y cualquier hallazgo en el resumen de ejecución conforme a `AGENTS.md` §5)

---

## Dependencies & Execution Order

### Phase Dependencies (Grafo Real de Dependencias)

- **Phase 1 (Setup)**: `T001` → `T002 | T003 | T004` en paralelo.
- **Phase 2 (Foundational)**: Depende de Phase 1 — **BLOQUEA** todas las historias `US1`–`US6`.
  - Orden estricto interno:
    1. `T005` (esquema/migración + trigger append-only) → `T006` (env + Prisma/Pool).
    2. **Ola 2A** (paralela tras `T006`): `T007 | T008 | T009`.
    3. **Ola 2B** (paralela tras `T008` y `T009`): `T010` (depende de `T008`) `| T011` (depende de `T008`) `| T012` (depende de `T008`) `| T013` (depende de `T008`, `T009`).
    4. **Ola 2C** (paralela tras `T010`–`T013`): `T014` (backend Express + idempotencia + guardas `requireSession`/`requireMfa`/`requirePermission` sobre `T013`) `| T015` (puntos de entrada, router y shell accesible frontend).
- **Phases 3–8 (`US1`–`US6`)**:
  - `US1` (P1 — **Checkpoint parcial**): Depende únicamente de Phase 2.
  - `US2` (P1 — **Primer MVP autenticable `US1 + US2`**): Depende de Phase 2 (`T013`, `T014`) y valida el flujo completo con `US1` (también ejecutable con fixtures sintéticas verificadas).
  - `US3` (P1 — MFA TOTP): Depende de Phase 2 (`T009`, `T013`, `T014`) y de `US2` (`T024`/`T025`, emisión de pre-sesiones `MFA_PENDING`) para pruebas completas de inicio de sesión privilegiado.
  - `US4` (P1 — RBAC y registros hospitalarios HRA): Depende de Phase 2 (`T013`, `T014`) y valida sesiones `MFA_VERIFIED` provistas por `US3` en las rutas `/admin/*`.
  - `US5` (P2 — Recuperación segura): Depende de Phase 2 (`T012`, `T013`, `T014`) y se integra con `US2` para re-autenticación tras restablecer contraseña.
  - `US6` (P2 — Auditoría inmutable): Depende de Phase 2 (`T008`, `T014`) y valida sesiones `MFA_VERIFIED` provistas por `US3`.
- **Phase 9 (Validación Transversal)**: Depende de la finalización de `US1`–`US6`.

### Within Each User Story

1. Escribir pruebas (unitarias, contrato, integración/concurrencia) y confirmar que fallen antes de implementar.
2. Implementar servicios de dominio y transacciones ACID (respetando citas a `data-model.md`).
3. Exponer rutas Express y registrarlas en `apps/api/src/app.ts`.
4. Implementar vistas accesibles React + Tailwind CSS v4 enlazadas en `apps/web/src/app/App.tsx` y ejecutar pruebas E2E + WCAG 2.2 AA.
5. Validar el checkpoint de la historia antes de pasar al siguiente incremento.

---

## Parallel Examples

### Phase 2 (Foundational)

```text
Ola 2A (tras T006):            T007 (semillas sintéticas) | T008 (logger/correlación/AuditRepository) | T009 (argon2/tokens/totp)
Ola 2B (tras T008 y T009):     T010 (AbuseProtectionStore) | T011 (CSRF + /auth/csrf-token) | T012 (ContactDeliveryPort) | T013 (session.service)
Ola 2C (tras T010–T013):       T014 (Express app + idempotencia + guardas authz) | T015 (frontend main/App/Layout/httpClient)
```

### User Story 1 (Phase 3)

```text
Pruebas en paralelo:           T016 (unitarias registro/DNI) | T017 (integración/concurrencia US1)
UI paralela a rutas (contrato): T019 (rutas Express US1) | T020 (RegisterPage + VerifyContactPage + App.tsx)
```

### User Story 3 (Phase 5)

```text
Pruebas en paralelo:           T027 (unitarias TOTP/AES-GCM) | T028 (integración/concurrencia MFA + CLIs)
Secuencia tras pruebas:        T029 (CLIs bootstrap/reset) → T030 (mfa.service) → T031 (rutas MFA/admin-mfa) → T032 (UI + E2E/WCAG)
```

---

## Implementation Strategy

### Primer MVP Autenticable (`Phase 1 + Phase 2 + US1 + US2`)

1. Completar Phase 1 (Setup) y Phase 2 (Foundational).
2. Completar Phase 3 (`US1`) y validar su **checkpoint parcial** (registro sintético, verificación de un solo uso sin alterar cuentas activas, rechazo DNI-solo y navegación UI/E2E).
3. Completar Phase 4 (`US2`) y **detener y validar el primer MVP autenticable (`US1 + US2`)**: Escenarios A y B de [quickstart.md](quickstart.md) de punta a punta.

### Incremental Delivery

1. `Setup + Foundational` → base modular segura, sesiones revocables y auditoría inmutable listas.
2. `US1` (P1) → checkpoint parcial de alta segura verificada.
3. `US2` (P1) → **primer MVP autenticable** (`US1 + US2`).
4. `US3` (P1) → MFA TOTP obligatorio y aprovisionamiento seguro de administradores.
5. `US4` (P1) → RBAC + autorización por objeto y vinculación controlada en el HRA.
6. `US5` (P2) → recuperación no enumeradora con cierre total de sesiones.
7. `US6` (P2) → consulta filtrada de auditoría inmutable con `correlationId`.
8. `Phase 9` → validación transversal OpenAPI 3.1, endurecimiento, WCAG 2.2 AA y `quickstart.md`.

---

## Notes

- **Cobertura completa verificable**: 49 tareas (`T001`–`T049`) que cubren `FR-001`–`FR-016`, `SC-001`–`SC-009`, los 8 `RF` de origen (`RF-001`–`RF-008`), los 18 endpoints de [contracts/auth-openapi.yaml](contracts/auth-openapi.yaml) y los 91 campos restringidos de [data-model.md](data-model.md).
- **Sin expansión de alcance**: Redis, FastAPI, NGINX y módulos ajenos a `SPEC-001` (citas, agendas, referencias recibidas, hospitales remitentes) quedan explícitamente fuera de estas tareas.
- **Disciplina de commits**: Al ejecutar la fase de implementación, agrupar los cambios en commits individuales, lógicos y verificados conforme a `AGENTS.md`.
