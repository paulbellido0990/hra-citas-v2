# Contrato Interno Express ↔ FastAPI (`services/ai-assistant`) — SPEC-012

**Versión**: `HRA_AI_INTERNAL_V1` | **Red**: `ai_net` (`internal: true`, aislada de `edge_net`, `data_net` e `identity_net`)

## 1. Principios de Frontera y Timeouts (`OBS-012-08`, `OBS-012-14`, `OBS-012-16`)

- **FastAPI NO tiene acceso a PostgreSQL, Redis de dominio, cookies (`hra_sid`/`__Host-hra_sid`) ni credenciales de usuario.**
- **FastAPI NO está expuesto por NGINX ni publica puertos en host.**
- **Presupuesto temporal monotónico compatible con NGINX `proxy_read_timeout = 15 s`**:
  - Deadline total del turno en Express: **`12,000 ms` (`12 s`)**.
  - Timeout HTTP Express → FastAPI: **`min(10_000 ms, remainingTurnBudgetMs - 1_000 ms)`** (`redirect: 'error'`, `0` reintentos).
  - Timeout SDK `google-genai` dentro de FastAPI: **`min(8_000 ms, remainingHeaderBudgetMs - 500 ms)`** usando `types.HttpOptions(timeout=8_000, retry_options=types.HttpRetryOptions(attempts=1))` (**milisegundos**, `0` reintentos) y `types.AutomaticFunctionCallingConfig(disable=True)`.
  - Deshabilitar explícitamente grounding, code execution, proveedores alternativos y endpoints arbitrarios.

## 2. Autenticación Interna y Anti-Replay (`OBS-012-14`)

- `GET /internal/v1/health`: sin autenticación, `200 OK {"status":"ok","mode":"stub|gemini"}` sin secretos; Express NO condiciona su `/ready` a este endpoint.
- `POST /internal/v1/ai/turn`:
  - Cabeceras obligatorias: `X-Hra-Internal-Ts` (época Unix entera, ventana `±30 s`), `X-Hra-Internal-Nonce` (UUID v4), `X-Correlation-Id` (`^[A-Za-z0-9._-]{8,64}$`), `X-Hra-Deadline-Ms` (presupuesto restante `500..10000`), `X-Hra-Internal-Signature` (`HMAC-SHA256` hexadecimal en minúsculas con `AI_ASSISTANT_INTERNAL_SECRET`, comparado con `hmac.compare_digest`).
  - Cadena canónica UTF-8:
    `HRA_AI_INTERNAL_V1\nPOST\n/internal/v1/ai/turn\n{ts}\n{nonce}\n{correlationId}\n{sha256_hex(raw_body)}`.
  - Anti-replay en proceso único: tabla acotada (`MAX_REPLAY_ENTRIES = 10_000`, fallo cerrado `503` si llena), retención dual-clock + cuarentena monotónica `65 s` + marca de agua no regresiva `_evicted_max_ts`.
  - **Limitación inter-reinicio explícita**: al reiniciar FastAPI se pierden `_nonces` y `_evicted_max_ts`; la protección inter-reinicio depende de la cuarentena `65 s > 2 × 30 s` asumiendo reloj del host sin retroceso `>= 5 s` entre reinicios (no se afirma inmunidad absoluta inter-reinicio).
  - Límite de cuerpo HTTP: **`16 KiB`** (`413`).

## 3. Esquema Estricto de Solicitud y 6 Herramientas Declaradas (`OBS-012-10`, `OBS-012-11`)

> **Confirmación humana y cancelación**: `confirm_appointment` y `cancel_my_appointment` **JAMÁS** se declaran ni exponen a Gemini. La preparación de cancelación propia se inicia desde la UI sobre `POST /api/v1/chatbot/drafts/cancel-appointment` con una cita propia validada por Express.

### Request JSON (`additionalProperties: false`)
```json
{
  "locale": "es",
  "userMessage": "string (1..1000 chars, aprobado por compuerta positiva local)",
  "allowedOpaqueHandles": ["slot_1", "appt_1"],
  "allowedTools": [
    "get_help_article",
    "search_specialties",
    "search_available_slots",
    "get_my_appointments",
    "get_my_referrals",
    "draft_appointment"
  ]
}
```
> Sin `contextTurns` con roles `assistant`/`system` confiables del cliente, sin `patientId`, `accountId`, `sessionId`, `syntheticDni`, nombres ni cookies.

### Esquemas estrictos de parámetros de las 6 herramientas (`additionalProperties: false` en todas)

| Herramienta | Parámetros permitidos (tipos, formato y límites) | Prohibido explícitamente |
|---|---|---|
| `get_help_article` | `{ category?: enum(CITAS,REFERENCIAS,PORTAL,HORARIOS,EMERGENCIAS), query: string(1..120), locale?: enum(es,qu) }` | URLs arbitrarias, instrucciones |
| `search_specialties` | `{ query?: string(1..80) }` | `accountId`, `patientId` |
| `search_available_slots` | `{ specialtyCode: string(^[A-Z0-9_-]{2,32}$), fromDate: date(YYYY-MM-DD), toDate?: date(YYYY-MM-DD, <= fromDate + 14d) }` | `patientId`, `sessionId`, mutaciones |
| `get_my_appointments` | `{ statusFilter?: enum(UPCOMING,ALL), limit?: int(1..10) }` | Cualquier `patientId`/`dni`/`accountId` |
| `get_my_referrals` | `{ statusFilter?: enum(ACTIVE,ALL), limit?: int(1..10) }` | Cualquier `patientId`/`dni`/`accountId` |
| `draft_appointment` | `{ slotOpaqueHandle: string(^slot_[0-9]{1,2}$), modality?: enum(PRESENCIAL,REFERIDA) }` | `slotId` arbitrario no emitido, `confirm`, `patientId` |

## 4. Esquema de Respuesta y Reglas Defensivas ante Salidas Anómalas (`OBS-012-11`)

### Response JSON (`200 OK`, `Cache-Control: no-store`, `additionalProperties: false`)
```json
{
  "operationalMode": "stub | gemini",
  "modelId": "stub-deterministic-v1 | gemini-3.1-flash-lite",
  "intentCode": "SEARCH_SLOTS",
  "proposedToolCall": {
    "name": "search_available_slots",
    "arguments": { "specialtyCode": "CARDIOLOGIA", "fromDate": "2026-12-15" }
  },
  "assistantText": "string (<= 1500 chars) | null",
  "finishReason": "STOP | MAX_TOKENS | SAFETY",
  "usage": {
    "promptTokens": 0,
    "outputTokens": 0,
    "thoughtsTokens": 0,
    "totalTokens": 0,
    "usageEstimated": false
  }
}
```

### Reglas fail-closed ante anomalías del modelo
- **Múltiples `function_calls` en una misma respuesta**: FastAPI/Express rechaza la respuesta (`502 PROVIDER_INVALID_RESPONSE`) → degradación segura a `FAQ_FALLBACK` (nunca ejecuta herramientas en lote ni automáticamente).
- **Herramienta desconocida o fuera de `allowedTools` (incl. intento de `confirm_appointment` / `cancel_my_appointment`)**: rechazo inmediato (`502 PROVIDER_INVALID_RESPONSE`) + auditoría `CHATBOT_SECURITY_REFUSAL` + `FAQ_FALLBACK`.
- **Parámetros adicionales o tipos inválidos**: rechazo estricto (`additionalProperties: false`) sin ejecutar la herramienta.
- **Salida truncada (`finishReason = MAX_TOKENS`) con JSON/tool call incompleto**: rechazo (`502`) → `FAQ_FALLBACK`.
- **Ausencia de `usage_metadata`**: FastAPI marca `usageEstimated: true` y Express contabiliza la cota conservadora estimada en `chatbot_quota_minute` y `chatbot_intent_metrics` (nunca `0` gratis en modo `gemini`).
