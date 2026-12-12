# Internal Express ↔ FastAPI, Security, Provenance & UI Contract: SPEC-011

**Branch**: `011-dni-adapter` | **Date**: 2026-12-09 (Remediación `OBS-011-05`–`OBS-011-12`) | **Spec**: [spec.md](../spec.md)

---

## 1. Aislamiento de Red y Contrato Interno Express → FastAPI (`OBS-011-06`, `OBS-011-07`)

- **Readiness de la demostración (DEMO-03)**: `GET /internal/v1/health` sigue
  respondiendo como liveness durante cuarentena. `GET /internal/v1/ready` consulta
  la misma guardia temporal de `lookup`: 503 durante arranque, anomalía o
  cuarentena; 200 cuando el servicio puede recibir solicitudes autenticadas.
  Docker usa readiness y espera la cuarentena existente de 65 s. Esta sonda no
  consulta identidades ni proveedores, no modifica cuotas y no elimina evidencia
  anti-replay. No cambia el contrato positivo, el recibo, las tolerancias ni la
  recuperación temporal ya implementada en SPEC-011.

- **Red dedicada `identity_net` (`internal: true`)**: Conectada exclusivamente a `dni-adapter`, `api-1` y `api-2`. `dni-adapter` no pertenece a `edge_net` ni `data_net`, no publica puertos al host, no tiene salida externa habilitada (`internal: true`) y no posee drivers ni credenciales de PostgreSQL/Redis.
- **Endpoints internos (`services/dni-adapter`, puerto contenedor `8000`, `uvicorn --workers 1`)**:
  - `POST /internal/v1/dni/lookup` — exige autenticación HMAC completa + anti-replay atómico + límite de cuerpo `<= 1024 bytes`.
  - `GET /internal/v1/health` — solo accesible en `identity_net`, devuelve únicamente `{"status":"ok"}` sin secretos ni estado sensible.
- **Autenticación servicio-a-servicio y anti-replay atómico**:
  - Cabeceras obligatorias: `X-Hra-Internal-Ts` (época Unix entera en segundos, ventana `±30 s`), `X-Hra-Internal-Nonce` (UUID v4), `X-Correlation-Id` (`^[A-Za-z0-9._-]{8,64}$`), `X-Hra-Internal-Signature`.
  - Cadena canónica:
    `HRA_DNI_INTERNAL_V1\nPOST\n/internal/v1/dni/lookup\n<ts>\n<nonce>\n<correlationId>\n<sha256_hex(rawBody)>`
  - Verificación en tiempo constante (`hmac.compare_digest`) con `DNI_ADAPTER_INTERNAL_SECRET`.
  - **Registro anti-replay atómico y cuarentena monotónica de arranque (`OBS-011-07`, `OBS-011-14`, `A-02`)**: protegido por `asyncio.Lock` en proceso único (`--workers 1`), TTL `65 s` medido con `time.monotonic()`, capacidad máxima `4096` entradas (fail-closed `503 INTERNAL_REPLAY_GUARD_FULL`). Al arrancar, `POST /internal/v1/dni/lookup` aplica una **cuarentena monotónica de `65 s`** (> ventana de `±30 s` = `60 s`) devolviendo `503 INTERNAL_STARTUP_QUARANTINE` con `Retry-After` restante (y rechazo ante anomalías de reloj), cerrando el replay tras reinicio sin dependencias de DB/Redis y manteniendo `/internal/v1/health`, `/ready` de Express y el flujo manual `RF-009`/`RF-013` independientes. La inyección de reloj monotónico y fallos es **exclusiva del harness de pruebas** (`spec011-dni-lab.ts` / `pytest`), sin ninguna variable de entorno o bypass disponible en despliegue ejecutable.
- **Payload interno solicitud**: `{"dni": "<^9[0-9]{7}$ en stub>"}` (sin datos de actor ni sesión).
- **Payload interno respuesta (`200 OK`)**: `{"status": "MATCHED", "operationalMode": "stub|sandbox|live", "observedAt": "...", "normalizedIdentity": {"fullName": "...", ...}}` o `{"status": "NOT_FOUND", "operationalMode": "stub|sandbox|live", "observedAt": "..."}`. Nunca `rawPayload` ni tokens.

---

## 2. Contrato de Referencia API Perú (`.pe`, Fuente F03) y Mapeo Defensivo (`OBS-011-05`)

- **Fuente primaria adoptada**: `https://docs.apiperu.pe/` (`POST https://api.apiperu.pe/dni`, referencia D4/F03). No se mezclan dominios ni códigos de `docs.apiperu.dev`.
- **Incertidumbre documental residual (Auditoría SPEC-011)**: Durante la comprobación independiente del arquitecto, `https://docs.apiperu.pe/` no devolvió contenido documental legible; por tanto, el esquema `.pe` implementado y probado vía `httpx.MockTransport` no constituye verificación externa acreditada del proveedor real y permanece inhabilitado (`stub`-only) hasta verificación contractual/documental primaria y autorización independiente.
- **Deadline absoluto efectivo en FastAPI**: `asyncio.timeout(3.0)` (máx. `3000 ms` total real) envolviendo `httpx.AsyncClient(timeout=httpx.Timeout(connect=1.5, read=2.5, write=1.5, pool=1.0), limits=httpx.Limits(max_connections=16, max_keepalive_connections=8))`, tamaño máximo de respuesta del proveedor `<= 64 KiB` y `0` reintentos automáticos.

| Respuesta Proveedor (`.pe`) | Condición Estricta | Respuesta Interna FastAPI | Respuesta Pública Express (`no-store`) |
|---|---|---|---|
| `200` JSON válido con `success === true` y `data.numero === dniSolicitado` (`OBS-011-13`) | Exige `success === true`, `data.numero === dniSolicitado` (sin alternativas `data.dni`) y nombre normalizable (`3..160` chars) | `200 status=MATCHED` (proyección mínima) | `200 MATCHED` + `ProvenanceReceipt` |
| `200` con documento distinto, campos faltantes o respuesta > `64 KiB` | Inconsistencia de documento o esquema | `502 PROVIDER_INVALID_RESPONSE` | `502 DNI_ADAPTER_INVALID_RESPONSE` |
| `404` con evidencia estructurada inequívoca respaldada por el contrato `.pe` adoptado | Solo si el contrato `.pe` verificado define código estructurado inequívoco de no encontrado (nunca texto libre) | `200 status=NOT_FOUND` | `200 NOT_FOUND` |
| `404` ambiguo (HTML, vacío, sin código estructurado inequívoco o error de token/ruta) | Política fail-closed (`OBS-011-05`) | `502 PROVIDER_AUTH_OR_CONFIG_ERROR` | `502 DNI_ADAPTER_INVALID_RESPONSE` |
| `401` / `403` | Token inválido o plan no autorizado | `502 PROVIDER_AUTH_OR_CONFIG_ERROR` | `502 DNI_ADAPTER_INVALID_RESPONSE` |
| `429` | Cuota reportada por proveedor | `429 PROVIDER_QUOTA_EXCEEDED` | `429 DNI_PROVIDER_QUOTA_EXCEEDED` + `Retry-After` |
| `5xx` / error de red / DNS | Proveedor indisponible | `503 PROVIDER_UNAVAILABLE` | `503 DNI_ADAPTER_UNAVAILABLE` |
| Excede deadline absoluto `3.0 s` | Timeout real sin reintentos | `504 PROVIDER_TIMEOUT` | `504 DNI_ADAPTER_TIMEOUT` |

*(En modo `stub`, el rango sintético `91000001`–`91000099` produce `MATCHED`, `91999901`–`91999949` produce `NOT_FOUND` determinista y `91999950`–`91999999` simula fallos controlados para pruebas.)*

---

## 3. Matriz Finalidad → Operación y Consumo de `ProvenanceReceipt` (`OBS-011-08`, `OBS-011-09`)

| `purposeCode` en Consulta | Operación Destino Permitida con `provenanceReceipt` | Reautorización Exigida al Consumir |
|---|---|---|
| `ADMISSION_NEW_RECORD` | `POST /api/v1/admin/hospital-records` (`RF-009`) | Permiso/scope `dni_adapter_lookup` + permiso/scope `create_manual` + constancia `ACTIVE` vigente |
| `ADMISSION_RECORD_CORRECTION` | `PATCH /api/v1/admin/hospital-records/:id` (`RF-013`) | Permiso/scope `dni_adapter_lookup` + permiso/scope `correct` + constancia `ACTIVE` vigente |
| `ADMISSION_IDENTITY_ASSISTANCE` | Ninguna escritura (rechazado `400 PROVENANCE_PURPOSE_MISMATCH` si se intenta adjuntar a `RF-009`/`RF-013`) | N/A |

- **Regla inequívoca ante edición manual del nombre y errores exactos de procedencia (`A-07`)**:
  - `400 PROVENANCE_NAME_MISMATCH`: el `fullName` enviado en `RF-009`/`RF-013` no coincide con `nameHash` del `provenanceReceipt` (si el operador edita el nombre manualmente, el cliente debe omitir `provenanceReceipt` para consolidar como `MANUAL_HRA`).
  - `400 PROVENANCE_PURPOSE_MISMATCH`: `purposeCode` del recibo no corresponde a la operación destino (p. ej., `ADMISSION_IDENTITY_ASSISTANCE` o `ADMISSION_NEW_RECORD` enviado a `RF-013`).
  - `400 PROVENANCE_RECEIPT_INVALID`: firma HMAC inválida, recibo expirado (`clock_timestamp() > min(attestation.expires_at, receipt.expires_at)`), constancia `INVALIDATED`, o discrepancia de actor/sesión/DNI.
  - `409 PROVENANCE_RECEIPT_ALREADY_CONSUMED`: `receipt_jti` ya consumido por otra operación/clave de idempotencia (el replay idempotente de la **misma** operación autorizada, previa reautorización vigente, devuelve el resultado original).
- **Extensión contractual aditiva (`A-05`)**: `specs/006-patient-portal/contracts/patient-portal-openapi.yaml` permanece intacto como artefacto histórico cerrado; la extensión aditiva opcional `provenanceReceipt` para `POST /admin/hospital-records` (`RF-009`) y `PATCH /admin/hospital-records/{recordId}` (`RF-013`) se documenta como delta autoritativo en `specs/011-dni-adapter/contracts/dni-lookup-openapi.yaml`.
- **Vencimiento efectivo (`A-04`)**: `expiresAt = min(attestation.expires_at, receipt.expires_at)` sin superar `5 min` desde `issued_at`; `freshnessWindowSeconds = 300` representa la ventana máxima normativa.

---

## 4. Configuración Externalizada Fail-Closed (Valores Alineados — `OBS-011-11`)

| Variable | Servicio | Regla de Validación Fail-Closed |
|---|---|---|
| `DNI_ADAPTER_MODE` | Express + FastAPI | En la versión entregable de `SPEC-011` solo se admite `stub` en **todos** los entornos ejecutables (`sandbox` y `live` rechazados al arranque sin excepción por `NODE_ENV` o `SYNTHETIC_DATA_ONLY`; `OBS-011-18`). |
| `DNI_ADAPTER_BASE_URL` | Express | URL interna válida sobre `identity_net` (ej. `http://dni-adapter:8000`). |
| `DNI_ADAPTER_INTERNAL_SECRET` | Express + FastAPI | `>= 32` caracteres, sin placeholders, distinto de otros secretos. |
| `DNI_PROVENANCE_SEAL_KEY` | Express | Exactamente 64 hex minúscula (32 bytes), distinto de `REPORT_SEAL_KEY` y demás claves. |
| `DNI_ADAPTER_DAILY_QUOTA` | Express | Entero `1..10000`, default `100` (corte UTC; fail-closed ante discrepancia entre réplicas). |
| `DNI_ADAPTER_ABUSE_THRESHOLD` | Express | Entero `11` (`points = 10` → admite intentos `1..10`, intento `11` bloquea `15 min`, sin alterar `SPEC-006`). |
| `DNI_ADAPTER_MAX_CONCURRENCY` | Express | Entero `1..8`, default `8` in-flight por réplica (cola `0`, permit liberado en `finally`). |
| `DNI_ADAPTER_TIMEOUT_MS` | Express | Entero `500..3500`, default `3500` (deadline absoluto efectivo). |
| `APIPERU_BASE_URL` / `APIPERU_TOKEN` | Solo FastAPI | Prohibidos para invocaciones externas en `stub`; requeridos solo si `sandbox\|live` autorizado independientemente (`APIPERU_BASE_URL` referencia `https://api.apiperu.pe`). |

---

## 5. Contrato UI Administrativa y Accesibilidad (`WCAG 2.2 AA`)

- Estados accesibles (`role="status"` / `aria-live="polite"` o `role="alert"`): `IDLE`, `LOADING`, `MATCHED` (muestra proyección mínima sin eco innecesario de DNI, procedencia, hora, vigencia `<= 5 min`, rótulo textual de modo `stub` y aviso de no equivalencia con RENIEC/autenticación/SIS), `NOT_FOUND`, `DEGRADED_ERROR`, `ABUSE_BLOCKED`, `GLOBAL_QUOTA_EXCEEDED`, `PROVIDER_QUOTA_EXCEEDED`, `INVALIDATED`.
- Limpieza de estado en memoria React al expirar `5 min`, cambiar DNI (disparando `POST .../dni-lookup/invalidate` en servidor), cerrar sesión o perder autorización; secuencia cliente para descartar respuestas tardías; ante fallo de invalidación remota la UI limpia memoria local e informa que la invalidación en servidor no pudo confirmarse (`OBS-011-15`); prohibido `localStorage`/`sessionStorage`/URLs; sin prometer borrar datos ya leídos visualmente.
- Verificación: `0` infracciones automatizadas WCAG 2.2 AA aplicables + teclado completo en escritorio, `360 CSS px` y reflujo `320 CSS px`.
