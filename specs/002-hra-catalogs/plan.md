# Implementation Plan: SPEC-002 — Establecimiento hospitalario y catálogos del HRA

**Branch**: `002-hra-catalogs` | **Date**: 2026-11-29 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/002-hra-catalogs/spec.md`

## Summary

Extender el monolito modular de **HRA Citas V2** (`apps/api` y `apps/web`) para soportar la
identificación y configuración del establecimiento único HRA (`RF-016`) y la administración
y consulta activa de especialidades y consultorios (`RF-017`), reutilizando íntegramente la
infraestructura de `SPEC-001` (sesiones revocables, CSRF centralizado, RBAC, MFA
obligatorio en operaciones privilegiadas, idempotencia transaccional y auditoría inmutable).
La persistencia se resuelve mediante una migración aditiva de Prisma 7 en PostgreSQL 16+
con garantía relacional de establecimiento único (`singleton_key = 1`), columnas normalizadas
únicas sobre activos e inactivos, triggers de bloqueo de borrado físico y serialización
padre → hija (`specialties FOR UPDATE` → `consultation_rooms`) para eliminar condiciones de
carrera sin introducir Redis ni servicios adicionales.

## Technical Context

**Language/Version**: TypeScript 5.8 sobre Node.js 24 LTS (ESM en `apps/api` y `apps/web`)

**Primary Dependencies**: Express 5, Prisma 7 (`@prisma/adapter-pg`, `pg`), Zod v4, Pino,
`csrf-csrf`, Helmet, React 19, React Router v7, Vite 6, Tailwind CSS v4 (cero dependencias
de runtime nuevas respecto a `SPEC-001`)

**Storage**: PostgreSQL 16+ (migración aditiva `0002_hra_catalogs` con 3 nuevas tablas:
`hra_establishment`, `specialties`, `consultation_rooms`, enum
`EstablishmentOperationalStatus` y extensión aditiva de `AuditAction`)

**Testing**: Vitest 5, Supertest 7, Ajv 2020 (validación contractual OpenAPI 3.1),
Playwright + `@axe-core/playwright` (E2E y conformidad WCAG 2.2 nivel AA) sobre bases de
datos PostgreSQL efímeras aisladas

**Target Platform**: Aplicación web (navegadores modernos de escritorio y móvil) + servidor
HTTP Express preparado para múltiples réplicas sin estado local en memoria

**Project Type**: Aplicación web en monolito modular (`npm workspaces`: `apps/api` y
`apps/web`)

**Performance Goals**: Consulta de especialidades y consultorios activos en menos de 15 s
de tarea de usuario (`SC-007`) respaldada por índices B-tree y paginación por cursor; alta
o actualización administrativa en menos de 1 min (`SC-007`)

**Constraints**: Cero estado mutable en memoria de proceso; cero datos personales o
clínicos reales (`is_synthetic = true` validado por `CHECK` y semillas); cero borrado
físico destructivo; cero operación multisede; cero regresiones sobre los 18 endpoints y
pruebas aprobadas de `SPEC-001`; cero violaciones WCAG 2.2 AA

**Scale/Scope**: 1 establecimiento único HRA, decenas de especialidades y consultorios
sintéticos, 14 operaciones HTTP OpenAPI 3.1 (3 de lectura activa autenticada y 11
administrativas con MFA), 2 pantallas web accesibles (`/catalogos` y `/admin/catalogos`) +
extensión de filtro en `/admin/audit-logs`

## Constitution Check

*GATE: Evaluado antes de Phase 0 y revalidado tras completar Phase 1 (`research.md`,
`data-model.md`, `contracts/catalogs-openapi.yaml`, `quickstart.md`).*

| Principio constitucional | Evaluación pre-diseño | Evaluación post-diseño |
| --- | --- | --- |
| **I. Alcance exclusivo HRA, datos sintéticos y asistencia administrativa** | PASA — Establecimiento único HRA; excluye multisede, hospitales remitentes, pacientes, médicos, agendas, cupos, citas, referencias, integraciones externas e IA. | PASA — `hra_establishment` con `singleton_key = 1`, `CHECK (is_synthetic = true)` en las 3 tablas y exclusión explícita de rutas multisede/borrado. |
| **II. Monolito modular, autoridad única y evolución progresiva** | PASA — Express es única autoridad transaccional sobre PostgreSQL; sin Redis ni FastAPI. | PASA — Nuevo módulo cohesivo `apps/api/src/modules/catalogs/` sin estado en memoria y preparado para réplicas. |
| **III. SDD e incrementos atómicos** | PASA — `SPEC-002` aprobada (`16/16` checklist); commits atómicos trazables con Conventional Commits. | PASA — Artefactos completos (`research.md`, `data-model.md`, `contracts/`, `quickstart.md`) listos para descomposición en `tasks.md`. |
| **IV. Seguridad por diseño, privacidad e integridad transaccional** | PASA — Reutiliza sesiones, CSRF centralizado, RBAC, MFA, idempotencia y auditoría inmutable de `SPEC-001`. | PASA — Matriz de 4 permisos con mínimo privilegio, `authorizeInTransaction` con `requireMfa: true`, bloqueo padre → hija (`specialties FOR UPDATE`) e idempotencia atómica `pg_advisory_xact_lock`. |
| **V. Simplicidad, soluciones maduras y cero redundancia documental** | PASA — Cero librerías nuevas ni documentación paralela. | PASA — Parámetros centralizados en `research.md`, esquema en `data-model.md`, contrato en `catalogs-openapi.yaml` y validación en `quickstart.md`. |
| **VI. Calidad verificable, accesibilidad, CI/CD y cumplimiento académico** | PASA — Pruebas TDD unitarias, PostgreSQL real, concurrencia, contratos OpenAPI 3.1 y Playwright + `axe-core` WCAG 2.2 AA. | PASA — Escenarios reproducibles A–E definidos en `quickstart.md` y matriz de no regresión sobre `SPEC-001`. |
| **VII. Criterios de aceptación estables y revisión proporcional al riesgo** | PASA — No altera `FR-001`–`FR-015` ni `SC-001`–`SC-007` de `SPEC-002`. | PASA — Cobertura de alto riesgo concentrada en concurrencia SQL, unicidad normalizada, MFA/RBAC e inmutabilidad de auditoría. |

## Project Structure

### Documentation (this feature)

```text
specs/002-hra-catalogs/
├── spec.md                              # Especificación funcional aprobada (COM-021)
├── checklists/
│   └── requirements.md                  # Validación 16/16 de especificación (COM-021)
├── plan.md                              # Este archivo (COM-022)
├── research.md                          # Decisiones técnicas, permisos y no regresión (COM-022)
├── data-model.md                        # Esquema aditivo, triggers y protocolo de bloqueos (COM-022)
├── quickstart.md                        # Escenarios reproducibles A–E (COM-022)
├── contracts/
│   └── catalogs-openapi.yaml            # Contrato OpenAPI 3.1 de 14 operaciones (COM-022)
└── tasks.md                             # Lista de tareas (generada por COM-023)
```

### Source Code (repository root)

```text
apps/
├── api/
│   ├── prisma/
│   │   ├── schema.prisma                # Extensión aditiva: EstablishmentOperationalStatus, AuditAction (+9), HraEstablishment, Specialty, ConsultationRoom
│   │   ├── migrations/
│   │   │   └── 0002_hra_catalogs/       # Migración SQL: tablas, CHECKs, UNIQUEs normalizados y triggers anti-DELETE
│   │   └── seeds/
│   │       └── synthetic.seed.ts        # Extensión idempotente: 4 permisos RBAC + establecimiento HRA + especialidades/consultorios sintéticos
│   ├── src/
│   │   ├── app.ts                       # Montaje de createCatalogsRouter en /api/v1 bajo CSRF centralizado
│   │   └── modules/
│   │       ├── access-control/
│   │       │   └── rbac-policy.ts       # Extensión de HRA_PERMISSIONS (+4 permisos) y constantes tipadas
│   │       ├── audit/
│   │       │   └── audit.repository.ts  # Extensión allowlist: scope 'catalog', operationalStatus, isActive, activeRoomsCount
│   │       └── catalogs/                # Nuevo módulo cohesivo de SPEC-002
│   │           ├── catalog-validation.ts    # Normalización de código/nombre, rechazo de caracteres de control y esquemas Zod estrictos
│   │           ├── establishment.service.ts # Lectura y actualización atómica del establecimiento singleton HRA + auditoría
│   │           ├── specialty.service.ts     # CRUD lógico, unicidad normalizada, paginación cursor y bloqueo anti-huérfanos
│   │           ├── consultation-room.service.ts # CRUD lógico, bloqueo padre→hija, integridad con especialidad activa y paginación cursor
│   │           └── catalogs.routes.ts       # 14 operaciones HTTP OpenAPI 3.1 + rechazo auditado de POST/DELETE prohibidos
│   └── tests/
│       ├── unit/
│       │   └── catalog-validation.unit.test.ts        # Normalización, unicidad tipográfica, validación sintética y RBAC catálogos
│       ├── integration/
│       │   ├── persistence-foundations.integration.test.ts # Ajuste dinámico de conteo de rolePermissions (no regresión SPEC-001)
│       │   └── spec002-catalogs.integration.test.ts   # Pruebas PostgreSQL reales: singleton, CRUD lógico, RBAC/MFA, idempotencia, concurrencia y auditoría
│       └── contract/
│           └── catalogs-openapi.contract.test.ts      # Validación Ajv 2020 de las 14 operaciones contra catalogs-openapi.yaml
└── web/
    ├── src/
    │   ├── app/
    │   │   ├── App.tsx                  # Registro de rutas /catalogos y /admin/catalogos
    │   │   └── Layout.tsx               # Navegación accesible condicional y anuncios aria-live de nuevas rutas
    │   └── features/
    │       ├── admin-security/
    │       │   └── AuditLogsPage.tsx    # Incorporación de los 9 nuevos AuditAction al filtro de bitácora
    │       └── catalogs/                # Nuevo módulo UI WCAG 2.2 AA
    │           ├── catalogs.api.ts      # Cliente tipado sobre httpClient (cookies, X-CSRF-Token, Idempotency-Key)
    │           ├── ActiveCatalogsPage.tsx   # Consulta de solo lectura: establecimiento HRA + especialidades y consultorios activos
    │           └── AdminCatalogsPage.tsx    # Gestión MFA: establecimiento, especialidades y consultorios (crear, editar, desactivar/reactivar)
    └── tests/
        └── e2e/
            └── spec002-catalogs.spec.ts # Flujo E2E completo (consulta activa, gestión admin, auditoría) + 0 violaciones WCAG 2.2 AA
```

**Structure Decision**: Se mantiene la arquitectura de monolito modular con dos workspaces
(`apps/api` y `apps/web`). Toda la lógica de negocio de `SPEC-002` se encapsula en
`apps/api/src/modules/catalogs/` y `apps/web/src/features/catalogs/`, minimizando cambios
en módulos previos de `SPEC-001` a puntos de extensión estrictamente aditivos y verificados
contra regresión (detallados en `research.md` §3).

## Trazabilidad con SPEC-002

| Requisitos SPEC-002 | Componentes de diseño | Verificación principal |
| --- | --- | --- |
| `FR-001`–`FR-003`, `SC-001` | `hra_establishment` (singleton + trigger anti-DELETE), `establishment.service.ts`, `GET /establishment`, `PUT /admin/establishment`, `AdminCatalogsPage.tsx` | Pruebas de integración PostgreSQL, contrato OpenAPI y E2E |
| `FR-004`–`FR-006`, `SC-002`, `SC-003` | `specialties` (UNIQUE normalizado + trigger anti-DELETE), `specialty.service.ts`, `/admin/specialties*` | Pruebas unitarias de normalización, integración PostgreSQL, concurrencia y contrato |
| `FR-007`–`FR-009`, `SC-002`, `SC-003` | `consultation_rooms` (FK + UNIQUE normalizado + trigger anti-DELETE), `consultation-room.service.ts` (bloqueo `specialties FOR UPDATE` → `consultation_rooms`), `/admin/consultation-rooms*` | Pruebas de carreras concurrentes con barreras PostgreSQL (`pg_stat_activity`), integración y contrato |
| `FR-010`, `SC-003`, `SC-007` | `GET /catalogs/specialties`, `GET /catalogs/consultation-rooms`, `ActiveCatalogsPage.tsx` | Integración (ocultamiento inmediato de inactivos y filtro seguro) y Playwright |
| `FR-011`–`FR-013`, `SC-004`, `SC-005` | `rbac-policy.ts` (+4 permisos), `authz.middleware.ts`, `authorizeInTransaction`, `idempotency.middleware.ts`, CSRF centralizado, `AuditAction` (+9), `AuditRepository`, `AuditLogsPage.tsx` | Matriz RBAC/MFA, concurrencia idempotente, rollback con auditoría `DENIED` y consulta en bitácora |
| `FR-014`, `SC-006` | `CHECK (is_synthetic = true)`, validación sintética en `synthetic.seed.ts` y `catalog-validation.ts` | Pruebas de persistencia, semillas idempotentes y validación de fronteras |
| `FR-015`, `SC-007` | `ActiveCatalogsPage.tsx`, `AdminCatalogsPage.tsx`, `Layout.tsx` | Playwright + `@axe-core/playwright` (`0` violaciones WCAG 2.2 AA) y navegación por teclado |

## Complexity Tracking

No se identificaron violaciones ni excepciones a la constitución que requieran
justificación adicional.
