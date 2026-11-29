# Decisiones Técnicas e Investigación: SPEC-002 — Establecimiento hospitalario y catálogos del HRA

**Feature**: [spec.md](spec.md) | **Plan**: [plan.md](plan.md) | **Modelo de datos**: [data-model.md](data-model.md) | **Contrato**: [contracts/catalogs-openapi.yaml](contracts/catalogs-openapi.yaml)

Este documento resuelve todas las decisiones técnicas de diseño de `SPEC-002` sobre la base
ya implementada y validada de `SPEC-001`, sin introducir dependencias innecesarias, Redis ni
servicios auxiliares nuevos (Constitución Principios II y V).

## 1. Decisiones de Arquitectura y Diseño

### D-01. Reutilización integral de la plataforma base de SPEC-001 (cero dependencias nuevas)

- **Decisión**: Construir `SPEC-002` como un módulo cohesivo nuevo dentro del monolito
  modular existente (`apps/api/src/modules/catalogs/` y `apps/web/src/features/catalogs/`),
  reutilizando directamente Express 5, TypeScript, Prisma 7 (`@prisma/adapter-pg`),
  PostgreSQL 16+, Zod v4, React 19, React Router, Tailwind CSS v4, `httpClient.ts`,
  `csrf.ts` centralizado en `/api/v1`, `authz.middleware.ts`, `transactional-authz.ts`
  (`authorizeInTransaction` y `rethrowWithAccessAudit`), `idempotency.middleware.ts`
  (`pg_advisory_xact_lock`) y `AuditRepository`.
- **Justificación**: Cumple Constitución Principios II y V (simplicidad, autoridad única en
  Express, cero complejidad accidental) y evita duplicar autenticación, RBAC, MFA, CSRF,
  idempotencia o auditoría.
- **Alternativas descartadas**: Introducir Redis para cachear catálogos (innecesario para
  el volumen acotado de especialidades/consultorios del HRA; contraviene evolución
  progresiva), crear un microservicio de catálogos o añadir librerías de ORM/validación
  adicionales.

### D-02. Matriz explícita de permisos RBAC con mínimo privilegio y extensión compatible

- **Decisión**: Extender de forma aditiva y retrocompatible `HRA_PERMISSIONS` en
  `apps/api/src/modules/access-control/rbac-policy.ts` y `HRA_ROLE_PERMISSIONS` en
  `apps/api/prisma/seeds/synthetic.seed.ts` agregando exactamente 4 permisos del dominio
  HRA sin alterar ninguno de los 8 permisos existentes ni los 3 roles aprobados de
  `SPEC-001`:

| Recurso | Acción | `PACIENTE` (estándar) | `ADMISION_HRA` (privilegiado, MFA) | `ADMIN_SEGURIDAD` (privilegiado, MFA) | Uso en SPEC-002 |
| --- | --- | --- | --- | --- | --- |
| `hra_establishment` | `read` | Sí | Sí | Sí | Consulta de solo lectura de la ficha del establecimiento HRA (`FR-002`) |
| `hra_establishment` | `manage` | No | No | Sí | Actualización de configuración del establecimiento HRA (`FR-003`) |
| `hra_catalog` | `read_active` | Sí | Sí | Sí | Consulta de especialidades y consultorios activos (`FR-010`) |
| `hra_catalog` | `manage` | No | No | Sí | Alta, listado completo (activos/inactivos), edición, desactivación y reactivación de especialidades y consultorios (`FR-004`–`FR-009`) |

- **Justificación**: Respeta el principio de mínimo privilegio (Principio IV): `PACIENTE` y
  `ADMISION_HRA` solo consultan la identificación del HRA y catálogos activos (nunca
  modifican catálogos ni ven registros desactivados), mientras `ADMIN_SEGURIDAD` administra
  el establecimiento y los catálogos con `requireSession` + `requireMfa` +
  `requirePermission` + validación transaccional en vivo (`authorizeInTransaction` con
  `requireMfa: true`). Las pre-sesiones `MFA_PENDING` quedan bloqueadas en todas las rutas
  de `SPEC-002` (lectura y escritura).
- **Alternativas descartadas**: Crear un cuarto rol nuevo sin respaldo en `SPEC-001`;
  otorgar escritura de catálogos a `ADMISION_HRA` (rompe mínimo privilegio); exponer
  catálogos sin autenticación (omite reutilización de `SPEC-001`).

### D-03. Extensión retrocompatible de `AuditAction`, `AuditRepository` y vista de auditoría

- **Decisión**: Ampliar el enum PostgreSQL/Prisma `AuditAction` mediante migración aditiva
  (`ALTER TYPE "AuditAction" ADD VALUE`) incorporando 9 códigos explícitos de auditoría
  para `SPEC-002`:
  - `ESTABLISHMENT_UPDATED`
  - `SPECIALTY_CREATED`, `SPECIALTY_UPDATED`, `SPECIALTY_DEACTIVATED`,
    `SPECIALTY_REACTIVATED`
  - `CONSULTATION_ROOM_CREATED`, `CONSULTATION_ROOM_UPDATED`,
    `CONSULTATION_ROOM_DEACTIVATED`, `CONSULTATION_ROOM_REACTIVATED`
  Mantener las 24 acciones de `SPEC-001` intactas. Extender la lista blanca tipada
  `ALLOWED_AUDIT_METADATA_SCHEMA` en `apps/api/src/modules/audit/audit.repository.ts`
  añadiendo `scope: 'catalog'` y campos estructurados no sensibles (`operationalStatus`,
  `isActive`, `activeRoomsCount`). Actualizar el selector de acciones en
  `apps/web/src/features/admin-security/AuditLogsPage.tsx` para permitir filtrar los nuevos
  eventos desde la bitácora existente.
- **Justificación**: `apps/api/src/modules/audit/audit.routes.ts` ya valida `action`
  dinámicamente con `z.enum(AuditAction)`, por lo que la extensión es totalmente compatible
  con `GET /api/v1/admin/audit-logs` y preserva la inmutabilidad *append-only* y el esquema
  sin texto libre ni datos personales de `SPEC-001`.
- **Alternativas descartadas**: Reutilizar acciones genéricas de `SPEC-001` (pierde
  trazabilidad semántica en `FR-013`) o crear una tabla paralela de auditoría (duplicación
  prohibida por Principio V).

### D-04. Establecimiento único (singleton) y desactivación lógica reforzada en PostgreSQL

- **Decisión**:
  1. **Singleton `hra_establishment`**: Columna `singleton_key SMALLINT NOT NULL UNIQUE
     DEFAULT 1 CHECK (singleton_key = 1)` más trigger `BEFORE DELETE` que impide borrar la
     fila institucional, y `CHECK (is_synthetic = true)` para cumplimiento de `FR-014`.
     En la capa HTTP, solo se expone `GET /api/v1/establishment` y `PUT
     /api/v1/admin/establishment`; cualquier `POST` o `DELETE` sobre `/api/v1/admin/establishment`
     se deniega explícitamente (`403 FORBIDDEN`) y se audita como `AUTHORIZATION_DENIED`.
  2. **Desactivación lógica exclusiva**: En `specialties` y `consultation_rooms`,
     restricción `CHECK ((is_active = true AND deactivated_at IS NULL) OR (is_active =
     false AND deactivated_at IS NOT NULL))` más triggers `BEFORE DELETE` que bloquean el
     borrado físico destructivo; en la capa HTTP, cualquier `DELETE` sobre
     `/api/v1/admin/specialties/:specialtyId` o
     `/api/v1/admin/consultation-rooms/:roomId` se deniega (`403 FORBIDDEN`) y se audita.
- **Justificación**: Refuerza en doble capa (servicio Express + restricciones/triggers
  PostgreSQL) las invariantes críticas de `FR-001`, `FR-005` y `FR-008`, siguiendo el mismo
  patrón probado del trigger *append-only* en `security_audit_logs`.
- **Alternativas descartadas**: Confiar únicamente en validaciones de aplicación (vulnerable
  a errores de código o accesos directos durante pruebas).

### D-05. Normalización y unicidad insensible a mayúsculas y espacios en PostgreSQL

- **Decisión**: Persistir columnas normalizadas calculadas de manera determinista en el
  servicio y respaldadas por índices/restricciones `UNIQUE` compuestas con
  `establishment_id`:
  - `code`: recortado y convertido a mayúsculas (`^[A-Z0-9][A-Z0-9_-]{1,31}$`);
    `code_normalized = code.trim().toUpperCase()`.
  - `name`: recortado y con secuencias de espacios internos colapsadas a un solo espacio
    (`name.trim().replace(/\s+/g, ' ')`); `name_normalized =
    normalizeWhitespace(name).toLowerCase()` (preservando caracteres Unicode/tildes en
    español sin perder distinción semántica).
  - Restricciones `UNIQUE (establishment_id, code_normalized)` y `UNIQUE (establishment_id,
    name_normalized)` cubriendo **tanto registros activos como inactivos** (`FR-005`,
    `FR-008`).
- **Justificación**: Garantiza rechazo atómico de duplicados incluso bajo altas o ediciones
  concurrentes (SQLSTATE `23505` → `409 DUPLICATE_CATALOG_CODE` o `409
  DUPLICATE_CATALOG_NAME`), evita liberar códigos/nombres al desactivar y permite índices
  B-tree estándar para ordenación y paginación por cursor.
- **Alternativas descartadas**: Validar unicidad solo con `SELECT` previo (condición de
  carrera) o índices únicos parciales `WHERE is_active = true` (permitiría duplicados
  paralelos frente a registros inactivos, contradiciendo `FR-005` y `FR-008`).

### D-06. Resolución transaccional de carreras entre especialidades y consultorios

- **Decisión**: Toda mutación sobre especialidades y consultorios se ejecuta dentro de una
  única transacción PostgreSQL (`runIdempotentTransaction`) siguiendo un **orden estricto y
  consistente de adquisición de bloqueos** libre de *deadlocks*:
  1. `pg_advisory_xact_lock` (si hay `Idempotency-Key`, gestionado por
     `idempotency.middleware.ts`).
  2. `authorizeInTransaction` (`digital_accounts` → `sessions` → `account_roles`/`roles`/
     `role_permissions`/`permissions`).
  3. Bloqueo de fila padre `specialties` (`SELECT id, is_active FROM specialties WHERE id =
     ... ORDER BY id FOR UPDATE`).
  4. Operación sobre filas hijas `consultation_rooms` (`COUNT`, `INSERT` o `SELECT ... FOR
     UPDATE` + `UPDATE`).
  - En `deactivateSpecialty`: tras bloquear `specialties FOR UPDATE`, verifica `COUNT(*) ==
    0` de consultorios con `is_active = true`; si existe al menos uno activo, revierte con
    `409 SPECIALTY_HAS_ACTIVE_ROOMS`.
  - En `createConsultationRoom`: bloquea `specialties FOR UPDATE` y verifica `is_active =
    true` antes de insertar el consultorio.
  - En `reactivateConsultationRoom` y `updateConsultationRoom`: resuelve el `specialty_id`
    actual sin bloqueo, bloquea las filas `specialties` involucradas en orden ascendente de
    UUID (`FOR UPDATE`), bloquea el consultorio (`FOR UPDATE`), revalida que `specialty_id`
    no cambió en paralelo y verifica `is_active = true` en la especialidad destino antes de
    persistir.
- **Justificación**: Serializa matemáticamente cualquier carrera entre desactivar una
  especialidad y crear, reasignar o reactivar un consultorio bajo esa especialidad,
  garantizando cero consultorios activos huérfanos en PostgreSQL bajo múltiples réplicas.
- **Alternativas descartadas**: Validación sin bloqueo de fila padre (permite carrera
  *check-then-act* bajo `READ COMMITTED`); aislamiento `SERIALIZABLE` global con reintentos
  complejos.

### D-07. Paginación determinista por cursor, búsqueda acotada y códigos HTTP

- **Decisión**: Usar paginación por cursor *keyset* consistente con `AuditQueryService` de
  `SPEC-001`, ordenada de forma determinista por `(name_normalized ASC, id ASC)`:
  - Parámetros de consulta estrictos (`z.strictObject`): `limit` (`1..100`, defecto `20`),
    `cursor` (UUID del último elemento recibido; si no corresponde al conjunto filtrado,
    devuelve `400 INVALID_CURSOR`), `search` opcional (máx. 80 caracteres, coincidencia
    insensible a mayúsculas sobre código o nombre), `specialtyId` (UUID opcional en
    consultorios) y `status` (`ALL | ACTIVE | INACTIVE`, defecto `ALL`, solo en rutas
    `/admin/*`).
  - En rutas de consulta activa (`/api/v1/catalogs/consultation-rooms`), si `specialtyId`
    corresponde a una especialidad inactiva o inexistente, devolver `200` con `{ items: [],
    nextCursor: null }` sin exponer elementos inactivos ni enumerar estados internos.
  - Respuestas de estado HTTP canónicas: `200` (consulta, edición, desactivación y
    reactivación — incluyendo repetición idempotente segura sobre el mismo estado), `201`
    (creación), `400` (validación/cursor/JSON inválido), `401` (`UNAUTHENTICATED` /
    `MFA_REQUIRED`), `403` (`CSRF_FORBIDDEN` / `FORBIDDEN`), `404` (`NOT_FOUND` para ID
    inexistente en gestión), `409` (`DUPLICATE_CATALOG_CODE`, `DUPLICATE_CATALOG_NAME`,
    `SPECIALTY_HAS_ACTIVE_ROOMS`, `SPECIALTY_INACTIVE`, `IDEMPOTENCY_CONFLICT`).
- **Justificación**: Evita saltos/duplicados de `OFFSET`, reutiliza exactamente el estilo de
  `SPEC-001` y produce contratos OpenAPI 3.1 totalmente deterministas.
- **Alternativas descartadas**: Paginación por `page`/`offset` (inestable ante inserciones)
  o listados sin límite (riesgo de degradación).

## 2. Parámetros Canónicos de Validación de SPEC-002 (Fuente Única)

| Entidad / Campo | Regla canónica | Referencia SPEC-002 |
| --- | --- | --- |
| `hra_establishment.institutional_code` | Inmutable tras semilla inicial; `^HRA-SYN-[A-Z0-9-]{2,24}$` (máx. 32) | FR-001, FR-014 |
| `hra_establishment.name` | Obligatorio, recortado/colapsado, 3–160 caracteres, sin caracteres de control | FR-001, FR-003 |
| `hra_establishment.address` | Obligatorio, sintético, 5–255 caracteres, sin caracteres de control | FR-001, FR-003, FR-014 |
| `hra_establishment.contact_channel` | Obligatorio, sintético (p. ej. correo `*.synthetic.hra.local` o teléfono sintético), 5–160 caracteres | FR-001, FR-003, FR-014 |
| `hra_establishment.general_hours` | Obligatorio, horario general referencial, 5–160 caracteres | FR-001, FR-003 |
| `hra_establishment.operational_status` | Enum `OPERATIONAL` \| `SCHEDULED_MAINTENANCE` (informativo; no bloquea gestión) | FR-001, FR-003 |
| `specialties.code` / `consultation_rooms.code` | Obligatorio, normalizado a mayúsculas, `^[A-Z0-9][A-Z0-9_-]{1,31}$` (2–32), único en el establecimiento (activos e inactivos) | FR-005, FR-008 |
| `specialties.name` / `consultation_rooms.name` | Obligatorio, recortado y espacios internos colapsados, 3–120 caracteres, sin caracteres de control, único normalizado (activos e inactivos) | FR-005, FR-008 |
| `specialties.description` | Opcional (`null` si vacía), máx. 300 caracteres, sin caracteres de control | FR-005 |
| `consultation_rooms.internal_location` | Obligatorio, sintético (piso/pabellón/ambiente), 3–160 caracteres, sin caracteres de control | FR-008, FR-014 |
| Paginación `limit` / `search` | `limit`: entero `1..100` (defecto `20`); `search`: máx. 80 caracteres; `cursor`: UUIDv4 válido | FR-004, FR-007, FR-010 |

## 3. Análisis de Regresiones Potenciales sobre SPEC-001

1. **`apps/api/tests/integration/persistence-foundations.integration.test.ts` (L105)**:
   Actualmente afirma `expect(rolePermissions).toHaveLength(13)` de forma literal. Al añadir
   los 4 permisos de `SPEC-002` (`PACIENTE`: +2, `ADMISION_HRA`: +2, `ADMIN_SEGURIDAD`: +4
   → total 21 relaciones), esta prueba debe calcular el total esperado dinámicamente desde
   `HRA_ROLE_PERMISSIONS` manteniendo intactas todas las validaciones de `SPEC-001`.
2. **`apps/api/src/modules/audit/audit.repository.ts` (`ALLOWED_AUDIT_METADATA_SCHEMA`)**:
   Cualquier cambio debe permanecer estrictamente como lista blanca cerrada; no relajar
   validación ni admitir texto libre, PII ni secretos (las regresiones de
   `observability.unit.test.ts` y `audit-repository.integration.test.ts` deben seguir
   pasando sin cambios).
3. **`apps/api/tests/contract/auth-openapi.contract.test.ts`**:
   Valida las 18 operaciones de `SPEC-001` contra `specs/001-auth-roles/contracts/auth-openapi.yaml`.
   La prueba consulta `/admin/audit-logs` sobre una base aislada con eventos de `SPEC-001` y
   semillas idempotentes; añadir los nuevos valores a `AuditAction` y las nuevas tablas no
   altera ninguna de las 18 respuestas de `SPEC-001`.
4. **`apps/api/src/modules/access-control/rbac-policy.ts` y `rbac-policy.unit.test.ts`**:
   Las nuevas entradas en `HRA_PERMISSIONS` no modifican permisos previos ni conceden
   acceso a recursos externos (`referring_hospital` sigue denegado por defecto).
5. **`apps/web/src/app/Layout.tsx` y suites E2E existentes (`smoke.spec.ts`,
   `shell-and-httpclient.spec.ts`, `us1`–`us6`)**:
   Al añadir enlaces de navegación accesibles para `/catalogos` (usuarios autenticados) y
   `/admin/catalogos` (administradores con MFA verificado) y sus anuncios en
   `routeAnnouncement`, se debe preservar el orden del enlace de salto («Saltar al contenido
   principal»), el contraste WCAG 2.2 AA (`0` violaciones `axe-core`) y el foco inicial sin
   regresiones en las pruebas Playwright de `SPEC-001`.
