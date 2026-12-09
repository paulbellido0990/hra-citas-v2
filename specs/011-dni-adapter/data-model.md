# Data Model: SPEC-011 (Adaptador de Consulta Autorizada de DNI)

**Branch**: `011-dni-adapter` | **Date**: 2026-12-09 | **Spec**: [spec.md](./spec.md)

> **Inmutabilidad de migraciones previas**: Las migraciones `0001`–`0022` permanecen estrictamente intactas. `SPEC-011` introduce únicamente **1 migración aditiva** (`0023_spec011_dni_adapter_governance`) y **0 almacenamiento intermedio de identidad** (ni DNI completos ni nombres en tablas auxiliares ni en Redis).

---

## 1. Extensiones Aditivas a Enums Existentes (Migración `0023`)

### 1.1 `HospitalRecordDataSource` (existente en `hospital_records` y `hospital_record_corrections`)

Valores existentes preservados sin cambios:
- `LEGACY_PRE_SPEC006`
- `MANUAL_HRA`
- `DEMO_SEED`

Valores aditivos `SPEC-011`:
- `DNI_ADAPTER_STUB` — Datos incorporados por `ADMISION_HRA` mediante alta/corrección explícita respaldada por `ProvenanceReceipt` verificado proveniente del modo `stub` sintético.
- `DNI_ADAPTER_SANDBOX` — Reservado para modo `sandbox` autorizado (deshabilitado por defecto).
- `DNI_ADAPTER_API_PERU` — Reservado para proveedor real autorizado (deshabilitado por defecto).

### 1.2 `AuditAction` (existente en `security_audit_logs`)

Valores aditivos `SPEC-011` (preservando `AUTHORIZATION_DENIED` y `ABUSE_LIMIT_TRIGGERED` existentes):
- `DNI_LOOKUP_SUCCEEDED` — Consulta puntual autorizada con coincidencia entregada tras reautorización final.
- `DNI_LOOKUP_NOT_FOUND` — Consulta puntual autorizada válida sin coincidencia reportada.
- `DNI_LOOKUP_FAILED` — Fallo técnico controlado (timeout, indisponibilidad, respuesta inválida o error de configuración/autenticación del proveedor).
- `DNI_LOOKUP_QUOTA_EXCEEDED` — Bloqueo por agotamiento de cuota global diaria (`100`/día UTC) o cuota reportada por proveedor (diferenciado en `metadata.quotaScope`).

> **Regla de minimización en `security_audit_logs.metadata`**: Solo se permiten claves no sensibles: `purposeCode`, `operationalMode`, `resultCategory`, `quotaScope`, `consentBasisRef` (UUID sintético de constancia), `dniPrefixMask` opcional prohibido (no almacenar ni DNI completo ni parcial reversible ni nombre completo ni tokens ni carga cruda).

---

## 2. Nuevas Tablas Aditivas en PostgreSQL (Migración `0023`)

### 2.1 `dni_adapter_daily_quota` (Cuota Global Diaria Atómica UTC — Q4)

| Columna | Tipo PostgreSQL | Restricciones | Propósito |
|---|---|---|---|
| `quota_date_utc` | `DATE` | `PRIMARY KEY` | Fecha UTC del día de corte (`(clock_timestamp() AT TIME ZONE 'UTC')::date`). |
| `consumed_count` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK (consumed_count >= 0)` | Invocaciones admitidas y contabilizadas atómicamente antes de llamar a FastAPI (incluye misses, errores y timeouts). |
| `daily_limit` | `INTEGER` | `NOT NULL CHECK (daily_limit >= 1)` | Límite configurado vigente al momento de la reserva (referencia sintética inicial: `100`). |
| `updated_at` | `TIMESTAMPTZ(6)` | `NOT NULL DEFAULT clock_timestamp()` | Marca temporal de última reserva atómica. |

- **Operación atómica multi-réplica**:
  ```sql
  INSERT INTO dni_adapter_daily_quota (quota_date_utc, consumed_count, daily_limit, updated_at)
  VALUES ((clock_timestamp() AT TIME ZONE 'UTC')::date, 1, $1, clock_timestamp())
  ON CONFLICT (quota_date_utc) DO UPDATE
    SET consumed_count = dni_adapter_daily_quota.consumed_count + 1,
        daily_limit = EXCLUDED.daily_limit,
        updated_at = clock_timestamp()
    WHERE dni_adapter_daily_quota.consumed_count < $1
  RETURNING quota_date_utc, consumed_count, daily_limit;
  ```
- Si devuelve `0` filas → cuota global agotada (`429 DNI_GLOBAL_QUOTA_EXCEEDED`), sin invocar a FastAPI.
- Si falla la consulta/conexión SQL → fallo cerrado (`503 DNI_QUOTA_CONTROL_UNAVAILABLE`), sin invocar a FastAPI.

### 2.2 `dni_provenance_consumptions` (Control Anti-Replay de `ProvenanceReceipt`, Cero PII — Q2)

| Columna | Tipo PostgreSQL | Restricciones | Propósito |
|---|---|---|---|
| `receipt_jti` | `UUID` | `PRIMARY KEY` | Identificador único del recibo HMAC ya consumido en un alta (`RF-009`) o corrección (`RF-013`). |
| `actor_account_id` | `UUID` | `NOT NULL REFERENCES digital_accounts(id) ON DELETE RESTRICT` | Cuenta `ADMISION_HRA` que consumió el recibo. |
| `hospital_record_id` | `UUID` | `NOT NULL REFERENCES hospital_records(id) ON DELETE RESTRICT` | Registro hospitalario sobre el cual se aplicó la trazabilidad verificada. |
| `data_source` | `HospitalRecordDataSource` | `NOT NULL` | Procedencia verificada consolidada (`DNI_ADAPTER_STUB`, etc.). |
| `observed_at` | `TIMESTAMPTZ(6)` | `NOT NULL` | Marca temporal de observación del adaptador registrada en el recibo. |
| `consumed_at` | `TIMESTAMPTZ(6)` | `NOT NULL DEFAULT clock_timestamp()` | Instante de consumo en la transacción de `RF-009` o `RF-013`. |
| `expires_at` | `TIMESTAMPTZ(6)` | `NOT NULL` | Fecha de expiración del recibo (`observed_at + 5 min`) para depuración segura. |

- **Cero PII**: No almacena DNI, nombre completo ni respuesta del proveedor.
- **Unicidad**: La PK sobre `receipt_jti` garantiza consumo de un solo uso dentro de la misma transacción ACID de `RF-009` o `RF-013`.

### 2.3 Reutilización de Tablas Existentes (Sin Cambios de Esquema)

- `rate_limits` (`RateLimiterPostgres`): Almacena la nueva política independiente `'dni_adapter_lookup'` (`threshold=10`, `windowMinutes=15`, `blockMinutes=15`, clave HMAC por `actorAccountId`), aislada de `'hospital_record_lookup'` (`SPEC-006`).
- `permissions` & `role_permissions`: Nuevo permiso `hospital_record:dni_adapter_lookup` asignado **exclusivamente** al rol `ADMISION_HRA` (nunca automáticamente a `ADMIN_SEGURIDAD`).
- `hospital_record_scopes`: Concesión individual explícita `(account_id, establishment_id, action='dni_adapter_lookup')` sin sembrar concesiones globales.
- `hospital_records` y `hospital_record_corrections`: Conservan `dataSource`, `dataRecordedAt`, `lastCorrectionSource`, `lastCorrectedAt` y el historial inmutable `HospitalRecordCorrection`, preservando `syntheticDni` y `hraHistoryCode` inmutables.

---

## 3. Estructuras Transitorias (Solo en Memoria / Tránsito HTTP — Cero Persistencia)

### 3.1 `DniLookupRequest` (Entrada pública Express)

- `syntheticDni`: `string` (`^\d{8}$`, validado contra el rango sintético permitido en modos no productivos).
- `purposeCode`: enum cerrado (`ADMISSION_NEW_RECORD`, `ADMISSION_RECORD_CORRECTION`, `ADMISSION_IDENTITY_ASSISTANCE`).
- `consentAttestation`: objeto puntual obligatorio:
  - `attested`: `true` (literal obligatorio).
  - `attestationId`: `UUID` puntual generado por solicitud.
  - `basisType`: enum cerrado (`SYNTHETIC_EXPLICIT_CONSENT`).
  - `targetScope`: enum (`SINGLE_DNI_LOOKUP`).

### 3.2 `ProvenanceReceipt` (Token HMAC-SHA256 Opaco, Cero PII)

- Formato: `v1.<base64url(payloadJson)>.<base64url(hmacSha256)>` firmado con `DNI_PROVENANCE_SEAL_KEY` y prefijo de dominio `'HRA_DNI_PROVENANCE_V1'`.
- Campos del payload (todos no-PII):
  - `v`: `1`
  - `jti`: `UUID`
  - `actorAccountId`: `UUID`
  - `sessionId`: `UUID`
  - `purposeCode`: enum
  - `dataSource`: `DNI_ADAPTER_STUB | DNI_ADAPTER_SANDBOX | DNI_ADAPTER_API_PERU`
  - `operationalMode`: `stub | sandbox | live`
  - `dniHash`: HMAC-SHA256 con clave de `syntheticDni`
  - `nameHash`: HMAC-SHA256 con clave del `fullName` normalizado
  - `observedAt`: ISO-8601 UTC
  - `expiresAt`: ISO-8601 UTC (`observedAt + 300 s`)

### 3.3 Ciclo de Vida de Estados del Resultado Transitorio

```text
IDLE -> REQUESTING -> [MATCHED (TTL <= 5 min, no-store) | NOT_FOUND | DEGRADED_ERROR | ABUSE_BLOCKED | GLOBAL_QUOTA_EXCEEDED | PROVIDER_QUOTA_EXCEEDED]
MATCHED -> INVALIDATED (cuando: now > expiresAt || cambia DNI || cierre sesión || revocación || consumo único en RF-009/RF-013)
```
