# Data Model: Asistente Virtual Administrativo HRA (SPEC-012)

**Feature**: `012-ai-chatbot` | **Date**: 2026-12-10 | **Migrations Reserved**: `0025`, `0026` (tras merge de `SPEC-011` `0023`/`0024`)

> **Principio rector (`Q2`)**: NO se crean tablas de historial conversacional permanente ni se persisten mensajes completos de usuarios o respuestas crudas del modelo.

## 1. Extensiones Aditivas de Enums (Migración Reservada `0025_spec012_chatbot_enums`)

### `AuditAction` (aditivo en `security_audit_logs`)
- `CHATBOT_TURN_PROCESSED`, `CHATBOT_CLINICAL_REFUSAL`, `CHATBOT_SECURITY_REFUSAL`, `CHATBOT_TOOL_AUTHORIZED`, `CHATBOT_TOOL_DENIED`, `CHATBOT_DRAFT_CREATED`, `CHATBOT_ACTION_CONFIRMED`, `CHATBOT_FALLBACK_ACTIVATED`, `CHATBOT_QUOTA_EXCEEDED`, `CHATBOT_LEASE_UNCERTAIN`

### Enums Cerrados Específicos de SPEC-012
- `ChatbotDraftOperation`: `CONFIRM_APPOINTMENT`, `CANCEL_MY_APPOINTMENT`
- `ChatbotDraftStatus`: `PENDING`, `CONSUMED`, `INVALIDATED`, `EXPIRED`
- `ChatbotOperationalMode`: `STUB`, `GEMINI`, `FAQ_FALLBACK`
- `ChatbotLeaseState`: `AVAILABLE`, `IN_FLIGHT`, `UNCERTAIN`
- `ChatbotDispatchStatus`: `NOT_DISPATCHED`, `TERMINAL_PROVIDER_RESPONSE`, `DISPATCH_UNCERTAIN`
- `ChatbotHandleResourceType`: `SLOT`, `APPOINTMENT`, `REFERRAL`
- `ChatbotIntentCode`: `FAQ_HELP`, `SEARCH_SPECIALTIES`, `SEARCH_SLOTS`, `MY_APPOINTMENTS`, `MY_REFERRALS`, `DRAFT_BOOKING`, `DRAFT_CANCELLATION`, `CONFIRM_BOOKING`, `CANCEL_BOOKING`, `CLINICAL_OUT_OF_SCOPE`, `SECURITY_REJECTED`, `PRIVACY_REFORMULATION`, `UNSUPPORTED_OPERATION`, `UNKNOWN`
- `ChatbotOutcomeCode`: `SUCCESS`, `FALLBACK_QUOTA`, `FALLBACK_CONCURRENCY`, `FALLBACK_TIMEOUT`, `FALLBACK_ERROR`, `FALLBACK_DISABLED`, `DENIED_AUTH`, `REFUSED_CLINICAL`, `REFUSED_SECURITY`, `REFUSED_PRIVACY`

---

## 2. Tablas Relacionales Aditivas (Migración Reservada `0026_spec012_chatbot_governance`)

### 2.1 `chatbot_session_epochs` (Serialización anti-carrera — `OBS-012-13-R1`)
| Columna | Tipo PostgreSQL | Restricciones | Propósito |
|---|---|---|---|
| `session_id` | `UUID` | `PK`, `FK -> sessions(id) ON DELETE CASCADE` | Sesión activa (bloqueada con `FOR UPDATE` en `clear`/creación de handle/borrador) |
| `epoch` | `BIGINT` | `NOT NULL`, `DEFAULT 1`, `CHECK (epoch >= 1)` | Generación monotónica incrementada en `clear`, `logout` y revocación |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL`, `DEFAULT now()` | Último incremento |

### 2.2 `chatbot_opaque_handles` (Resolución segura multi-réplica — `OBS-012-13-R1`)
| Columna | Tipo PostgreSQL | Restricciones | Propósito |
|---|---|---|---|
| `handle_token` | `VARCHAR(24)` | `PK`, `CHECK (handle_token ~ '^(slot|appt|ref)_[0-9a-f]{8}$')` | Referencia opaca no autorizante y no predecible |
| `actor_account_id` | `UUID` | `NOT NULL`, `FK -> digital_accounts(id)` | Titular exacto |
| `session_id` | `UUID` | `NOT NULL`, `FK -> sessions(id) ON DELETE CASCADE` | Sesión exacta |
| `session_epoch` | `BIGINT` | `NOT NULL`, `CHECK (session_epoch >= 1)` | Debe coincidir con `chatbot_session_epochs.epoch` |
| `resource_type` | `ChatbotHandleResourceType` | `NOT NULL` | `SLOT`, `APPOINTMENT` o `REFERRAL` |
| `resource_id` | `UUID` | `NOT NULL` | UUID real del recurso (siempre revalidado en Express) |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL`, `DEFAULT now()` | Creación |
| `expires_at` | `TIMESTAMPTZ` | `NOT NULL`, `CHECK (expires_at > created_at AND expires_at <= created_at + INTERVAL '5 minutes')` | Vigencia máxima `300 s` |

- **Índices**: `(session_id, session_epoch)`, `(expires_at)`. Purga automática de filas expiradas o de epochs obsoletos.

### 2.3 `chatbot_action_drafts` (Borradores ACID — `RF-049`, `RF-050`, `OBS-012-13-R1`)
| Columna | Tipo PostgreSQL | Restricciones | Propósito |
|---|---|---|---|
| `id` | `UUID` | `PK` | `draftId` |
| `actor_account_id` | `UUID` | `NOT NULL`, `FK -> digital_accounts(id)` | Titular autorizado |
| `session_id` | `UUID` | `NOT NULL`, `FK -> sessions(id)` | Sesión vinculada |
| `session_epoch` | `BIGINT` | `NOT NULL`, `CHECK (session_epoch >= 1)` | Serializado bajo `chatbot_session_epochs FOR UPDATE` |
| `operation_type` | `ChatbotDraftOperation` | `NOT NULL` | `CONFIRM_APPOINTMENT` o `CANCEL_MY_APPOINTMENT` |
| `params_json` | `JSONB` | `NULL` (solo en `PENDING`; purgado a `NULL` en terminales) | Parámetros normalizados e inmutables (modalidad `SIS`/`PARTICULAR`/`REFERRED`) |
| `params_sha256` | `CHAR(64)` | `NOT NULL` | Huella SHA-256 canónica de `params_json` |
| `summary_sha256` | `CHAR(64)` | `NOT NULL` | Huella del resumen visible (horario, modalidad, tarifa ficticia) |
| `status` | `ChatbotDraftStatus` | `NOT NULL`, `DEFAULT 'PENDING'` | Máquina de estados cerrada |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL`, `DEFAULT now()` | Creación autoritativa |
| `expires_at` | `TIMESTAMPTZ` | `NOT NULL`, `CHECK (expires_at > created_at AND expires_at <= created_at + INTERVAL '5 minutes')` | `TTL = 300 s` |
| `consumed_at` | `TIMESTAMPTZ` | `NULL` | Consumo único ACID |
| `invalidated_at` | `TIMESTAMPTZ` | `NULL` | Invalidación |
| `idempotency_key` | `VARCHAR(128)` | `NULL` | Replay idempotente autorizado |
| `resulting_appointment_id` | `UUID` | `NULL`, `FK -> appointments(id)` | Resultado autoritativo de Express |

- **CHECK estricto**: `PENDING` (`params_json IS NOT NULL`, `consumed_at/invalidated_at NULL`), `CONSUMED` (`params_json IS NULL`, `consumed_at/idempotency_key/resulting_appointment_id NOT NULL`), `INVALIDATED` (`params_json IS NULL`, `invalidated_at NOT NULL`), `EXPIRED` (`params_json IS NULL`).

### 2.4 `chatbot_quota_daily` (RPD global `<= 20/día` en `America/Los_Angeles` — `OBS-012-12-R1`)
| Columna | Tipo PostgreSQL | Restricciones | Propósito |
|---|---|---|---|
| `quota_date_pt` | `DATE` | `PK` | `(now() AT TIME ZONE 'America/Los_Angeles')::date` |
| `daily_limit` | `INTEGER` | `NOT NULL`, `CHECK (daily_limit > 0 AND daily_limit <= 20)` | Inmutable por día (discrepancia entre réplicas → fail-closed) |
| `used_count` | `INTEGER` | `NOT NULL`, `DEFAULT 0`, `CHECK (used_count >= 0 AND used_count <= daily_limit)` | Reservas irreversibles previas al despacho |
| `uncertain_count` | `INTEGER` | `NOT NULL`, `DEFAULT 0`, `CHECK (uncertain_count >= 0)` | Despachos inciertos (`DISPATCH_UNCERTAIN`) |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL`, `DEFAULT now()` | Última reserva |

### 2.5 `chatbot_quota_dispatch_log` (Ventana rodante real de 60 s para RPM/TPM — `OBS-012-12-R1`)
| Columna | Tipo PostgreSQL | Restricciones | Propósito |
|---|---|---|---|
| `id` | `UUID` | `PK` | Identificador de reserva previa al despacho |
| `dispatched_at` | `TIMESTAMPTZ` | `NOT NULL`, `DEFAULT now()` | Instante exacto de reserva (consulta `> now() - INTERVAL '60 seconds'`) |
| `reserved_tokens` | `INTEGER` | `NOT NULL`, `CHECK (reserved_tokens > 0 AND reserved_tokens <= 5120)` | Cota verificable reservada (entrada `<= 4096` + salida `<= 1024`) |
| `actual_tokens` | `INTEGER` | `NULL`, `CHECK (actual_tokens IS NULL OR actual_tokens >= 0)` | Telemetría real post-respuesta (`usage_metadata`), nunca reduce consumo reservado para admitir excesos |
| `dispatch_status` | `ChatbotDispatchStatus` | `NOT NULL`, `DEFAULT 'DISPATCH_UNCERTAIN'` | Actualizado solo con evidencia autenticada |

- **Índice**: `(dispatched_at DESC)` para suma exacta en ventana rodante de 60 s bajo lock consultivo/tabla serializada, eliminando ráfagas `2×` en frontera de minuto `:59`/`:00`. Purga de filas `> 24 h`.

### 2.6 `chatbot_concurrency_leases` (Concurrencia `2` slots sin autoliberación de `UNCERTAIN` — `OBS-012-09-R1`)
| Columna | Tipo PostgreSQL | Restricciones | Propósito |
|---|---|---|---|
| `slot_no` | `SMALLINT` | `PK`, `CHECK (slot_no IN (1, 2))` | Dos slots globales fijos |
| `state` | `ChatbotLeaseState` | `NOT NULL`, `DEFAULT 'AVAILABLE'` | `AVAILABLE`, `IN_FLIGHT`, `UNCERTAIN` |
| `lease_id` | `UUID` | `NULL` | Identidad única del préstamo |
| `holder_replica` | `VARCHAR(64)` | `NULL` | Réplica propietaria |
| `acquired_at` | `TIMESTAMPTZ` | `NULL` | Adquisición |
| `deadline_at` | `TIMESTAMPTZ` | `NULL` | `acquired_at + 12 s` |
| `last_dispatch_status` | `ChatbotDispatchStatus` | `NULL` | Última clasificación autenticada recibida |
| `quarantine_until` | `TIMESTAMPTZ` | `NULL` | Mínimo de espera `now() + 60 s` en `UNCERTAIN`; **NO autoriza reutilización automática** |

- **Regla de transición**: `IN_FLIGHT -> AVAILABLE` exige `(slot_no, lease_id, state='IN_FLIGHT')` **Y** `last_dispatch_status IN ('NOT_DISPATCHED', 'TERMINAL_PROVIDER_RESPONSE')`. `IN_FLIGHT -> UNCERTAIN` ocurre ante `DISPATCH_UNCERTAIN`, timeout, caída o `now() > deadline_at`. `UNCERTAIN` **nunca** transiciona automáticamente a `AVAILABLE` por tiempo, reinicio ni cambio de día.

### 2.7 `chatbot_intent_metrics` (Métricas anonimizadas separando reales vs estimadas — `RF-054`, `OBS-012-12-R1`)
| Columna | Tipo PostgreSQL | Restricciones | Propósito |
|---|---|---|---|
| `metric_date_utc` | `DATE` | `NOT NULL` | Día UTC |
| `intent_code` | `ChatbotIntentCode` | `NOT NULL` | Enum cerrado |
| `operational_mode` | `ChatbotOperationalMode` | `NOT NULL` | `STUB`, `GEMINI`, `FAQ_FALLBACK` |
| `outcome_code` | `ChatbotOutcomeCode` | `NOT NULL` | Enum cerrado |
| `usage_estimated` | `BOOLEAN` | `NOT NULL`, `DEFAULT false` | Distingue `usage_metadata` real (`false`) de estimada (`true`) |
| `request_count` | `INTEGER` | `NOT NULL`, `DEFAULT 0`, `CHECK (request_count >= 0)` | Turnos agregados |
| `tool_call_count` | `INTEGER` | `NOT NULL`, `DEFAULT 0`, `CHECK (tool_call_count >= 0)` | Invocaciones de herramientas |
| `total_latency_ms` | `BIGINT` | `NOT NULL`, `DEFAULT 0`, `CHECK (total_latency_ms >= 0)` | Latencia acumulada |
| `prompt_tokens` | `BIGINT` | `NOT NULL`, `DEFAULT 0`, `CHECK (prompt_tokens >= 0)` | Suma `prompt_token_count` |
| `output_tokens` | `BIGINT` | `NOT NULL`, `DEFAULT 0`, `CHECK (output_tokens >= 0)` | Suma `candidates_token_count` |
| `thoughts_tokens` | `BIGINT` | `NOT NULL`, `DEFAULT 0`, `CHECK (thoughts_tokens >= 0)` | Suma `thoughts_token_count` |

- **Clave primaria compuesta**: `(metric_date_utc, intent_code, operational_mode, outcome_code, usage_estimated)`.

## 3. Preservación de Migraciones Existentes
- Migraciones `0001`–`0022` (en `main`) y `0023`–`0024` (en `011-dni-adapter`): **inmutables**.

## R1 additive quota evidence (migrations 0027/0028)

Historical migrations 0001-0026 remain unchanged. Migration 0027 adds nullable
`rpm_limit`, `tpm_limit`, `concurrency_limit` to `chatbot_quota_daily` and unique
`lease_id` plus `quota_date_pt` to dispatch evidence. Missing historical limits
fail closed; existing uncertain leases are never reset by migration.

Migration 0028 separates `reserved_at` and bounded `authorized_until` from nullable
`dispatched_at`. A SQL reservation does not assert an actual dispatch timestamp.
The admission window ends at `reserved_at + 12 seconds`; the actual invocation
must fit the original Express monotonic turn deadline, including authenticated
FastAPI temporal evidence. Rolling admission counts through `authorized_until +
60 seconds`, conservatively covering every possible dispatch within the permit.
No reservation crossing PT midnight within that 12 s window is admitted.
Finalization requires the matching `(slot_no, lease_id, dispatch_log_id)` and uses
the original `quota_date_pt`, including expiration-to-UNCERTAIN transitions.
No expiry, restart, midnight or stale finalization releases uncertainty or
refunds the original reservation. Replay rejection is not terminal evidence for
the original invocation. Active/uncertain dispatch evidence is not purged.
