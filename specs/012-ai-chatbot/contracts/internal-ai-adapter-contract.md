# Contrato Interno Express ↔ FastAPI (`services/ai-assistant`) — SPEC-012

**Versión**: `HRA_AI_INTERNAL_V1` | **Red**: `ai_net` (aislada de `edge_net`, `data_net` e `identity_net`)

## 1. Principios de Frontera

- **FastAPI NO tiene acceso a PostgreSQL, Redis de dominio, cookies ni credenciales de usuario.**
- **FastAPI NO está expuesto por NGINX ni publica puertos en host.**
- **Express valida autorización, cuotas (`Q3`), concurrencia (`2` slots), pre-filtro clínico/privacidad (`Q2`) y ejecuta todas las herramientas contra el dominio.**
- **Gemini NUNCA recibe ni puede proponer `confirm_appointment` ni `cancel_my_appointment`** (solo herramientas de lectura o borrador en allowlist explícita).

## 2. Endpoints Internos

### 2.1 `GET /internal/v1/health`
- Sin autenticación; respuesta mínima `200 OK {"status":"ok","mode":"stub|gemini"}` sin secretos ni estado de cuotas.
- Express **NO** incluye este endpoint en su propio `/ready` ni bloquea arranque si `ai-assistant` está detenido.

### 2.2 `POST /internal/v1/ai/turn`
- **Autenticación obligatoria**:
  - `X-Hra-Internal-Ts`: época Unix en segundos (ventana estricta `±30 s`).
  - `X-Hra-Internal-Nonce`: UUID v4 único (anti-replay atómico en memoria + cuarentena monotónica `65 s` + marca de agua no regresiva `_evicted_max_ts` + protección ante deriva/retroceso de reloj).
  - `X-Correlation-Id`: `[A-Za-z0-9._-]{8,64}`.
  - `X-Hra-Internal-Signature`: `HMAC-SHA256(AI_ASSISTANT_INTERNAL_SECRET, canonical)` donde:
    `canonical = "HRA_AI_INTERNAL_V1\nPOST\n/internal/v1/ai/turn\n{ts}\n{nonce}\n{correlationId}\n{sha256(raw_body)}"`.
- **Límites estrictos**:
  - Tamaño máximo de cuerpo HTTP: **`16 KiB`** (`413 Payload Too Large`).
  - Timeout HTTP Express → FastAPI: **`25 s`** (`redirect: 'error'`, `0` reintentos).
  - Timeout SDK `google-genai` dentro de FastAPI: **`20 s`** con `HttpRetryOptions(attempts=1)` (`0` reintentos) y `AutomaticFunctionCallingConfig(disable=True)`.
  - Presupuesto de tokens por llamada: entrada `<= 4096`, salida `<= 1024` (incluyendo `thoughts_token_count` con `thinking_level=minimal`).

## 3. Esquema de Solicitud y Respuesta

### Request JSON (minimizado — cero PII/cookies/credenciales)
```json
{
  "locale": "es",
  "sanitizedMessage": "string (1..1000 chars)",
  "contextTurns": [
    { "role": "user | assistant", "text": "string (<= 1000 chars, total <= 6000 chars)" }
  ],
  "allowedTools": [
    "get_help_article",
    "search_specialties",
    "search_available_slots",
    "get_my_appointments",
    "get_my_referrals",
    "draft_appointment"
  ],
  "toolResult": null
}
```
> **Allowlist estricta**: FastAPI rechaza (`400`) cualquier `allowedTools` fuera de las 6 herramientas de lectura/borrador (jamás incluye `confirm_appointment` ni `cancel_my_appointment`). Para `cancel_my_appointment`, Express genera el borrador de cancelación únicamente a partir de la referencia de cita propia validada en servidor y el botón humano de confirmación en UI.

### Response JSON (`200 OK`, `Cache-Control: no-store`)
```json
{
  "operationalMode": "stub | gemini",
  "modelId": "stub-deterministic-v1 | gemini-3.1-flash-lite",
  "intentCode": "SEARCH_SLOTS",
  "proposedToolCall": {
    "name": "search_available_slots",
    "arguments": { "specialtyCode": "CARDIOLOGIA", "fromDate": "2026-12-15" }
  },
  "assistantText": "string | null",
  "usage": {
    "promptTokens": 0,
    "outputTokens": 0,
    "thoughtsTokens": 0,
    "totalTokens": 0
  }
}
```

## 4. Mapeo de Errores Controlados (todos con `Cache-Control: no-store` y `X-Correlation-Id`)

| HTTP FastAPI | Código | Acción de Express |
|---|---|---|
| `401` | `INTERNAL_AUTH_*` / `INTERNAL_REPLAY_DETECTED` | Log seguro sin secretos + degradación a `FAQ_FALLBACK` |
| `413` | `INTERNAL_PAYLOAD_TOO_LARGE` | Rechazo `400` al cliente |
| `429` | `PROVIDER_QUOTA_EXCEEDED` | Sin reintento + degradación inmediata a `FAQ_FALLBACK` (`QUOTA_EXCEEDED`) |
| `502` | `PROVIDER_INVALID_RESPONSE` / `PROVIDER_AUTH_ERROR` | Sin reintento + degradación a `FAQ_FALLBACK` (`PROVIDER_UNAVAILABLE`) |
| `503` | `INTERNAL_STARTUP_QUARANTINE` / `INTERNAL_CLOCK_ANOMALY` / `PROVIDER_UNAVAILABLE` | Sin reintento + degradación a `FAQ_FALLBACK` (`PROVIDER_UNAVAILABLE`) |
| `504` | `PROVIDER_TIMEOUT` | Sin reintento + degradación a `FAQ_FALLBACK` (`PROVIDER_TIMEOUT`) |
