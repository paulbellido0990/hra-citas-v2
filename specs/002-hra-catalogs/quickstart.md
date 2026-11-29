# Guía Rápida de Validación: SPEC-002 — Establecimiento hospitalario y catálogos del HRA

**Feature**: [spec.md](spec.md) | **Plan**: [plan.md](plan.md) | **Modelo de datos**: [data-model.md](data-model.md) | **Contrato**: [contracts/catalogs-openapi.yaml](contracts/catalogs-openapi.yaml)

Esta guía define los pasos y escenarios reproducibles para verificar `SPEC-002` de extremo
a extremo sobre datos exclusivamente sintéticos, reutilizando el entorno local y las
cuentas de prueba establecidas en `SPEC-001`.

## 1. Prerrequisitos y Preparación Local

1. Servicios locales activos en `127.0.0.1` mediante Docker Compose (PostgreSQL y Mailpit;
   sin Redis, FastAPI ni NGINX):
   ```powershell
   docker compose -f docker/docker-compose.yml up -d postgres mailpit
   ```
2. Archivo `.env` local configurado a partir de `.env.example` (sin secretos reales ni
   sobrescritura de credenciales locales).
3. Aplicar migraciones, regenerar Prisma Client y ejecutar semillas sintéticas dos veces
   para verificar idempotencia:
   ```powershell
   npm run db:generate
   npm run db:migrate
   npm run db:seed:synthetic
   npm run db:seed:synthetic
   ```
4. Aprovisionar cuenta administrativa sintética `ADMIN_SEGURIDAD` (si no existe en el
   entorno local) mediante el comando CLI de `SPEC-001` con variables temporales sintéticas
   (`BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD`) y enrolar su TOTP en `/mfa/enroll`.

## 2. Escenarios de Validación Reproducibles

### Escenario A — Identificación y configuración del establecimiento único HRA (`US1`, `SC-001`)

1. Autenticarse como `PACIENTE` sintético verificado y consultar `GET /api/v1/establishment`
   y la pantalla `/catalogos`: confirmar visualización de solo lectura de la ficha única
   `HRA-SYN-EST-01`.
2. Intentar `PUT /api/v1/admin/establishment` como `PACIENTE` o como `ADMIN_SEGURIDAD` en
   pre-sesión `MFA_PENDING`: verificar rechazo `403 FORBIDDEN` / `401 MFA_REQUIRED` y
   evento `AUTHORIZATION_DENIED` en `security_audit_logs`.
3. Completar MFA como `ADMIN_SEGURIDAD`, renovar `X-CSRF-Token` y actualizar dirección,
   contacto, horario y `operationalStatus` vía `PUT /api/v1/admin/establishment` con
   `Idempotency-Key`: verificar `200`, persistencia en `hra_establishment`, repetición
   idempotente (`Idempotency-Replayed: true`), conflicto `409` al cambiar payload con la
   misma clave y evento `ESTABLISHMENT_UPDATED` en auditoría.
4. Intentar `POST /api/v1/admin/establishment` o `DELETE /api/v1/admin/establishment`:
   verificar rechazo `403 FORBIDDEN` y preservación del establecimiento único.

### Escenario B — Administración y unicidad de especialidades (`US2`, `SC-002`, `SC-003`)

1. Como `ADMIN_SEGURIDAD` (`MFA_VERIFIED`), crear una especialidad sintética en
   `POST /api/v1/admin/specialties` (p. ej. `CARD-SYN`, `"Cardiología Sintética"`): verificar
   `201` y auditoría `SPECIALTY_CREATED`.
2. Intentar duplicar código o nombre con variación de mayúsculas/espacios (`"  cardiología
   sintética  "`): verificar `409 DUPLICATE_CATALOG_NAME` / `409 DUPLICATE_CATALOG_CODE`.
3. Desactivar lógicamente la especialidad sin consultorios activos
   (`POST /api/v1/admin/specialties/{specialtyId}/deactivate`): verificar `200`,
   `isActive = false`, `deactivatedAt != null`, desaparición inmediata de
   `GET /api/v1/catalogs/specialties`, persistencia visible en `GET /api/v1/admin/specialties`
   y bloqueo de duplicados frente a la especialidad inactiva.
4. Reactivar la especialidad (`POST /api/v1/admin/specialties/{specialtyId}/reactivate`):
   verificar `200`, `isActive = true`, `deactivatedAt = null` y auditoría
   `SPECIALTY_REACTIVATED`.

### Escenario C — Consultorios, integridad referencial y carreras concurrentes (`US3`, `SC-002`, `SC-003`)

1. Crear un consultorio sintético bajo una especialidad activa vía
   `POST /api/v1/admin/consultation-rooms`: verificar `201` y auditoría
   `CONSULTATION_ROOM_CREATED`.
2. Intentar desactivar la especialidad mientras el consultorio sigue activo: verificar
   `409 SPECIALTY_HAS_ACTIVE_ROOMS`.
3. Ejecutar prueba de concurrencia real en PostgreSQL enfrentando
   `deactivateSpecialty(S)` contra `createConsultationRoom(S)` /
   `reactivateConsultationRoom(R)` / `updateConsultationRoom(R -> S)`: confirmar que nunca
   coexiste una especialidad inactiva con un consultorio activo.
4. Desactivar el consultorio, luego desactivar la especialidad e intentar reactivar el
   consultorio: verificar rechazo `409 SPECIALTY_INACTIVE`.
5. Intentar borrado físico (`DELETE`) vía HTTP y vía SQL directo: verificar rechazo `403` y
   error de trigger PostgreSQL.

### Escenario D — Consulta de catálogos activos y protección RBAC/MFA/Auditoría (`US4`, `US5`, `SC-004`–`SC-006`)

1. Como `PACIENTE` y como `ADMISION_HRA` (`MFA_VERIFIED`), consultar
   `GET /api/v1/catalogs/specialties` y `GET /api/v1/catalogs/consultation-rooms?specialtyId=...`:
   verificar que solo aparecen registros activos y que filtrar por una especialidad inactiva
   devuelve `items: []` sin errores.
2. Confirmar que `ADMISION_HRA` recibe `403 FORBIDDEN` en cualquier operación de escritura
   en `/api/v1/admin/establishment`, `/api/v1/admin/specialties*` y
   `/api/v1/admin/consultation-rooms*`.
3. Consultar `GET /api/v1/admin/audit-logs` y `/admin/audit-logs` como `ADMIN_SEGURIDAD`
   filtrando por `ESTABLISHMENT_UPDATED`, `SPECIALTY_CREATED` y
   `CONSULTATION_ROOM_CREATED`: verificar trazabilidad completa con `correlationId`.

### Escenario E — Flujo E2E, accesibilidad WCAG 2.2 AA y no regresión de SPEC-001 (`SC-007`)

1. Ejecutar la suite completa de comprobaciones y pruebas:
   ```powershell
   npm run lint
   npm run typecheck
   npm run build
   npm test
   npm run test:e2e
   ```
2. Verificar en Playwright + `@axe-core/playwright` que `/catalogos` y `/admin/catalogos`
   registran `0` violaciones WCAG 2.2 AA, navegación completa por teclado, foco visible y
   anuncios accesibles, y que todas las pruebas unitarias, de integración, contrato y E2E de
   `SPEC-001` siguen aprobando sin regresiones.
