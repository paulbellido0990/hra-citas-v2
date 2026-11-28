# Implementation Plan: SPEC-001 — Acceso seguro y roles

**Branch**: `001-auth-roles-plan` | **Date**: 2026-11-28 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/001-auth-roles/spec.md`

## Summary

Plan técnico para implementar `SPEC-001` (requisitos de origen D4 `RF-001` a `RF-008`)
sobre un monolito modular con **React + Vite + TypeScript + Tailwind CSS** en frontend y
**Express 5 + TypeScript + Prisma 7 + PostgreSQL** en backend. Express actúa como única
autoridad de reglas de negocio, autorización, MFA y transacciones ACID. El diseño adopta
bibliotecas maduras y verificadas (`argon2`, `otpauth`, `csrf-csrf`,
`rate-limiter-flexible`, `zod`, `helmet`, `pino`), sesiones revocables opacas con
cookies seguras, canal sintético controlado de correo (Mailpit / `SyntheticOutbox`),
separación estricta entre cuenta digital y registro hospitalario, auditoría inmutable
con `X-Correlation-Id` y preparación sin estado local para futuras réplicas tras NGINX y
evolución progresiva hacia Redis y FastAPI (no implementados en esta etapa).

## Technical Context

**Language/Version**: TypeScript 5.x (`strict`), Node.js 24 LTS (`engines >=24.0.0`)

**Primary Dependencies**:
- Backend: Express 5, Prisma ORM 7 (`@prisma/adapter-pg`, `pg`), `argon2`, `otpauth`,
  `csrf-csrf`, `cookie-parser`, `rate-limiter-flexible`, `zod`, `helmet`, `pino`,
  `pino-http`, `nodemailer` (solo hacia Mailpit local)
- Frontend: React 19, Vite, TypeScript, Tailwind CSS v4 (`@tailwindcss/vite`),
  `react-router`, `zod`
- Contratos y operación: OpenAPI 3.1, Docker Compose (PostgreSQL + Mailpit), GitHub
  Actions, scripts PowerShell

**Storage**: PostgreSQL 16+ como única fuente de verdad transaccional (incluyendo
sesiones revocables, tokens de un solo uso, factores TOTP cifrados, auditoría inmutable,
idempotencia y contadores antiabuso `RateLimiterPostgres`)

**Testing**: Vitest (unitarias e integración), Supertest (HTTP, contrato OpenAPI,
seguridad, RBAC, concurrencia y transacciones sobre PostgreSQL real), Playwright +
`@axe-core/playwright` (E2E y accesibilidad WCAG 2.2 AA)

**Target Platform**: Contenedores Linux (Docker Compose / GitHub Actions) y desarrollo
local en Windows con PowerShell; navegadores modernos de escritorio y móvil

**Project Type**: Aplicación web monolito modular (`apps/api` + `apps/web`) con
`npm workspaces`

**Performance Goals**: Cumplir los objetivos centrados en usuario de `SC-009` (registro
con verificación < 3 min e inicio de sesión habitual < 30 s) con Argon2id calibrado
según OWASP y consultas indexadas en PostgreSQL sin bloqueo de réplicas

**Constraints**:
- Cero secretos en repositorio; cero datos reales (100 % datos sintéticos)
- Express como autoridad única; cero estado compartido en memoria local (preparado para
  dos réplicas futuras detrás de NGINX)
- Redis, FastAPI y NGINX diferidos a incrementos posteriores (solo fronteras/puertos
  preparados, sin implementarlos ahora)
- Conformidad WCAG 2.2 nivel AA en vistas de autenticación, verificación, MFA,
  recuperación y administración de seguridad

**Scale/Scope**: Primer incremento funcional (`SPEC-001`): 6 historias de usuario, 16
requisitos funcionales (`FR-001`–`FR-016`), 8 requisitos D4 (`RF-001`–`RF-008`), 9
criterios medibles (`SC-001`–`SC-009`), sin incluir módulos de citas, agendas ni
referencias recibidas

## Constitution Check

*GATE: Evaluado antes de Phase 0 y revalidado tras completar Phase 1.*

| Principio constitucional | Evaluación pre-diseño (Phase 0) | Revalidación post-diseño (Phase 1) |
| --- | --- | --- |
| I. Alcance HRA, datos sintéticos y asistencia administrativa | CUMPLE — Alcance acotado a acceso seguro y roles HRA; sin hospitales remitentes ni decisiones clínicas; datos sintéticos obligatorios | CUMPLE — Catálogo RBAC en [data-model.md](data-model.md) excluye hospitales remitentes; canal sintético Mailpit/`SyntheticOutbox` y resguardo `is_synthetic` |
| II. Monolito modular, autoridad única en Express y evolución progresiva | CUMPLE — React/TS + Express/TS + PostgreSQL; sin Redis/FastAPI/NGINX prematuros | CUMPLE — Express único escritor en PostgreSQL; `AbuseProtectionStore`, sesiones y `trust proxy` listos para dos réplicas y adopción futura de Redis/NGINX |
| III. SDD nativo, incrementos verticales y commits atómicos | CUMPLE — Plan generado desde `specs/001-auth-roles/spec.md` con Spec Kit nativo | CUMPLE — Artefactos Phase 0/1 completos sin mezclar `tasks.md` ni código en este commit |
| IV. Seguridad por diseño, privacidad, MFA, ACID e idempotencia | CUMPLE — Argon2id, cookies `HttpOnly`, CSRF, MFA TOTP obligatorio, RBAC, auditoría e idempotencia | CUMPLE — Parámetros en [research.md](research.md), transacciones ACID/`idempotency_records` en [data-model.md](data-model.md) y contrato en [auth-openapi.yaml](contracts/auth-openapi.yaml) |
| V. Simplicidad, soluciones maduras y cero redundancia documental | CUMPLE — Bibliotecas maduras verificadas, sin criptografía propia ni over-engineering | CUMPLE — Cada decisión reside en un único artefacto (`research.md`, `data-model.md`, `contracts/`, `quickstart.md`, `plan.md`) sin duplicación |
| VI. Pruebas reproducibles, WCAG 2.2 AA, trazabilidad, CI/CD proporcional y 16 criterios | CUMPLE — Vitest, Supertest, Playwright + axe-core WCAG 2.2 AA y CI proporcional a etapa | CUMPLE — Escenarios verificables en [quickstart.md](quickstart.md) trazados a US1–US6, FR-001–FR-016 y SC-001–SC-009; sin exigir build en cambios documentales |
| VII. Criterios de aceptación estables y revisiones proporcionales al riesgo | CUMPLE — `spec.md` intacto; módulo clasificado como *alto riesgo* en seguridad | CUMPLE — Cobertura de pruebas de seguridad, concurrencia, inmutabilidad y revisión exhaustiva planificada para implementación |

**Resultado de compuerta**: APROBADO sin excepciones ni violaciones constitucionales.

## Project Structure

### Documentation (this feature)

```text
specs/001-auth-roles/
├── spec.md                       # Especificación funcional aprobada (intacta)
├── checklists/
│   └── requirements.md           # Checklist de calidad validado de SPEC-001
├── plan.md                       # Este archivo (plan maestro y compuertas)
├── research.md                   # Decisiones tecnológicas y parámetros canónicos
├── data-model.md                 # Modelo relacional PostgreSQL/Prisma y transacciones
├── quickstart.md                 # Guía de validación reproducible E2E
└── contracts/
    └── auth-openapi.yaml         # Contrato HTTP OpenAPI 3.1
```

### Source Code (repository root)

```text
apps/
├── api/                          # Backend monolito modular Express 5 + TypeScript + Prisma 7
│   ├── prisma/
│   │   ├── schema.prisma         # Esquema alineado con data-model.md
│   │   ├── migrations/           # Migraciones SQL incluyendo trigger append-only de auditoría
│   │   └── seeds/                # Semillas deterministas de roles y registros sintéticos HRA
│   ├── src/
│   │   ├── config/               # Validación de entorno (zod) y parámetros de seguridad
│   │   ├── shared/
│   │   │   ├── db/               # Cliente Prisma 7 (@prisma/adapter-pg) y Pool pg
│   │   │   ├── security/         # Wrappers maduros: argon2, otpauth, AES-256-GCM, csrf-csrf, AbuseProtectionStore
│   │   │   ├── observability/    # pino + AsyncLocalStorage (X-Correlation-Id)
│   │   │   ├── http/             # Middleware de correlación, errores, idempotencia y trust proxy
│   │   │   └── delivery/         # ContactDeliveryPort (Mailpit SMTP + SyntheticOutbox)
│   │   ├── modules/
│   │   │   ├── auth/             # Registro, verificación, login, sesiones, MFA TOTP, recuperación
│   │   │   ├── access-control/   # RBAC (resource, action), propiedad de objeto y gestión de roles/estado
│   │   │   ├── hospital-records/ # Frontera mínima de consulta propia y vínculo explícito autorizado
│   │   │   └── audit/            # Repositorio append-only y consulta filtrada de auditoría
│   │   ├── cli/                  # bootstrap-admin y reset-admin-mfa (idempotentes, sin secretos en código)
│   │   ├── app.ts                # Ensamblaje Express (middleware, helmet, CSRF, rutas /api/v1)
│   │   └── server.ts             # Punto de entrada HTTP
│   └── tests/
│       ├── unit/                 # Políticas de contraseña, TOTP, transiciones y RBAC
│       ├── integration/          # Flujos completos, transacciones, idempotencia, antiabuso y trigger SQL
│       └── contract/             # Validación contra specs/001-auth-roles/contracts/auth-openapi.yaml
└── web/                          # Frontend React 19 + Vite + TypeScript + Tailwind CSS v4
    ├── src/
    │   ├── app/                  # Router, layout accesible WCAG 2.2 AA y guardas de sesión/MFA
    │   ├── shared/               # Cliente HTTP (cookies + X-CSRF-Token + X-Correlation-Id) y UI accesible
    │   └── features/
    │       ├── auth/             # Registro, verificación de contacto, login, logout y recuperación
    │       ├── mfa/              # Enrolamiento TOTP y desafío de segundo factor
    │       └── admin-security/   # Gestión de roles, estado, reset MFA y consulta de auditoría
    └── tests/
        └── e2e/                  # Flujos Playwright y verificaciones WCAG 2.2 AA (@axe-core/playwright)

docker/
└── docker-compose.yml            # PostgreSQL 16+ y Mailpit (sin Redis, FastAPI ni NGINX todavía)

scripts/
└── dev/                          # Scripts PowerShell reproducibles (arranque, bootstrap y validación)

.github/
└── workflows/
    └── ci.yml                    # CI proporcional: docs checks en PRs documentales; suite completa en código
```

**Structure Decision**: Se selecciona la arquitectura de aplicación web en monolito
modular con dos aplicaciones bajo `apps/` (`apps/api` y `apps/web`) gestionadas por
`npm workspaces`. Separa limpiamente la frontera HTTP/UI del dominio transaccional en
Express sin introducir múltiples repositorios ni herramientas adicionales de monorepo.
Los módulos internos de `apps/api/src/modules/` preparan el terreno para futuros
incrementos del HRA (citas, agendas, referencias recibidas) sin contaminar `SPEC-001`.

## Arquitectura, Fronteras y Preparación para Evolución Progresiva

- **Mapa de artefactos (sin duplicación)**:
  - Decisiones de bibliotecas, verificación de mantenimiento y tabla canónica de
    parámetros de seguridad → [research.md](research.md).
  - Esquema PostgreSQL/Prisma, transiciones de estado, trigger de inmutabilidad y
    transacciones ACID/idempotencia → [data-model.md](data-model.md).
  - Endpoints HTTP, esquemas de petición/respuesta, cookies, `X-CSRF-Token`,
    `X-Correlation-Id` e `Idempotency-Key` → [auth-openapi.yaml](contracts/auth-openapi.yaml).
  - Arranque local, bootstrap seguro y matriz reproducible de pruebas E2E →
    [quickstart.md](quickstart.md).
- **Preparación para dos réplicas sin estado (sin implementar Redis/FastAPI/NGINX ahora)**:
  1. Cero estado mutable en memoria del proceso Express (sesiones, desafíos MFA,
     idempotencia y contadores antiabuso viven en PostgreSQL; CSRF usa cookies firmadas
     stateless).
  2. `app.set('trust proxy', false)` por defecto en acceso directo (sin NGINX) para
     impedir falsificación de `X-Forwarded-For`; habilitar `trust proxy` únicamente con
     proxies confiables explícitos cuando Express opere detrás de NGINX en incrementos
     posteriores, junto con lectura consistente de `X-Correlation-Id`.
  3. Interfaz `AbuseProtectionStore` respaldada hoy por `RateLimiterPostgres` y
     sustituible en un paso por `RateLimiterRedis` al introducir Redis progresivamente.
  4. Express conserva la autoridad exclusiva sobre PostgreSQL, reglas de negocio y
     autorización cuando FastAPI se incorpore posteriormente como servicio auxiliar.
- **Trazabilidad con requisitos aprobados (`SPEC-001`)**:
  - `RF-001` (`FR-001`–`FR-003`) → `modules/auth` + `digital_accounts`/`one_time_tokens`
    + `ContactDeliveryPort` + `/auth/register`, `/auth/verify-contact*`.
  - `RF-002` (`FR-005`, `FR-006`) → `argon2` + `AbuseProtectionStore` + `/auth/login`.
  - `RF-003` (`FR-007`, `FR-008`) → `sessions` revocables + `/auth/logout` + revocación
    transaccional masiva.
  - `RF-004` (`FR-011`, `FR-012`) → `modules/access-control` + `roles`/`permissions` +
    `account_hospital_links` + `/hospital-records/*`, `/admin/*`.
  - `RF-005` (`FR-014`, `FR-015`) → `modules/audit` + `security_audit_logs` (trigger
    append-only + `X-Correlation-Id`) + `/admin/audit-logs`.
  - `RF-006` (`FR-006`, `FR-008`, `FR-013`) → `/auth/recovery/request` (202 no
    enumerador) y `/auth/recovery/confirm` (transacción ACID + revocación de sesiones).
  - `RF-007` (`FR-003`, `FR-004`) → separación `digital_accounts` vs `hospital_records`
    y rechazo estricto de DNI como credencial en esquemas y servicios.
  - `RF-008` (`FR-006`, `FR-009`, `FR-010`) → `otpauth` + `mfa_factors` (AES-256-GCM +
    antirrepetición) + pre-sesión `MFA_PENDING` + `/auth/mfa/*` + reset administrativo
    auditado y CLI `bootstrap-admin`.

## Complexity Tracking

No se identificaron violaciones ni excepciones a la constitución que requieran
justificación adicional.
