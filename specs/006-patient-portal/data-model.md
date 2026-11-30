# Data Model — SPEC-006 (Portal integral del paciente del HRA y acceso asistido)

**Branch**: `006-patient-portal` · **Date**: 2026-11-30 (America/Lima) · **Spec**: [SPEC-006](spec.md)

Diseño técnico aditivo sobre PostgreSQL 16 y Prisma 7. Conserva intactos los esquemas y checksums de las migraciones `0001_init_auth_roles` a `0015_referral_return`. Las migraciones nuevas parten de `0016` y deben ser ejecutables tanto sobre base limpia como sobre una base poblada con `SPEC-001`–`SPEC-005`.

## 1. Estrategia de migraciones aditivas (`0016`–`0017`)

| Migración | Propósito | Regla PostgreSQL |
| --- | --- | --- |
| `0016_patient_portal_audit_actions` | Agregar los 5 valores nuevos al enum `"AuditAction"`: `HOSPITAL_RECORD_CREATED`, `HOSPITAL_RECORD_LOOKUP`, `HOSPITAL_RECORD_CORRECTED`, `SIS_COVERAGE_UPDATED`, `NOTIFICATION_CONSENT_UPDATED`. | Confirmar nuevos valores de enum en una migración separada antes de referenciarlos en restricciones o código (mismo patrón de `0004`, `0006`, `0012`). |
| `0017_patient_portal_records_and_consent` | Crear enums `HospitalRecordDataSource`, `HospitalRecordCorrectionReason`, `SisCoverageDisplayStatus`; extender `hospital_records` con procedencia, marcas temporales, versión y creador (con backfill compatible); crear triggers de inmutabilidad y anti-DELETE; crear `hospital_record_scopes`, `hospital_record_corrections`, `patient_notification_consents` y `patient_notification_consent_events`. | Compatible con upgrade de base poblada sin asumir que las filas históricas procedan de alta manual. |

## 2. Enums nuevos

- **`HospitalRecordDataSource`**:
  - `MANUAL_HRA`: alta manual sintética realizada por personal `ADMISION_HRA` autorizado vía `SPEC-006`.
  - `DEMO_SEED`: registro sintético inicial de la línea base sembrada (`synthetic.seed.ts`: `HRA-SYN-0001`..`0003`).
  - `LEGACY_PRE_SPEC006`: registro sintético preexistente en base de datos anterior a `0017` cuya procedencia no corresponde a la semilla base ni a un alta manual registrada en `SPEC-006`.
  - *(Extensibilidad `SPEC-011`: en el futuro se podrá añadir un valor aditivo para el adaptador externo de identidad sin alterar registros existentes.)*
- **`HospitalRecordCorrectionReason`** (catálogo controlado sintético, sin texto libre):
  - `NAME_TYPO_CORRECTION`
  - `SIS_COVERAGE_VERIFICATION_UPDATE`
  - `ADMINISTRATIVE_DATA_CORRECTION`
- **`SisCoverageDisplayStatus`** (proyección derivada y valor de entrada controlada sobre `appointment_demo_eligibility`):
  - `SIS_SIMULATED_ELIGIBLE` («SIS simulado elegible»)
  - `SIS_UNVERIFIED` («Estado SIS no verificado»)
  - `SIS_SIMULATED_INELIGIBLE` («No elegible en entorno sintético»)

## 3. Extensión aditiva de `hospital_records` (entidad canónica reutilizada)

| Columna | Tipo PostgreSQL | Restricciones e invariantes |
| --- | --- | --- |
| `id` *(existente)* | `UUID` | PK, inmutable (trigger `BEFORE UPDATE`). |
| `synthetic_dni` *(existente)* | `VARCHAR(16)` | `NOT NULL`, `UNIQUE`, `CHECK (synthetic_dni ~ '^9[0-9]{7}$')`, **inmutable** tras creación (`FR-007`, trigger `BEFORE UPDATE`). |
| `hra_history_code` *(existente)* | `VARCHAR(32)` | `NOT NULL`, `UNIQUE`, `CHECK (hra_history_code ~ '^HRA-SYN-[0-9]{4,}$')`, **inmutable** tras creación (`FR-007`, trigger `BEFORE UPDATE`). |
| `full_name` *(existente)* | `VARCHAR(160)` | `NOT NULL`, `CHECK (btrim(full_name) <> '' AND char_length(btrim(full_name)) BETWEEN 3 AND 160)`. Único campo textual editable por corrección controlada. |
| `is_synthetic` *(existente)* | `BOOLEAN` | `NOT NULL DEFAULT true`, `CHECK (is_synthetic = true)`, inmutable (trigger `BEFORE UPDATE`). |
| `created_at` *(existente)* | `TIMESTAMPTZ(6)` | `NOT NULL DEFAULT CURRENT_TIMESTAMP`, inmutable (trigger `BEFORE UPDATE`). |
| `data_source` *(nueva)* | `"HospitalRecordDataSource"` | `NOT NULL DEFAULT 'LEGACY_PRE_SPEC006'`. En backfill de `0017`: filas con `hra_history_code IN ('HRA-SYN-0001','HRA-SYN-0002','HRA-SYN-0003') AND synthetic_dni IN ('90000001','90000002','90000003')` → `'DEMO_SEED'`; resto de filas preexistentes → `'LEGACY_PRE_SPEC006'`. Altas nuevas por API → `'MANUAL_HRA'`. |
| `data_recorded_at` *(nueva)* | `TIMESTAMPTZ(6)` | `NOT NULL DEFAULT CURRENT_TIMESTAMP`. En backfill de `0017`: igualado a `created_at`. Refleja el instante de captura inicial o de la última corrección administrativa. |
| `updated_at` *(nueva)* | `TIMESTAMPTZ(6)` | `NOT NULL DEFAULT CURRENT_TIMESTAMP`. En backfill de `0017`: igualado a `created_at`. |
| `version` *(nueva)* | `INTEGER` | `NOT NULL DEFAULT 1`, `CHECK (version >= 1)`. Se incrementa en `+1` en cada corrección controlada (`PATCH`) para bloqueo optimista (`expectedVersion`). |
| `created_by_account_id` *(nueva)* | `UUID` | `NULL`, FK → `digital_accounts(id)` `ON DELETE RESTRICT`. `CHECK (data_source <> 'MANUAL_HRA' OR created_by_account_id IS NOT NULL)`. |

**Triggers físicos sobre `hospital_records`**:
- `trg_hospital_records_immutable_identity` (`BEFORE UPDATE FOR EACH ROW`): lanza excepción `hospital_records immutable identity fields cannot be modified` si cambia `id`, `synthetic_dni`, `hra_history_code`, `is_synthetic` o `created_at`, o si `NEW.version < OLD.version`.
- `trg_hospital_records_no_delete` (`BEFORE DELETE FOR EACH ROW`): lanza excepción `hospital_records cannot be physically deleted`.

**Regla de no-creación automática de cuentas**: `digital_accounts` y `account_hospital_links` NO sufren modificaciones de esquema ni se insertan durante `POST /admin/hospital-records`. La vinculación permanece exclusivamente en `POST /admin/hospital-record-links` (`SPEC-001`, Opción A en `FR-003`).

## 4. Autoridad única de elegibilidad SIS (`appointment_demo_eligibility`, sin cambios de esquema)

Se reutiliza exactamente la tabla existente `appointment_demo_eligibility` (`0007_appointment_demo_eligibility`) y la lógica de lectura de `demo-eligibility.ts`:

- **Derivación de estado SIS al instante `now`**:
  ```sql
  SELECT decision, valid_from, valid_until, fixture_ref
  FROM appointment_demo_eligibility
  WHERE patient_id = $patientId::uuid
    AND modality = 'SIS'::"AppointmentModality"
    AND valid_from <= $now
    AND (valid_until IS NULL OR $now < valid_until)
  ```
  - Fila con `decision = 'ELIGIBLE'` → `SIS_SIMULATED_ELIGIBLE`.
  - Sin fila vigente → `SIS_UNVERIFIED`.
  - Fila con `decision = 'INELIGIBLE'` → `SIS_SIMULATED_INELIGIBLE`.
- **Actualización transaccional (solo `modality = 'SIS'`)**:
  - Se ejecuta bajo `SELECT ... FROM hospital_records WHERE id = $recordId::uuid FOR UPDATE`.
  - Bloquea filas de `appointment_demo_eligibility` donde `patient_id = $recordId::uuid AND modality = 'SIS'` con `ORDER BY valid_from ASC, id ASC FOR UPDATE`.
  - Si existe una fila futura (`valid_from > now`) que colisionaría con `[now, NULL)`, la operación devuelve `409 COVERAGE_PERIOD_CONFLICT` sin mutar datos.
  - Si existe una fila vigente con `valid_from < now`, se cierra con `UPDATE appointment_demo_eligibility SET valid_until = now WHERE id = $activeId`.
  - Si existe una fila vigente creada en el exacto mismo instante `valid_from = now` (escenario de reloj controlado en pruebas): si el destino es `SIS_UNVERIFIED` se cierra/invalida solo si no viola `valid_until > valid_from` (o se requiere avance mínimo / rechazo `409 COVERAGE_PERIOD_CONFLICT` documentado) —en concreto, para evitar `DELETE` físico sobre `appointment_demo_eligibility`, si `valid_from = now` y el estado destino es `ELIGIBLE`/`INELIGIBLE`, se actualiza `decision` y `fixture_ref` de esa fila del mismo instante; si el destino es `SIS_UNVERIFIED` sobre una fila con `valid_from = now`, se requiere `now > valid_from` (`409 COVERAGE_PERIOD_CONFLICT`), preservando así la inexistencia de borrado físico y el `CHECK (valid_until > valid_from)` en todos los casos.
  - Si el estado destino es `SIS_SIMULATED_ELIGIBLE` o `SIS_SIMULATED_INELIGIBLE` y se cerró una fila previa (`valid_from < now`) o no había fila, se inserta una nueva fila con `valid_from = now`, `valid_until = NULL`, `decision = 'ELIGIBLE' | 'INELIGIBLE'` y `fixture_ref = 'manual_hra_intake'` (en alta) o `'manual_hra_correction'` (en corrección).
  - Las filas con `modality = 'PARTICULAR'` o `'REFERRED'`, así como `appointments`, `appointment_tickets` y `referrals`, **nunca** son tocadas.

## 5. Nuevas tablas de soporte (`0017`)

### 5.1 `hospital_record_scopes` (Concesiones individuales HRA para `ADMISION_HRA`)

| Columna | Tipo | Restricciones |
| --- | --- | --- |
| `account_id` | `UUID` | PK compuesta, FK → `digital_accounts(id)` `ON DELETE RESTRICT` |
| `establishment_id` | `UUID` | PK compuesta, FK → `hra_establishment(id)` `ON DELETE RESTRICT` |
| `action` | `VARCHAR(32)` | PK compuesta, `CHECK (action IN ('create_manual', 'lookup', 'correct'))` |
| `revoked_at` | `TIMESTAMPTZ(6)` | `NULL` mientras la concesión esté vigente |

Sigue el patrón exacto de `referral_scopes` (`SPEC-005`): sin UI ni API de administración de concesiones; el acceso laboral exige simultáneamente rol `ADMISION_HRA`, permiso RBAC, MFA vigente y fila activa (`revoked_at IS NULL`) en `hospital_record_scopes`.

### 5.2 `hospital_record_corrections` (Historial inmutable de correcciones `RF-013`)

| Columna | Tipo | Restricciones |
| --- | --- | --- |
| `id` | `UUID` | PK |
| `hospital_record_id` | `UUID` | `NOT NULL`, FK → `hospital_records(id)` `ON DELETE RESTRICT` |
| `sequence` | `INTEGER` | `NOT NULL`, `CHECK (sequence >= 1)`, `UNIQUE (hospital_record_id, sequence)` |
| `actor_account_id` | `UUID` | `NOT NULL`, FK → `digital_accounts(id)` `ON DELETE RESTRICT` |
| `reason_code` | `"HospitalRecordCorrectionReason"` | `NOT NULL` |
| `changed_fields` | `TEXT[]` | `NOT NULL`, `CHECK (cardinality(changed_fields) >= 1 AND changed_fields <@ ARRAY['fullName','sisCoverageStatus']::text[])` |
| `previous_full_name` | `VARCHAR(160)` | `NULL` (poblado solo si cambió `fullName`) |
| `new_full_name` | `VARCHAR(160)` | `NULL` (poblado solo si cambió `fullName`) |
| `sis_status_before` | `"SisCoverageDisplayStatus"` | `NULL` (poblado solo si cambió `sisCoverageStatus`) |
| `sis_status_after` | `"SisCoverageDisplayStatus"` | `NULL` (poblado solo si cambió `sisCoverageStatus`) |
| `data_source` | `"HospitalRecordDataSource"` | `NOT NULL`, `CHECK (data_source = 'MANUAL_HRA')` |
| `occurred_at` | `TIMESTAMPTZ(6)` | `NOT NULL DEFAULT CURRENT_TIMESTAMP` |
| `correlation_id` | `UUID` | `NOT NULL` |

- **Índice**: `(hospital_record_id, sequence DESC)` para paginación keyset determinista.
- **Trigger `BEFORE UPDATE OR DELETE`**: lanza excepción `hospital_record_corrections is append-only`.
- **Proyección en auditoría general**: los eventos `HOSPITAL_RECORD_CORRECTED` y `SIS_COVERAGE_UPDATED` en `security_audit_logs` registran únicamente `actorAccountId`, `targetId = hospitalRecordId`, `reasonCode`, `correlationId` y metadatos permitidos (nunca `previous_full_name`, `new_full_name` ni DNI).

### 5.3 `patient_notification_consents` y `patient_notification_consent_events` (`RF-015`)

#### `patient_notification_consents` (estado vigente 1:1 con `digital_accounts`)

| Columna | Tipo | Restricciones |
| --- | --- | --- |
| `account_id` | `UUID` | PK, FK → `digital_accounts(id)` `ON DELETE RESTRICT` |
| `granted` | `BOOLEAN` | `NOT NULL DEFAULT false` |
| `consent_version` | `VARCHAR(32)` | `NOT NULL`, `CHECK (consent_version ~ '^optin-v[0-9]+$')` (inicial `'optin-v1'`) |
| `version` | `INTEGER` | `NOT NULL DEFAULT 1`, `CHECK (version >= 1)` (control optimista `expectedVersion`; cuando aún no existe fila, la versión inicial lógica es `0`) |
| `granted_at` | `TIMESTAMPTZ(6)` | `NULL` |
| `revoked_at` | `TIMESTAMPTZ(6)` | `NULL` |
| `updated_at` | `TIMESTAMPTZ(6)` | `NOT NULL DEFAULT CURRENT_TIMESTAMP` |

- **CHECK de coherencia**: `(granted = true AND granted_at IS NOT NULL) OR (granted = false AND (revoked_at IS NOT NULL OR granted_at IS NULL))`.
- **Canal único ratificado (Opción A)**: no existe columna de correo alterno ni teléfono; el canal es implícita y exclusivamente `digital_accounts.email` con `contact_verified_at IS NOT NULL`.
- **Trigger `BEFORE DELETE`**: prohíbe eliminación física.

#### `patient_notification_consent_events` (historial inmutable para `SPEC-007` y auditoría)

| Columna | Tipo | Restricciones |
| --- | --- | --- |
| `id` | `UUID` | PK |
| `account_id` | `UUID` | `NOT NULL`, FK → `digital_accounts(id)` `ON DELETE RESTRICT` |
| `sequence` | `INTEGER` | `NOT NULL`, `CHECK (sequence >= 1)`, `UNIQUE (account_id, sequence)` |
| `granted` | `BOOLEAN` | `NOT NULL` |
| `consent_version` | `VARCHAR(32)` | `NOT NULL` |
| `channel` | `VARCHAR(32)` | `NOT NULL DEFAULT 'VERIFIED_ACCOUNT_EMAIL'`, `CHECK (channel = 'VERIFIED_ACCOUNT_EMAIL')` |
| `occurred_at` | `TIMESTAMPTZ(6)` | `NOT NULL DEFAULT CURRENT_TIMESTAMP` |
| `correlation_id` | `UUID` | `NOT NULL` |

- **Trigger `BEFORE UPDATE OR DELETE`**: lanza excepción `patient_notification_consent_events is append-only`.
- **Frontera de consumo para `SPEC-007`**: `SPEC-007` leerá `patient_notification_consents` unido a `digital_accounts` exigiendo `granted = true AND status = 'ACTIVE' AND contact_verified_at IS NOT NULL`.

## 6. Matriz de permisos, auditoría y orden de bloqueos

- **Nuevos permisos RBAC (`HRA_PERMISSIONS`)**:
  - `PACIENTE`: `notification_consent:read_own`, `notification_consent:manage_own` (se suman a `digital_account:read_own`, `hospital_record:read_own_linked`, `hra_establishment:read`, `hra_catalog:read_active`, `scheduling:*`, `appointment:*`, `referral:*`).
  - `ADMISION_HRA`: `hospital_record:create_manual`, `hospital_record:lookup`, `hospital_record:correct` (cada uno acompañado de concesión individual vigente en `hospital_record_scopes` y MFA obligatorio).
  - `ADMIN_SEGURIDAD`: conserva fiscalización vía `security_audit:read` sin heredar operaciones laborales de admisión ni consentimientos de pacientes.
- **Nuevas acciones de `AuditAction` (`0016`)**: `HOSPITAL_RECORD_CREATED`, `HOSPITAL_RECORD_LOOKUP`, `HOSPITAL_RECORD_CORRECTED`, `SIS_COVERAGE_UPDATED`, `NOTIFICATION_CONSENT_UPDATED`.
- **Metadatos permitidos en `AuditRepository`**: añadir `'patient_portal'` al enum `scope`, más campos acotados no personales (`lookupKind: 'SYNTHETIC_DNI' | 'HRA_HISTORY_CODE'`, `consentGranted: boolean`, `sisStatusAfter: SisCoverageDisplayStatus`).
- **Orden estricto de adquisición de bloqueos**:
  1. `pg_advisory_xact_lock` (idempotencia en `idempotency_records`)
  2. `digital_accounts` (`ORDER BY id FOR UPDATE`)
  3. `sessions`, `account_roles`, `roles`, `role_permissions`, `permissions` (`FOR SHARE`)
  4. `hospital_record_scopes` (`FOR SHARE`, cuando aplique operación laboral)
  5. `hra_establishment` (`WHERE singleton_key = 1 FOR SHARE`, cuando aplique ámbito HRA)
  6. `hospital_records` (`FOR UPDATE`, cuando aplique corrección o alta) / `patient_notification_consents` (`FOR UPDATE`, cuando aplique consentimiento)
  7. `appointment_demo_eligibility` (`ORDER BY valid_from ASC, id ASC FOR UPDATE`, solo `modality = 'SIS'`) → `hospital_record_corrections` / `patient_notification_consent_events` → `security_audit_logs`
