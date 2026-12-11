# Data Model: Asistente Virtual Administrativo HRA (SPEC-012)

**Feature**: `012-ai-chatbot` | **Date**: 2026-12-10 | **Migrations Reserved**: `0025`, `0026` (tras integración de `SPEC-011` `0023`/`0024`)

> **Principio rector (`Q2`)**: NO se crean tablas de historial conversacional permanente ni se persisten mensajes completos de usuarios o respuestas crudas del modelo.

## 1. Extensiones Aditivas de Enums (Migración Reservada `0025_spec012_chatbot_enums`)

### `AuditAction` (aditivo en `security_audit_logs`)
- `CHATBOT_TURN_PROCESSED`, `CHATBOT_CLINICAL_REFUSAL`, `CHATBOT_SECURITY_REFUSAL`, `CHATBOT_TOOL_AUTHORIZED`, `CHATBOT_TOOL_DENIED`, `CHATBOT_DRAFT_CREATED`, `CHATBOT_ACTION_CONFIRMED`, `CHATBOT_FALLBACK_ACTIVATED`, `CHATBOT_QUOTA_EXCEEDED`

### Enums Cerrados Específicos de SPEC-012 (`OBS-012-11`, `OBS-012-13`)
- `ChatbotDraftOperation`: `CONFIRM_APPOINTMENT`, `CANCEL_MY_APPOINTMENT`
- `ChatbotDraftStatus`: `PENDING`, `CONSUMED`, `INVALIDATED`, `EXPIRED`
- `ChatbotOperationalMode`: `STUB`, `GEMINI`, `FAQ_FALLBACK`
- `ChatbotLeaseState`: `AVAILABLE`, `IN_FLIGHT`, `UNCERTAIN`
- `ChatbotIntentCode`: `FAQ_HELP`, `SEARCH_SPECIALTIES`, `SEARCH_SLOTS`, `MY_APPOINTMENTS`, `MY_REFERRALS`, `DRAFT_BOOKING`, `DRAFT_CANCELLATION`, `CONFIRM_BOOKING`, `CANCEL_BOOKING`, `CLINICAL_OUT_OF_SCOPE`, `SECURITY_REJECTED`, `PRIVACY_REFORMULATION`, `UNSUPPORTED_OPERATION`, `UNKNOWN`
- `ChatbotOutcomeCode`: `SUCCESS`, `FALLBACK_QUOTA`, `FALLBACK_CONCURRENCY`, `FALLBACK_TIMEOUT`, `FALLBACK_ERROR`, `FALLBACK_DISABLED`, `DENIED_AUTH`, `REFUSED_CLINICAL`, `REFUSED_SECURITY`, `REFUSED_PRIVACY`

---

## 2. Tablas Relacionales Aditivas (Migración Reservada `0026_spec012_chatbot_governance`)

### 2.1 `chatbot_session_epochs` (Anti-carrera `clear`/`logout` vs turno tardío — `OBS-012-13`)
| Columna | Tipo PostgreSQL | Restricciones | Propósito |
|---|---|---|---|
| `session_id` | `UUID` | `PK`, `FK -> sessions(id) ON DELETE CASCADE` | Sesión activa |
| `epoch` | `BIGINT` | `NOT NULL`, `DEFAULT 1`, `CHECK (epoch >= 1)` | Generación monotónica incrementada en `clear`, `logout` y revocación |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL`, `DEFAULT now()` | Último incremento |

### 2.2 `chatbot_action_drafts` (Borradores temporales ACID — `RF-049`, `RF-050`, `OBS-012-13`)
| Columna | Tipo PostgreSQL | Restricciones | Propósito |
|---|---|---|---|
| `id` | `UUID` | `PK` | Identificador opaco del borrador (`draftId`) |
| `actor_account_id` | `UUID` | `NOT NULL`, `FK -> digital_accounts(id)` | Titular autorizado |
| `session_id` | `UUID` | `NOT NULL`, `FK -> sessions(id)` | Sesión vinculada |
| `session_epoch` | `BIGINT` | `NOT NULL`, `CHECK (session_epoch >= 1)` | Debe coincidir con `chatbot_session_epochs.epoch` al crear y confirmar |
| `operation_type` | `ChatbotDraftOperation` | `NOT NULL` | `CONFIRM_APPOINTMENT` o `CANCEL_MY_APPOINTMENT` |
| `params_json` | `JSONB` | `NULL` (obligatorio en `PENDING`, purgado a `NULL` en terminales) | Parámetros normalizados e inmutables (sin PII innecesaria) |
| `params_sha256` | `CHAR(64)` | `NOT NULL` | Huella SHA-256 canónica de `params_json` |
| `summary_sha256` | `CHAR(64)` | `NOT NULL` | Huella del resumen visible (horario, modalidad, tarifa ficticia) para detectar cambios materiales |
| `status` | `ChatbotDraftStatus` | `NOT NULL`, `DEFAULT 'PENDING'` | Estado cerrado |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL`, `DEFAULT now()` | Creación autoritativa |
| `expires_at` | `TIMESTAMPTZ` | `NOT NULL`, `CHECK (expires_at > created_at AND expires_at <= created_at + INTERVAL '5 minutes')` | Vigencia estricta (`TTL = 300 s`) |
| `consumed_at` | `TIMESTAMPTZ` | `NULL` | Marca de consumo único ACID |
| `invalidated_at` | `TIMESTAMPTZ` | `NULL` | Marca de invalidación |
| `idempotency_key` | `VARCHAR(128)` | `NULL` | Clave idempotente vinculada al consumo |
| `resulting_appointment_id` | `UUID` | `NULL`, `FK -> appointments(id)` | Resultado autoritativo de Express para replay idempotente autorizado |

- **Restricciones CHECK de consistencia**:
  - `CHECK ((status = 'PENDING' AND params_json IS NOT NULL AND consumed_at IS NULL AND invalidated_at IS NULL) OR (status = 'CONSUMED' AND params_json IS NULL AND consumed_at IS NOT NULL AND invalidated_at IS NULL AND idempotency_key IS NOT NULL AND resulting_appointment_id IS NOT NULL) OR (status = 'INVALIDATED' AND params_json IS NULL AND invalidated_at IS NOT NULL AND consumed_at IS NULL) OR (status = 'EXPIRED' AND params_json IS NULL AND consumed_at IS NULL AND invalidated_at IS NULL))`
- **Índices**: `(session_id, status)`, `(actor_account_id, created_at DESC)`, `(expires_at)`.

### 2.3 `chatbot_quota_daily` (RPD global `<= 20/día` en `America/Los_Angeles` — `OBS-012-12`)
| Columna | Tipo PostgreSQL | Restricciones | Propósito |
|---|---|---|---|
| `quota_date_pt` | `DATE` | `PK` | `(now() AT TIME ZONE 'America/Los_Angeles')::date` |
| `daily_limit` | `INTEGER` | `NOT NULL`, `CHECK (daily_limit > 0 AND daily_limit <= 20)` | Inmutable durante el día (discrepancia entre réplicas → fail-closed) |
| `used_count` | `INTEGER` | `NOT NULL`, `DEFAULT 0`, `CHECK (used_count >= 0 AND used_count <= daily_limit)` | Invocaciones reservadas (incl. pasos de herramientas y fallos inciertos) |
| `uncertain_count` | `INTEGER` | `NOT NULL`, `DEFAULT 0`, `CHECK (uncertain_count >= 0)` | Conteo de despachos inciertos sin reembolso |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL`, `DEFAULT now()` | Última reserva |

### 2.4 `chatbot_quota_minute` (RPM y TPM globales multi-réplica — `OBS-012-12`)
| Columna | Tipo PostgreSQL | Restricciones | Propósito |
|---|---|---|---|
| `minute_bucket_utc` | `TIMESTAMPTZ` | `PK` | `date_trunc('minute', now() AT TIME ZONE 'UTC')` |
| `rpm_limit` | `INTEGER` | `NOT NULL`, `CHECK (rpm_limit > 0 AND rpm_limit <= 20)` | Tope por minuto `<=` cuota gratuita acreditada |
| `tpm_limit` | `INTEGER` | `NOT NULL`, `CHECK (tpm_limit > 0)` | Tope de tokens/minuto `<=` cuota gratuita acreditada |
| `used_requests` | `INTEGER` | `NOT NULL`, `DEFAULT 0`, `CHECK (used_requests >= 0 AND used_requests <= rpm_limit)` | Solicitudes reservadas en el minuto |
| `used_tokens` | `INTEGER` | `NOT NULL`, `DEFAULT 0`, `CHECK (used_tokens >= 0 AND used_tokens <= tpm_limit)` | Tokens reservados (cota conservadora previa + ajuste real post-respuesta) |

### 2.5 `chatbot_concurrency_leases` (Concurrencia global `2` slots con estado `UNCERTAIN` — `OBS-012-09`)
| Columna | Tipo PostgreSQL | Restricciones | Propósito |
|---|---|---|---|
| `slot_no` | `SMALLINT` | `PK`, `CHECK (slot_no IN (1, 2))` | Dos slots globales fijos |
| `state` | `ChatbotLeaseState` | `NOT NULL`, `DEFAULT 'AVAILABLE'` | `AVAILABLE`, `IN_FLIGHT`, `UNCERTAIN` |
| `lease_id` | `UUID` | `NULL` | Identidad única del préstamo activo |
| `holder_replica` | `VARCHAR(64)` | `NULL` | Identificador no sensible de la réplica propietaria |
| `acquired_at` | `TIMESTAMPTZ` | `NULL` | Momento de adquisición |
| `deadline_at` | `TIMESTAMPTZ` | `NULL` | `acquired_at + 12 s` (deadline del turno) |
| `quarantine_until` | `TIMESTAMPTZ` | `NULL` | `now() + 60 s` si entra en `UNCERTAIN` (impide admisión prematura) |

- **Restricciones CHECK**:
  - `AVAILABLE` exige `lease_id IS NULL AND holder_replica IS NULL AND quarantine_until IS NULL`.
  - `IN_FLIGHT` exige `lease_id IS NOT NULL AND holder_replica IS NOT NULL AND acquired_at IS NOT NULL AND deadline_at IS NOT NULL`.
  - `UNCERTAIN` exige `quarantine_until IS NOT NULL`.

### 2.6 `chatbot_intent_metrics` (Métricas anonimizadas con códigos cerrados — `RF-054`, `OBS-012-13`)
| Columna | Tipo PostgreSQL | Restricciones | Propósito |
|---|---|---|---|
| `metric_date_utc` | `DATE` | `NOT NULL` | Día UTC |
| `intent_code` | `ChatbotIntentCode` | `NOT NULL` | Enum cerrado |
| `operational_mode` | `ChatbotOperationalMode` | `NOT NULL` | `STUB`, `GEMINI`, `FAQ_FALLBACK` |
| `outcome_code` | `ChatbotOutcomeCode` | `NOT NULL` | Enum cerrado |
| `request_count` | `INTEGER` | `NOT NULL`, `DEFAULT 0`, `CHECK (request_count >= 0)` | Turnos agregados |
| `tool_call_count` | `INTEGER` | `NOT NULL`, `DEFAULT 0`, `CHECK (tool_call_count >= 0)` | Invocaciones de herramientas |
| `total_latency_ms` | `BIGINT` | `NOT NULL`, `DEFAULT 0`, `CHECK (total_latency_ms >= 0)` | Latencia acumulada |
| `prompt_tokens` | `BIGINT` | `NOT NULL`, `DEFAULT 0`, `CHECK (prompt_tokens >= 0)` | Suma `prompt_token_count` |
| `output_tokens` | `BIGINT` | `NOT NULL`, `DEFAULT 0`, `CHECK (output_tokens >= 0)` | Suma `candidates_token_count` |
| `thoughts_tokens` | `BIGINT` | `NOT NULL`, `DEFAULT 0`, `CHECK (thoughts_tokens >= 0)` | Suma `thoughts_token_count` |

- **Clave primaria compuesta**: `(metric_date_utc, intent_code, operational_mode, outcome_code)`.

## 3. Preservación de Migraciones Existentes
- Migraciones `0001`–`0022` (en `main`) y `0023`–`0024` (en `011-dni-adapter`): **inmutables**.
