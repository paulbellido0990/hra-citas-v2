# Data Model: SPEC-011 (Adaptador de Consulta Autorizada de DNI)

**Branch**: `011-dni-adapter` | **Date**: 2026-12-09 (Remediación `OBS-011-08`–`OBS-011-11`) | **Spec**: [spec.md](./spec.md)

> **Inmutabilidad y separación de migraciones**: Las migraciones `0001`–`0022` permanecen estrictamente intactas. Debido a que PostgreSQL impide utilizar valores recién agregados a un `ENUM` dentro de la misma transacción (`0016` → `0017` en `SPEC-006`), `SPEC-011` planifica **dos migraciones aditivas secuenciales** (`0023_spec011_dni_adapter_enums` y `0024_spec011_dni_adapter_governance`), verificadas tanto en instalación limpia como en actualización sobre base poblada. No se persisten DNI completos ni nombres intermedios en tablas auxiliares ni en Redis.

---

## 1. Migración `0023_spec011_dni_adapter_enums` (Solo Valores Aditivos de Enums)

### 1.1 `HospitalRecordDataSource` (existente en `hospital_records` y `hospital_record_corrections`)

Valores preservados: `LEGACY_PRE_SPEC006`, `MANUAL_HRA`, `DEMO_SEED`.  
Valores aditivos:
- `DNI_ADAPTER_STUB`
- `DNI_ADAPTER_SANDBOX`
- `DNI_ADAPTER_API_PERU`

### 1.2 `AuditAction` (existente en `security_audit_logs`)

Valores aditivos (preservando `AUTHORIZATION_DENIED` y `ABUSE_LIMIT_TRIGGERED`):
- `DNI_LOOKUP_SUCCEEDED`
- `DNI_LOOKUP_NOT_FOUND`
- `DNI_LOOKUP_FAILED`
- `DNI_LOOKUP_QUOTA_EXCEEDED`

---

## 2. Migración `0024_spec011_dni_adapter_governance` (Constraints, Tablas y Permisos)

### 2.1 Actualización Aditiva de `CHECK` Constraints Existentes de `SPEC-006` (Sin Debilitarlos)

Verificados directamente en `apps/api/prisma/migrations/0017_patient_portal_records_and_consent/migration.sql`:

1. **`hospital_records_manual_hra_synthetic_chk`** → reemplazado por `hospital_records_managed_source_synthetic_chk`:
   - Preserva íntegramente la regla para `MANUAL_HRA` y la extiende a `DNI_ADAPTER_STUB`, `DNI_ADAPTER_SANDBOX` y `DNI_ADAPTER_API_PERU`: exige `is_synthetic = true`, `synthetic_dni ~ '^9[0-9]{7}$'`, `hra_history_code ~ '^HRA-SYN-[0-9]{4,}$'` y `created_by_account_id IS NOT NULL`.
2. **`hospital_records_last_correction_source_chk`**:
   - Actualizado para aceptar `last_correction_source IS NULL OR last_correction_source IN ('MANUAL_HRA', 'DNI_ADAPTER_STUB', 'DNI_ADAPTER_SANDBOX', 'DNI_ADAPTER_API_PERU')`.
3. **`hospital_record_scopes` (`action` CHECK)**:
   - Actualizado de `('create_manual', 'lookup', 'correct')` a `('create_manual', 'lookup', 'correct', 'dni_adapter_lookup')`.
4. **`hospital_record_corrections` (`data_source` CHECK — `OBS-011-16`)**:
   - Verificado en `0017_patient_portal_records_and_consent/migration.sql:135`: actualmente `CHECK (data_source = 'MANUAL_HRA'::"HospitalRecordDataSource")`.
   - Extendido controladamente a `CHECK (data_source IN ('MANUAL_HRA', 'DNI_ADAPTER_STUB', 'DNI_ADAPTER_SANDBOX', 'DNI_ADAPTER_API_PERU'))`, preservando `trg_hospital_record_corrections_append_only`, el orden `sequence`, `changed_fields`, `occurred_at` y la compatibilidad de proyecciones/validadores del historial.
5. **Triggers preservados intactos**:
   - `trg_hospital_records_immutable_identity` sigue impidiendo modificar `id`, `synthetic_dni`, `hra_history_code`, `is_synthetic`, `created_at`, `data_source` (origen original inmutable), `data_recorded_at` y `created_by_account_id`.
   - `trg_hospital_records_no_delete` y `trg_hospital_record_corrections_append_only` permanecen sin cambios.

### 2.2 `dni_adapter_daily_quota` (Cuota Global Diaria Autoritativa UTC — `OBS-011-10`)

| Columna | Tipo PostgreSQL | Restricciones | Propósito |
|---|---|---|---|
| `quota_date_utc` | `DATE` | `PRIMARY KEY` | Fecha UTC autoritativa `(clock_timestamp() AT TIME ZONE 'UTC')::date`. |
| `consumed_count` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK (consumed_count >= 0)` | Invocaciones admitidas y confirmadas antes de despachar a FastAPI. |
| `daily_limit` | `INTEGER` | `NOT NULL CHECK (daily_limit >= 1)` | Límite diario autoritativo del día UTC (inmutable por réplicas durante la reserva; referencia inicial `100`). |
| `updated_at` | `TIMESTAMPTZ(6)` | `NOT NULL DEFAULT clock_timestamp()` | Marca temporal de última reserva atómica. |
| *(Tabla)* | `CHECK` | `CHECK (consumed_count <= daily_limit)` | Garantía estructural de no sobrepasar el presupuesto diario. |

- **Algoritmo único autoritativo de reserva con corte UTC coherente (`OBS-011-17`)** (una sola evaluación de `clock_timestamp()` por transacción, reutilizada en todas las sentencias para evitar cruzar medianoche UTC entre pasos):
  1. `SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date AS quota_date_utc;` → fijado en `v_quota_date`.
  2. `INSERT INTO dni_adapter_daily_quota (quota_date_utc, consumed_count, daily_limit, updated_at) VALUES ($v_quota_date, 0, $limit, clock_timestamp()) ON CONFLICT (quota_date_utc) DO NOTHING;`
  3. `SELECT daily_limit, consumed_count FROM dni_adapter_daily_quota WHERE quota_date_utc = $v_quota_date FOR UPDATE;`
  4. Si `daily_limit <> $limit` → `ROLLBACK` y fallo cerrado `503 DNI_QUOTA_CONFIG_MISMATCH`.
  5. Si `consumed_count >= daily_limit` → `ROLLBACK` y rechazo `429 DNI_GLOBAL_QUOTA_EXCEEDED`.
  6. `UPDATE dni_adapter_daily_quota SET consumed_count = consumed_count + 1, updated_at = clock_timestamp() WHERE quota_date_utc = $v_quota_date;` → `COMMIT` **antes** de despachar a FastAPI (sin retry ni devolución ante timeout/commit incierto).

### 2.3 `dni_lookup_attestations` (Constancia Puntual Validada e Invalidación en Servidor — `OBS-011-08`, `OBS-011-09`)

Almacena evidencia durable minimizada **sin DNI ni nombres en claro** (únicamente huellas HMAC con clave tratadas como datos sensibles):

| Columna | Tipo PostgreSQL | Restricciones | Propósito |
|---|---|---|---|
| `attestation_id` | `UUID` | `PRIMARY KEY` | Identificador único de la constancia puntual (unicidad impide reutilización). |
| `actor_account_id` | `UUID` | `NOT NULL REFERENCES digital_accounts(id) ON DELETE RESTRICT` | Cuenta `ADMISION_HRA` solicitante. |
| `session_id_hash` | `CHAR(64)` | `NOT NULL` | Huella HMAC-SHA256 con clave de `sessionId` (`HRA_SESSION_BIND_V1`); no guarda token de sesión reutilizable. |
| `establishment_id` | `UUID` | `NOT NULL REFERENCES hra_establishment(id) ON DELETE RESTRICT` | Establecimiento HRA autorizado. |
| `purpose_code` | `VARCHAR(40)` | `NOT NULL CHECK (purpose_code IN ('ADMISSION_NEW_RECORD','ADMISSION_RECORD_CORRECTION','ADMISSION_IDENTITY_ASSISTANCE'))` | Finalidad administrativa controlada. |
| `basis_type` | `VARCHAR(32)` | `NOT NULL CHECK (basis_type = 'SYNTHETIC_EXPLICIT_CONSENT')` | Base sintética explícita (no representa consentimiento legal real). |
| `dni_hash` | `CHAR(64)` | `NOT NULL` | Huella HMAC-SHA256 con clave del DNI sintético (`HRA_DNI_HASH_V1`). |
| `receipt_jti` | `UUID` | `UNIQUE` (nullable hasta Fase 3 `MATCHED`) | Vínculo al `ProvenanceReceipt` emitido cuando hubo coincidencia. |
| `status` | `VARCHAR(16)` | `NOT NULL CHECK (status IN ('PENDING','ACTIVE','CONSUMED','INVALIDATED','CLOSED_NO_MATCH'))` | Estado de ciclo de vida autoritativo en servidor. |
| `issued_at` | `TIMESTAMPTZ(6)` | `NOT NULL DEFAULT clock_timestamp()` | Tiempo autoritativo del servidor al validar la constancia. |
| `expires_at` | `TIMESTAMPTZ(6)` | `NOT NULL CHECK (expires_at > issued_at)` | Vigencia máxima (`issued_at + 5 min`). |
| `invalidated_at` | `TIMESTAMPTZ(6)` | nullable | Instante de invalidación en servidor (cambio de DNI, cierre de sesión, revocación o consumo). |

- **Índice y serialización concurrente (`OBS-011-15`)**:
  - `idx_dni_attestations_actor_session_open` sobre `(actor_account_id, session_id_hash)` `WHERE status IN ('PENDING', 'ACTIVE')` para invalidar tanto consultas en vuelo (`PENDING`) como resultados vigentes (`ACTIVE`) al cambiar de DNI o cerrar sesión.
  - Todas las transiciones de estado (`PENDING → ACTIVE`, `PENDING/ACTIVE → INVALIDATED`, `ACTIVE → CONSUMED`) adquieren `pg_advisory_xact_lock(hashtextextended(actor_account_id || ':' || session_id_hash, 0))` solo dentro de la transacción corta (jamás durante I/O HTTP) y la transición `PENDING → ACTIVE` exige `WHERE status = 'PENDING' AND clock_timestamp() <= expires_at` sin reactivar constancias cerradas.
  - Expiración efectiva: `LEAST(attestation.expires_at, receipt.expires_at)` (`<= 5 min` desde `issued_at`).

### 2.4 `dni_provenance_consumptions` (Consumo Único e Idempotencia — `OBS-011-08`)

| Columna | Tipo PostgreSQL | Restricciones | Propósito |
|---|---|---|---|
| `receipt_jti` | `UUID` | `PRIMARY KEY` | Identificador único del `ProvenanceReceipt` consumido. |
| `attestation_id` | `UUID` | `NOT NULL UNIQUE REFERENCES dni_lookup_attestations(attestation_id) ON DELETE RESTRICT` | Constancia puntual asociada. |
| `actor_account_id` | `UUID` | `NOT NULL REFERENCES digital_accounts(id) ON DELETE RESTRICT` | Cuenta `ADMISION_HRA` consumidora. |
| `idempotency_key` | `VARCHAR(128)` | `NOT NULL` | Clave de idempotencia de la operación `RF-009`/`RF-013` que consumió el recibo (permite replay idempotente autorizado tras reautorización). |
| `target_operation` | `VARCHAR(16)` | `NOT NULL CHECK (target_operation IN ('RF-009','RF-013'))` | Operación destino ejecutada. |
| `hospital_record_id` | `UUID` | `NOT NULL REFERENCES hospital_records(id) ON DELETE RESTRICT` | Registro hospitalario creado o corregido. |
| `data_source` | `HospitalRecordDataSource` | `NOT NULL` | Procedencia verificada consolidada. |
| `observed_at` | `TIMESTAMPTZ(6)` | `NOT NULL` | Marca temporal autoritativa de observación del adaptador. |
| `consumed_at` | `TIMESTAMPTZ(6)` | `NOT NULL DEFAULT clock_timestamp()` | Instante de consumo en la transacción ACID. |

### 2.5 Catálogo de Permisos y Reutilización de `rate_limits`

- `permissions` / `role_permissions`: Nuevo permiso `hospital_record:dni_adapter_lookup` asignado **exclusivamente** al rol `ADMISION_HRA` (nunca automáticamente a `ADMIN_SEGURIDAD`; sin sembrar concesiones globales en `hospital_record_scopes`).
- `rate_limits` (`RateLimiterPostgres`): Política independiente `'dni_adapter_lookup'` con `threshold = 11` (`points = 10` → admite intentos `1..10`, intento `11` bloquea `15 min`), `windowMinutes = 15`, `blockMinutes = 15`, completamente separada de `'hospital_record_lookup'` (`SPEC-006`).

---

## 3. Estructura Sensible del `ProvenanceReceipt` (Íntegro, NO Cifrado — `OBS-011-08`)

- Formato: `v1.<base64url(canonicalPayloadJson)>.<base64url(hmacSha256)>` firmado con `DNI_PROVENANCE_SEAL_KEY` (dominio `HRA_DNI_PROVENANCE_V1`).
- **Clasificación**: Dato sensible legible (NO cifrado). Contiene identificadores vinculables y huellas con clave (`actorAccountId`, `establishmentId`, `attestationId`, `jti`, `purposeCode`, `dataSource`, `operationalMode`, `sessionBindHash`, `dniHash`, `nameHash`, `observedAt`, `expiresAt`). Nunca incluye `sessionId` reutilizable en claro, DNI en claro ni nombre en claro. Debe circular únicamente con `Cache-Control: no-store` y prohibirse en logs, URLs y almacenamiento persistente del navegador.
