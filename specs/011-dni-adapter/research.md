# Technical Research & Decisions: SPEC-011 (Adaptador de Consulta Autorizada de DNI)

**Branch**: `011-dni-adapter` | **Date**: 2026-12-09 (Remediación `OBS-011-05`–`OBS-011-12`) | **Spec**: [spec.md](./spec.md)

---

## R-01: Contrato del Proveedor API Perú — Fuente Primaria `.pe` (`OBS-011-05`)

- **Decision**: Adoptar exclusivamente la fuente **F03 de D4** (`https://docs.apiperu.pe/`, operación `POST https://api.apiperu.pe/dni`, verificación documental realizada el `2026-12-09`) como contrato de referencia del adaptador concreto `ApiPeruDniClient` dentro de `services/dni-adapter/`, sin mezclar dominios, esquemas ni códigos de `docs.apiperu.dev` (`document_not_found`) al no haberse acreditado equivalencia formal entre ambos contratos.
- **Rationale**:
  - **Contrato `.pe` de referencia**:
    - URL base configurable externamente (valor de referencia documental: `https://api.apiperu.pe`, ruta `POST /dni`).
    - Autenticación: cabecera `Authorization: Bearer <APIPERU_TOKEN>` (solo en `services/dni-adapter`, prohibida en modo `stub`), `Accept: application/json`, `Content-Type: application/json`.
    - Cuerpo de solicitud: `{"dni": "<8 dígitos>"}`.
    - Respuesta esperada en `200 OK`: JSON estructurado con `data` conteniendo identificador de documento (`dni` o `numero`, según el esquema exacto verificado antes de habilitar modo externo), `nombres`, `apellido_paterno`, `apellido_materno` y/o `nombre_completo`.
    - **Validación de correspondencia y normalización mínima**: El adaptador verifica que el documento devuelto en `data` coincida exactamente con el DNI solicitado (`8` dígitos), descarta todo campo excedente (dígito verificador, dirección, ubigeo, etc.) y normaliza únicamente `fullName` y componentes nominales permitidos.
  - **Política estricta ante `HTTP 404` ambiguo**:
    - En la documentación `.pe`, `HTTP 404` puede corresponder tanto a ausencia de coincidencia como a problemas de autenticación, token o ruta. Por ello, **todo `HTTP 404` ambiguo se mapea fail-closed a `PROVIDER_AUTH_OR_CONFIG_ERROR` (`502` interno sanitizado)**.
    - Únicamente se clasifica como `NOT_FOUND` cuando exista evidencia estructurada inequívoca respaldada por el contrato `.pe` adoptado (sin clasificación por texto libre en `message` ni variantes `200 / success=false` no respaldadas por el contrato adoptado).
    - El modo **`stub` local determinista** preserva un `NOT_FOUND` estructurado y determinista para pruebas, desarrollo, CI y demostración.
  - Sin llamadas reales, sin credenciales reales y sin consumo de créditos; el adaptador concreto `ApiPeruDniClient` se valida exclusivamente con transporte HTTP controlado (`httpx.MockTransport`).
- **Alternatives considered**:
  - *Mezclar códigos de `docs.apiperu.dev` (`document_not_found`) como si fuesen idénticos a `docs.apiperu.pe`*: descartado (`OBS-011-05`) por riesgo de contrato inconsistente.
  - *Clasificar `NOT_FOUND` mediante búsqueda de subcadenas en texto libre o `200/success=false`*: descartado por fragilidad y riesgo de enmascarar errores de autenticación/configuración.

---

## R-02: Aislamiento Efectivo de Red (`identity_net`) e Independencia de Arranque (`OBS-011-06`)

- **Decision**: Crear una red interna dedicada **`identity_net` (`driver: bridge`, `internal: true`)** en `docker/docker-compose.deploy.yml` conectada **exclusivamente** a `dni-adapter`, `api-1` y `api-2`. `dni-adapter` **NO** pertenece a `edge_net` ni a `data_net`, **NO** publica puertos al host, **NO** tiene salida externa habilitada en entorno sintético (`internal: true`) y **NO** posee librerías ni credenciales de PostgreSQL o Redis.
- **Rationale**:
  - Colocar `dni-adapter` en `data_net` le otorgaba alcanzabilidad TCP a `postgres:5432` y `redis:6379`. Con `identity_net` (`internal: true`), el aislamiento queda impuesto por el kernel/red de Docker, no solo por ausencia de credenciales.
  - Preserva intactas las redes `edge_net` y `data_net` de `SPEC-010`: `api-1` y `api-2` mantienen membresía en `edge_net` + `data_net` y añaden `identity_net`; `nginx` solo ve `edge_net`; `postgres` y `redis` solo ven `data_net`.
  - **Independencia de arranque y readiness**: `api-1` y `api-2` **NO** declaran `depends_on` sobre `dni-adapter` ni incluyen `dni-adapter` en `/ready`; el arranque, healthcheck y operación de Express, citas, portal y registro manual (`RF-009`/`RF-013`) son 100% independientes de si `dni-adapter` está arriba o detenido.
  - **Pruebas causales de conectividad negativa**: la suite de topología ejecutará sondas reales desde dentro del contenedor `dni-adapter` demostrando imposibilidad de conexión TCP/DNS hacia `postgres:5432`, `redis:6379` y destinos externos (egress bloqueado).
- **Alternatives considered**:
  - *Compartir `data_net` entre `dni-adapter`, `postgres` y `redis`*: descartado (`OBS-011-06`) porque permite conectividad L3/L4 hacia la base de datos y caché.

---

## R-03: Autenticación Interna Express ↔ FastAPI y Anti-Replay Atómico (`OBS-011-07`)

- **Decision**: Autenticar `POST /internal/v1/dni/lookup` mediante firma HMAC-SHA256 por solicitud (`X-Hra-Internal-Ts`, `X-Hra-Internal-Nonce`, `X-Correlation-Id`, `X-Hra-Internal-Signature`, comparación constante `hmac.compare_digest`, cuerpo acotado `<= 1 KiB`, ventana temporal `±30 s`) combinada con un **registro anti-replay atómico y acotado en memoria** dentro de `services/dni-adapter` ejecutado en **proceso único** (`uvicorn --workers 1`).
- **Rationale**:
  - Sin control de unicidad de `X-Hra-Internal-Nonce`, un replay dentro de `±30 s` sería aceptado.
  - Dado que `services/dni-adapter` no tiene acceso a PostgreSQL ni Redis (`OBS-011-06`), el registro en memoria opera bajo estas garantías y límites explícitos:
    - **Proceso único**: `uvicorn --workers 1` garantiza memoria compartida única por instancia.
    - **Atomicidad concurrente**: `asyncio.Lock` protege la verificación + inserción + purga de expirados en una sola sección crítica.
    - **Reloj y TTL**: expiración calculada sobre `time.monotonic()` con TTL de `65 s` (superior a la ventana `±30 s` para impedir reutilización mientras el timestamp siga siendo válido).
    - **Capacidad acotada y fallo cerrado**: capacidad máxima `4096` nonces activos; tras purgar expirados, si sigue llena, rechaza fail-closed con `503 INTERNAL_REPLAY_GUARD_FULL`.
    - **Límite explícito ante reinicio (sin prometer protección absoluta no demostrada)**: al residir en memoria sin almacenamiento externo, un reinicio del contenedor `dni-adapter` limpia el conjunto de nonces y no impide teóricamente un replay de una petición capturada en los `<= 30 s` previos al reinicio. Esta limitación queda mitigada por la red aislada `identity_net` (`internal: true`) y documentada honestamente sin sobre-prometer inmunidad inter-reinicio.
  - `/internal/v1/health` responde solo `{ "status": "ok" }` en `identity_net` sin datos sensibles; todos los endpoints de negocio internos exigen HMAC completo.
- **Alternatives considered**:
  - *HMAC + nonce sin registro de unicidad*: descartado (`OBS-011-07`) por permitir replay durante `±30 s`.
  - *Conectar FastAPI a Redis para nonces*: descartado porque viola el aislamiento de red `identity_net` (`OBS-011-06`).

---

## R-04: Procedencia Autenticada, Constancia Puntual e Invalidación en Servidor (`OBS-011-08`, `OBS-011-09`)

- **Decision**:
  1. **Constancia puntual validada por Express (`dni_lookup_attestations`)**: En lugar de confiar en un booleano/UUID autodeclarado por el cliente, Express valida y persiste una constancia puntual en PostgreSQL (`dni_lookup_attestations`) ligada a `(attestation_id, actor_account_id, session_id_hash, establishment_id, purpose_code, dni_hash, issued_at, expires_at, status)` usando `clock_timestamp()` autoritativo, con unicidad de `attestation_id` (prohibida su reutilización: `409 ATTESTATION_REUSE_FORBIDDEN`), vigencia `<= 5 min` y revalidación en Fase 3 y al consumir procedencia. No representa consentimiento legal para tratamientos reales y es independiente de `RF-015` y `SPEC-004`/`SPEC-005`.
  2. **`ProvenanceReceipt` HMAC con clasificación de dato sensible**: El recibo `v1.<payload>.<sig>` firmado con `DNI_PROVENANCE_SEAL_KEY` es **íntegro (autenticado), NO cifrado ni confidencial**; sus identificadores y huellas con clave (`dniHash`, `nameHash`, `sessionBindHash`) son **datos sensibles vinculables** y se tratan con `Cache-Control: no-store`, prohibición en logs/URLs/almacenamiento del navegador y separación de dominios criptográficos (`HRA_DNI_PROVENANCE_V1`, `HRA_DNI_HASH_V1`, `HRA_NAME_HASH_V1`, `HRA_SESSION_BIND_V1`). No se incluye ningún `sessionId` reutilizable en claro en el payload.
  3. **Invalidación efectiva en servidor (Q2)**: Sin almacenar DNI ni nombres intermedios en claro, `dni_lookup_attestations` registra `status` (`ACTIVE | CONSUMED | INVALIDATED`). Al iniciar una nueva consulta para otro DNI en la misma sesión, o ante expiración (`clock_timestamp() > expires_at`), revocación de sesión/permiso o cierre de sesión, Express invalida los registros `ACTIVE` previos del `(actor_account_id, session_id_hash)` en servidor. La limpieza del estado en memoria React complementa la UX, pero **no** sustituye la invalidación en servidor ni promete retirar datos ya leídos visualmente por el usuario.
  4. **Matriz finalidad → operación y edición manual inequívoca**:
     - `ADMISSION_NEW_RECORD` → únicamente `RF-009` (`POST /api/v1/admin/hospital-records`).
     - `ADMISSION_RECORD_CORRECTION` → únicamente `RF-013` (`PATCH /api/v1/admin/hospital-records/:id`).
     - `ADMISSION_IDENTITY_ASSISTANCE` → solo consulta asistida; prohibido consumir el recibo en `RF-009` o `RF-013`.
     - Al consumir el recibo, Express reautoriza **tanto** el permiso/concesión de consulta (`hospital_record:dni_adapter_lookup` + scope `'dni_adapter_lookup'`) **como** los permisos de alta/corrección.
     - **Regla inequívoca ante nombre editado manualmente**: Si el operador modifica `fullName` manualmente respecto al resultado consultado, debe omitir `provenanceReceipt` y registrar con procedencia `MANUAL_HRA`; si envía un `provenanceReceipt` cuyo `nameHash` no coincide con el `fullName` enviado, Express **rechaza incondicionalmente** con `400 VALIDATION_ERROR` (`PROVENANCE_NAME_MISMATCH`).
     - **Consumo único + replay idempotente**: El consumo de `receipt_jti` en `dni_provenance_consumptions` almacena `idempotency_key` dentro de la misma transacción ACID; el reintento idempotente de la **misma** operación autorizada (previa reautorización vigente) devuelve el resultado original, mientras cualquier otro uso/actor/DNI/llave es rechazado (`409 PROVENANCE_RECEIPT_ALREADY_CONSUMED`).

---

## R-05: Cuota Global Autoritativa y Semántica Exacta de Anti-Abuso (`OBS-011-10`)

- **Decision**:
  1. **Cuota global diaria autoritativa (`dni_adapter_daily_quota`)**: Una réplica con un límite diferente en su entorno **NO puede sobrescribir `daily_limit`** para ampliar el presupuesto diario. La reserva atómica usa `ON CONFLICT (quota_date_utc) DO UPDATE SET consumed_count = consumed_count + 1 WHERE consumed_count < daily_limit AND daily_limit = $1`; si existe la fila del día UTC pero `daily_limit <> $1`, Express **falla cerrado** con `503 DNI_QUOTA_CONFIG_MISMATCH` (un cambio de límite diario requiere una operación administrativa/configuración controlada explícita, nunca una sobrescritura silenciosa por una réplica).
  2. **Reserva previa e incertidumbre**: La reserva hace `COMMIT` **antes** de despachar la llamada a FastAPI. Ante timeout de red o commit incierto, no hay reintento automático ni devolución de cuota. Sobrevive reinicios de Express, FastAPI y Redis.
  3. **Semántica exacta de `AbuseProtectionStore` (`SPEC-006/R04` vs Q3/AC-005)**:
     - Verificado directamente en `apps/api/src/shared/security/abuse-protection.ts:184`: `RateLimiterPostgres` fija `points = config.threshold - 1`, por lo que los intentos `1 .. (threshold - 1)` pasan y el intento número `threshold` cruza el umbral y activa `blockDuration`.
     - Para cumplir exactamente `Q3` y `AC-005` (*"cuando supera 10 intentos en una ventana de 15 minutos, se aplica bloqueo temporal de 15 minutos"*), la política independiente `'dni_adapter_lookup'` se configura con **`threshold = 11` (`points = 10`), `windowMinutes = 15`, `blockMinutes = 15`**: así se admiten exactamente los intentos **`1` a `10`** y el intento **`11`** (el primero que supera 10) activa el bloqueo de `15 minutos`.
     - La política `'hospital_record_lookup'` de `SPEC-006` permanece completamente intacta y separada; el consumo anti-abuso ocurre fuera de rollbacks de negocio y no bloquea `RF-009` ni `RF-013`.
  4. **Sin afirmaciones de rendimiento no medidas**: No se afirman tiempos `< 5 ms` ni capacidad de 80 conexiones sin medición real en implementación.

---

## R-06: Deadlines Absolutos, Rango Sintético, Trazabilidad D4/I.7 y CI (`OBS-011-11`, `OBS-011-12`)

- **Decision**:
  1. **Deadlines absolutos efectivos**:
     - En FastAPI: `asyncio.timeout(3.0)` envuelve toda la invocación al proveedor (además de `httpx.Timeout(connect=1.5, read=2.5, write=1.5, pool=1.0)`), con pool acotado (`max_connections=16`, `max_keepalive_connections=8`), límite de cuerpo de respuesta del proveedor `<= 64 KiB` y `0` reintentos.
     - En Express: `AbortSignal.any([AbortSignal.timeout(timeoutMs), clientAbortSignal])` con `timeoutMs <= 3500` (configurable únicamente en rango `500..3500`), `DniAdapterConcurrencyGate` (máx. `8` in-flight/réplica, configurable `1..8`, cola `0`) liberando siempre el permit en bloque `finally`.
  2. **Convención sintética vigente (`SYNTHETIC_DNI_REGEX`)**: Reutilizar `^9[0-9]{7}$` (`apps/api/src/modules/hospital-records/hospital-record-validation.ts:10`), validado en Express y en FastAPI en modo `stub`. Fixtures deterministas del `stub` sin colisión con `DEMO_SEED` (`90000001`–`90000003`): `91000001`–`91000099` (`MATCHED`), `91999901`–`91999949` (`NOT_FOUND`), `91999950`–`91999999` (fallos controlados simulables en pruebas: timeout, respuesta inválida, cuota proveedor).
  3. **Referencias orientativas exactas de D4 Anexo I.7** (no son hashes ni obligación de 6 commits exactos):
     - `COM-121`: especificar integración DNI en FastAPI.
     - `COM-122`: inicializar servicio Python.
     - `COM-123`: simular proveedor y errores.
     - `COM-124`: conectar API Perú.
     - `COM-125`: validar permisos y propósito.
     - `COM-126`: ofrecer registro manual.
  4. **CI Proporcional y Lock Completo**:
     - `services/dni-adapter/requirements.lock` incluirá el grafo completo de dependencias transitivas fijadas con versiones exactas y hashes verificables (`pip install --require-hashes`).
     - En implementación, `.github/workflows/ci.yml` extenderá `detect-changes` para detectar `services/`, lockfiles, contratos y Dockerfiles, añadirá el job `dni-adapter-checks` (Python 3.12 + `ruff` + `pytest`) conectado fail-closed a `ci-summary`, e integrará pruebas reales Express↔FastAPI y topología sin duplicar suites ni prometer duración no medida.
