# Data Model: Asistente Virtual Administrativo HRA (SPEC-012)

**Feature**: `012-ai-chatbot` | **Date**: 2026-12-10 | **Migrations Reserved**: `0025`, `0026` (tras integración de `SPEC-011` `0023`/`0024`)

> **Principio rector (`Q2`)**: NO se crean tablas de historial conversacional permanente ni se persisten mensajes completos de usuarios o respuestas crudas del modelo. Únicamente se persiste: (1) estado temporal de borradores confirmables para atomicidad ACID, (2) cuotas diarias y leases de concurrencia compartidos entre réplicas, (3) métricas agregadas anonimizadas por intención y (4) auditoría minimizada en `security_audit_logs`.

## 1. Extensiones Aditivas de Enums (Migración Reservada `0025_spec012_chatbot_enums`)

### `AuditAction` (aditivo en `security_audit_logs`)
- `CHATBOT_TURN_PROCESSED`
- `CHATBOT_CLINICAL_REFUSAL`
- `CHATBOT_SECURITY_REFUSAL`
- `CHATBOT_TOOL_AUTHORIZED`
- `CHATBOT_TOOL_DENIED`
- `CHATBOT_DRAFT_CREATED`
- `CHATBOT_ACTION_CONFIRMED`
- `CHATBOT_FALLBACK_ACTIVATED`
- `CHATBOT_QUOTA_EXCEEDED`

### Nuevos Enums Específicos de SPEC-012
- `ChatbotDraftOperation`: `CONFIRM_APPOINTMENT`, `CANCEL_MY_APPOINTMENT`
- `ChatbotDraftStatus`: `PENDING`, `CONSUMED`, `INVALIDATED`, `EXPIRED`
- `ChatbotOperationalMode`: `STUB`, `GEMINI`, `FAQ_FALLBACK`

---

## 2. Tablas Relacionales Aditivas (Migración Reservada `0026_spec012_chatbot_governance`)

### 2.1 `chatbot_action_drafts` (Borrador y confirmación temporal — `RF-049`, `RF-050`, `Q1`, `Q2`)
Estado temporal compartido entre réplicas para garantizar confirmación humana inequívoca y consumo atómico único junto con la operación ACID de `SPEC-004`. **No retiene cupo.**

| Columna | Tipo PostgreSQL | Restricciones | Propósito |
|---|---|---|---|
| `id` | `UUID` | `PK` | Identificador opaco del borrador (`draftId`) |
| `actor_account_id` | `UUID` | `NOT NULL`, `FK -> digital_accounts(id)` | Titular autorizado que creó el borrador |
| `session_id` | `UUID` | `NOT NULL`, `FK -> sessions(id)` | Sesión exacta vinculada (invalidable en logout/revocación) |
| `operation_type` | `ChatbotDraftOperation` | `NOT NULL` | `CONFIRM_APPOINTMENT` o `CANCEL_MY_APPOINTMENT` |
| `params_json` | `JSONB` | `NOT NULL` | Parámetros normalizados e inmutables (p. ej. `slotId`, `specialtyId`, `modality`, `appointmentId`, sin PII innecesaria) |
| `params_sha256` | `CHAR(64)` | `NOT NULL` | Huella SHA-256 canónica de `params_json` para detectar manipulación |
| `status` | `ChatbotDraftStatus` | `NOT NULL`, `DEFAULT 'PENDING'` | Máquina de estados cerrada |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL`, `DEFAULT now()` | Tiempo autoritativo de creación |
| `expires_at` | `TIMESTAMPTZ` | `NOT NULL`, `CHECK (expires_at > created_at)` | Vigencia estricta: `created_at + INTERVAL '5 minutes'` (`TTL = 300 s`) |
| `consumed_at` | `TIMESTAMPTZ` | `NULL` | Marca temporal de consumo único ACID |
| `invalidated_at` | `TIMESTAMPTZ` | `NULL` | Marca temporal de invalidación por logout/clear/nueva acción |
| `idempotency_key` | `VARCHAR(128)` | `NULL` | Clave idempotente vinculada al consumo exitoso |
| `resulting_appointment_id` | `UUID` | `NULL`, `FK -> appointments(id)` | Resultado autoritativo de Express para replay idempotente autorizado |

- **Índices**: `(session_id, status)` para invalidación rápida en logout/clear; `(actor_account_id, created_at DESC)`; `(expires_at)` para purga programada de filas vencidas.
- **Transiciones válidas**:
  - `PENDING -> CONSUMED` (única vez, bajo `SELECT ... FOR UPDATE`, solo si `now() < expires_at`, `session` vigente y reautorizada, `params_sha256` coincidente y operación `SPEC-004` confirmada en la misma transacción).
  - `PENDING -> INVALIDATED` (logout, revocación de sesión, cambio de cuenta o `POST /chatbot/session/clear`).
  - `PENDING -> EXPIRED` (cuando `now() >= expires_at`; nunca reactivable).
  - Estados terminales (`CONSUMED`, `INVALIDATED`, `EXPIRED`) son inmutables.

### 2.2 `chatbot_quota_daily` (Presupuesto diario global — `Q3`)
Control atómico multi-réplica del tope diario de llamadas reales a Gemini (`<= 20/día`).

| Columna | Tipo PostgreSQL | Restricciones | Propósito |
|---|---|---|---|
| `quota_date_pt` | `DATE` | `PK` | Fecha en `America/Los_Angeles` (alineada al reinicio RPD de Google) |
| `daily_limit` | `INTEGER` | `NOT NULL`, `CHECK (daily_limit > 0 AND daily_limit <= 20)` | Límite inmutable durante el día; discrepancia entre réplicas falla cerrado |
| `used_count` | `INTEGER` | `NOT NULL`, `DEFAULT 0`, `CHECK (used_count >= 0 AND used_count <= daily_limit)` | Invocaciones reales reservadas (incl. pasos de herramientas y fallos inciertos) |
| `uncertain_count` | `INTEGER` | `NOT NULL`, `DEFAULT 0`, `CHECK (uncertain_count >= 0)` | Conteo observable de llamadas con resultado incierto (sin reembolso) |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL`, `DEFAULT now()` | Última reserva |

- **Algoritmo de reserva (previa al despacho)**: transacción corta cerrada **antes** del I/O HTTP que calcula `quota_date_pt = (now() AT TIME ZONE 'America/Los_Angeles')::date` una sola vez, inserta la fila del día si no existe, verifica que `daily_limit` coincida exactamente con la configuración de la réplica (fail-closed si difiere), e incrementa `used_count = used_count + 1` únicamente si `used_count < daily_limit`.

### 2.3 `chatbot_concurrency_leases` (Concurrencia global acotada — `Q3`)
Limita a **2** las invocaciones simultáneas globales hacia el adaptador externo entre ambas réplicas.

| Columna | Tipo PostgreSQL | Restricciones | Propósito |
|---|---|---|---|
| `slot_no` | `SMALLINT` | `PK`, `CHECK (slot_no IN (1, 2))` | Dos slots globales fijos |
| `lease_id` | `UUID` | `NULL` | Identificador único del préstamo activo |
| `holder_replica` | `VARCHAR(64)` | `NULL` | Identificador no sensible de la réplica |
| `acquired_at` | `TIMESTAMPTZ` | `NULL` | Momento de adquisición |
| `expires_at` | `TIMESTAMPTZ` | `NOT NULL`, `DEFAULT to_timestamp(0)` | `acquired_at + 35 s` (`> 25 s` timeout HTTP); expiración solo previene deadlock, nunca implica fin del upstream |

### 2.4 `chatbot_intent_metrics` (Métricas anonimizadas por intención — `RF-054`)
Conteos agregados diarios libres de PII, mensajes o identificadores de paciente.

| Columna | Tipo PostgreSQL | Restricciones | Propósito |
|---|---|---|---|
| `metric_date_utc` | `DATE` | `NOT NULL` | Día UTC |
| `intent_code` | `VARCHAR(64)` | `NOT NULL` | Intención normalizada (p. ej. `FAQ_HELP`, `SEARCH_SPECIALTIES`, `SEARCH_SLOTS`, `MY_APPOINTMENTS`, `MY_REFERRALS`, `DRAFT_BOOKING`, `CONFIRM_BOOKING`, `CANCEL_BOOKING`, `CLINICAL_OUT_OF_SCOPE`, `SECURITY_REJECTED`, `UNKNOWN`) |
| `operational_mode` | `ChatbotOperationalMode` | `NOT NULL` | `STUB`, `GEMINI`, `FAQ_FALLBACK` |
| `outcome_code` | `VARCHAR(48)` | `NOT NULL` | `SUCCESS`, `FALLBACK_QUOTA`, `FALLBACK_TIMEOUT`, `FALLBACK_ERROR`, `DENIED_AUTH`, `REFUSED_CLINICAL`, `REFUSED_SECURITY` |
| `request_count` | `INTEGER` | `NOT NULL`, `DEFAULT 0` | Total de turnos agregados |
| `tool_call_count` | `INTEGER` | `NOT NULL`, `DEFAULT 0` | Total de invocaciones a herramientas |
| `total_latency_ms` | `BIGINT` | `NOT NULL`, `DEFAULT 0` | Latencia acumulada para cálculo de promedio |
| `prompt_tokens` | `BIGINT` | `NOT NULL`, `DEFAULT 0` | Suma de `prompt_token_count` |
| `output_tokens` | `BIGINT` | `NOT NULL`, `DEFAULT 0` | Suma de `candidates_token_count` |
| `thoughts_tokens` | `BIGINT` | `NOT NULL`, `DEFAULT 0` | Suma de `thoughts_token_count` |

- **Clave primaria compuesta**: `(metric_date_utc, intent_code, operational_mode, outcome_code)`.
- **Política de privacidad**: Ninguna columna admite texto libre, `accountId`, `sessionId`, `syntheticDni` ni nombres.

---

## 3. Entidades Efímeras (No Persistidas en PostgreSQL)

- **Contexto conversacional del cliente (memoria React)**: arreglo acotado de turnos recientes (`<= 6000` caracteres totales) + handles opacos locales (`appt_ref_1`, `ref_1`), jamás escrito en `localStorage`, `sessionStorage`, URLs ni cookies; purgado inmediatamente al cerrar sesión, expirar sesión, cambiar de cuenta o pulsar "Limpiar chat".
- **Catálogo de FAQ curadas del prototipo**: archivo estructurado versionado en servidor (`apps/api/src/modules/chatbot/faq-catalog.json`) con campos `{ id, category, locale: "es" | "qu", humanReviewedByCompetentSpeaker: boolean, title, answer, procedureSource, traditionalFormRoute }`. Los artículos con `locale: "qu"` solo son elegibles si `humanReviewedByCompetentSpeaker === true` (`RF-055`).

## 4. Preservación de Migraciones Existentes

- Migraciones `0001`–`0022` (en `main`) y `0023`–`0024` (en `011-dni-adapter`): **inmutables**.
- Sin modificación a tablas `appointments`, `availability_slots`, `hospital_records`, `referrals` ni `digital_accounts`.
