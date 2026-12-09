# Technical Research & Decisions: SPEC-011 (Adaptador de Consulta Autorizada de DNI)

**Branch**: `011-dni-adapter` | **Date**: 2026-12-09 | **Spec**: [spec.md](./spec.md)

---

## R-01: Verificación del Contrato del Proveedor API Perú (Fuente F03 de D4)

- **Decision**: Diseñar el adaptador concreto `ApiPeruDniClient` dentro del servicio auxiliar interno FastAPI siguiendo el contrato REST JSON con autenticación `Authorization: Bearer <token>` documentado en la familia primaria de API Perú (`docs.apiperu.pe` / `docs.apiperu.dev`), con URL base configurable externamente (sin hardcodear credenciales ni invocar endpoints reales en desarrollo/pruebas/CI/demo), validación estricta de correspondencia del número de documento devuelto y manejo defensivo de `HTTP 404` y errores de proveedor.
- **Rationale**:
  - La documentación primaria consultada define el contrato REST JSON con cabeceras `Authorization: Bearer <token>`, `Accept: application/json`, `Content-Type: application/json`, carga JSON `{"dni": "<8 dígitos>"}` y respuesta estructurada `{"success": true, "data": {"numero": "...", "nombre_completo": "...", "nombres": "...", "apellido_paterno": "...", "apellido_materno": "...", ...}}`.
  - **Hallazgo crítico sobre `HTTP 404`**: Aunque la documentación moderna tipifica `404` con `code: "document_not_found"` (`success: false`, `retryable: false`) para ausencia de coincidencia, el arquitecto advirtió que en variantes/endpoints del proveedor `HTTP 404` también puede reflejar un problema de autenticación, ruta o configuración inválida. Por ello, **el adaptador NO mapea `HTTP 404` indiscriminadamente a `NOT_FOUND`**:
    - Solo clasifica como `NOT_FOUND` cuando `HTTP 404` (o `200` con `success: false`) trae un cuerpo JSON válido que declara explícitamente ausencia de documento (`success === false` y `code === "document_not_found"` o mensaje inequívoco de no encontrado, sin indicadores de token/ruta inválida).
    - Cualquier `HTTP 404` con cuerpo HTML, vacío, no-JSON o con señales de ruta/autenticación inválida se clasifica fail-closed como `PROVIDER_AUTH_OR_CONFIG_ERROR` (`502/503` interno sanitizado), nunca como `NOT_FOUND`.
  - **Validación de correspondencia y normalización mínima**: El adaptador verifica que `data.numero` (tras limpieza de espacios) coincida exactamente con el DNI solicitado (`8` dígitos); descarta cualquier campo excedente (`codigo_verificacion`, `direccion`, `ubigeo`, `fecha_nacimiento`, etc.) y retorna únicamente la proyección mínima normalizada (`fullName`, opcionalmente descompuesta en `givenNames`, `paternalSurname`, `maternalSurname` normalizados a espacios simples y mayúsculas limpias), sin exponer `rawPayload` ni devolver el DNI ingresado en la respuesta pública de Express.
- **Alternatives considered**:
  - *Mapear todo `HTTP 404` a `NOT_FOUND`*: descartado por riesgo de enmascarar tokens inválidos o rutas mal configuradas como "DNI inexistente".
  - *Invocar API Perú directamente desde Express sin FastAPI*: descartado por incumplir `RF-010` y la Constitución (FastAPI como servicio auxiliar interno aislado para integración externa).
  - *Ejecutar llamadas reales o sandbox externo en pruebas/CI*: descartado por Q5 y Constitución I (`stub` local determinista obligatorio; pruebas del adaptador concreto mediante transporte HTTP simulado/controlado `httpx.MockTransport`).

---

## R-02: Arquitectura Interna, Aislamiento de Red y Autenticación Servicio-a-Servicio

- **Decision**: Desplegar FastAPI (`services/dni-adapter/`, Python 3.12 LTS, FastAPI + Pydantic v2 + `httpx` + `uvicorn`) como servicio auxiliar interno conectado **exclusivamente** a una red interna dedicada o `data_net` (`internal: true`) en Docker Compose —sin puertos publicados en el host, sin ruta en NGINX y sin credenciales ni librerías de acceso a PostgreSQL ni Redis— autenticado mediante firma HMAC-SHA256 servicio-a-servicio por solicitud (`X-Hra-Internal-Ts`, `X-Hra-Internal-Nonce`, `X-Hra-Internal-Signature`) usando `DNI_ADAPTER_INTERNAL_SECRET` (mínimo 32 bytes) y correlación `X-Correlation-Id`.
- **Rationale**:
  - Firma HMAC por solicitud con timestamp (`±30 s` de ventana) + cuerpo SHA-256 + `X-Correlation-Id` protege contra replay y acceso no autorizado dentro de la red Docker, siendo superior a un token estático simple y manteniendo cero dependencias externas (solo `crypto.createHmac` en Node y `hmac.new` en Python).
  - `services/dni-adapter/` no importa `psycopg`, `asyncpg`, `sqlalchemy` ni `redis`; su `Dockerfile` multi-stage corre como usuario no-root (`appuser`) con dependencias fijadas (`requirements.txt` con hashes o versiones exactas bloqueadas).
- **Alternatives considered**:
  - *mTLS interno entre Express y FastAPI*: descartado por YAGNI (Constitución V) frente a red `internal: true` + HMAC-SHA256 con ventana de 30 s.
  - *Exponer FastAPI detrás de NGINX en ruta interna*: descartado porque aumenta la superficie de ataque en `edge_net`; NGINX jamás debe enrutar tráfico a FastAPI.

---

## R-03: Autoridad de Cuota Global (`100`/día UTC) y Anti-Abuso por Actor (`10` / `15 min` / bloqueo `15 min`)

- **Decision**: Usar **PostgreSQL** como autoridad única, persistente y atómica tanto para el control anti-abuso por actor (`RateLimiterPostgres` en tabla `rate_limits` con política separada `'dni_adapter_lookup'`) como para la cuota global sintética diaria (`dni_adapter_daily_quota` con `INSERT ... ON CONFLICT (quota_date_utc) DO UPDATE ... WHERE consumed_count < $limit RETURNING consumed_count`).
- **Rationale**:
  - En `SPEC-009`/`SPEC-010`, Redis opera con `--appendonly no` y política `allkeys-lru` como caché auxiliar no persistente; reiniciar o purgar Redis resetearía contadores de cuota global y violaría la Constitución II ("PostgreSQL como única fuente de verdad transaccional").
  - `RateLimiterPostgres` ya existe y está probado en `apps/api/src/shared/security/abuse-protection.ts` (`hospital_record_lookup` usa `10`/`15 min`/`15 min`); registrar la política independiente `'dni_adapter_lookup'` garantiza coordinación entre `api-1` y `api-2`, cero interferencia con la política local de `SPEC-006` y continuidad total del registro/corrección manual.
  - La tabla aditiva `dni_adapter_daily_quota` (`quota_date_utc DATE PRIMARY KEY`, `consumed_count INT`, `updated_at TIMESTAMPTZ`) ejecuta la reserva de cuota en una transacción SQL corta (< 5 ms) que **hace `COMMIT` ANTES de iniciar la llamada HTTP a FastAPI**:
    - Garantiza contabilización previa atómica ante concurrencia entre `api-1` y `api-2` (incluso si FastAPI falla, devuelve miss o vence timeout; nunca se hace rollback de cuota tras despachar o intentar el envío).
    - Corte diario exacto por `(clock_timestamp() AT TIME ZONE 'UTC')::date`.
    - Sobrevive reinicios de Express, FastAPI y Redis.
    - Si PostgreSQL no puede ejecutar la reserva de cuota, Express **falla cerrado** (`503 SERVICE_UNAVAILABLE` / `DNI_QUOTA_CONTROL_UNAVAILABLE`) antes de llamar a FastAPI.
- **Alternatives considered**:
  - *Redis `INCR` para cuota global*: descartado porque Redis es volátil (`--appendonly no`) y una degradación/reinicio de Redis obligaría a perder cuenta de cuota o incumplir la atomicidad persistente.
  - *Contadores en memoria de Express*: descartado porque se evaden entre `api-1` y `api-2` y se pierden al reiniciar.

---

## R-04: Evidencia de Procedencia Autenticada (`ProvenanceReceipt`) y Transitoriedad (`<= 5 min`)

- **Decision**: Reutilizar el patrón HMAC-SHA256 con `timingSafeEqual` y separación de dominio probado en `apps/api/src/modules/reports/report-seal.ts`, pero con clave dedicada independiente `DNI_PROVENANCE_SEAL_KEY` (64 hex / 32 bytes) y etiqueta canónica `'HRA_DNI_PROVENANCE_V1'`, emitiendo un `provenanceReceipt` **sin PII** (contiene hashes HMAC-SHA256 con clave del DNI y del nombre normalizado, `jti`, `actorAccountId`, `sessionId`, `purposeCode`, `dataSource`, `observedAt`, `expiresAt = observedAt + 5 min`) y registrando su consumo de un solo uso en la tabla aditiva `dni_provenance_consumptions` (`jti` UUID, `actor_account_id`, `consumed_at`, `expires_at` — cero PII).
- **Rationale**:
  - Impide que el cliente falsifique `dataSource` (`DNI_ADAPTER_STUB` / `DNI_ADAPTER_API_PERU`) o `observedAt` al confirmar `RF-009` o `RF-013`.
  - Al ligar `actorAccountId`, `sessionId`, `dniHash` y `nameHash`, impide uso cruzado entre actores, sesiones, pacientes o nombres alterados manualmente (si el operador edita el nombre antes de guardar, Express registra `MANUAL_HRA` en lugar de atribución externa, o rechaza recibos manipulados).
  - La tabla `dni_provenance_consumptions` impide replay del mismo `jti` en múltiples altas/correcciones sin almacenar ningún DNI ni nombre intermedio.
  - La invalidación en servidor es estricta (`now <= expiresAt`, sesión vigente, `jti` no consumido); en frontend, el resultado reside únicamente en estado en memoria del componente React (jamás `localStorage`/`sessionStorage`/URL) y se limpia automáticamente al vencer `5 min`, cambiar el DNI, cerrar sesión o perder autorización (sin prometer retirar datos ya vistos en pantalla por el operador).
- **Alternatives considered**:
  - *Reutilizar `REPORT_SEAL_KEY` o `CSRF_SECRET`*: descartado por principio de separación criptográfica de claves y dominios.
  - *Guardar temporalmente el nombre/DNI en PostgreSQL o Redis*: descartado por Q2 (cero caché compartida de identidad y cero persistencia intermedia de DNI/nombres).

---

## R-05: Resiliencia, Presupuestos de Latencia y Compatibilidad con `SPEC-009` / `SPEC-010`

- **Decision**: Aplicar deadlines estrictos en cascada, concurrencia acotada dedicada para I/O externo y cero transacciones SQL abiertas durante la llamada HTTP a FastAPI:
  - Timeout HTTP proveedor dentro de FastAPI (`httpx`): `connect=1500 ms`, `read=2500 ms`, total `<= 3000 ms`, `0` reintentos automáticos (`max_retries=0`).
  - Timeout HTTP Express → FastAPI (`AbortSignal.timeout`): `3500 ms`, `0` reintentos automáticos.
  - Presupuesto de concurrencia in-flight en Express por réplica (`DniAdapterConcurrencyGate`): máximo `8` llamadas externas simultáneas por réplica (cola `0`, rechazo inmediato `503 RESOURCE_BUSY` si se satura), completamente desacoplado del pool SQL y de las colas de citas/reportes.
  - Secuencia de transacción SQL en Express (3 pasos cortos, **nunca** transacción abierta durante I/O):
    1. **Paso 1 (Pre-autorización + Anti-abuso + Cuota global)**: transacción corta (verifica sesión/MFA/RBAC/`HospitalRecordScope` `'dni_adapter_lookup'` + `AbuseProtectionStore` `'dni_adapter_lookup'` + reserva atómica en `dni_adapter_daily_quota`) → `COMMIT` y liberación completa de conexión SQL.
    2. **Paso 2 (Llamada HTTP interna Express → FastAPI)**: ejecutada **fuera de toda transacción SQL** con `AbortSignal` combinado (`3500 ms` + `req` abort).
    3. **Paso 3 (Reautorización final + Auditoría obligatoria + Emisión de `ProvenanceReceipt`)**: nueva transacción corta que revalida sesión vigente, MFA, permiso RBAC, `HospitalRecordScope` y vigencia de constancia puntual, y persiste el evento minimizado en `security_audit_logs` (fail-closed: si falla reautorización o auditoría, descarta el resultado y no lo entrega).
- **Rationale**: Compatible al 100% con el límite `max_connections=80` de `SPEC-009`/`SPEC-010`, el timeout `proxy_read_timeout 15s` de NGINX y el principio de no reintentar operaciones `POST` en NGINX (`@api_write` con `proxy_next_upstream off`).

---

## R-06: Dependencias Python Reproducibles y Detección Proporcional en CI

- **Decision**:
  - Ubicar el servicio auxiliar en `services/dni-adapter/` con `Python 3.12-slim`, `pyproject.toml` y `requirements.lock` (versiones fijadas: `fastapi`, `uvicorn[standard]`, `httpx`, `pydantic`, `pytest`, `pytest-asyncio`, `ruff`).
  - En `.github/workflows/ci.yml` (planificado para fase de implementación, sin modificarlo aún en Plan): extender `detect-changes` para detectar `services/` y añadir un job ligero `dni-adapter-checks` (Python 3.12 + caché `pip` + `ruff` + `pytest` sobre `stub` y `httpx.MockTransport`, ~30–45 s) sin duplicar suites Node ni tocar `spec009-isolated`.
- **Referencias orientativas D4 Anexo I.7 (`COM-121`–`COM-126`)**:
  - `COM-121`: Encapsulación del cliente HTTP externo en FastAPI sin fuga de credenciales.
  - `COM-122`: Normalización mínima y validación de correspondencia de documento.
  - `COM-123`: Autenticación interna servicio-a-servicio Express ↔ FastAPI.
  - `COM-124`: Control de tasa/cuota y rechazo de consultas masivas (`RF-012`).
  - `COM-125`: Continuidad operativa manual ante fallo/indisponibilidad/timeout.
  - `COM-126`: Evidencia de procedencia/frescura (`RF-011`) y auditoría minimizada.
