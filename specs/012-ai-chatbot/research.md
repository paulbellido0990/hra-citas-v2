# Research & Technical Decisions: Asistente Virtual Administrativo HRA (SPEC-012)

**Feature**: `012-ai-chatbot` | **Date**: 2026-12-10 | **Status**: Plan Phase 0 Complete (Post-Audit `OBS-012-08`–`OBS-012-17`)

## 1. Verificación de Fuentes Primarias de Gemini API (verificado 2026-12-10)

| Fuente Primaria | Hallazgos Clave Verificados | Impacto en SPEC-012 |
|---|---|---|
| [Gemini 3.1 Flash-Lite Model Docs](https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-lite) | Identificadores `gemini-3.1-flash-lite` (estable) y `gemini-3.1-flash-lite-preview` (preview). Ventana de entrada `1,048,576` tokens, salida máxima `65,536` tokens. Soporta **Function Calling**, **Structured Outputs** y **Thinking** configurable (`minimal`, `low`, `medium`, `high`). | Compatible con las 6 herramientas declaradas al modelo. El modelo definitivo (`gemini-3.1-flash-lite` estable o variante vigente) y su fecha de retiro se fijan en el gate de activación. Se configura `candidate_count=1`, `max_output_tokens=1024` y `thinking_level=minimal`. |
| [Gemini API Pricing](https://ai.google.dev/gemini-api/docs/pricing) | **Free Tier** en Google AI Studio a `$0` (Unpaid Services). Paid Tier: `$0.25 / 1M` entrada texto, `$1.50 / 1M` salida (incluyendo **thinking tokens**). | SPEC-012 opera exclusivamente en **Free Tier** (`$0.00` adicional). `max_output_tokens=1024` cubre tanto tokens de respuesta como `thoughts_token_count`; **`max_output_tokens` NO limita tokens de entrada** (`OBS-012-12`). |
| [Gemini API Rate Limits](https://ai.google.dev/gemini-api/docs/rate-limits) | Cuotas por **proyecto** en dimensiones **RPM**, **TPM** y **RPD**. Reinicio RPD a **medianoche `America/Los_Angeles`** (considerando horario de verano PST/PDT). HTTP `429` al exceder. | **No se inventan cuotas efectivas de cuenta.** RPM/TPM/RPD efectivas y ausencia de facturación vinculada deben acreditarse mediante captura/evidencia de Google AI Studio sobre un **proyecto dedicado** sin uso externo compartido antes de habilitar Gemini real. |
| [Gemini API Additional Terms of Service](https://ai.google.dev/gemini-api/terms) | (1) Requisito de edad **18+ años** aplicable al proveedor (no solo al Free Tier); prohibido en sitios/apps dirigidos o susceptibles de acceso por menores `<18`. (2) En **Unpaid Services** (Free Tier), Google usa entradas/salidas para mejorar productos y modelos. (3) Prohibido en práctica clínica, consejo médico o dispositivos médicos regulados. | **Gate de activación (`OBS-012-16`)**: prototipo académico administrativo con datos 100% sintéticos y acceso controlado exclusivamente a evaluadores adultos (18+). No apto para uso hospitalario público ni exposición indiscriminada. Opt-in informado no sustituye cumplimiento contractual. |
| Google Gen AI Python SDK (`google-genai`) | `google.genai.Client` con `types.HttpOptions(timeout=8_000, retry_options=types.HttpRetryOptions(attempts=1))`: **`timeout` se expresa en milisegundos** (`8_000 ms = 8 s`, verificado en `OBS-012-08`), `attempts=1` garantiza `0` reintentos. `types.AutomaticFunctionCallingConfig(disable=True)` impide ejecución automática de herramientas. `response.usage_metadata` expone `prompt_token_count`, `candidates_token_count`, `thoughts_token_count`, `total_token_count`. | Gate explícito de versión: antes de `/speckit-implement`, fijar versión exacta reproducible de `google-genai` y dependencias transitivas con hashes SHA-256 en `services/ai-assistant/requirements.lock`. Deshabilitar explícitamente grounding, code execution y herramientas externas no autorizadas. |

---

## 2. Decisiones Técnicas y Resolución de `OBS-012-08`–`OBS-012-17`

### D-01 (`OBS-012-08`): Presupuesto de Timeouts Compatible con NGINX `proxy_read_timeout = 15s`
- **Evidencia codebase**: `docker/nginx/templates/http.conf.template` y `tls.conf.template` fijan `proxy_read_timeout 15s`.
- **Decision** (deadlines absolutos y monotónicos, nunca acumulados):
  - **Deadline total del turno en Express**: **`12,000 ms` (`12 s`)** medidos con reloj monotónico (`performance.now()` / `process.hrtime.bigint()`) desde la entrada del request. Deja **`3 s`** de margen neto bajo NGINX `15 s` para serialización y entrega garantizada de `FAQ_FALLBACK` (nunca `504` de NGINX).
  - **Presupuesto SQL previo + validación + reserva cuota/lease**: `<= 1,000 ms`.
  - **Timeout HTTP Express → FastAPI**: **`min(10_000 ms, remainingTurnBudgetMs - 1_000 ms)`** (máximo `10 s`, `redirect: 'error'`, `0` reintentos).
  - **Timeout SDK `google-genai` dentro de FastAPI**: **`min(8_000 ms, remainingHeaderBudgetMs - 500 ms)`** (`HttpOptions(timeout=8_000)` en **milisegundos**, `HttpRetryOptions(attempts=1)`).
  - **Segunda invocación opcional**: solo se permite si `remainingTurnBudgetMs >= 3_500 ms`, ajustando su timeout HTTP y SDK al presupuesto restante exacto; para resultados privados o estructurados (`search_available_slots`, `get_my_appointments`, `get_my_referrals`, `draft_appointment`), Express devuelve directamente sin segunda llamada a Gemini.
- **Alternatives considered**: Timeouts `20s/25s/28s` (descartado: causaría `504 Gateway Timeout` en NGINX antes de entregar fallback); aumentar `proxy_read_timeout` de NGINX (descartado: altera `SPEC-010`).

### D-02 (`OBS-012-09`): Concurrencia Global (`2` slots) con Estados Explícitos y Recuperación Conservadora
- **Problema resuelto**: Reutilizar un lease simplemente cuando `expires_at <= now()` asumía erróneamente que la llamada upstream terminó.
- **Decision**: Tabla PostgreSQL `chatbot_concurrency_leases` con **2 slots fijos (`slot_no IN (1, 2)`)** y máquina de estados explícita:
  - `AVAILABLE`: libre para adquisición atómica (`SELECT ... FOR UPDATE SKIP LOCKED WHERE state = 'AVAILABLE'`).
  - `IN_FLIGHT`: adquirido por `(lease_id, holder_replica, acquired_at, deadline_at = acquired_at + 12 s)`.
  - `UNCERTAIN`: marcado si el intento expira por timeout/desconexión/cancelación sin confirmación de cierre limpio de FastAPI, o si `now() > deadline_at` tras caída de una réplica.
- **Liberación condicional**: `UPDATE chatbot_concurrency_leases SET state = 'AVAILABLE', lease_id = NULL ... WHERE slot_no = $1 AND lease_id = $2 AND state = 'IN_FLIGHT'` (nunca por `slot_no` exclusivamente). Solo transiciona a `AVAILABLE` cuando FastAPI devolvió respuesta HTTP terminada (200/4xx/5xx) o error de conexión previo al envío (`ECONNREFUSED`).
- **Transición a `UNCERTAIN` y recuperación conservadora**: Si hay timeout, aborto o caída, el slot pasa a `UNCERTAIN` con `quarantine_until = now() + 60 s` (`> 2×` ventana de timeout de red/SDK). Mientras un slot está `UNCERTAIN` y `now() < quarantine_until`, **NO** se admite una nueva invocación en ese slot (fallo cerrado → `FAQ_FALLBACK` `CONCURRENCY_BUSY`).
- **Limitación explícita**: Ni `finally` ni `quarantine_until` prueban la terminación remota en servidores de Google; acotan la admisión local de forma conservadora mientras la cuota diaria (`chatbot_quota_daily`) permanece descontada de forma irreversible (`0` reembolsos, `0` reintentos).

### D-03 (`OBS-012-10`): Frontera Positiva de Privacidad y Contención del Modelo
- **Decision**: No se confía en regex ni en un campo genérico `sanitizedMessage` como garantía de anonimización:
  1. **Contexto administrativo tipado y positivo**: Express construye el payload hacia FastAPI solo con campos permitidos y validados (`intentHint`, `structuredTopic`, `opaqueHandles` no autorizantes como `slot_ref_1` / `appt_ref_1` resueltos solo en servidor, y el turno del usuario previamente evaluado por la compuerta local).
  2. **Cero confianza en roles del cliente**: El cliente **no envía** `contextTurns` con roles `system`/`assistant` confiables; el contexto mínimo permitido se limita a referencias opacas del servidor y resúmenes administrativos acotados sin incluir respuestas privadas crudas del navegador.
  3. **Compuerta previa a despacho externo**: Toda entrada que contenga señales clínicas (`RF-052`), patrones de DNI/historia/credenciales, o que no pueda clasificarse positivamente dentro del dominio administrativo sintético permitido, se atiende **localmente** (derivación clínica, solicitud de reformulación sin datos personales o contingencia FAQ) sin enviar bytes a Gemini.
  4. **Representación autoritativa**: Disponibilidad, borradores, tickets, referencias y procedimientos se renderizan exclusivamente desde proyecciones estructuradas cerradas de Express; el texto libre de Gemini jamás sustituye ni contradice datos autoritativos.
  5. **Costo funcional transparente**: Durante la evaluación se medirán también los falsos rechazos (consultas administrativas legítimas retenidas localmente) para no ocultar el costo de las restricciones.

### D-04 (`OBS-012-12`): Control de Cuotas RPM / TPM / RPD y Conteo Previo de Tokens
- **Decision**:
  - **Dimensiones coordinadas en PostgreSQL (entre ambas réplicas, reserva previa al despacho)**:
    - **Actor**: `5 req / 5 min` vía `AbuseProtectionStore` (`'chatbot_turn'`, `accountId` autenticado).
    - **RPD global**: `chatbot_quota_daily` (`<= 20/día`, clave `quota_date_pt = (now() AT TIME ZONE 'America/Los_Angeles')::date`, calculada una vez por PostgreSQL; maneja cambio de día y DST PST/PDT; `daily_limit` inmutable por día con fallo cerrado ante discrepancia entre réplicas).
    - **RPM y TPM globales**: `chatbot_quota_minute` (clave `minute_bucket_utc = date_trunc('minute', now() AT TIME ZONE 'UTC')`, topes configurables `<=` cuota gratuita comprobada en Google AI Studio; por defecto conservador `rpm_limit <= 5`, `tpm_limit <= 20_000`, `0` reintentos, sin reembolso ante commit incierto).
  - **Comprobación previa de `<= 4096` tokens de entrada (sin llamadas externas auxiliares)**:
    - **Prohibido** llamar al endpoint remoto `countTokens` de Gemini en cada turno (introduciría latencia y llamadas auxiliares no contabilizadas).
    - Se calcula una **cota superior conservadora local** antes del despacho: `estimatedInputTokens = ceil(bytes(systemPrompt + toolDeclarations + context + userMessage) / 3.0) + 128`. Si `estimatedInputTokens > 4096`, Express rechaza o degrada localmente a `FAQ_FALLBACK` sin llamar a Gemini. Al volver la respuesta, se registran `prompt_token_count`, `candidates_token_count` y `thoughts_token_count` reales de `usage_metadata` (si falta `usage_metadata`, se contabiliza la cota conservadora).

### D-05 (`OBS-012-13`): Borradores, Atomicidad con `SPEC-004`, Epoch Anti-Carrera e Idempotencia
- **Decision**:
  - **Transacción única sin anidamiento**: `POST /api/v1/chatbot/confirmations/{draftId}` entra por el mismo límite transaccional `withHraWriteGate` / `runAppointmentTransaction` de `SPEC-004` (orden de locks: `session` → `authorization` → `chatbot_action_drafts FOR UPDATE` → `idempotency_keys` → locks de `availability_slots`/`appointments` → `security_audit_logs`).
  - **Revalidación material**: antes de confirmar, Express revalida autorización, sesión vigente, `paramsSha256`, vigencia `now() < expires_at`, estado del cupo/cita y ausencia de cambio material en horario, modalidad o tarifa ficticia; si cambió, rechaza `409 DRAFT_STALE_REQUIRES_NEW_SUMMARY`.
  - **Anti-carrera `clear`/`logout` vs turno tardío**: tabla `chatbot_session_epochs(session_id PK, epoch BIGINT NOT NULL DEFAULT 1, updated_at TIMESTAMPTZ)`. Cada turno captura `capturedEpoch` al inicio; `POST /chatbot/session/clear`, `logout` y revocación incrementan `epoch = epoch + 1` e invalidan `PENDING` drafts. Al crear un borrador tras I/O externo, Express exige `current_epoch === capturedEpoch` (de lo contrario descarta el borrador tardío). La UI además mantiene un contador monotónico `requestSeqRef` para descartar respuestas tardías y sincroniza invalidación entre pestañas mediante `BroadcastChannel` (sin guardar PII en storage).
  - **Autoridad de confirmación humana**: `humanConfirmed: true` y `paramsSha256` NO demuestran por sí solos interacción humana; la garantía proviene de la combinación de sesión vigente (`hra_sid`/`__Host-hra_sid`), `x-csrf-token` válido, `Origin`/`Sec-Fetch-Site`, borrador `PENDING` previo, endpoint dedicado `/chatbot/confirmations/{draftId}` y exclusión total de `confirm_appointment`/`cancel_my_appointment` del contrato de Gemini.
  - **Purga**: al pasar a `CONSUMED`/`INVALIDATED`/`EXPIRED`, `params_json` se reduce al mínimo no sensible necesario para replay idempotente autorizado (`resulting_appointment_id`, `operation_type`, `params_sha256`), y filas vencidas se purgan periódicamente sin conservar historial conversacional.

### D-06 (`OBS-012-14`): Anti-Replay Inter-Reinicio en FastAPI
- **Decision**: Mantener `HRA_AI_INTERNAL_V1` con `AI_ASSISTANT_INTERNAL_SECRET` dedicado, cuerpo crudo SHA-256, `hmac.compare_digest`, UUIDv4 nonce, `±30 s`, cuarentena monotónica `65 s`, capacidad acotada fail-closed (`503`) y marca de agua no regresiva `_evicted_max_ts` (evitando `AUD-011-07-R1/R2`).
- **Limitación explícita inter-reinicio**: Sin acceso de FastAPI a PostgreSQL/Redis de dominio, la memoria de nonces y `_evicted_max_ts` desaparece al reiniciar. La protección inter-reinicio depende de la cuarentena monotónica de `65 s > 2 × 30 s` bajo la hipótesis operacional de reloj de host sin retroceso `>= 5 s` entre reinicios; no se afirma inmunidad absoluta inter-reinicio ante manipulación arbitraria del reloj del host.

### D-07 (`OBS-012-15`): Autenticación Real (`hra_sid` / `__Host-hra_sid` / `x-csrf-token`) y RBAC de Métricas
- **Evidencia codebase**: `apps/api/src/shared/security/csrf.ts` usa `hra_sid` (HTTP), `__Host-hra_sid` (HTTPS) y cabecera `x-csrf-token`; toda mutación `POST` sin sesión activa carece de identificador de sesión emparejable para CSRF.
- **Decision**:
  - **Anónimos**: acceden exclusivamente a `GET /api/v1/chatbot/faq` (método seguro GET, sin bypass CSRF, FAQ curadas del prototipo y guía general).
  - **Autenticados**: `POST /api/v1/chatbot/turns`, `POST /api/v1/chatbot/confirmations/{draftId}` y `POST /api/v1/chatbot/session/clear` exigen sesión válida (`hra_sid` / `__Host-hra_sid`) + `x-csrf-token` + `Origin`/`Sec-Fetch-Site`. Una sesión inválida devuelve `401` fail-closed (jamás downgrade a anónimo).
  - **`GET /api/v1/admin/chatbot/metrics`**: reutiliza el patrón exacto de `SPEC-008` (`diagnostics.routes.ts`): `requireSession` + `requireMfa` + `authorizeReportSessionInTransaction` + `eligibleReportScope('diagnostics_read', roles)` + rango máximo `31` días (`422 REPORT_LIMIT_EXCEEDED`) + paginación acotada (`limit <= 100`). Sin ampliar permisos unilateralmente.

### D-08 (`OBS-012-16`): Aislamiento Efectivo de Red y Allowlist de Egress en Modo Gemini
- **Problema resuelto**: Pertenecer a una red Docker con egress abierto no garantiza allowlist a Gemini.
- **Decision**:
  - **Modo `stub` / CI**: `ai_net` con `internal: true` (cero egress), cero credenciales Gemini, cero llamadas reales; `dni-adapter` permanece en `identity_net` (`internal: true`, cero egress).
  - **Modo `gemini` autorizado (overlay `docker/docker-compose.ai-gemini.yml`)**: `ai-assistant` permanece en `ai_net` (`internal: true`, sin salida directa a internet) y se conecta a un micro-proxy de salida dedicado (`ai-egress-proxy`, p. ej. NGINX/Tinyproxy con allowlist estricta de destino único `generativelanguage.googleapis.com:443`, `HTTPS` TLS verificado, sin redirecciones, sin DNS arbitrario desde `ai-assistant`). Además, el cliente `google-genai` bloquea endpoints arbitrarios, grounding y ejecución de código.
  - **Viabilidad de alojamiento gratuito**: Si un PaaS gratuito no soporta esta topología aislada o el cumplimiento de términos 18+ de Gemini, la demostración pública opera estrictamente en `faq_fallback` o `stub` claramente rotulado; nunca se afirma equivalencia de topología en PaaS gratuitos.
