# Contrato Interno Express ↔ FastAPI (`services/ai-assistant`) — SPEC-012

**Versión**: `HRA_AI_INTERNAL_V1` | **Red**: `ai_net` (`internal: true`, aislada de `edge_net`, `data_net` e `identity_net`)

## 1. Frontera, Timeouts y Firma Canónica con Deadline Absoluto Autenticado (`OBS-012-08`, `OBS-012-14-R1`, `AN-012-02`)

- **FastAPI NO accede a PostgreSQL, Redis de dominio, cookies (`hra_sid`/`__Host-hra_sid`) ni credenciales de usuario; NO se expone por NGINX ni publica puertos.**
- **Presupuesto monotónico compatible con NGINX `proxy_read_timeout = 15 s`**:
  - **Captura en Express**: al iniciar el turno Express fija `turnDeadlineMono = perf_now() + 12_000 ms` (`<= 12 s`) y antes del despacho calcula `budgetMs = floor(min(10_000, remainingTurnBudgetMs - 1_000))` (`redirect: 'error'`, `0` reintentos). Si `budgetMs < 1_500 ms`, Express no despacha a FastAPI y degrada directamente a `FAQ_FALLBACK`.
  - **Deadline absoluto autenticado**: Express captura `tsMs = Date.now()` (`X-Hra-Internal-Ts = floor(tsMs / 1000)`), fija `deadlineEpochMs = tsMs + budgetMs` (`X-Hra-Deadline-Epoch-Ms`) y envía `X-Hra-Budget-Ms = budgetMs` (`1500..10000`), todos firmados dentro de `HRA_AI_INTERNAL_V1`.
  - **Descuento real en FastAPI (prohibido usar resta fija de `500 ms` y prohibido comparar relojes monotónicos entre procesos)**:
    1. Al recibir la petición, FastAPI captura `arrivalWallMs = time.time_ns() // 1_000_000` y `arrivalMonoMs = time.monotonic_ns() // 1_000_000`.
    2. Valida coherencia temporal fail-closed: `|arrivalWallMs - ts*1000| <= 30_000 ms`, `budgetMs in [1500, 10000]`, y `deadlineEpochMs - (ts*1000)` dentro de `[budgetMs, budgetMs + 999]` (eliminando manipulación temporal o extensión artificial del deadline). Además verifica que el reloj de pared local no exceda la deriva máxima permitida (`MAX_WALL_CLOCK_DRIFT_MS = 2_000 ms` respecto al anclaje monotónico del proceso); ante deriva anómala o incertidumbre temporal, rechaza fail-closed (`503 INTERNAL_CLOCK_ANOMALY`, `dispatchStatus: NOT_DISPATCHED`).
    3. Calcula el presupuesto restante real descontando tránsito y cola: `remainingAtArrivalMs = min(budgetMs, deadlineEpochMs - arrivalWallMs)`. Nunca puede exceder `budgetMs` (prohibido extender el deadline al ingresar en FastAPI).
    4. Convierte inmediatamente a **deadline monotónico local del proceso FastAPI**: `localDeadlineMonoMs = arrivalMonoMs + remainingAtArrivalMs`.
    5. Justo antes de invocar el SDK (tras verificación HMAC, anti-replay, parseo JSON y validación Pydantic), descuenta también el tiempo real de validación/espera local: `effectiveRemainingMs = localDeadlineMonoMs - (time.monotonic_ns() // 1_000_000)`. Si `effectiveRemainingMs < 1_000 ms` (solicitud tardía o presupuesto insuficiente), rechaza con `400 INTERNAL_DEADLINE_INVALID` y `dispatchStatus: NOT_DISPATCHED`.
    6. Invoca el SDK `google-genai` con `effectiveSdkTimeoutMs = min(8_000, effectiveRemainingMs)` vía `types.HttpOptions(timeout=effectiveSdkTimeoutMs, retry_options=types.HttpRetryOptions(attempts=1))` (**milisegundos**, `0` reintentos) y `types.AutomaticFunctionCallingConfig(disable=True)`.
- **Autenticación obligatoria (`POST /internal/v1/ai/turn`)**:
  - `X-Hra-Internal-Ts`: entero Unix en segundos (`±30 s`).
  - `X-Hra-Internal-Nonce`: UUID v4 único (anti-replay atómico, `MAX_REPLAY_ENTRIES = 10_000`, cuarentena `65 s`, `_evicted_max_ts`; limitación inter-reinicio explícita).
  - `X-Correlation-Id`: `^[A-Za-z0-9._-]{8,64}$`.
  - `X-Hra-Budget-Ms`: entero obligatorio `1500..10000` (presupuesto original asignado por Express).
  - `X-Hra-Deadline-Epoch-Ms`: entero Unix en milisegundos obligatorio (deadline absoluto capturado por Express; rechazo ante ausencia, duplicación, manipulación, vencimiento o presupuesto restante insuficiente).
  - `X-Hra-Internal-Signature`: `HMAC-SHA256(AI_ASSISTANT_INTERNAL_SECRET, canonical)` comparado con `hmac.compare_digest`:
    `canonical = "HRA_AI_INTERNAL_V1\nPOST\n/internal/v1/ai/turn\n{ts}\n{nonce}\n{correlationId}\n{budgetMs}\n{deadlineEpochMs}\n{sha256_hex(raw_body)}"`.
- **Límite de cuerpo HTTP**: **`16 KiB`** (`413`).
- `GET /internal/v1/health`: sin autenticación, `200 OK {"status":"ok","mode":"stub|gemini"}` sin secretos; independiente de `/ready` de Express.

## 2. Solicitud Reconstruida Positivamente (Sin Texto Libre Arbitrario — `OBS-012-10-R1`)

> Express **NO** reenvía texto libre arbitrario del usuario ni roles `assistant`/`system` del navegador. Express reconstruye un objeto administrativo cerrado a partir de entidades validadas y vocabulario administrativo permitido.

### Request JSON (`additionalProperties: false`)
```json
{
  "locale": "es",
  "reconstructedQuery": {
    "administrativeTopic": "SLOTS | SPECIALTIES | APPOINTMENTS | REFERRALS | BOOKING_DRAFT | FAQ | GENERAL_ADMIN",
    "normalizedTerms": ["cardiologia", "cupos", "manana"],
    "validatedParams": {
      "specialtyCode": "CARDIOLOGIA",
      "fromDate": "2026-12-15",
      "toDate": "2026-12-20",
      "modality": "SIS",
      "faqCategory": "CITAS",
      "opaqueHandle": "slot_a1b2c3d4"
    }
  },
  "allowedOpaqueHandles": ["slot_a1b2c3d4"],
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
- `normalizedTerms`: arreglo acotado (`0..24` términos, cada uno `^[a-z0-9_-]{1,32}$` perteneciente al vocabulario administrativo permitido; prohibidos números de 7–9 dígitos, nombres propios y términos clínicos).
- `modality`: alineada exactamente a `AppointmentModality` de `SPEC-004` (`SIS | PARTICULAR | REFERRED`).
- `allowedOpaqueHandles`: tokens `^(slot|appt|ref)_[0-9a-f]{8}$` emitidos por Express en `chatbot_opaque_handles`.
- **`confirm_appointment` y `cancel_my_appointment` jamás se declaran ni aceptan en `allowedTools`.**

### Esquemas estrictos de las 6 herramientas declaradas al modelo (`additionalProperties: false`)
| Herramienta | Parámetros permitidos | Prohibido explícitamente |
|---|---|---|
| `get_help_article` | `{ category?: enum(CITAS,REFERENCIAS,PORTAL,HORARIOS,EMERGENCIAS), terms: array[1..8] string(^[a-z0-9_-]{1,32}$), locale?: enum(es,qu) }` | URLs arbitrarias, instrucciones |
| `search_specialties` | `{ queryTerm?: string(^[a-z0-9_-]{1,32}$) }` | `accountId`, `patientId` |
| `search_available_slots` | `{ specialtyCode: string(^[A-Z0-9_-]{2,32}$), fromDate: date(YYYY-MM-DD), toDate?: date(<= fromDate + 14d), modality?: enum(SIS,PARTICULAR,REFERRED) }` | `patientId`, `sessionId`, mutaciones |
| `get_my_appointments` | `{ statusFilter?: enum(UPCOMING,ALL), limit?: int(1..10) }` | Cualquier `patientId`/`dni`/`accountId` |
| `get_my_referrals` | `{ statusFilter?: enum(ACTIVE,ALL), limit?: int(1..10) }` | Cualquier `patientId`/`dni`/`accountId` |
| `draft_appointment` | `{ slotOpaqueHandle: string(^slot_[0-9a-f]{8}$), modality: enum(SIS,PARTICULAR,REFERRED) }` | `slotId` directo, `confirm`, `patientId` |

## 3. Respuesta y Mapeo Completo de Errores con `dispatchStatus` (`OBS-012-09-R1`, `OBS-012-11-R2`)

### Response JSON (`200 OK`, `Cache-Control: no-store`, `X-Correlation-Id`, `additionalProperties: false`)
```json
{
  "dispatchStatus": "TERMINAL_PROVIDER_RESPONSE",
  "operationalMode": "stub | gemini",
  "modelId": "stub-deterministic-v1 | gemini-3.1-flash-lite",
  "intentCode": "SEARCH_SLOTS",
  "proposedToolCall": {
    "name": "search_available_slots",
    "arguments": { "specialtyCode": "CARDIOLOGIA", "fromDate": "2026-12-15", "modality": "SIS" }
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
> En modo `stub`, `dispatchStatus` es `NOT_DISPATCHED` (ninguna llamada externa).

### Tabla completa de errores internos HTTP (todos con `Cache-Control: no-store`, `X-Correlation-Id` y `dispatchStatus` en cuerpo JSON)
| HTTP FastAPI | Código cerrado | `dispatchStatus` | Acción sobre Lease (`OBS-012-09-R1`) | Acción de Express |
|---|---|---|---|---|
| `400` | `INTERNAL_VALIDATION_ERROR` / `INTERNAL_DEADLINE_INVALID` | `NOT_DISPATCHED` | Liberar a `AVAILABLE` (condicional) | `FAQ_FALLBACK` o `400` |
| `401` | `INTERNAL_AUTH_INVALID` / `INTERNAL_REPLAY_DETECTED` | `NOT_DISPATCHED` | Liberar a `AVAILABLE` (condicional) | Log seguro + `FAQ_FALLBACK` |
| `413` | `INTERNAL_PAYLOAD_TOO_LARGE` | `NOT_DISPATCHED` | Liberar a `AVAILABLE` (condicional) | `413` al cliente |
| `429` | `PROVIDER_QUOTA_EXCEEDED` | `TERMINAL_PROVIDER_RESPONSE` | Liberar a `AVAILABLE` (condicional) | `0` retries + `FAQ_FALLBACK` (`FALLBACK_QUOTA`) |
| `502` | `PROVIDER_INVALID_RESPONSE` / `PROVIDER_AUTH_ERROR` / `PROVIDER_MULTIPLE_TOOL_CALLS` / `PROVIDER_UNKNOWN_TOOL` | `TERMINAL_PROVIDER_RESPONSE` | Liberar a `AVAILABLE` (condicional) | `0` retries + auditoría + `FAQ_FALLBACK` |
| `503` | `INTERNAL_STARTUP_QUARANTINE` / `INTERNAL_CLOCK_ANOMALY` / `INTERNAL_REPLAY_GUARD_FULL` | `NOT_DISPATCHED` | Liberar a `AVAILABLE` (condicional) | `FAQ_FALLBACK` (`FALLBACK_ERROR`) |
| `503` | `PROVIDER_UNAVAILABLE` | `TERMINAL_PROVIDER_RESPONSE` | Liberar a `AVAILABLE` (condicional) | `0` retries + `FAQ_FALLBACK` (`FALLBACK_ERROR`) |
| `504` | `PROVIDER_TIMEOUT` | **`DISPATCH_UNCERTAIN`** | **Mantener `UNCERTAIN` (`quarantine_until = now() + 60 s`; NO autoliberar)** | `0` retries + `0` reembolso cuota + `FAQ_FALLBACK` (`FALLBACK_TIMEOUT`) |
| *(Red/Aborto/Sin `dispatchStatus`)* | *(Transp. fallido)* | **`DISPATCH_UNCERTAIN`** | **Mantener `UNCERTAIN` (NO autoliberar)** | `0` retries + `0` reembolso cuota + `FAQ_FALLBACK` |
