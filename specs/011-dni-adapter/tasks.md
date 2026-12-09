# Tasks: SPEC-011 — Adaptador de Consulta Autorizada de DNI mediante FastAPI y API Perú

**Input**: Design documents from `specs/011-dni-adapter/` (`spec.md`, `plan.md`, `research.md`, `data-model.md`, `contracts/dni-lookup-openapi.yaml`, `contracts/internal-fastapi-contract.md`, `quickstart.md`)  
**Prerequisites**: `spec.md` (`Clarified`), `plan.md` (remediado `OBS-011-05`–`OBS-011-23` y `A-01`–`A-07`), `Constitution v1.0.0`, `SPEC-009` abierta (`103/119`, `SC-005 NO ACREDITADO`), `SPEC-010` cerrada (`34/34`).

**Format**: `- [ ] Txxx [P?] [USx?] Descripción con ruta concreta (Depends on ...; Traza: ...)`  
**Disciplina**: RED (pruebas negativas y causales primero) → GREEN (implementación mínima) → CHECK (validación focalizada por incremento). Todas las tareas ejecutables permanecen pendientes `[ ]`.

---

## Phase 1: Setup (Infraestructura Python Reproducible y Estructura del Servicio Auxiliar)

**Purpose**: Inicializar `services/dni-adapter/` en Python 3.12 con lockfile transitivo completo con hashes, linter y contenedor multi-stage sin privilegios ni drivers de base de datos/caché.

- [x] T001 Crear estructura base del servicio auxiliar Python (`services/dni-adapter/app/__init__.py`, `services/dni-adapter/tests/__init__.py`, `services/dni-adapter/pyproject.toml`) y configuración de `ruff`/`pytest` sin dependencias de PostgreSQL ni Redis. (Depends on none; Traza: FR-001, FR-002, NFR-002, COM-122)
- [x] T002 Generar grafo completo de dependencias transitivas fijadas con hashes verificables (`pip --require-hashes`) en `services/dni-adapter/requirements.lock` para `fastapi`, `uvicorn`, `httpx`, `pydantic`, `pytest`, `pytest-asyncio` y `ruff`. (Depends on T001; Traza: NFR-008, OBS-011-12, COM-122)
- [x] T003 [P] Crear `services/dni-adapter/Dockerfile` multi-stage sobre `python:3.12-slim` con `USER appuser`, instalación vía `pip install --require-hashes -r requirements.lock`, `uvicorn --workers 1` y sin `EXPOSE`/puertos públicos ni drivers DB/Redis. (Depends on T002; Traza: FR-002, NFR-002, OBS-011-06, OBS-011-07, COM-122)
- [x] T004 [P] Actualizar `docker/.env.deploy.example` con las variables externalizadas sintéticas de `SPEC-011` (`DNI_ADAPTER_MODE=stub`, `DNI_ADAPTER_BASE_URL`, `DNI_ADAPTER_INTERNAL_SECRET`, `DNI_PROVENANCE_SEAL_KEY`, `DNI_ADAPTER_DAILY_QUOTA=100`, `DNI_ADAPTER_ABUSE_THRESHOLD=11`, `DNI_ADAPTER_MAX_CONCURRENCY=8`, `DNI_ADAPTER_TIMEOUT_MS=3500`), sin secretos reales ni placeholders inseguros. (Depends on none; Traza: NFR-001, OBS-011-11, OBS-011-18)

---

## Phase 2: Foundational (Seguridad Interna, Migraciones `0023`/`0024`, Cuotas, Procedencia HMAC y Harness de Laboratorio)

**Purpose**: Construir todos los prerrequisitos bloqueantes de seguridad, persistencia aditiva, emisión de `ProvenanceReceipt` (`A-01`) y laboratorio aislado (`A-02`) antes de cualquier historia de usuario.

**⚠️ CRITICAL**: Ninguna historia de usuario (Phases 3–8) puede comenzar hasta completar y verificar `T016`.

### Tests Foundational (RED — Pruebas Negativas y Causales Primero)

- [x] T005 [P] RED — Crear pruebas unitarias Python de configuración fail-closed, rechazo de `sandbox`/`live` en todos los entornos entregables, HMAC servicio-a-servicio, ventana `±30 s`, límite de cuerpo `<= 1 KiB`, anti-replay concurrente (`asyncio.Lock`, TTL `65 s`, máx. `4096` → `503`) y cuarentena monotónica de arranque `65 s` con reloj inyectado (solo en pruebas, sin bypass en despliegue ejecutable) en `services/dni-adapter/tests/test_internal_auth_replay.py`. (Depends on T002; Traza: FR-002, FR-015, NFR-001, OBS-011-07, OBS-011-14, OBS-011-18, A-02)
- [x] T006 [P] RED — Crear pruebas unitarias Node para validación fail-closed de variables `SPEC-011` (rechazo universal de `sandbox`/`live`, `timeout 500..3500`, `concurrency 1..8`, `abuse threshold=11`), separación de claves (`DNI_PROVENANCE_SEAL_KEY` ≠ `REPORT_SEAL_KEY`) y firma, emisión y validación básica de `ProvenanceReceipt` (separación de dominios `HRA_DNI_PROVENANCE_V1`/`HRA_DNI_HASH_V1`/`HRA_NAME_HASH_V1`/`HRA_SESSION_BIND_V1`, ausencia de `sessionId` reutilizable en claro, vencimiento efectivo `min(attestation.expires_at, receipt.expires_at) <= 5 min`, manipulación de firma/payload y matriz finalidad→operación) en `apps/api/tests/unit/dni-provenance-and-config.unit.test.ts`. (Depends on T004; Traza: FR-006, NFR-001, NFR-005, Q2, OBS-011-08, OBS-011-11, OBS-011-18, OBS-011-19, OBS-011-22, A-01, A-04)

### Implementation Foundational (GREEN)

- [x] T007 Implementar validación de configuración fail-closed (admitiendo únicamente `stub` en ejecución entregable) en `services/dni-adapter/app/config.py` y verificación HMAC-SHA256 + anti-replay atómico en memoria + cuarentena monotónica de arranque `65 s` (`503 INTERNAL_STARTUP_QUARANTINE` + `Retry-After`, con inyección de reloj exclusivamente programática para pruebas y sin bypass por variables de entorno) en `services/dni-adapter/app/internal_auth.py`. (Depends on T005; Traza: FR-002, FR-015, NFR-001, NFR-002, OBS-011-07, OBS-011-14, OBS-011-18, A-02)
- [x] T008 Implementar esqueleto de aplicación FastAPI con `GET /internal/v1/health` (solo `{"status":"ok"}`) y límite de cuerpo `<= 1024 bytes` en `services/dni-adapter/app/main.py`. (Depends on T007; Traza: FR-002, NFR-002, OBS-011-07, COM-122)
- [x] T009 Crear migración aditiva `apps/api/prisma/migrations/0023_spec011_dni_adapter_enums/migration.sql` agregando `DNI_ADAPTER_STUB`, `DNI_ADAPTER_SANDBOX`, `DNI_ADAPTER_API_PERU` a `HospitalRecordDataSource` y `DNI_LOOKUP_SUCCEEDED`, `DNI_LOOKUP_NOT_FOUND`, `DNI_LOOKUP_FAILED`, `DNI_LOOKUP_QUOTA_EXCEEDED` a `AuditAction` (`data-model.md §1`), preservando `0001–0022` intactas. (Depends on none; Traza: FR-006, FR-008, OBS-011-11)
- [x] T010 Crear migración aditiva `apps/api/prisma/migrations/0024_spec011_dni_adapter_governance/migration.sql` y actualizar `apps/api/prisma/schema.prisma`: extender `CHECK` constraints de `hospital_records` (`hospital_records_managed_source_synthetic_chk`, `hospital_records_last_correction_source_chk`), `hospital_record_scopes.action` (`dni_adapter_lookup`) y `hospital_record_corrections.data_source` (`OBS-011-16`) sin debilitar triggers ni inmutabilidad; crear tablas `dni_adapter_daily_quota` (`quota_date_utc`, `consumed_count`, `daily_limit`, `updated_at`), `dni_lookup_attestations` (`attestation_id`, `actor_account_id`, `session_id_hash`, `establishment_id`, `purpose_code`, `basis_type`, `dni_hash`, `receipt_jti`, `status`, `issued_at`, `expires_at`, `invalidated_at`, índice `idx_dni_attestations_actor_session_open` `WHERE status IN ('PENDING','ACTIVE')`) y `dni_provenance_consumptions` (`receipt_jti`, `attestation_id`, `actor_account_id`, `idempotency_key`, `target_operation`, `hospital_record_id`, `data_source`, `observed_at`, `consumed_at`), más permiso `hospital_record:dni_adapter_lookup` asignado exclusivamente a `ADMISION_HRA` (nunca automáticamente a `ADMIN_SEGURIDAD`; `data-model.md §2`). (Depends on T009; Traza: FR-003, FR-007, FR-008, FR-012, FR-013, OBS-011-08, OBS-011-09, OBS-011-10, OBS-011-11, OBS-011-16)
- [x] T011 [P] Extender `apps/api/src/config/env.ts`, `scripts/deploy/validate-env.sh` y `scripts/deploy/validate-env.ps1` con las variables fail-closed de `SPEC-011` (`DNI_ADAPTER_MODE=stub` obligatorio en todos los entornos entregables, `DNI_ADAPTER_INTERNAL_SECRET`, `DNI_PROVENANCE_SEAL_KEY`, `DNI_ADAPTER_DAILY_QUOTA`, `DNI_ADAPTER_ABUSE_THRESHOLD=11`, `DNI_ADAPTER_MAX_CONCURRENCY` `1..8`, `DNI_ADAPTER_TIMEOUT_MS` `500..3500`). (Depends on T006; Traza: FR-015, NFR-001, OBS-011-11, OBS-011-18)
- [x] T012 [P] Implementar `apps/api/src/modules/hospital-records/dni-quota.repository.ts` (algoritmo único autoritativo de corte UTC `data-model.md §2.2`: una sola evaluación de `(clock_timestamp() AT TIME ZONE 'UTC')::date`, `daily_limit` no sobrescribible → `503 DNI_QUOTA_CONFIG_MISMATCH`, `429 DNI_GLOBAL_QUOTA_EXCEEDED`, `COMMIT` previo sin reembolso) y `apps/api/src/modules/hospital-records/dni-attestation.repository.ts` (constancia puntual validada por servidor, `pg_advisory_xact_lock` por sesión, invalidación atómica de `PENDING` y `ACTIVE`, transición condicional `PENDING → ACTIVE`; `data-model.md §2.3`). (Depends on T010; Traza: FR-007, FR-012, Q1, Q4, OBS-011-09, OBS-011-10, OBS-011-15, OBS-011-17)
- [x] T013 [P] Registrar la política independiente `'dni_adapter_lookup'` (`threshold = 11`, `points = 10` → admite intentos `1..10`, intento `11` bloquea `15 min`) en `apps/api/src/shared/security/abuse-protection.ts` sin modificar `'hospital_record_lookup'` (`SPEC-006`) ni afectar `RF-009`/`RF-013`. (Depends on T011; Traza: FR-007, NFR-006, Q3, OBS-011-10)
- [x] T014 [P] Implementar servicio de firma, emisión y validación básica de `ProvenanceReceipt` (`DNI_PROVENANCE_SEAL_KEY`, separación de dominios `HRA_DNI_PROVENANCE_V1`/`HRA_DNI_HASH_V1`/`HRA_NAME_HASH_V1`/`HRA_SESSION_BIND_V1`, sin `sessionId` reutilizable en claro, vencimiento efectivo `min(attestation.expires_at, receipt.expires_at) <= 5 min` y matriz finalidad→operación) en `apps/api/src/modules/hospital-records/dni-provenance.service.ts`. (Depends on T006, T011; Traza: FR-006, FR-013, NFR-005, Q2, OBS-011-08, OBS-011-19, OBS-011-22, A-01, A-04)
- [x] T015 [P] Implementar harness de laboratorio reproducible y aislado en `apps/api/tests/support/spec011-dni-lab.ts` para ejecutar pruebas reales con FastAPI `stub` (reloj monotónico y fallos inyectables exclusivamente en el harness, sin bypass en despliegue ejecutable), dos instancias Express en puertos aislados, PostgreSQL efímero con migraciones `0023`/`0024`, barreras causales de revocación/concurrencia y `Stop/Clean` garantizado en `finally` sin tocar contenedores ni bases personales. (Depends on T008, T010, T011; Traza: NFR-008, OBS-011-20, A-02)
- [x] T016 CHECK — Ejecutar `pytest services/dni-adapter/tests/test_internal_auth_replay.py`, `vitest run --project unit tests/unit/dni-provenance-and-config.unit.test.ts`, verificar migraciones `0023` + `0024` en instalación limpia y sobre base poblada `SPEC-006` (`0001–0022` intactas) y comprobar smoke + Stop/Clean de `spec011-dni-lab.ts`. (Depends on T008, T010, T011, T012, T013, T014, T015; Traza: NFR-001, NFR-008, OBS-011-11, OBS-011-16, A-01, A-02)

**Checkpoint Foundation**: FastAPI asegurado (`HMAC` + anti-replay + cuarentena `65 s`), migraciones `0023`/`0024`, cuotas/constancias/anti-abuso, emisión `ProvenanceReceipt` (`A-01`) y harness `spec011-dni-lab.ts` (`A-02`) verificados.

---

## Phase 3: User Story 1 — Consulta Puntual Autorizada de DNI Sintético (Priority: P1) 🎯 MVP

**Goal**: Habilitar la consulta puntual autorizada de `ADMISION_HRA` (MFA, permiso, concesión individual, CSRF, finalidad controlada y constancia puntual) orquestada por Express hacia FastAPI (`stub` determinista y `ApiPeruDniClient` `.pe`), devolviendo `MATCHED` conforme al contrato OpenAPI completo (incluyendo `provenanceReceipt` HMAC real y `expiresAt = min(attestation.expires_at, receipt.expires_at)`) o `NOT_FOUND` con `no-store` y cero eco de DNI.

**Independent Test**: Mediante `spec011-dni-lab.ts`, ejecutar consulta autorizada sobre `91000001` (`MATCHED` con `provenanceReceipt` válido y `expiresAt <= issued_at + 5 min`) y `91999901` (`NOT_FOUND`) con `ADMISION_HRA` + MFA + scope `'dni_adapter_lookup'`, comprobar `200`, `Cache-Control: no-store`, ausencia de eco de DNI/tokens/carga cruda y denegación previa de `PACIENTE`, `ADMIN_SEGURIDAD` sin concesión, sin MFA o entrada inválida/no sintética.

### Tests for User Story 1 (RED)

- [x] T017 [P] [US1] RED — Crear pruebas Python del normalizador (`^9[0-9]{7}$` en stub, `success === true`, `data.numero === dniSolicitado`, descarte de campos excedentes) y proveedor `stub` (`91000001`–`91999999`) en `services/dni-adapter/tests/test_stub_and_normalizer.py`, y pruebas con `httpx.MockTransport` del adaptador `.pe` (`POST https://api.apiperu.pe/dni`, `HTTP 404` ambiguo → `502`, `401/403`, `429`, `5xx`, cuerpo `> 64 KiB`, deadline absoluto `3.0 s`) en `services/dni-adapter/tests/test_apiperu_mock_transport.py`. (Depends on T016; Traza: FR-004, FR-005, FR-015, AC-001, AC-002, OBS-011-05, OBS-011-11, OBS-011-13, COM-123, COM-124)
- [x] T018 [P] [US1] RED — Crear pruebas de contrato e integración Express ↔ FastAPI `stub` sobre `spec011-dni-lab.ts` para `US1` (`MATCHED` con `provenanceReceipt` real y `expiresAt = min(attestation, receipt)`, `NOT_FOUND`, `Cache-Control: no-store`, sin eco de DNI, denegación de `PACIENTE`/`ADMIN_SEGURIDAD` sin concesión/sin MFA/sin finalidad/sin constancia/DNI fuera de `^9[0-9]{7}$` sin consumir cuota) en `apps/api/tests/integration/dni-lookup-express-fastapi.test.ts`. (Depends on T016; Traza: FR-001, FR-003, FR-004, FR-005, FR-006, AC-001, AC-002, AC-003, AC-004, SC-001, SC-003, OBS-011-01, OBS-011-02, OBS-011-19, OBS-011-20, OBS-011-22, A-01, A-02, A-04, COM-121, COM-125)

### Implementation for User Story 1 (GREEN)

- [x] T019 [P] [US1] Implementar normalizador mínimo y validación de documento en `services/dni-adapter/app/normalizer.py`, proveedor sintético determinista (`91000001`–`91000099` `MATCHED`, `91999901`–`91999949` `NOT_FOUND`, `91999950`–`91999999` fallos simulables) en `services/dni-adapter/app/stub_provider.py` y adaptador concreto `.pe` (`POST /dni`, `Authorization: Bearer`, `asyncio.timeout(3.0)`, `httpx.Limits`, `<= 64 KiB`, `success === true`, `data.numero === dniSolicitado`, `HTTP 404` ambiguo → `502`, `0` reintentos) en `services/dni-adapter/app/apiperu_provider.py`. (Depends on T017; Traza: FR-005, FR-009, FR-015, NFR-003, OBS-011-05, OBS-011-11, OBS-011-13, COM-123, COM-124)
- [x] T020 [US1] Exponer `POST /internal/v1/dni/lookup` en `services/dni-adapter/app/main.py` conectado a `internal_auth.py`, `normalizer.py` y `stub_provider.py` (con `apiperu_provider.py` inyectable solo en pruebas de transporte controlado). (Depends on T008, T019; Traza: FR-001, FR-002, FR-005, OBS-011-07, OBS-011-18, COM-121)
- [x] T021 [P] [US1] Implementar cliente HTTP interno firmado HMAC-SHA256 con deadline absoluto `AbortSignal.any` (`<= 3500 ms`), `0` reintentos y `DniAdapterConcurrencyGate` (`1..8` in-flight, liberación garantizada en `finally`) en `apps/api/src/modules/hospital-records/dni-adapter.client.ts`. (Depends on T011, T018; Traza: FR-001, FR-002, FR-014, NFR-003, OBS-011-07, OBS-011-11)
- [x] T022 [US1] Implementar orquestador de 3 pasos (`pre-auth + constancia + cuota` → `I/O fuera de SQL` → `re-auth + emisión ProvenanceReceipt con expiresAt efectivo + auditoría + no-store`) en `apps/api/src/modules/hospital-records/dni-lookup.service.ts` y registrar `POST /api/v1/admin/hospital-records/dni-lookup` (con `ApiErrorBody` plano + `Cache-Control: no-store` también en errores) en `apps/api/src/modules/hospital-records/dni-lookup.routes.ts` y `apps/api/src/app.ts`. (Depends on T012, T013, T014, T020, T021; Traza: FR-001, FR-003, FR-004, FR-005, FR-006, FR-008, FR-010, FR-012, FR-014, AC-001, AC-002, AC-003, AC-004, SC-001, SC-003, OBS-011-01, OBS-011-02, OBS-011-11, OBS-011-19, OBS-011-22, A-01, A-04, COM-125)
- [x] T023 [US1] CHECK — Ejecutar `pytest services/dni-adapter/tests` y pruebas focalizadas `US1` en `apps/api/tests/integration/dni-lookup-express-fastapi.test.ts` verificando contrato OpenAPI completo (`MATCHED` con `provenanceReceipt` y `expiresAt` efectivo), `AC-001`–`AC-004` y `SC-001`/`SC-003`. (Depends on T022; Traza: SC-001, SC-003, A-01, A-04)

**Checkpoint US1 (MVP)**: Consulta puntual autorizada Express ↔ FastAPI `stub` conforme al contrato OpenAPI completo verificada con `ApiPeruDniClient` probado mediante `httpx.MockTransport`.

---

## Phase 4: User Story 2 — Anti-Abuso, Cuota Global Atómica y Auditoría Minimizada (Priority: P1)

**Goal**: Garantizar protección anti-enumeración, rechazo de consultas masivas, límite por actor (`1..10` admitidos, intento `11` bloqueado `15 min`), cuota global diaria (`100`/día UTC atómica, fail-closed ante discrepancia o caída) coordinados entre dos réplicas Express y auditoría minimizada sin fugas de PII/secretos.

**Independent Test**: Alternar peticiones entre `api-1` y `api-2` en `spec011-dni-lab.ts` comprobando bloqueo en intento `11` por `15 min` sin bloquear `RF-009`/`RF-013` ni alterar `SPEC-006`, verificar cuota global `100`/día UTC en contención y cruce de medianoche UTC, rechazar lotes/comodines y auditar `0` fugas de DNI/nombres/tokens/payload crudo.

### Tests for User Story 2 (RED)

- [x] T024 [US2] RED — Añadir pruebas causales multi-réplica para `US2` en `apps/api/tests/integration/dni-lookup-express-fastapi.test.ts`: (a) intentos `1..10` admitidos e intento `11` bloqueado `15 min` alternando `api-1` y `api-2` sin bloquear `RF-009`/`RF-013` ni afectar `hospital_record_lookup`; (b) cuota global `100`/día UTC bajo contención entre 2 réplicas contabilizando misses/errores/timeouts, `0` consumo en inválidas/no autorizadas, cruce determinista de medianoche UTC, discrepancia de `daily_limit` → `503 DNI_QUOTA_CONFIG_MISMATCH` y fallo de PostgreSQL → `503 DNI_QUOTA_CONTROL_UNAVAILABLE`; (c) rechazo de lotes/prefijos/comodines; y (d) verificación de `0` fugas de DNI, nombres, tokens o respuestas crudas en `security_audit_logs`, logs HTTP y respuestas de error. (Depends on T023; Traza: FR-004, FR-007, FR-008, NFR-005, NFR-006, AC-005, AC-006, AC-007, SC-002, SC-003, Q3, Q4, OBS-011-02, OBS-011-10, OBS-011-17)

### Implementation for User Story 2 (GREEN)

- [x] T025 [US2] Endurecer diferenciación de respuestas `429` (`DNI_ABUSE_BLOCKED`, `DNI_GLOBAL_QUOTA_EXCEEDED`, `DNI_PROVIDER_QUOTA_EXCEEDED` con `Retry-After`), `503` (`DNI_QUOTA_CONFIG_MISMATCH`, `DNI_QUOTA_CONTROL_UNAVAILABLE`), redacción estricta de logs/errores y emisión de eventos minimizados `AuditAction` (`metadata` sin PII) en `apps/api/src/modules/hospital-records/dni-lookup.service.ts` y `apps/api/src/shared/observability/logger.ts`. (Depends on T024; Traza: FR-007, FR-008, FR-009, NFR-001, NFR-005, NFR-006, AC-005, AC-006, AC-007, SC-002, SC-003, OBS-011-02, OBS-011-10, OBS-011-17)
- [x] T026 [US2] CHECK — Ejecutar pruebas focalizadas `US2` (2 réplicas, medianoche UTC, discrepancia `daily_limit`, auditoría minimizada) y confirmar `AC-005`–`AC-007` y `SC-002`/`SC-003`. (Depends on T025; Traza: SC-002, SC-003)

**Checkpoint US2**: Protección anti-abuso, cuota global UTC fail-closed y auditoría minimizada verificadas entre ambas réplicas Express.

---

## Phase 5: User Story 3 — Continuidad Manual, Resiliencia y Reautorización Causal (Priority: P1)

**Goal**: Asegurar manejo diferenciado de fallos (timeout, indisponibilidad, cuota proveedor, respuesta inválida, cuarentena `503`), `0` transacciones SQL durante I/O externo, reautorización final causal ante revocación concurrente, fallo cerrado ante indisponibilidad de auditoría y continuidad íntegra de `RF-009`/`RF-013`.

**Independent Test**: Simular cada fallo controlado + revocación concurrente mediante barrera causal en `spec011-dni-lab.ts` + fallo de persistencia de auditoría, verificar `0` transacciones SQL abiertas en `pg_stat_activity` durante I/O, `0` exposiciones tras revocación o fallo de auditoría, `0` reintentos externos automáticos y ejecución inmediata de `RF-009`/`RF-013`.

### Tests for User Story 3 (RED)

- [x] T027 [US3] RED — Añadir pruebas causales para `US3` en `apps/api/tests/integration/dni-lookup-express-fastapi.test.ts`: (a) timeout `> 3.5 s` (`504`), caída de `dni-adapter` (`503`), cuarentena de arranque (`503`), cuota proveedor (`429`), respuesta inválida (`502`) y saturación `> 8` concurrentes (`503 RESOURCE_BUSY` con liberación de permits en `finally`); (b) observación real en `pg_stat_activity` probando `0` transacciones SQL abiertas durante I/O en FastAPI; (c) barrera causal de revocación concurrente de sesión/MFA/permiso/scope/constancia antes de Fase 3 → `401`/`403` sin entregar datos; (d) fallo forzado de `security_audit_logs` → `503 DNI_AUDIT_UNAVAILABLE` sin entregar datos; y (e) continuidad completa de `RF-009`/`RF-013` y citas con `dni-adapter` detenido. (Depends on T026; Traza: FR-008, FR-009, FR-010, FR-011, FR-014, NFR-003, NFR-004, AC-008, AC-009, AC-010, SC-004, Q6, OBS-011-11, OBS-011-14, COM-125, COM-126)

### Implementation for User Story 3 (GREEN)

- [x] T028 [US3] Blindar en `apps/api/src/modules/hospital-records/dni-lookup.service.ts` y `apps/api/src/modules/hospital-records/dni-adapter.client.ts` la reautorización completa en Fase 3 (sesión, MFA, permiso, scope y constancia `PENDING` vigente), el fallo cerrado ante error de persistencia de auditoría (`503 DNI_AUDIT_UNAVAILABLE`), la ausencia de reintentos externos y la cancelación real por `AbortSignal`. (Depends on T027; Traza: FR-008, FR-009, FR-010, FR-011, FR-014, NFR-003, NFR-004, AC-008, AC-009, AC-010, SC-004, Q6)
- [x] T029 [US3] CHECK — Ejecutar pruebas causales `US3` en `apps/api/tests/integration/dni-lookup-express-fastapi.test.ts` y confirmar `AC-008`–`AC-010` y `SC-004`. (Depends on T028; Traza: SC-004)

**Checkpoint US3**: Resiliencia, ausencia de transacciones SQL en I/O, reautorización causal, auditoría fail-closed y continuidad manual verificadas.

---

## Phase 6: User Story 4 — Invalidación Concurrente, Consumo Único e Integración `RF-009`/`RF-013` (Priority: P1)

**Goal**: Implementar la invalidación concurrente en servidor de `PENDING` y `ACTIVE` (`POST /admin/hospital-records/dni-lookup/invalidate` `204`/`503`), consumo único transaccional con reautorización dual e idempotencia en `RF-009`/`RF-013`, códigos de error exactos (`PROVENANCE_NAME_MISMATCH`, `PROVENANCE_PURPOSE_MISMATCH`, `PROVENANCE_RECEIPT_INVALID`, `PROVENANCE_RECEIPT_ALREADY_CONSUMED`), proyecciones/historial de `HospitalRecordDataSource` y preservación de `specs/006-patient-portal/contracts/patient-portal-openapi.yaml` intacto.

**Independent Test**: Verificar en pruebas multi-réplica: `0` altas/vinculaciones/correcciones automáticas, invalidación atómica de `PENDING` y `ACTIVE` sin reactivación, carreras cambio-de-DNI/invalidación frente a consumo, consumo único + replay idempotente autorizado en `RF-009`/`RF-013`, códigos `400`/`409` exactos de procedencia, preservación de `data_source` original e historial `hospital_record_corrections` y regresión completa de `SPEC-006`.

### Tests for User Story 4 (RED)

- [ ] T030 [US4] RED — Añadir pruebas causales de integración para `US4` en `apps/api/tests/integration/dni-lookup-express-fastapi.test.ts`: (a) `0` altas/vinculaciones/correcciones automáticas tras consulta; (b) `POST /api/v1/admin/hospital-records/dni-lookup/invalidate` (`204`, `503`, `no-store`) y cambio de DNI invalidando `PENDING` y `ACTIVE` sin reactivación en Fase 3; (c) carreras concurrentes entre réplicas (cambio de DNI durante `PENDING`, consumo frente a invalidación); (d) reutilización de `attestationId` → `409 ATTESTATION_REUSE_FORBIDDEN`; (e) consumo único en `POST /admin/hospital-records` (`RF-009`, `data_source = DNI_ADAPTER_STUB`) y `PATCH /admin/hospital-records/:recordId` (`RF-013`, `last_correction_source` y `hospital_record_corrections.data_source = DNI_ADAPTER_STUB`, preservando `data_source` original e identificadores inmutables), reautorización dual antes de replay idempotente autorizado y errores exactos `400 PROVENANCE_NAME_MISMATCH`, `400 PROVENANCE_PURPOSE_MISMATCH`, `400 PROVENANCE_RECEIPT_INVALID` (incl. `clock_timestamp() > min(attestation.expires_at, receipt.expires_at)`) y `409 PROVENANCE_RECEIPT_ALREADY_CONSUMED`; y (f) `0` interferencias con `RF-015` y conformidades `SPEC-004`/`SPEC-005` + regresión `SPEC-006`. (Depends on T029; Traza: FR-006, FR-012, FR-013, AC-011–AC-013, SC-005, Q1, Q2, OBS-011-08, OBS-011-09, OBS-011-15, OBS-011-16, OBS-011-21, OBS-011-22, OBS-011-23, A-01, A-03, A-04, A-05, A-07)

### Implementation for User Story 4 (GREEN)

- [ ] T031 [US4] Implementar `POST /api/v1/admin/hospital-records/dni-lookup/invalidate` (`204`/`503`, `no-store`, invalidación atómica `PENDING` y `ACTIVE` serializada por sesión) en `apps/api/src/modules/hospital-records/dni-lookup.service.ts` y `apps/api/src/modules/hospital-records/dni-lookup.routes.ts`. (Depends on T030; Traza: FR-006, AC-011, SC-005, OBS-011-15, OBS-011-21, A-03)
- [ ] T032 [US4] Integrar el campo aditivo opcional `provenanceReceipt` en `apps/api/src/modules/hospital-records/hospital-record-validation.ts` y `apps/api/src/modules/hospital-records/hospital-record-admin.service.ts` (reautorización dual de consulta + escritura, validación de constancia `ACTIVE` y `min(attestation.expires_at, receipt.expires_at)`, errores exactos `400 PROVENANCE_NAME_MISMATCH` / `400 PROVENANCE_PURPOSE_MISMATCH` / `400 PROVENANCE_RECEIPT_INVALID` / `409 PROVENANCE_RECEIPT_ALREADY_CONSUMED`, consumo único en `dni_provenance_consumptions` + replay idempotente, actualización de tipos/validadores/proyecciones/historial para `HospitalRecordDataSource`, manteniendo intacto `specs/006-patient-portal/contracts/patient-portal-openapi.yaml` y `sandbox`/`live` inalcanzables). (Depends on T031; Traza: FR-011, FR-013, AC-011, AC-012, SC-005, OBS-011-08, OBS-011-11, OBS-011-16, OBS-011-23, A-04, A-05, A-07, COM-126)
- [ ] T033 [US4] CHECK — Ejecutar pruebas `US4` en `apps/api/tests/integration/dni-lookup-express-fastapi.test.ts` y regresión focalizada de `SPEC-006` (`hospital-records`) verificando `AC-011`–`AC-013`, `SC-005` y compatibilidad de clientes sin `provenanceReceipt`. (Depends on T032; Traza: SC-005, A-05, A-07)

**Checkpoint US4**: Invalidación concurrente `PENDING`/`ACTIVE`, consumo único idempotente y proyecciones `HospitalRecordDataSource` verificados sin regresiones en `SPEC-006`.

---

## Phase 7: User Story 5 — Aislamiento de Modos y Prohibición de Activación Externa (Priority: P2)

**Goal**: Garantizar que la versión entregable de `SPEC-011` rechace `sandbox` y `live` en todos los entornos ejecutables (sin posibilidad de activación por variables de entorno), sin llamadas externas ni créditos, comunicando inequívocamente el modo `stub` y la no equivalencia con RENIEC, autenticación del titular o SIS (`RF-014`).

**Independent Test**: Intentar arrancar Express y FastAPI con `DNI_ADAPTER_MODE=sandbox` y `DNI_ADAPTER_MODE=live` bajo `NODE_ENV=production` y `SYNTHETIC_DATA_ONLY=false` verificando rechazo fail-closed al arranque; comprobar `institutionalNotice` y coherencia `ModeSourcePair`.

### Tests & Verification for User Story 5 (RED → GREEN → CHECK)

- [ ] T034 [US5] RED — Añadir pruebas negativas de prohibición absoluta de `sandbox`/`live` en todos los entornos ejecutables (`NODE_ENV=production`, `SYNTHETIC_DATA_ONLY=false`, verificación de ausencia de bypass de cuarentena por env y `institutionalNotice` anti-RENIEC/autenticación/SIS) en `services/dni-adapter/tests/test_internal_auth_replay.py` y `apps/api/tests/unit/dni-provenance-and-config.unit.test.ts`. (Depends on T033; Traza: FR-015, NFR-008, AC-014, AC-015, SC-008, Q5, OBS-011-04, OBS-011-18, A-02, A-07)
- [ ] T035 [US5] GREEN & CHECK — Consolidar el rechazo incondicional de `sandbox`/`live` en `services/dni-adapter/app/config.py`, `apps/api/src/config/env.ts` y `scripts/deploy/validate-env.{sh,ps1}`, validar `institutionalNotice` y `ModeSourcePair` en `dni-lookup.service.ts` y ejecutar las pruebas `US5` confirmando `AC-014`–`AC-015` y `SC-008`. (Depends on T034; Traza: FR-015, NFR-008, AC-014, AC-015, SC-008, OBS-011-18)

**Checkpoint US5**: Aislamiento estricto de modos y prohibición efectiva de activación externa acreditados.

---

## Phase 8: User Story 6 — Interfaz Administrativa Accesible WCAG 2.2 AA en `patient-portal` (Priority: P2)

**Goal**: Integrar la consulta puntual de DNI sintético dentro de la vista administrativa existente `apps/web/src/features/patient-portal/AdminPatientsPage.tsx` (sin crear otra vista de Admisión ni duplicar `SOURCE_LABELS`), con estado estrictamente en memoria React, limpieza automática + `POST .../invalidate` con manejo explícito de fallo remoto, vencimiento efectivo `expiresAt` (`<= 5 min`), descarte de respuestas tardías y `0` infracciones automatizadas WCAG 2.2 AA aplicables.

**Independent Test**: Recorrer en Playwright sobre `AdminPatientsPage.tsx` (teclado completo, escritorio, `360 CSS px` y reflujo `320 CSS px`) consulta exitosa, sin coincidencia, error/cuota → registro manual, cambio de DNI (limpieza en memoria + aviso si falla invalidación remota `503`), edición manual de nombre (omite `provenanceReceipt` → `MANUAL_HRA`) y comprobar `0` infracciones `@axe-core/playwright` WCAG 2.2 AA aplicables y `0` escritura en `localStorage`/`sessionStorage`/URL.

### Tests for User Story 6 (RED)

- [ ] T036 [US6] RED — Crear suite Playwright E2E y WCAG 2.2 AA (`@axe-core/playwright` tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`, `0` infracciones aplicables; teclado completo; escritorio, `360 CSS px` y reflujo `320 CSS px`; vencimiento efectivo `expiresAt`, descarte de respuestas tardías, limpieza en memoria y aviso explícito ante fallo `503` de invalidación remota; `0` PII en `localStorage`/`sessionStorage`/URL) en `apps/web/tests/e2e/spec011-dni-adapter.spec.ts`. (Depends on T033, T035; Traza: FR-011, FR-015, FR-016, NFR-005, NFR-007, AC-015, AC-016, AC-017, AC-018, SC-007, OBS-011-03, OBS-011-15, A-03, A-04, A-06, COM-126)

### Implementation for User Story 6 (GREEN)

- [ ] T037 [P] [US6] Implementar cliente API frontend (secuencia local contra respuestas tardías, `POST .../dni-lookup`, `POST .../dni-lookup/invalidate` y extensión opcional `provenanceReceipt` en `patient-portal.api.ts`) en `apps/web/src/features/patient-portal/dni-lookup.api.ts` y `apps/web/src/features/patient-portal/patient-portal.api.ts`. (Depends on T036; Traza: FR-001, FR-006, FR-016, OBS-011-15, A-06)
- [ ] T038 [US6] Implementar `apps/web/src/features/patient-portal/DniLookupPanel.tsx`, consolidar las etiquetas de `HospitalRecordDataSource` (`DNI_ADAPTER_STUB`, etc.) en `apps/web/src/features/patient-portal/portal-status-labels.ts` eliminando la duplicación de `SOURCE_LABELS` en `apps/web/src/features/patient-portal/AdminPatientsPage.tsx`, e integrar el panel en `AdminPatientsPage.tsx` (estado solo en memoria React, vencimiento `expiresAt`, omisión automática de `provenanceReceipt` ante edición manual del nombre, aviso explícito ante fallo remoto de invalidación, regiones `role="status"`/`role="alert"`, rótulo `stub` y aviso anti-RENIEC/autenticación/SIS sin crear otra vista ni rediseñar el portal). (Depends on T037; Traza: FR-006, FR-011, FR-012, FR-013, FR-015, FR-016, NFR-005, NFR-007, AC-015, AC-016, AC-017, AC-018, SC-005, SC-007, OBS-011-03, OBS-011-08, OBS-011-15, A-04, A-06, A-07, COM-126)
- [ ] T039 [US6] CHECK — Ejecutar `npx --workspace apps/web playwright test tests/e2e/spec011-dni-adapter.spec.ts` y `npm run typecheck --workspace apps/web` verificando `AC-016`–`AC-018` y `SC-007`. (Depends on T038; Traza: SC-007, A-06)

**Checkpoint US6**: Interfaz administrativa integrada en `patient-portal`, etiquetas consolidadas y accesibilidad WCAG 2.2 AA verificadas.

---

## Phase 9: Topología Docker `identity_net`, CI Proporcional y Convergencia Final

**Purpose**: Integrar `dni-adapter` en la topología Compose aislada (`identity_net`), ejecutar pruebas causales de conectividad negativa, conectar el job ligero Python al pipeline CI proporcional fail-closed y realizar auditoría final de cierre sin tocar `SPEC-009`, `SPEC-006` histórico ni `0001–0022`.

- [ ] T040 RED — Crear suite de topología Docker `apps/api/tests/topology/spec011-dni-topology.test.ts` verificando: (a) red dedicada `identity_net` (`internal: true`) exclusiva entre `dni-adapter`, `api-1` y `api-2`; (b) `0` puertos publicados en `dni-adapter` (`docker inspect`); (c) pruebas causales de conectividad negativa desde dentro de `dni-adapter` hacia `postgres:5432`, `redis:6379` y egress externo; (d) independencia de arranque/readiness y continuidad de citas/portal/`RF-009` con `dni-adapter` detenido; (e) flujo balanceado de consulta DNI tras NGINX entre `api-1` y `api-2`; y (f) Stop/Clean sin huérfanos. (Depends on T035, T039; Traza: FR-002, FR-007, FR-011, NFR-002, NFR-004, NFR-006, SC-006, OBS-011-06)
- [ ] T041 GREEN — Incorporar el servicio `dni-adapter` y la red `identity_net` (`internal: true`) en `docker/docker-compose.deploy.yml` (sin `depends_on` desde `api-1`/`api-2`, sin membresía de `dni-adapter` en `edge_net`/`data_net`, sin rutas en NGINX y preservando `docker/docker-compose.yml` personal). (Depends on T003, T040; Traza: FR-002, NFR-002, NFR-004, SC-006, OBS-011-06)
- [ ] T042 Extender `.github/workflows/ci.yml` de forma proporcional: actualizar `detect-changes` para detectar `services/`, `requirements.lock`, contratos OpenAPI y Dockerfiles; añadir job ligero `dni-adapter-checks` (Python 3.12 + caché `pip` + `--require-hashes` + `ruff` + `pytest`) conectado fail-closed a `ci-summary`, e integrar `spec011-dni-topology.test.ts` en `spec010-topology` sin duplicar suites ni modificar campañas diferidas de `SPEC-009`. (Depends on T041; Traza: NFR-008, SC-008, OBS-011-12)
- [ ] T043 CHECK — Ejecutar validación consolidada final (lint Node/Python, typecheck, build, `pytest`, pruebas unitarias/integración `SPEC-011`, regresión `SPEC-006`, topología Docker `identity_net` + Stop/Clean, Playwright E2E/WCAG 2.2 AA), actualizar `specs/011-dni-adapter/quickstart.md` con comandos/salidas reales verificadas y confirmar `0001–0022` intactas, `specs/006-patient-portal/contracts/patient-portal-openapi.yaml` intacto, servicios personales intactos, `0` secretos reales y `SPEC-009` abierta (`103/119`, `SC-005 NO ACREDITADO`). (Depends on T042; Traza: FR-001–FR-016, NFR-001–NFR-008, AC-001–AC-018, SC-001–SC-008)

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup, `T001–T004`)**: Sin dependencias previas.
- **Phase 2 (Foundational, `T005–T016`)**: Depende de Phase 1; **bloquea** Phases 3–8 (incluye `ProvenanceReceipt` en `T014` y harness `spec011-dni-lab.ts` en `T015`).
- **Phase 3 (`US1`, `T017–T023`)**: Depende de `T016` (MVP funcional completo conforme a OpenAPI).
- **Phase 4 (`US2`, `T024–T026`)**: Depende de `T023`.
- **Phase 5 (`US3`, `T027–T029`)**: Depende de `T026`.
- **Phase 6 (`US4`, `T030–T033`)**: Depende de `T029`.
- **Phase 7 (`US5`, `T034–T035`)**: Depende de `T033`.
- **Phase 8 (`US6`, `T036–T039`)**: Depende de `T033` y `T035`.
- **Phase 9 (Topología/CI/Convergencia, `T040–T043`)**: Depende de `T035` y `T039`.

### Parallel Opportunities (`[P]`)

- Phase 1: `T003` y `T004` en paralelo tras `T002`.
- Phase 2: `T005` y `T006` en paralelo (RED Python vs RED Node); `T011`, `T012`, `T013`, `T014` y `T015` en paralelo tras sus prerrequisitos directos.
- Phase 3 (`US1`): `T017` y `T018` en paralelo (RED); `T019` y `T021` en paralelo (adaptador Python vs cliente HTTP Express).
- Phase 8 (`US6`): `T037` en paralelo tras `T036`.

---

## Logical Commit & Verification Strategy

1. **Incremento 1 (`T001–T004`)**: `chore(spec-011): initialize python dni-adapter service, locked deps, Dockerfile, and deploy env template` — verificación: `pip --require-hashes`, `ruff`, `docker build`.
2. **Incremento 2 (`T005–T016`)**: `feat(spec-011): add internal HMAC anti-replay auth, startup quarantine, migrations 0023-0024, provenance signing, and isolated test lab` — verificación: `T016`.
3. **Incremento 3 (`T017–T023`, MVP US1)**: `feat(spec-011): implement authorized DNI lookup orchestration, deterministic stub, and apiperu.pe client` — verificación: `T023`.
4. **Incremento 4 (`T024–T029`, US2 + US3)**: `feat(spec-011): enforce multi-replica quotas, minimized fail-closed audit, causal reauthorization, and manual continuity` — verificación: `T026`, `T029`.
5. **Incremento 5 (`T030–T035`, US4 + US5)**: `feat(spec-011): add concurrent invalidation, RF-009/RF-013 provenance consumption, and strict stub-only mode` — verificación: `T033`, `T035`.
6. **Incremento 6 (`T036–T039`, US6)**: `feat(spec-011): integrate WCAG 2.2 AA DNI lookup panel into patient-portal AdminPatientsPage` — verificación: `T039`.
7. **Incremento 7 (`T040–T043`, Topología + CI)**: `chore(spec-011): wire identity_net Docker isolation, proportional Python CI gate, and final convergence` — verificación: `T043` + única CI integral tras validación local/WSL2.

*(Las referencias `COM-121`–`COM-126` de D4 Anexo I.7 se conservan como trazabilidad orientativa en las tareas correspondientes sin imponer exactamente seis commits.)*
