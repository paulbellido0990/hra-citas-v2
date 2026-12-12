# Research & Technical Decisions: Asistente Virtual Administrativo HRA (SPEC-012)

**Feature**: `012-ai-chatbot` | **Date**: 2026-12-10 | **Status**: Stage A Reconciled on `main` (`c8cd227`) — Implementation Stage B (`T001–T049`, `stub`) in progress

> **T001 Stage A Verification (`2026-12-10`)**: `SPEC-011` (`011-dni-adapter`, `d51bb12`, CI #230 SUCCESS `1101/1101`) merged into `main` at `c8cd2277e1ff3652c2309fd8f0a77b2b250ba2b1`; `012-ai-chatbot` cleanly rebased onto `c8cd227`; migrations `0001–0022` intact and `0023–0024` present; `OperationRegistry` verified at `115/128` (`121/128` projected with 6 SPEC-012 routes); `identity_net` (`internal: true`), `csrf.ts`, `diagnostics_read` y `withHraWriteGate` confirmed. Zero Gemini calls executed.

## 1. Verificación de Fuentes Primarias de Gemini API (verificado 2026-12-10)

| Fuente Primaria | Hallazgos Clave Verificados | Impacto en SPEC-012 |
|---|---|---|
| [Gemini 3.1 Flash-Lite Model Docs](https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-lite) | Identificadores `gemini-3.1-flash-lite` (estable) y `gemini-3.1-flash-lite-preview` (preview). Entrada `1,048,576` tokens, salida `65,536` tokens. Soporta Function Calling, Structured Outputs y Thinking configurable (`minimal`/`low`/`medium`/`high`). | Compatible con las 6 herramientas declaradas al modelo. Antes de activar Gemini real, verificar semántica exacta de `max_output_tokens=1024`, `candidate_count=1` y `thinking_level=minimal` en la versión exacta del SDK/modelo fijada. |
| [Gemini API Pricing](https://ai.google.dev/gemini-api/docs/pricing) | **Free Tier** en Google AI Studio a `$0` (Unpaid Services). Paid Tier: `$0.25/1M` entrada texto y `$1.50/1M` salida incluyendo **thinking tokens**. | Operación exclusiva en **Free Tier** (`$0.00` adicional). `max_output_tokens` NO limita tokens de entrada (`OBS-012-12-R1`). |
| [Gemini API Rate Limits](https://ai.google.dev/gemini-api/docs/rate-limits) | Cuotas por **proyecto** en **RPM**, **TPM** y **RPD**. Reinicio RPD a **medianoche `America/Los_Angeles`** (con PST/PDT). HTTP `429` al exceder. | **No se inventan cuotas de cuenta.** RPM/TPM/RPD efectivas y ausencia de facturación deben acreditarse en Google AI Studio sobre un proyecto dedicado antes de habilitar Gemini real. |
| [Gemini API Additional Terms of Service](https://ai.google.dev/gemini-api/terms) | Edad **18+** aplicable al proveedor (no solo al Free Tier); prohibido en apps dirigidas o susceptibles de acceso por menores `<18`; Unpaid Services usa datos para mejorar productos/modelos; prohibido uso clínico/médico. | Prototipo académico sintético con evaluadores adultos (18+) únicamente. No apto para hospital público real ni exposición indiscriminada. |
| Google Gen AI Python SDK (`google-genai`) | `types.HttpOptions(timeout=8_000, retry_options=types.HttpRetryOptions(attempts=1))` (`timeout` en **milisegundos**, `0` reintentos). `types.AutomaticFunctionCallingConfig(disable=True)`. Telemetría `usage_metadata`. | En `T002` (bloque determinista `stub`) fijar versión reproducible de `google-genai` con hashes SHA-256 en `services/ai-assistant/requirements.lock`. Deshabilitar grounding, code execution y endpoints arbitrarios. |

---

## 2. Decisiones Técnicas Consolidadas (`OBS-012-08`–`OBS-012-17` y R1)

### D-01 (`OBS-012-08`, `OBS-012-14-R1`, `AN-012-02`): Timeouts Monotónicos y Deadline Absoluto Autenticado
- NGINX `proxy_read_timeout = 15 s` preservado (`http.conf.template`/`tls.conf.template`).
- **Deadlines compatibles**: turno completo Express **`<= 12,000 ms` (`12 s`)**, HTTP Express→FastAPI **`<= 10,000 ms` (`10 s`)**, SDK `google-genai` **`<= 8,000 ms` (`8 s`)** (`HttpOptions(timeout=effectiveSdkTimeoutMs)` en ms, `attempts=1`).
- **Deadline absoluto firmado (`X-Hra-Deadline-Epoch-Ms` + `X-Hra-Budget-Ms` + `X-Hra-Internal-Ts`)**: todos los campos temporales forman parte obligatoria de la firma canónica `HRA_AI_INTERNAL_V1`. Express captura `deadlineEpochMs = Date.now() + budgetMs`. FastAPI valida coherencia temporal y deriva máxima de reloj (`<= 2 s` fail-closed), descuenta el tiempo real de tránsito (`remainingAtArrivalMs = min(budgetMs - ceil(localAnchorAgeMs), deadlineEpochMs - arrivalWallMs)` sin extender nunca el presupuesto), convierte ese restante a un **deadline monotónico local del proceso FastAPI** (sin comparar relojes monotónicos entre procesos ni sustituir el tiempo transcurrido por una resta fija de `500 ms`) y descuenta también el tiempo de validación/espera previo al despacho. Solicitudes tardías, manipuladas o con `< 1000 ms` útiles al despacho se rechazan con `dispatchStatus: NOT_DISPATCHED`.

### D-02 (`OBS-012-09-R1`): Concurrencia Global (`2` slots) con `dispatchStatus` Autenticado y `UNCERTAIN` Sin Autoliberación
- **Clasificación autenticada obligatoria en toda respuesta/error interno de FastAPI**:
  - `NOT_DISPATCHED`: prueba de que nunca se inició la llamada externa a Gemini (error local de auth/validación/cuarentena/pre-despacho).
  - `TERMINAL_PROVIDER_RESPONSE`: respuesta HTTP definitiva recibida desde Gemini (200 o error 4xx/5xx del proveedor).
  - `DISPATCH_UNCERTAIN`: timeout SDK (`504`), desconexión, cancelación, caída o ausencia de evidencia autenticada válida.
- **Regla estricta de liberación de lease (`chatbot_concurrency_leases`)**:
  - **ÚNICAMENTE** `NOT_DISPATCHED` o `TERMINAL_PROVIDER_RESPONSE` con firma/correlación válida autorizan liberar el lease mediante `UPDATE ... SET state = 'AVAILABLE', lease_id = NULL ... WHERE slot_no = $1 AND lease_id = $2 AND state = 'IN_FLIGHT'`.
  - **Nunca** se libera un lease por recibir HTTP `504` ni cualquier `200/4xx/5xx` sin `dispatchStatus` válido, ni por `slot_no` exclusivamente.
  - Ante `DISPATCH_UNCERTAIN` (timeout, caída de FastAPI/Express, desconexión), el slot pasa a **`UNCERTAIN`** con `quarantine_until = now() + 60 s` como **mínimo de espera, NUNCA como autorización automática de reutilización**.
  - **Sin autoliberación por tiempo**: mientras no exista evidencia suficiente de terminación upstream, el slot permanece `UNCERTAIN` (bloqueado) y el tráfico degrada a `FAQ_FALLBACK` — **no** se recupera automáticamente por vencimiento de cuarentena, reinicio, cambio de día ni simple botón administrativo sin resolver la incertidumbre.
  - **Limitación operacional declarada**: Google Gemini API no ofrece un endpoint de consulta de ejecución en vuelo para probar terminación remota; por tanto, un slot `UNCERTAIN` solo puede reconciliarse mediante procedimiento operativo documentado con evidencia externa verificable (p. ej. confirmación de corte en `ai-egress-proxy` + auditoría de cuota en Google AI Studio tras superar `quarantine_until`), aceptando que en ausencia de prueba el slot permanece cerrado para preservar `<= 2` invocaciones simultáneas, `0` reembolsos y `0` reintentos.

### D-03 (`OBS-012-10-R1`, `AN-012-04`): Privacidad Positiva Real mediante Reconstrucción Administrativa
- **Eliminación de texto libre arbitrario en el contrato interno**: Express **no** copia fragmentos arbitrarios no validados del mensaje original del usuario en un campo `userMessage` hacia FastAPI/Gemini ni acepta `contextTurns` del navegador.
- **Reconstrucción administrativa positiva (alineada literalmente a `contracts/internal-ai-adapter-contract.md`)**: Express construye una carga JSON cerrada (`additionalProperties: false`) compuesta únicamente por `locale`, `reconstructedQuery`, `allowedOpaqueHandles` y `allowedTools`:
  - `reconstructedQuery.administrativeTopic`: enum cerrado (`SLOTS | SPECIALTIES | APPOINTMENTS | REFERRALS | BOOKING_DRAFT | FAQ | GENERAL_ADMIN`).
  - `reconstructedQuery.normalizedTerms`: lista acotada (`0..24` términos `^[a-z0-9_-]{1,32}$`) del vocabulario administrativo permitido del dominio HRA (sin nombres propios, números de 7–9 dígitos, direcciones, correos, teléfonos ni términos clínicos).
  - `reconstructedQuery.validatedParams`: entidades validadas (`specialtyCode` existente en catálogo, `fromDate`/`toDate` ISO `YYYY-MM-DD`, `modality` `SIS | PARTICULAR | REFERRED`, `faqCategory` cerrada y `opaqueHandle` emitido por Express).
  - `allowedOpaqueHandles`: tokens `^(slot|appt|ref)_[0-9a-f]{8}$` emitidos por Express en `chatbot_opaque_handles`.
  - `allowedTools`: subconjunto autorizado de las 6 herramientas declaradas al modelo (nunca `confirm_appointment` ni `cancel_my_appointment`).
- **Entradas ambiguas o fuera del vocabulario permitido**: se procesan **localmente** (derivación clínica `RF-052`, solicitud de reformulación administrativa o contingencia FAQ) con `0` bytes enviados a Gemini.
- **Honestidad analítica**: clasificar una intención administrativa no prueba ausencia absoluta de PII; el pre-filtro local **no** sustituye al clasificador de Gemini y sus aciertos locales **nunca** se atribuyen a Gemini en `SC-007`–`SC-011` (reporte separado + tasa de falsos rechazos).

### D-04 (`OBS-012-12-R1`, `AN-012-01`): Cota Verificable de `<= 4096` Tokens y Ventana Rodante RPM/TPM
- **Eliminada la afirmación de `ceil(bytes/3)+128` como cota superior**: puede usarse solo como telemetría no autorizante.
- **Separación no circular del control de tokens (`AN-012-01`)**:
  - **Bloque determinista (`T001–T049`, `AI_ASSISTANT_MODE=stub`)**: `T002` fija `google-genai` con hashes SHA-256 en `requirements.lock`; `T009`/`T016` implementan el adaptador, las 6 herramientas, las instrucciones del sistema, la representación positiva `reconstructedQuery` (acotada también a `<= 6000` chars de contexto textual dinámico) y el mecanismo verificable fail-closed de control de tokens (`stub` y transporte simulado, Gemini real deshabilitado).
  - **Gate B1 (`T050`, previo a habilitar `AI_ASSISTANT_MODE=gemini`)**: exige demostrar la cota real verificable `<= 4096` tokens de entrada sobre la representación definitiva implementada (instrucciones + 6 declaraciones de herramientas + serialización JSON + `reconstructedQuery` + sobrecarga del proveedor, mediante tokenizador local compatible o cota superior probada), verificar la semántica de `<= 1024` tokens generados (`max_output_tokens`/`thinking`), acreditar cuota gratuita efectiva RPM/TPM/RPD y obtener autorización explícita del propietario. **Si la cota no se demuestra, Gemini permanece deshabilitado.**
  - No se invoca `countTokens` remoto salvo autorización explícita que contabilice su latencia, privacidad y cuota.
- **Ventana rodante real de 60 s para RPM y TPM** (eliminando el riesgo de ráfaga `2×` en frontera de minuto `:59`/`:00` de buckets UTC fijos): tabla `chatbot_quota_dispatch_log` consultada con `WHERE dispatched_at > now() - INTERVAL '60 seconds'` en transacción serializada previa al despacho (sin reembolso ante fallo incierto, sin ajuste retroactivo que pretenda subsanar un exceso ya ocurrido).
- **RPD global (`<= 20/día`)**: `chatbot_quota_daily` con fecha `America/Los_Angeles` calculada una sola vez por PostgreSQL (DST PST/PDT), `daily_limit` inmutable por día (fallo cerrado ante discrepancia entre réplicas).
- **Telemetría real vs estimada**: `chatbot_intent_metrics` separa `usage_estimated = false` (con `usage_metadata` real) de `usage_estimated = true` (cuando falte `usage_metadata`).

### D-05 (`OBS-012-13-R1`): Resolución Multi-Réplica de Handles Opacos y Serialización de `sessionEpoch`
- **Handles no ambiguos compartidos en PostgreSQL (`chatbot_opaque_handles`, TTL `300 s`)**:
  - Formato no predecible: `slot_<8hex>`, `appt_<8hex>`, `ref_<8hex>` (nunca índices secuenciales `slot_1` ni memoria local de una réplica).
  - Vinculados obligatoriamente a `(handle_token, actor_account_id, session_id, session_epoch, resource_type, resource_id, expires_at)`.
  - Express siempre revalida titularidad y permisos en vivo contra `SPEC-003`/`004`/`005` al resolver un handle.
- **Serialización estricta por `chatbot_session_epochs`**: tanto `clear`/`logout`, como la emisión de handles y la creación/confirmación de borradores bloquean `SELECT epoch FROM chatbot_session_epochs WHERE session_id = $1 FOR UPDATE`, impidiendo que un turno tardío cree un borrador o handle activo tras un `clear` exitoso.
- **Transacción única `SPEC-004`**: `confirmChatbotDraft` ejecuta consumo de borrador, `Idempotency-Key`, mutación `SPEC-004` (`withHraWriteGate`) y auditoría en una sola transacción ACID; en estados terminales purga `params_json` conservando únicamente `(operation_type, params_sha256, idempotency_key, resulting_appointment_id)` para replay idempotente autorizado.

### D-06 (`OBS-012-14-R1`, `OBS-012-15`, `OBS-012-16`): Seguridad, Auth Real y Egress
- Anti-replay FastAPI: `HRA_AI_INTERNAL_V1` (incluyendo `budgetMs` y `deadlineEpochMs`), `AI_ASSISTANT_INTERNAL_SECRET` dedicado, `±30 s`, cuarentena `65 s`, capacidad `10_000`, `_evicted_max_ts`; limitación inter-reinicio explícita (sin inmunidad absoluta ante manipulación del reloj del host).
- Auth pública reconciliada con `csrf.ts`: `hra_sid` (HTTP) / `__Host-hra_sid` (HTTPS) + `x-csrf-token`; anónimos solo `GET /api/v1/chatbot/faq`; `GET /api/v1/admin/chatbot/metrics` con `requireMfa` + `diagnostics_read` (`SPEC-008`) + `<= 31` días + `limit <= 100`.
- Aislamiento de red: `ai_net internal: true` en `stub`/CI; en `gemini` autorizado únicamente vía `ai-egress-proxy` con allowlist exclusiva `generativelanguage.googleapis.com:443`.

## Inspeccion local del SDK y remediacion R1 (2026-12-11)

`google-genai==1.75.0` queda fijado reproduciblemente en `pyproject.toml` y
`requirements.lock` (uv pip compile --extra dev --generate-hashes --universal
--no-header). El lock completo incluye annotated-types. Se verifican instalacion
limpia Docker y pip check en el venv aislado. La inspeccion de tipos/transporte y
27 pruebas Python comprueban HttpRetryOptions(attempts=1), transports retries=0,
sin redirects, AFC deshabilitada, candidate_count=1, thinking_level=MINIMAL,
cierre de ambos clientes y deadline absoluto <=8 s incluyendo preparacion.
MockTransport comprueba un intento ante 429/503/timeout, argumentos invalidos y
salidas truncadas/no permitidas. usage_metadata se distingue de estimaciones.

Esta evidencia acredita configuracion local del SDK, no disponibilidad, cuotas,
tokenizacion real ni comportamiento remoto del modelo ratificado. T050 sigue
diferida; Gemini permanece cerrado, sin claves ni countTokens remoto.

La deriva local nunca acredita sincronizacion Express/FastAPI. R1 exige un ancla
causal autenticada previa a capturar el presupuesto, descrita en el contrato
interno. La firma RESP_V2 vincula el hash de la solicitud original. Rechazos de
replay, autenticacion, reinicio o reloj no liberan la invocacion original. SQL
registra reserva y limite de autorizacion, sin afirmar despacho efectivo.
