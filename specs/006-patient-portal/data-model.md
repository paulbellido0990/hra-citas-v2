# Data Model — SPEC-006 (Portal integral del paciente del HRA y acceso asistido)

**Branch**: `006-patient-portal` · **Date**: 2026-11-30 (America/Lima) · **Spec**: [SPEC-006](spec.md)

Diseño técnico aditivo sobre PostgreSQL 16 y Prisma 7. Conserva intactos los esquemas y checksums de `0001_init_auth_roles` a `0015_referral_return`. Las migraciones nuevas parten de `0016` y deben validarse tanto en instalación limpia como en upgrade sobre base poblada de `SPEC-001`–`SPEC-005`.

## 1. Estrategia de migraciones aditivas (`0016`–`0017`)

| Migración | Propósito | Regla PostgreSQL y compatibilidad |
| --- | --- | --- |
| `0016_patient_portal_audit_actions` | Agregar 5 valores a `"AuditAction"`: `HOSPITAL_RECORD_CREATED`, `HOSPITAL_RECORD_LOOKUP`, `HOSPITAL_RECORD_CORRECTED`, `SIS_COVERAGE_UPDATED`, `NOTIFICATION_CONSENT_UPDATED`. | Confirmar nuevos valores de enum en migración dedicada antes de referenciarlos (patrón `0004`, `0006`, `0012`). |
| `0017_patient_portal_records_and_consent` | Crear enums `HospitalRecordDataSource`, `HospitalRecordCorrectionReason`, `SisCoverageDisplayStatus`; extender `hospital_records` con procedencia original, procedencia de última corrección, marcas temporales, versión y creador opcional; backfill por pares exactos; triggers de inmutabilidad y anti-DELETE; crear `hospital_record_scopes`, `hospital_record_corrections`, `patient_notification_consents` y `patient_notification_consent_events`. | 100 % compatible con todas las fixtures heredadas de `SPEC-001`–`005` y con upgrade de base poblada sin inventar creadores históricos. |

## 2. Enums nuevos (`0017`)

- **`HospitalRecordDataSource`**:
  - `MANUAL_HRA`: alta manual o corrección controlada ejecutada por `ADMISION_HRA` en `SPEC-006`.
  - `DEMO_SEED`: registro sintético inicial de la semilla determinista (`HRA-SYN-0001`..`0003`).
  - `LEGACY_PRE_SPEC006`: registro sintético preexistente anterior a `0017` cuyo origen no corresponde a los pares exactos de la semilla base ni a un alta manual de `SPEC-006`.
- **`HospitalRecordCorrectionReason`** (catálogo controlado sintético, sin texto libre):
  - `NAME_TYPO_CORRECTION`
  - `SIS_COVERAGE_VERIFICATION_UPDATE`
  - `ADMINISTRATIVE_DATA_CORRECTION`
- **`SisCoverageDisplayStatus`** (proyección derivada y valor controlado sobre `appointment_demo_eligibility`):
  - `SIS_SIMULATED_ELIGIBLE` («SIS simulado elegible»)
  - `SIS_UNVERIFIED` («Estado SIS no verificado»)
  - `SIS_SIMULATED_INELIGIBLE` («No elegible en entorno sintético»)

## 3. Extensión aditiva de `hospital_records` (`OBS-006-05`)

| Columna | Tipo PostgreSQL | Restricciones e invariantes |
| --- | --- | --- |
| `id` *(existente)* | `UUID` | PK, **inmutable** (trigger `BEFORE UPDATE`). |
| `synthetic_dni` *(existente)* | `VARCHAR(16)` | `NOT NULL`, `UNIQUE`, **inmutable** tras creación (`FR-007`, trigger `BEFORE UPDATE`). |
| `hra_history_code` *(existente)* | `VARCHAR(32)` | `NOT NULL`, `UNIQUE`, **inmutable** tras creación (`FR-007`, trigger `BEFORE UPDATE`). |
| `full_name` *(existente)* | `VARCHAR(160)` | `NOT NULL`, `CHECK (btrim(full_name) <> '' AND char_length(btrim(full_name)) BETWEEN 3 AND 160)`. Único campo textual corregible. |
| `is_synthetic` *(existente)* | `BOOLEAN` | `NOT NULL DEFAULT true`, **inmutable** (trigger `BEFORE UPDATE`). |
| `created_at` *(existente)* | `TIMESTAMPTZ(6)` | `NOT NULL DEFAULT CURRENT_TIMESTAMP`, **inmutable** (trigger `BEFORE UPDATE`). |
| `data_source` *(nueva)* | `"HospitalRecordDataSource"` | `NOT NULL DEFAULT 'LEGACY_PRE_SPEC006'`, **inmutable** tras creación (procedencia original del registro). |
| `data_recorded_at` *(nueva)* | `TIMESTAMPTZ(6)` | `NOT NULL DEFAULT CURRENT_TIMESTAMP`, **inmutable** (instante de captura original; backfill = `created_at`). |
| `created_by_account_id` *(nueva)* | `UUID` | `NULL`, FK → `digital_accounts(id)` `ON DELETE RESTRICT`, **inmutable** (nunca se inventa para filas `DEMO_SEED` o `LEGACY_PRE_SPEC006`). |
| `last_correction_source` *(nueva)* | `"HospitalRecordDataSource"` | `NULL`, `CHECK (last_correction_source IS NULL OR last_correction_source = 'MANUAL_HRA')`. Se fija a `'MANUAL_HRA'` al aplicar una corrección controlada sin alterar `data_source` ni `created_by_account_id`. |
| `last_corrected_at` *(nueva)* | `TIMESTAMPTZ(6)` | `NULL`, `CHECK ((last_correction_source IS NULL AND last_corrected_at IS NULL) OR (last_correction_source IS NOT NULL AND last_corrected_at IS NOT NULL))`. |
| `updated_at` *(nueva)* | `TIMESTAMPTZ(6)` | `NOT NULL DEFAULT CURRENT_TIMESTAMP` (backfill = `created_at`; actualizado en cada corrección). |
| `version` *(nueva)* | `INTEGER` | `NOT NULL DEFAULT 1`, `CHECK (version >= 1)`. Se incrementa en `+1` en cada corrección controlada. |

**Backfill exacto por pares y compatibilidad con fixtures heredadas (`OBS-006-05`)**:
- Backfill de `0017` mediante pares exactos `(synthetic_dni, hra_history_code)`:
  ```sql
  UPDATE hospital_records
  SET data_source = CASE
        WHEN (synthetic_dni, hra_history_code) IN (
          ('90000001', 'HRA-SYN-0001'),
          ('90000002', 'HRA-SYN-0002'),
          ('90000003', 'HRA-SYN-0003')
        ) THEN 'DEMO_SEED'::"HospitalRecordDataSource"
        ELSE 'LEGACY_PRE_SPEC006'::"HospitalRecordDataSource"
      END,
      data_recorded_at = created_at,
      updated_at = created_at;
  ```
- **Restricción sintética estricta compatible con `SPEC-001`–`005`**:
  - `CHECK (btrim(synthetic_dni) <> '' AND btrim(hra_history_code) <> '')` a nivel general.
  - `CHECK (data_source <> 'MANUAL_HRA' OR (is_synthetic = true AND synthetic_dni ~ '^9[0-9]{7}$' AND hra_history_code ~ '^HRA-SYN-[0-9]{4,}$' AND created_by_account_id IS NOT NULL))` garantizando físicamente el formato sintético estricto y atribución obligatoria para todo registro manual sin romper fixtures heredadas (`HRA-SYN-PAGE-*`, `HRA-SYN-K6-*`, `HRA-SYN-REFLOAD-*`, `HRA-SYN-999` con `is_synthetic = false` en `referrals-foundation.test.ts`).
- **Triggers físicos sobre `hospital_records`**:
  - `trg_hospital_records_immutable_identity` (`BEFORE UPDATE FOR EACH ROW`): bloquea cualquier cambio en `id`, `synthetic_dni`, `hra_history_code`, `is_synthetic`, `created_at`, `data_source`, `data_recorded_at` o `created_by_account_id`, o decremento de `version`.
  - `trg_hospital_records_no_delete` (`BEFORE DELETE FOR EACH ROW`): lanza excepción `hospital_records cannot be physically deleted`.
- **Siembra no destructiva (`synthetic.seed.ts`)**: `hospitalRecord.upsert` utiliza `update: {}` y `create: { ...record, dataSource: 'DEMO_SEED' }`.

## 4. Autoridad única de elegibilidad SIS (`appointment_demo_eligibility`, `OBS-006-02`, `OBS-006-06`)

Sin cambios de esquema sobre `appointment_demo_eligibility` (`0007_appointment_demo_eligibility`).

- **Derivación en lectura** al instante `now`:
  - Fila `modality = 'SIS'` con `valid_from <= now AND (valid_until IS NULL OR now < valid_until)`: `decision = 'ELIGIBLE'` → `SIS_SIMULATED_ELIGIBLE`; `decision = 'INELIGIBLE'` → `SIS_SIMULATED_INELIGIBLE`.
  - Ausencia de fila vigente → `SIS_UNVERIFIED`.
- **Matriz determinista de transiciones (cero actualización in-place de `decision`, cero borrado físico)**:

| Estado actual en `now` | Condición temporal | Acción sobre `appointment_demo_eligibility` (`modality = 'SIS'`) |
| --- | --- | --- |
| Cualquiera | Target == estado actual | No-op sobre elegibilidad (si tampoco cambia `fullName` → `400 NO_EFFECTIVE_CHANGE`). |
| Cualquiera | Existe fila `SIS` futura (`valid_from > now`) | Rechazo `409 COVERAGE_PERIOD_CONFLICT` (rollback total). |
| Fila vigente `SIS` | `valid_from = now` (reloj coincidente) y target != actual | Rechazo `409 COVERAGE_PERIOD_CONFLICT` (no se sobrescribe `decision` ni se viola `valid_until > valid_from`). |
| Sin fila vigente | Sin filas futuras, target = `ELIGIBLE` / `INELIGIBLE` | `INSERT` fila `[now, NULL)` con `decision` y `fixture_ref = 'manual_hra_intake' | 'manual_hra_correction'`. |
| Fila vigente (`valid_from < now`) | Sin filas futuras, target = `ELIGIBLE` / `INELIGIBLE` | `UPDATE` solo `valid_until = now` en fila previa + `INSERT` fila `[now, NULL)`. |
| Fila vigente (`valid_from < now`) | Sin filas futuras, target = `SIS_UNVERIFIED` | `UPDATE` solo `valid_until = now` en fila previa (sin nuevo `INSERT`). |

- **Invariantes**: filas `PARTICULAR` y `REFERRED` intactas; `appointments`, `appointment_tickets` y `referrals` ya consolidadas nunca se modifican retrospectivamente.

## 5. Nuevas tablas de soporte (`0017`)

### 5.1 `hospital_record_scopes`

| Columna | Tipo | Restricciones |
| --- | --- | --- |
| `account_id` | `UUID` | PK compuesta, FK → `digital_accounts(id)` `ON DELETE RESTRICT` |
| `establishment_id` | `UUID` | PK compuesta, FK → `hra_establishment(id)` `ON DELETE RESTRICT` |
| `action` | `VARCHAR(32)` | PK compuesta, `CHECK (action IN ('create_manual', 'lookup', 'correct'))` |
| `revoked_at` | `TIMESTAMPTZ(6)` | `NULL` mientras esté vigente |

### 5.2 `hospital_record_corrections` (append-only)

| Columna | Tipo | Restricciones |
| --- | --- | --- |
| `id` | `UUID` | PK |
| `hospital_record_id` | `UUID` | `NOT NULL`, FK → `hospital_records(id)` `ON DELETE RESTRICT` |
| `sequence` | `INTEGER` | `NOT NULL`, `CHECK (sequence >= 1)`, `UNIQUE (hospital_record_id, sequence)` |
| `actor_account_id` | `UUID` | `NOT NULL`, FK → `digital_accounts(id)` `ON DELETE RESTRICT` |
| `reason_code` | `"HospitalRecordCorrectionReason"` | `NOT NULL` |
| `changed_fields` | `TEXT[]` | `NOT NULL`, `CHECK (cardinality(changed_fields) >= 1 AND changed_fields <@ ARRAY['fullName','sisCoverageStatus']::text[])` |
| `previous_full_name` | `VARCHAR(160)` | `NULL` (poblado solo si cambió `fullName`; no se expone en auditoría general ni logs) |
| `new_full_name` | `VARCHAR(160)` | `NULL` (poblado solo si cambió `fullName`; no se expone en auditoría general ni logs) |
| `sis_status_before` | `"SisCoverageDisplayStatus"` | `NULL` (poblado solo si cambió `sisCoverageStatus`) |
| `sis_status_after` | `"SisCoverageDisplayStatus"` | `NULL` (poblado solo si cambió `sisCoverageStatus`) |
| `data_source` | `"HospitalRecordDataSource"` | `NOT NULL`, `CHECK (data_source = 'MANUAL_HRA')` |
| `occurred_at` | `TIMESTAMPTZ(6)` | `NOT NULL DEFAULT CURRENT_TIMESTAMP` |
| `correlation_id` | `UUID` | `NOT NULL` |

- Índice `(hospital_record_id, sequence DESC)`. Trigger `BEFORE UPDATE OR DELETE` → excepción `hospital_record_corrections is append-only`.

### 5.3 `patient_notification_consents` y `patient_notification_consent_events` (`RF-015`, `OBS-006-08`)

#### `patient_notification_consents` (1:1 con `digital_accounts`)

| Columna | Tipo | Restricciones |
| --- | --- | --- |
| `account_id` | `UUID` | PK, FK → `digital_accounts(id)` `ON DELETE RESTRICT` |
| `granted` | `BOOLEAN` | `NOT NULL DEFAULT false` |
| `consent_version` | `VARCHAR(32)` | `NOT NULL`, `CHECK (consent_version = 'optin-v1')` (versión autorizada por el servidor) |
| `version` | `INTEGER` | `NOT NULL DEFAULT 1`, `CHECK (version >= 1)` (versión lógica inicial `0` cuando aún no existe fila) |
| `granted_at` | `TIMESTAMPTZ(6)` | `NULL` |
| `revoked_at` | `TIMESTAMPTZ(6)` | `NULL` |
| `updated_at` | `TIMESTAMPTZ(6)` | `NOT NULL DEFAULT CURRENT_TIMESTAMP` |

- `CHECK ((granted = true AND granted_at IS NOT NULL) OR (granted = false AND (revoked_at IS NOT NULL OR granted_at IS NULL)))`.
- Trigger `BEFORE DELETE` → prohíbe borrado físico.

#### `patient_notification_consent_events` (append-only)

| Columna | Tipo | Restricciones |
| --- | --- | --- |
| `id` | `UUID` | PK |
| `account_id` | `UUID` | `NOT NULL`, FK → `digital_accounts(id)` `ON DELETE RESTRICT` |
| `sequence` | `INTEGER` | `NOT NULL`, `CHECK (sequence >= 1)`, `UNIQUE (account_id, sequence)` |
| `granted` | `BOOLEAN` | `NOT NULL` |
| `consent_version` | `VARCHAR(32)` | `NOT NULL`, `CHECK (consent_version = 'optin-v1')` |
| `channel` | `VARCHAR(32)` | `NOT NULL DEFAULT 'VERIFIED_ACCOUNT_EMAIL'`, `CHECK (channel = 'VERIFIED_ACCOUNT_EMAIL')` |
| `occurred_at` | `TIMESTAMPTZ(6)` | `NOT NULL DEFAULT CURRENT_TIMESTAMP` |
| `correlation_id` | `UUID` | `NOT NULL` |

- Índice `(account_id, sequence DESC)`. Trigger `BEFORE UPDATE OR DELETE` → excepción `patient_notification_consent_events is append-only`.

## 6. Permisos, auditoría y orden exacto de bloqueos (`OBS-006-06`)

- **Permisos nuevos (`HRA_PERMISSIONS`)**:
  - `PACIENTE`: `notification_consent:read_own`, `notification_consent:manage_own`.
  - `ADMISION_HRA`: `hospital_record:create_manual`, `hospital_record:lookup`, `hospital_record:correct` (+ fila activa en `hospital_record_scopes` y MFA).
- **Auditoría (`0016`)**: `HOSPITAL_RECORD_CREATED`, `HOSPITAL_RECORD_LOOKUP`, `HOSPITAL_RECORD_CORRECTED`, `SIS_COVERAGE_UPDATED`, `NOTIFICATION_CONSENT_UPDATED`; metadatos permitidos en `AuditRepository`: `scope: 'patient_portal'`, `lookupKind`, `consentGranted`, `sisStatusAfter` (nunca DNI ni nombres).
- **Orden estricto de bloqueos (100 % compatible con `appointment-transaction.ts`)**:
  1. `pg_advisory_xact_lock` (idempotencia en `idempotency_records`)
  2. `digital_accounts` (`ORDER BY id FOR UPDATE`) → `sessions` / RBAC (`FOR SHARE`) → `hospital_record_scopes` (`FOR SHARE`)
  3. **`hra_establishment` (`WHERE singleton_key = 1 FOR UPDATE`, reutilizando `lockSchedulingEstablishment`)**
  4. Evaluación de reloj autoritativo `now = clock?.() ?? clock_timestamp()` + revalidación de autorización (`authorizeInTransaction(..., () => now)` y scope vigente)
  5. `hospital_records` (`FOR UPDATE`) / `patient_notification_consents` (`FOR UPDATE`)
  6. `appointment_demo_eligibility` (`modality = 'SIS' ORDER BY valid_from ASC, id ASC FOR UPDATE`) → tablas append-only → `security_audit_logs`
- **Lectura agregada `GET /patient-portal/summary`**: transacción **`REPEATABLE READ`** con reintento acotado (1) ante `40001`/`P2034`, reutilizando `inspectReferralScheduling` y las proyecciones autorizadas de `SPEC-004`/`SPEC-005`.
