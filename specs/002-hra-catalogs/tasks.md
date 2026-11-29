# Tasks: SPEC-002 — Establecimiento hospitalario y catálogos del HRA

**Input**: Design documents from `/specs/002-hra-catalogs/`

**Prerequisites**: `plan.md`, `spec.md`, `research.md`, `data-model.md`,
`contracts/catalogs-openapi.yaml`, `quickstart.md`

**Tests**: Se incluyen pruebas TDD obligatorias (unitarias, integración PostgreSQL real,
concurrencia con barreras de bloqueo, contratos OpenAPI 3.1, E2E Playwright, accesibilidad
WCAG 2.2 AA y no regresión de `SPEC-001`) conforme a la constitución y a `plan.md`.

**Organization**: Las tareas se agrupan por fundamentos compartidos, historias de usuario
(`US1`–`US5`) y validación transversal, diseñadas para ejecutarse en incrementos atómicos
verificables mediante commits individuales (Conventional Commits).

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Puede ejecutarse en paralelo (archivos distintos y sin dependencias pendientes)
- **[Story]**: Historia de usuario a la que pertenece (`[US1]`–`[US5]`; omitido en Setup,
  Foundational y Polish)
- Todas las descripciones especifican rutas exactas del repositorio

## Path Conventions

- **Backend API**: `apps/api/prisma/`, `apps/api/src/`, `apps/api/tests/`
- **Frontend Web**: `apps/web/src/`, `apps/web/tests/`
- **Especificación y contratos**: `specs/002-hra-catalogs/`

---

## Phase 1: Setup (Extensión de persistencia PostgreSQL)

**Purpose**: Extender de forma aditiva y retrocompatible el esquema Prisma y PostgreSQL de
`SPEC-001` con las tablas, restricciones y triggers de `SPEC-002`.

- [X] T001 Crear la extensión aditiva del esquema y la migración SQL (`EstablishmentOperationalStatus`, ampliación de `AuditAction` con las 9 acciones de catálogos, tablas `hra_establishment`, `specialties` y `consultation_rooms`, índices de paginación/integridad, restricciones `CHECK`/`UNIQUE` y triggers `BEFORE DELETE`) en `apps/api/prisma/schema.prisma` y `apps/api/prisma/migrations/0002_hra_catalogs/migration.sql`, citando `data-model.md` para `hra_establishment.singleton_key`, `hra_establishment.institutional_code`, `hra_establishment.name`, `hra_establishment.address`, `hra_establishment.contact_channel`, `hra_establishment.general_hours`, `hra_establishment.operational_status`, `hra_establishment.is_synthetic`, `specialties.establishment_id`, `specialties.code`, `specialties.code_normalized`, `specialties.name`, `specialties.name_normalized`, `specialties.description`, `specialties.is_active`, `specialties.deactivated_at`, `specialties.is_synthetic`, `consultation_rooms.establishment_id`, `consultation_rooms.specialty_id`, `consultation_rooms.code`, `consultation_rooms.code_normalized`, `consultation_rooms.name`, `consultation_rooms.name_normalized`, `consultation_rooms.internal_location`, `consultation_rooms.is_active`, `consultation_rooms.deactivated_at` y `consultation_rooms.is_synthetic` (`FR-001`, `FR-005`, `FR-008`, `FR-013`, `FR-014`)

---

## Phase 2: Foundational (Prerrequisitos bloqueantes para US1–US5)

**Purpose**: Extender de manera compatible RBAC, semillas sintéticas, auditoría, validación
canónica y cliente HTTP antes de implementar las historias de usuario.

**⚠️ CRITICAL**: Ninguna historia de usuario (`US1`–`US5`) puede comenzar antes de completar
esta fase.

- [X] T002 Extender la matriz RBAC con mínimo privilegio (`hra_establishment:read`, `hra_establishment:manage`, `hra_catalog:read_active`, `hra_catalog:manage`) en `apps/api/src/modules/access-control/rbac-policy.ts`, ampliar las semillas sintéticas idempotentes (permisos, establecimiento único `HRA-SYN-EST-01`, especialidades y consultorios sintéticos base) en `apps/api/prisma/seeds/synthetic.seed.ts` y ajustar el conteo esperado de `rolePermissions` de forma dinámica sin regresiones en `apps/api/tests/integration/persistence-foundations.integration.test.ts` (depende de `T001`; `FR-001`, `FR-011`, `FR-014`, `SC-006`)
- [X] T003 [P] Extender la lista blanca tipada de metadatos (`scope: 'catalog'`, `operationalStatus`, `isActive`, `activeRoomsCount`) en `apps/api/src/modules/audit/audit.repository.ts` y añadir las 9 nuevas acciones `AuditAction` al selector de filtros de la bitácora existente en `apps/web/src/features/admin-security/AuditLogsPage.tsx` (depende de `T001`; `FR-013`, `SC-005`)
- [X] T004 Implementar normalización de código/nombre, rechazo de caracteres de control, validación sintética y esquemas Zod estrictos (`additionalProperties: false`) en `apps/api/src/modules/catalogs/catalog-validation.ts` junto con pruebas unitarias TDD de normalización, validación y nueva matriz RBAC en `apps/api/tests/unit/catalog-validation.unit.test.ts`, citando `data-model.md` para `hra_establishment.name`, `hra_establishment.address`, `hra_establishment.contact_channel`, `hra_establishment.general_hours`, `hra_establishment.operational_status`, `specialties.code`, `specialties.code_normalized`, `specialties.name`, `specialties.name_normalized`, `specialties.description`, `consultation_rooms.code`, `consultation_rooms.code_normalized`, `consultation_rooms.name`, `consultation_rooms.name_normalized` y `consultation_rooms.internal_location` (depende de `T002`; `FR-003`, `FR-005`, `FR-008`, `FR-011`, `FR-014`)
- [X] T005 [P] Implementar el cliente HTTP tipado de catálogos sobre `httpClient.ts` (cookies `HttpOnly`, `X-CSRF-Token`, `X-Correlation-Id` e `Idempotency-Key` en mutaciones) en `apps/web/src/features/catalogs/catalogs.api.ts` (depende de `T001`; `FR-010`, `FR-012`)

**Checkpoint**: Base lista — migración `0002_hra_catalogs`, triggers anti-DELETE, permisos
RBAC extendidos, semillas sintéticas idempotentes, auditoría tipada, validación normalizada
y cliente HTTP disponibles para `US1`–`US5`.

---

## Phase 3: User Story 1 - Identificación y configuración del establecimiento único HRA (Priority: P1) 🎯 MVP

**Goal**: Exponer la consulta de solo lectura y la actualización administrativa con MFA de
la única ficha institucional sintética del HRA, impidiendo multisede y eliminación física
(`RF-016`; `FR-001`–`FR-003`, `FR-011`–`FR-014`; `SC-001`, `SC-004`, `SC-005`, `SC-006`).

**Independent Test**: Consultar `GET /api/v1/establishment` como cuenta autenticada,
actualizar configuración mediante `PUT /api/v1/admin/establishment` como `ADMIN_SEGURIDAD`
con MFA verificado e `Idempotency-Key`, verificar auditoría `ESTABLISHMENT_UPDATED` y
comprobar rechazo `403` a `POST`/`DELETE` y al trigger PostgreSQL de singleton.

### Tests for User Story 1 ⚠️

> **NOTE: Escribir estas pruebas primero y comprobar que fallen antes de implementar US1.**

- [X] T006 [US1] Crear pruebas TDD de integración sobre PostgreSQL real para consulta autenticada de establecimiento, actualización MFA con idempotencia, conflicto `409`, auditoría `ESTABLISHMENT_UPDATED`, rechazo `403` a `POST`/`DELETE /api/v1/admin/establishment` y restricciones singleton/anti-DELETE en `apps/api/tests/integration/spec002-catalogs.integration.test.ts` (sección US1)

### Implementation for User Story 1

- [X] T007 [US1] Implementar `EstablishmentService` (`getEstablishment` y `updateEstablishment` con `authorizeInTransaction`, bloqueo `hra_establishment FOR UPDATE` y auditoría `ESTABLISHMENT_UPDATED`) en `apps/api/src/modules/catalogs/establishment.service.ts`, citando `data-model.md` para `hra_establishment.singleton_key`, `hra_establishment.institutional_code`, `hra_establishment.name`, `hra_establishment.address`, `hra_establishment.contact_channel`, `hra_establishment.general_hours`, `hra_establishment.operational_status` y `hra_establishment.is_synthetic` (depende de `T004`, `T006`; `FR-001`–`FR-003`, `FR-011`–`FR-014`)
- [X] T008 [US1] Crear el enrutador de catálogos con `GET /api/v1/establishment`, `PUT /api/v1/admin/establishment` y denegación auditada `403` para `POST`/`DELETE /api/v1/admin/establishment` en `apps/api/src/modules/catalogs/catalogs.routes.ts` y montarlo bajo CSRF centralizado en `apps/api/src/app.ts` (depende de `T007`; `FR-001`–`FR-003`, `FR-011`–`FR-013`)

**Checkpoint MVP (`US1`)**: Identificación y configuración segura del establecimiento único
HRA operativas y verificables de forma independiente.

---

## Phase 4: User Story 2 - Administración de especialidades del HRA (Priority: P1)

**Goal**: Habilitar alta, listado administrativo paginado por cursor, edición, desactivación
lógica y reactivación de especialidades del HRA con unicidad normalizada frente a activas e
inactivas y protección frente a consultorios activos (`RF-017`; `FR-004`–`FR-006`,
`FR-011`–`FR-014`; `SC-002`, `SC-003`, `SC-004`, `SC-005`).

**Independent Test**: Crear especialidades sintéticas, verificar rechazo `409` ante
duplicados tipográficos (activos e inactivos), editar atributos, desactivar lógicamente
(comprobando bloqueo `409 SPECIALTY_HAS_ACTIVE_ROOMS` cuando existen consultorios activos),
reactivar y validar rechazo `403` a `DELETE` y eventos `SPECIALTY_*` en auditoría.

### Tests for User Story 2 ⚠️

- [X] T009 [US2] Ampliar `apps/api/tests/integration/spec002-catalogs.integration.test.ts` (sección US2) con pruebas TDD sobre PostgreSQL real para alta, listado administrativo con paginación por cursor, edición, unicidad normalizada frente a activas e inactivas (`409`), bloqueo de desactivación con consultorios activos (`409 SPECIALTY_HAS_ACTIVE_ROOMS`), desactivación/reactivación lógica, rechazo `403` a `DELETE` y auditoría `SPECIALTY_*` (depende de `T008`)

### Implementation for User Story 2

- [X] T010 [US2] Implementar `SpecialtyService` (alta, paginación keyset `(name_normalized, id)`, edición, desactivación lógica con bloqueo `specialties FOR UPDATE` + verificación de `0` consultorios activos, y reactivación con auditoría `SPECIALTY_*`) en `apps/api/src/modules/catalogs/specialty.service.ts`, citando `data-model.md` para `specialties.establishment_id`, `specialties.code`, `specialties.code_normalized`, `specialties.name`, `specialties.name_normalized`, `specialties.description`, `specialties.is_active`, `specialties.deactivated_at` y `specialties.is_synthetic` (depende de `T009`; `FR-004`–`FR-006`, `FR-011`–`FR-014`)
- [X] T011 [US2] Exponer `GET /api/v1/admin/specialties`, `POST /api/v1/admin/specialties`, `PATCH /api/v1/admin/specialties/:specialtyId`, `POST /api/v1/admin/specialties/:specialtyId/deactivate`, `POST /api/v1/admin/specialties/:specialtyId/reactivate` y denegación auditada `403` a `DELETE` en `apps/api/src/modules/catalogs/catalogs.routes.ts` (depende de `T010`; `FR-004`–`FR-006`, `FR-011`–`FR-013`)

**Checkpoint (`US1 + US2`)**: Administración completa y auditable de especialidades del HRA
verificada sobre PostgreSQL real.

---

## Phase 5: User Story 3 - Administración de consultorios del HRA y concurrencia (Priority: P1)

**Goal**: Habilitar alta, listado administrativo paginado, edición/reasignación,
desactivación lógica y reactivación de consultorios del HRA con integridad estricta frente
a especialidades activas y serialización transaccional de carreras concurrentes (`RF-017`;
`FR-007`–`FR-009`, `FR-011`–`FR-014`; `SC-002`, `SC-003`, `SC-004`, `SC-005`).

**Independent Test**: Crear, editar, reasignar, desactivar y reactivar consultorios
sintéticos; confirmar rechazo `409 SPECIALTY_INACTIVE` con especialidad inactiva, unicidad
normalizada y pruebas deterministas con barreras PostgreSQL (`pg_stat_activity`) que
prueben ausencia de consultorios activos huérfanos bajo carreras concurrentes.

### Tests for User Story 3 ⚠️

- [ ] T012 [US3] Ampliar `apps/api/tests/integration/spec002-catalogs.integration.test.ts` (sección US3) con pruebas TDD PostgreSQL para alta, listado administrativo, edición/reasignación, duplicidad normalizada (`409`), rechazo por especialidad inexistente/inactiva (`404`/`409 SPECIALTY_INACTIVE`), desactivación/reactivación lógica, rechazo `403` a `DELETE` y carreras concurrentes deterministas (`pg_stat_activity` `wait_event_type = 'Lock'`) entre `deactivateSpecialty` y `createConsultationRoom`/`updateConsultationRoom`/`reactivateConsultationRoom` (depende de `T011`)

### Implementation for User Story 3

- [ ] T013 [US3] Implementar `ConsultationRoomService` (alta, paginación keyset, edición/reasignación, desactivación y reactivación con orden de bloqueo padre → hija `specialties FOR UPDATE` → `consultation_rooms FOR UPDATE`, integridad con especialidad activa y auditoría `CONSULTATION_ROOM_*`) en `apps/api/src/modules/catalogs/consultation-room.service.ts`, citando `data-model.md` para `consultation_rooms.establishment_id`, `consultation_rooms.specialty_id`, `consultation_rooms.code`, `consultation_rooms.code_normalized`, `consultation_rooms.name`, `consultation_rooms.name_normalized`, `consultation_rooms.internal_location`, `consultation_rooms.is_active`, `consultation_rooms.deactivated_at` y `consultation_rooms.is_synthetic` (depende de `T012`; `FR-007`–`FR-009`, `FR-011`–`FR-014`)
- [ ] T014 [US3] Exponer `GET /api/v1/admin/consultation-rooms`, `POST /api/v1/admin/consultation-rooms`, `PATCH /api/v1/admin/consultation-rooms/:roomId`, `POST /api/v1/admin/consultation-rooms/:roomId/deactivate`, `POST /api/v1/admin/consultation-rooms/:roomId/reactivate` y denegación auditada `403` a `DELETE` en `apps/api/src/modules/catalogs/catalogs.routes.ts` (depende de `T013`; `FR-007`–`FR-009`, `FR-011`–`FR-013`)

**Checkpoint (`US1–US3`)**: Gestión administrativa transaccional de establecimiento,
especialidades y consultorios libre de condiciones de carrera.

---

## Phase 6: User Story 4 - Consulta de catálogos activos del HRA (Priority: P1)

**Goal**: Habilitar la consulta autenticada (solo lectura) de la ficha del HRA y de
especialidades y consultorios activos, con filtrado por especialidad activa, ocultamiento
inmediato de elementos desactivados e interfaz accesible WCAG 2.2 AA (`RF-016`, `RF-017`;
`FR-002`, `FR-010`, `FR-011`, `FR-015`; `SC-003`, `SC-007`).

**Independent Test**: Como `PACIENTE` y `ADMISION_HRA` (`MFA_VERIFIED`), listar
especialidades activas y filtrar consultorios activos en API y en `/catalogos`; verificar
que registros desactivados desaparecen de inmediato, que filtrar por especialidad inactiva
devuelve lista vacía sin errores y que no existen controles de escritura.

### Tests for User Story 4 ⚠️

- [ ] T015 [US4] Ampliar `apps/api/tests/integration/spec002-catalogs.integration.test.ts` (sección US4) con pruebas TDD PostgreSQL para `GET /api/v1/catalogs/specialties` y `GET /api/v1/catalogs/consultation-rooms` (exclusión inmediata de inactivos, paginación por cursor, filtro por especialidad inactiva/inexistente devolviendo página vacía, lectura permitida a `PACIENTE`/`ADMISION_HRA` y rechazo `401` a `MFA_PENDING`) (depende de `T014`)

### Implementation for User Story 4

- [ ] T016 [US4] Exponer `GET /api/v1/catalogs/specialties` y `GET /api/v1/catalogs/consultation-rooms` con `requireSession`, `requirePermission(hra_catalog:read_active)` y `Cache-Control: no-store` en `apps/api/src/modules/catalogs/catalogs.routes.ts` (depende de `T015`; `FR-010`, `FR-011`)
- [ ] T017 [P] [US4] Implementar la vista accesible WCAG 2.2 AA de consulta de solo lectura (identificación del establecimiento HRA, listado de especialidades activas y filtro de consultorios activos con estados vacíos, foco y anuncios `aria-live`) en `apps/web/src/features/catalogs/ActiveCatalogsPage.tsx` (depende de `T005`, `T016`; `FR-002`, `FR-010`, `FR-015`, `SC-007`)

**Checkpoint (`US1–US4`)**: Lectura operativa de catálogos activos disponible tanto en API
como en interfaz accesible.

---

## Phase 7: User Story 5 - Protección administrativa, interfaz de gestión MFA, auditoría y contratos (Priority: P1)

**Goal**: Verificar matriz integral RBAC/MFA/CSRF/idempotencia/auditoría, validar el
contrato OpenAPI 3.1 completo de las 14 operaciones y completar la interfaz administrativa
WCAG 2.2 AA integrada en el shell web (`RF-016`, `RF-017`; `FR-011`–`FR-015`; `SC-004`,
`SC-005`, `SC-006`, `SC-007`).

**Independent Test**: Ejecutar matriz de autorización (`unauthenticated`, `MFA_PENDING`,
`PACIENTE`, `ADMISION_HRA`, `ADMIN_SEGURIDAD`), reintentos concurrentes idempotentes,
validación Ajv 2020 sobre las 14 operaciones OpenAPI 3.1, consulta en `/admin/audit-logs`
y operación completa en `/admin/catalogos`.

### Tests for User Story 5 ⚠️

- [ ] T018 [US5] Ampliar `apps/api/tests/integration/spec002-catalogs.integration.test.ts` (sección US5) con matriz de seguridad y trazabilidad (`unauthenticated` `401`, `MFA_PENDING` `401`, `PACIENTE` y `ADMISION_HRA` `403` en escritura, CSRF inválido `403`, ráfaga concurrente idempotente con `Idempotency-Key` + conflicto `409`, rollback con auditoría `DENIED` independiente y verificación de las 9 nuevas acciones vía `GET /api/v1/admin/audit-logs`) (depende de `T016`; `FR-011`–`FR-013`, `SC-004`, `SC-005`)
- [ ] T019 [P] [US5] Implementar pruebas contractuales OpenAPI 3.1 (Ajv 2020) verificando respuestas exitosas, cabeceras `X-Correlation-Id`/`Cache-Control` y errores de las 14 operaciones contra `specs/002-hra-catalogs/contracts/catalogs-openapi.yaml` en `apps/api/tests/contract/catalogs-openapi.contract.test.ts` (depende de `T016`; `FR-001`–`FR-014`, `SC-001`–`SC-006`)

### Implementation for User Story 5

- [ ] T020 [P] [US5] Implementar la vista administrativa accesible WCAG 2.2 AA protegida con MFA (configuración del establecimiento HRA, alta/edición/desactivación/reactivación de especialidades y consultorios con envío de `Idempotency-Key`, manejo claro de errores/conflictos `409` y gestión de foco) en `apps/web/src/features/catalogs/AdminCatalogsPage.tsx` (depende de `T005`, `T016`; `FR-003`–`FR-009`, `FR-012`, `FR-015`, `SC-007`)
- [ ] T021 [US5] Registrar las rutas `/catalogos` y `/admin/catalogos` en `apps/web/src/app/App.tsx` e incorporar enlaces condicionales accesibles y anuncios `aria-live` de ruta en `apps/web/src/app/Layout.tsx` preservando compatibilidad con las pruebas E2E de `SPEC-001` (depende de `T017`, `T020`; `FR-010`, `FR-015`, `SC-007`)

**Checkpoint (`US1–US5`)**: Todas las historias de usuario de `SPEC-002` implementadas y
cubiertas en backend, contratos y frontend.

---

## Phase 8: Polish & Cross-Cutting Concerns (E2E, Accesibilidad y No Regresión)

**Purpose**: Validar de extremo a extremo la experiencia accesible WCAG 2.2 AA, los
escenarios A–E de `quickstart.md` y la ausencia total de regresiones sobre `SPEC-001`.

- [ ] T022 Implementar pruebas E2E y auditoría WCAG 2.2 AA (`@axe-core/playwright`, navegación por teclado, foco visible, consulta activa en `/catalogos`, gestión administrativa MFA en `/admin/catalogos`, bloqueo de desactivación con consultorios activos y verificación de eventos en `/admin/audit-logs`) en `apps/web/tests/e2e/spec002-catalogs.spec.ts` (depende de `T003`, `T021`; `FR-013`, `FR-015`, `SC-005`, `SC-007`)
- [ ] T023 Ejecutar la validación completa de `specs/002-hra-catalogs/quickstart.md` (Escenarios A–E): `npm run db:generate`, `npm run db:migrate`, doble `npm run db:seed:synthetic`, `npm run lint`, `npm run typecheck`, `npm run build`, `npm test` (verificando todas las pruebas de `SPEC-001` y `SPEC-002`) y `npm run test:e2e`, confirmando `0` regresiones y `0` violaciones WCAG 2.2 AA (depende de `T018`, `T019`, `T022`; `SC-001`–`SC-007`)

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup — `T001`)**: Sin dependencias previas dentro de `SPEC-002`; construye
  sobre el estado aprobado de `SPEC-001`.
- **Phase 2 (Foundational — `T002`–`T005`)**: Depende de `T001` y bloquea todas las
  historias (`US1`–`US5`).
- **Phase 3 (`US1` — `T006`–`T008`)**: Depende de `T002` y `T004`. Define el enrutador base
  `catalogs.routes.ts` y su montaje en `app.ts`.
- **Phase 4 (`US2` — `T009`–`T011`)**: Depende de `T008` (comparte `catalogs.routes.ts` y
  `spec002-catalogs.integration.test.ts`).
- **Phase 5 (`US3` — `T012`–`T014`)**: Depende de `T011` (integridad referencial y
  carreras concurrentes con `specialties`).
- **Phase 6 (`US4` — `T015`–`T017`)**: Depende de `T014` (`T017` depende además de `T005`).
- **Phase 7 (`US5` — `T018`–`T021`)**: Depende de `T016` (`T020` depende de `T005`; `T021`
  depende de `T017` y `T020`).
- **Phase 8 (Polish — `T022`–`T023`)**: Depende de `T003`, `T018`, `T019` y `T021`.

### Parallel Opportunities

- Tras `T001`: `T002` y `T003` pueden ejecutarse en paralelo (archivos distintos).
- Tras `T002`: `T004` y `T005` pueden ejecutarse en paralelo (backend vs frontend).
- Tras `T016`: `T017`, `T018`, `T019` y `T020` pueden ejecutarse en paralelo (4 archivos
  independientes: `ActiveCatalogsPage.tsx`, `spec002-catalogs.integration.test.ts`,
  `catalogs-openapi.contract.test.ts` y `AdminCatalogsPage.tsx`).

### Parallel Example: Post-`T016` Wave

```text
# Tras completar T016 (todas las 14 operaciones HTTP disponibles):
- T017 [P] [US4]: apps/web/src/features/catalogs/ActiveCatalogsPage.tsx
- T018 [US5]:     apps/api/tests/integration/spec002-catalogs.integration.test.ts
- T019 [P] [US5]: apps/api/tests/contract/catalogs-openapi.contract.test.ts
- T020 [P] [US5]: apps/web/src/features/catalogs/AdminCatalogsPage.tsx
```

---

## Implementation Strategy (Incrementos Atómicos Recomendados)

Organización sugerida en commits individuales, atómicos y verificables con Conventional
Commits (ajustable sin alterar el orden de dependencias):

1. **Fundamentos (`T001`–`T005`)**: `feat(catalogs): add HRA catalog schema permissions and validation`
2. **US1 MVP (`T006`–`T008`)**: `feat(catalogs): implement HRA singleton establishment management`
3. **US2 (`T009`–`T011`)**: `feat(catalogs): implement HRA specialty administration`
4. **US3 (`T012`–`T014`)**: `feat(catalogs): implement HRA consultation room administration`
5. **US4 (`T015`–`T017`)**: `feat(catalogs): implement active HRA catalog queries and view`
6. **US5 (`T018`–`T021`)**: `feat(catalogs): add admin catalog UI contract tests and audit coverage`
7. **Validación transversal (`T022`–`T023`)**: `test(catalogs): validate spec-002 E2E accessibility and regression suite`
