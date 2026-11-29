# Modelo de Datos: SPEC-002 — Establecimiento hospitalario y catálogos del HRA

**Feature**: [spec.md](spec.md) | **Plan**: [plan.md](plan.md) | **Decisiones y parámetros**: [research.md](research.md)

Este documento define la extensión aditiva y retrocompatible del esquema PostgreSQL/Prisma
de `SPEC-001` para soportar el establecimiento único HRA, especialidades y consultorios
sintéticos, sus restricciones de integridad, transiciones de estado y protocolo de bloqueo
transaccional. Los límites de validación de campo residen en
[research.md](research.md#2-parámetros-canónicos-de-validación-de-spec-002-fuente-única).

## 1. Principios Estructurales y Compatibilidad con SPEC-001

- **Extensión estrictamente aditiva**: No modifica ni elimina columnas o restricciones de
  las tablas de `SPEC-001` (`digital_accounts`, `hospital_records`, `account_hospital_links`,
  `roles`, `permissions`, `role_permissions`, `account_roles`, `mfa_factors`, `sessions`,
  `one_time_tokens`, `security_audit_logs`, `rate_limits`, `idempotency_records`,
  `synthetic_outbox`).
- **Autoridad única**: Solo el backend Express escribe en estas tablas mediante Prisma 7
  (`@prisma/adapter-pg`).
- **Unicidad institucional y datos sintéticos**: `hra_establishment` garantiza máximo una
  fila mediante `singleton_key = 1` y `is_synthetic = true` verificado por `CHECK` en
  PostgreSQL.
- **Desactivación lógica exclusiva**: `hra_establishment`, `specialties` y
  `consultation_rooms` bloquean `DELETE` físico mediante triggers `BEFORE DELETE` en
  PostgreSQL.
- **Sin estado local en réplicas**: Toda unicidad, paginación, autorización, idempotencia y
  serialización de carreras reside en PostgreSQL.

## 2. Nuevos Enums y Extensiones de Enums Existentes

### 2.1 Nuevo enum `EstablishmentOperationalStatus`

- Valores: `OPERATIONAL`, `SCHEDULED_MAINTENANCE` (indicador informativo institucional;
  no bloquea la administración ni revoca sesiones).

### 2.2 Extensión aditiva del enum `AuditAction` (existente en SPEC-001)

Se preservan los 24 valores de `SPEC-001` y se añaden 9 valores para `SPEC-002`:

- `ESTABLISHMENT_UPDATED`
- `SPECIALTY_CREATED`
- `SPECIALTY_UPDATED`
- `SPECIALTY_DEACTIVATED`
- `SPECIALTY_REACTIVATED`
- `CONSULTATION_ROOM_CREATED`
- `CONSULTATION_ROOM_UPDATED`
- `CONSULTATION_ROOM_DEACTIVATED`
- `CONSULTATION_ROOM_REACTIVATED`

## 3. Nuevas Entidades, Campos y Restricciones

### 3.1 `hra_establishment` (Establecimiento Único HRA)

| Campo | Tipo lógico | Restricciones | Descripción |
| --- | --- | --- | --- |
| `id` | UUID | PK | Identificador único del establecimiento HRA |
| `singleton_key` | SMALLINT | NOT NULL, UNIQUE, DEFAULT `1`, `CHECK (singleton_key = 1)` | Garantía relacional de instancia única (prohíbe multisede, `FR-001`) |
| `institutional_code` | VARCHAR(32) | NOT NULL, UNIQUE | Código institucional sintético inmutable tras semilla (`HRA-SYN-*`, `FR-001`, `FR-014`) |
| `name` | VARCHAR(160) | NOT NULL | Nombre oficial sintético del establecimiento HRA (`FR-001`, `FR-003`) |
| `address` | VARCHAR(255) | NOT NULL | Dirección administrativa sintética (`FR-001`, `FR-003`) |
| `contact_channel` | VARCHAR(160) | NOT NULL | Canal administrativo de contacto sintético (`FR-001`, `FR-003`) |
| `general_hours` | VARCHAR(160) | NOT NULL | Horario general referencial de atención administrativa (`FR-001`, `FR-003`) |
| `operational_status` | `EstablishmentOperationalStatus` | NOT NULL, DEFAULT `OPERATIONAL` | Estado operativo informativo del establecimiento (`FR-001`, `FR-003`) |
| `is_synthetic` | BOOLEAN | NOT NULL, DEFAULT `true`, `CHECK (is_synthetic = true)` | Resguardo obligatorio de datos sintéticos (`FR-014`) |
| `created_at` | TIMESTAMPTZ(6) | NOT NULL, DEFAULT `NOW()` | Fecha de creación inicial |
| `updated_at` | TIMESTAMPTZ(6) | NOT NULL | Fecha de última actualización |

- **Trigger PostgreSQL**: `BEFORE DELETE ON hra_establishment FOR EACH ROW` lanza
  `RAISE EXCEPTION 'hra_establishment cannot be deleted'`.

### 3.2 `specialties` (Especialidades del HRA)

| Campo | Tipo lógico | Restricciones | Descripción |
| --- | --- | --- | --- |
| `id` | UUID | PK | Identificador único de la especialidad |
| `establishment_id` | UUID | NOT NULL, FK → `hra_establishment.id` (`ON DELETE RESTRICT`) | Pertenencia exclusiva al establecimiento único HRA (`FR-004`) |
| `code` | VARCHAR(32) | NOT NULL | Código visible en mayúsculas normalizadas (`FR-005`) |
| `code_normalized` | VARCHAR(32) | NOT NULL | Código normalizado (`UPPER(TRIM(code))`) para unicidad (`FR-005`) |
| `name` | VARCHAR(120) | NOT NULL | Nombre visible con espacios recortados/colapsados (`FR-005`) |
| `name_normalized` | VARCHAR(120) | NOT NULL | Nombre normalizado en minúsculas con espacios colapsados (`FR-005`) |
| `description` | VARCHAR(300) | NULL | Descripción administrativa breve opcional (`FR-005`) |
| `is_active` | BOOLEAN | NOT NULL, DEFAULT `true` | Estado lógico activo/inactivo (`FR-005`, `FR-010`) |
| `deactivated_at` | TIMESTAMPTZ(6) | NULL | Instante de última desactivación lógica (`NULL` cuando `is_active = true`) |
| `is_synthetic` | BOOLEAN | NOT NULL, DEFAULT `true`, `CHECK (is_synthetic = true)` | Resguardo obligatorio de datos sintéticos (`FR-014`) |
| `created_at` | TIMESTAMPTZ(6) | NOT NULL, DEFAULT `NOW()` | Fecha de alta |
| `updated_at` | TIMESTAMPTZ(6) | NOT NULL | Fecha de última modificación |

- **Restricciones únicas (activas e inactivas)**:
  - `UNIQUE (establishment_id, code_normalized)`
  - `UNIQUE (establishment_id, name_normalized)`
- **Restricción de coherencia de estado**:
  - `CHECK ((is_active = true AND deactivated_at IS NULL) OR (is_active = false AND deactivated_at IS NOT NULL))`
- **Índices de consulta y paginación**:
  - `(establishment_id, is_active, name_normalized, id)`
  - `(establishment_id, name_normalized, id)`
- **Trigger PostgreSQL**: `BEFORE DELETE ON specialties FOR EACH ROW` lanza
  `RAISE EXCEPTION 'specialties uses logical deactivation only'`.

### 3.3 `consultation_rooms` (Consultorios del HRA)

| Campo | Tipo lógico | Restricciones | Descripción |
| --- | --- | --- | --- |
| `id` | UUID | PK | Identificador único del consultorio |
| `establishment_id` | UUID | NOT NULL, FK → `hra_establishment.id` (`ON DELETE RESTRICT`) | Pertenencia exclusiva al establecimiento único HRA (`FR-007`) |
| `specialty_id` | UUID | NOT NULL, FK → `specialties.id` (`ON DELETE RESTRICT`) | Especialidad del HRA asociada obligatoriamente (`FR-007`, `FR-009`) |
| `code` | VARCHAR(32) | NOT NULL | Código visible en mayúsculas normalizadas (`FR-008`) |
| `code_normalized` | VARCHAR(32) | NOT NULL | Código normalizado para unicidad en todo el establecimiento (`FR-008`) |
| `name` | VARCHAR(120) | NOT NULL | Nombre visible con espacios recortados/colapsados (`FR-008`) |
| `name_normalized` | VARCHAR(120) | NOT NULL | Nombre normalizado en minúsculas para unicidad (`FR-008`) |
| `internal_location` | VARCHAR(160) | NOT NULL | Ubicación física interna sintética obligatoria (pabellón/piso/ambiente, `FR-008`, `FR-014`) |
| `is_active` | BOOLEAN | NOT NULL, DEFAULT `true` | Estado lógico activo/inactivo (`FR-008`, `FR-010`) |
| `deactivated_at` | TIMESTAMPTZ(6) | NULL | Instante de última desactivación lógica (`NULL` cuando `is_active = true`) |
| `is_synthetic` | BOOLEAN | NOT NULL, DEFAULT `true`, `CHECK (is_synthetic = true)` | Resguardo obligatorio de datos sintéticos (`FR-014`) |
| `created_at` | TIMESTAMPTZ(6) | NOT NULL, DEFAULT `NOW()` | Fecha de alta |
| `updated_at` | TIMESTAMPTZ(6) | NOT NULL | Fecha de última modificación |

- **Restricciones únicas (activos e inactivos)**:
  - `UNIQUE (establishment_id, code_normalized)`
  - `UNIQUE (establishment_id, name_normalized)`
- **Restricción de coherencia de estado**:
  - `CHECK ((is_active = true AND deactivated_at IS NULL) OR (is_active = false AND deactivated_at IS NOT NULL))`
- **Índices de consulta, integridad y paginación**:
  - `(specialty_id, is_active)` (verificación rápida de consultorios activos al desactivar especialidad)
  - `(establishment_id, specialty_id, is_active, name_normalized, id)`
  - `(establishment_id, is_active, name_normalized, id)`
- **Trigger PostgreSQL**: `BEFORE DELETE ON consultation_rooms FOR EACH ROW` lanza
  `RAISE EXCEPTION 'consultation_rooms uses logical deactivation only'`.

## 4. Transiciones de Estado y Consistencia Referencial

```text
Establecimiento HRA (hra_establishment):
  OPERATIONAL <--> SCHEDULED_MAINTENANCE (actualización administrativa con MFA; sin creación múltiple ni borrado)

Especialidad (specialties.is_active):
  ACTIVE (is_active=true, deactivated_at=NULL)
    --[deactivate, solo si 0 consultation_rooms activos]--> INACTIVE (is_active=false, deactivated_at=NOW)
  INACTIVE
    --[reactivate]--> ACTIVE (is_active=true, deactivated_at=NULL)

Consultorio (consultation_rooms.is_active):
  ACTIVE (is_active=true, deactivated_at=NULL)  [requiere specialty.is_active=true al crear/reasignar]
    --[deactivate]--> INACTIVE (is_active=false, deactivated_at=NOW)
  INACTIVE
    --[reactivate, solo si specialty.is_active=true]--> ACTIVE (is_active=true, deactivated_at=NULL)
```

## 5. Transacciones ACID, Orden de Bloqueos e Idempotencia

Todas las mutaciones administrativas de `SPEC-002` se ejecutan mediante
`idempotencyMiddleware` (`runIdempotentTransaction` sobre `idempotency_records` +
`pg_advisory_xact_lock`) e incluyen dentro de la **misma transacción**:

1. **Autorización en vivo**: `authorizeInTransaction(tx, actor, permission, clock, {
   requireMfa: true })` (bloquea `digital_accounts` → `sessions` → RBAC).
2. **Bloqueo padre → hija en catálogos (libre de deadlocks)**:
   - **Actualizar establecimiento (`PUT /admin/establishment`)**: bloquea
     `hra_establishment` (`WHERE singleton_key = 1 FOR UPDATE`), actualiza campos
     configurables y registra `ESTABLISHMENT_UPDATED` (`SUCCESS`).
   - **Desactivar especialidad (`POST /admin/specialties/:specialtyId/deactivate`)**:
     bloquea `specialties` (`WHERE id = $id FOR UPDATE`), verifica `COUNT(*) = 0` de
     `consultation_rooms` con `specialty_id = $id AND is_active = true`; si existe alguno
     activo, aborta con `409 SPECIALTY_HAS_ACTIVE_ROOMS` y persiste auditoría `DENIED`
     independiente fuera del rollback. Si ya estaba inactiva, responde `200` de forma
     idempotente sin corromper `deactivated_at`.
   - **Crear consultorio (`POST /admin/consultation-rooms`)**: bloquea `specialties`
     (`WHERE id = $specialtyId FOR UPDATE`), exige `is_active = true` (sino `409
     SPECIALTY_INACTIVE`), inserta el consultorio y registra `CONSULTATION_ROOM_CREATED`
     (`SUCCESS`).
   - **Editar / reasignar consultorio (`PATCH /admin/consultation-rooms/:roomId`)**: lee
     `specialty_id` actual sin bloqueo, ordena en UUID ascendente los `specialty_id`
     involucrados (`actual` y `nuevo`), bloquea `specialties` (`WHERE id = ANY(...) ORDER
     BY id FOR UPDATE`), bloquea `consultation_rooms` (`WHERE id = $roomId FOR UPDATE`),
     revalida pertenencia y que la especialidad destino esté activa cuando el consultorio
     esté activo o cambie de especialidad (`409 SPECIALTY_INACTIVE`), actualiza y registra
     `CONSULTATION_ROOM_UPDATED` (`SUCCESS`).
   - **Reactivar consultorio (`POST /admin/consultation-rooms/:roomId/reactivate`)**: lee
     `specialty_id` actual sin bloqueo, bloquea `specialties` (`FOR UPDATE`), bloquea
     `consultation_rooms` (`FOR UPDATE`), revalida `specialty_id` y exige `specialty.is_active
     = true` (sino `409 SPECIALTY_INACTIVE`), reactiva y registra
     `CONSULTATION_ROOM_REACTIVATED` (`SUCCESS`).
3. **Auditoría ante rollback**: Toda respuesta exitosa (`2xx`) persiste `security_audit_logs`
   (`SUCCESS`) e `idempotency_records` en la misma transacción; cualquier rechazo o error
   (`400`/`401`/`403`/`404`/`409`/`500`) revierte la transacción y persiste la auditoría
   `DENIED`/`FAILED` de forma independiente mediante `AuditRepository.recordNonSuccessIndependent`.

## 6. Datos Sintéticos Semilla (Idempotentes)

La semilla existente `apps/api/prisma/seeds/synthetic.seed.ts` se amplía de forma idempotente
(verificando `is_synthetic = true` y prefijos sintéticos) para incluir:

- **1 establecimiento único HRA**: `institutional_code = 'HRA-SYN-EST-01'`, nombre sintético
  `'Hospital Regional de Ayacucho (Entorno Sintético)'`, dirección, contacto y horario
  administrativo sintéticos, `operational_status = 'OPERATIONAL'`.
- **Especialidades sintéticas base** (p. ej. `MED-GEN`, `PED-GEN`, `GIN-OBS` activas) y
  **consultorios sintéticos base** (p. ej. `CONS-101`, `CONS-102`, `CONS-201` activos)
  asociados a dichas especialidades, permitiendo pruebas deterministas inmediatas en local y
  CI.
