# Implementation Plan: SPEC-011 — Adaptador de Consulta Autorizada de DNI mediante FastAPI y API Perú

**Branch**: `011-dni-adapter` | **Date**: 2026-12-09 (Remediación `OBS-011-05`–`OBS-011-12`) | **Spec**: [spec.md](./spec.md)  
**Input**: Feature specification from `specs/011-dni-adapter/spec.md` (Status: `Clarified`, `US=6`, `FR=16`, `NFR=8`, `AC=18`, `SC=8`, `Q=6`, checklist `16/16`).

---

## Summary

Incorporar la consulta puntual autorizada de DNI sintético para `ADMISION_HRA` (`RF-010`, `RF-011`, `RF-012`) manteniendo a **Express** como única autoridad de autorización, reglas de negocio, auditoría y transacciones en **PostgreSQL**, e introduciendo el servicio auxiliar interno **FastAPI** (`services/dni-adapter/`, Python 3.12, `uvicorn --workers 1`) en una red interna dedicada **`identity_net` (`internal: true`)** conectada exclusivamente a `dni-adapter`, `api-1` y `api-2` (sin membresía en `edge_net`/`data_net`, sin puertos públicos, sin egress y sin acceso a PostgreSQL/Redis). La autenticación interna emplea firma HMAC-SHA256 + registro anti-replay atómico en memoria (`asyncio.Lock`, TTL `65 s`, máx. `4096`, fail-closed `503`, con límite de reinicio documentado). El proveedor adopta exclusivamente la referencia `.pe` de D4/F03 (`POST https://api.apiperu.pe/dni`, `HTTP 404` ambiguo → fallo controlado `502`, sin mezclar `.dev`), operando obligatoriamente en modo `stub` local determinista en desarrollo/pruebas/CI/demo. La cuota global (`100`/día UTC, inmutable por réplicas ante discrepancia), el anti-abuso (`threshold=11` en `RateLimiterPostgres` → admite intentos `1..10`, bloquea en intento `11` por `15 min`), la constancia puntual (`dni_lookup_attestations`) y el consumo único idempotente de `ProvenanceReceipt` (`dni_provenance_consumptions`) se gobiernan en PostgreSQL mediante dos migraciones aditivas secuenciales (`0023` enums + `0024` constraints/tablas), preservando `0001–0022` intactas.

---

## Technical Context

**Language/Version**: TypeScript 5.x / Node.js 24 LTS (`apps/api`, `apps/web`) + Python 3.12 LTS (`services/dni-adapter`)  
**Primary Dependencies**: Express 5, Prisma 7, Zod, `rate-limiter-flexible` (`RateLimiterPostgres`), React 19 (existentes) + FastAPI, Pydantic v2, `httpx`, `uvicorn`, `pytest`, `pytest-asyncio`, `ruff` (grafo completo fijado con hashes en `services/dni-adapter/requirements.lock`)  
**Storage**: PostgreSQL 16 (única fuente de verdad: migraciones aditivas secuenciales `0023_spec011_dni_adapter_enums` y `0024_spec011_dni_adapter_governance`, `0001–0022` inmutables; cero DNI/nombres en claro en tablas auxiliares ni Redis)  
**Testing**: Vitest (`unit`, `api` integration, `topology`), `pytest` + `httpx.MockTransport`, Playwright + `@axe-core/playwright` (`WCAG 2.2 AA`)  
**Target Platform**: Topología Docker Compose de `SPEC-010` ampliada con red interna `identity_net` (`internal: true`) exclusiva para `dni-adapter` ↔ `api-1`/`api-2`, preservando `edge_net` y `data_net` intactas  
**Project Type**: Monolito modular (`apps/api`, `apps/web`) + servicio auxiliar interno (`services/dni-adapter`)  
**Performance Goals**: Deadline absoluto efectivo `<= 3000 ms` en FastAPI (`asyncio.timeout(3.0)` + pool `httpx` acotado `max_connections=16`, cuerpo `<= 64 KiB`) y `<= 3500 ms` en Express (`AbortSignal.any`), `0` reintentos externos automáticos, concurrencia máx. `8` in-flight/réplica (`DniAdapterConcurrencyGate`, liberación garantizada en `finally`), `0` transacciones SQL abiertas durante I/O externo  
**Constraints**: Datos sintéticos (`^9[0-9]{7}$`), `$0` créditos externos, `stub` obligatorio por defecto, `sandbox`/`live` deshabilitados hasta autorización independiente, `Cache-Control: no-store` en respuestas y errores, WCAG 2.2 AA (`0` infracciones automatizadas aplicables), `SPEC-009` abierta (`103/119`, `SC-005 NO ACREDITADO`), `SPEC-010` cerrada (`34/34`)  
**Scale/Scope**: 2 endpoints públicos Express (`POST /api/v1/admin/hospital-records/dni-lookup` y `POST .../dni-lookup/invalidate`), extensión opcional `provenanceReceipt` en `RF-009`/`RF-013`, 1 servicio auxiliar interno (`services/dni-adapter`), 2 migraciones aditivas (`0023`, `0024`), 1 panel administrativo accesible en `apps/web`

---

## Constitution Check

### Pre-Design Gate (Antes del Diseño y Remediación)

| Principio Constitucional | Evaluación | Estado |
|---|---|---|
| **I. Alcance exclusivo HRA, datos sintéticos, asistencia administrativa** | Solo apoyo administrativo de Admisión HRA sobre `^9[0-9]{7}$`; `stub` obligatorio en dev/test/CI/demo; contrato `.pe` aislado sin llamadas reales ni falsas equivalencias RENIEC/SIS. | **PASS** |
| **II. Monolito modular, autoridad única Express, evolución progresiva** | Express concentra autorización, cuota, constancia, procedencia y transacciones; FastAPI aislado en `identity_net` sin acceso L3/L4 ni credenciales a PostgreSQL/Redis. | **PASS** |
| **III. SDD nativo e incrementos atómicos** | Flujo Specify → Clarify → Plan + remediación focalizada `OBS-011-05`–`OBS-011-12` sin anticipar implementación. | **PASS** |
| **IV. Seguridad por diseño, privacidad e integridad transaccional** | MFA + RBAC (`ADMISION_HRA`, nunca automático a `ADMIN_SEGURIDAD`) + concesión individual + constancia puntual validada por servidor + HMAC + anti-replay atómico + `ProvenanceReceipt` tratado como dato sensible (`no-store`) + auditoría fail-closed + cero transacciones SQL durante I/O externo. | **PASS** |
| **V. Simplicidad (YAGNI) y cero redundancia documental** | Reutiliza `RateLimiterPostgres`, `HospitalRecordScope`, `HospitalRecordDataSource`, `sendApiError` y patrón HMAC con separación de claves/dominios; contrato autoritativo único por operación. | **PASS** |
| **VI. Calidad verificable, WCAG 2.2 AA y CI proporcional** | Pruebas causales (conectividad negativa `identity_net`, replay concurrente, barrera de revocación, `httpx.MockTransport`), WCAG 2.2 AA (`0` infracciones aplicables) y job Python conectado fail-closed a `ci-summary`. | **PASS** |
| **VII. Criterios estables y revisión proporcional al riesgo** | Remediación íntegra de hallazgos de alto riesgo sin alterar `spec.md` ni criterios ratificados. | **PASS** |

### Post-Design Gate (Post-Remediación `OBS-011-05`–`OBS-011-12`)

- **Cero violaciones constitucionales** y **cero contradicciones normativas** con `spec.md` (`Q1–Q6`, `AC-001`–`AC-018`, `FR-001`–`FR-016`, `NFR-001`–`NFR-008`, `SC-001`–`SC-008`).
- `ProvenanceReceipt` y huellas HMAC clasificados honestamente como datos sensibles vinculables (no cifrados), protegidos con `no-store` y prohibidos en logs/URLs/storage.
- Migraciones `0001–0022` y `docker/docker-compose.yml` personal preservados intactos; separación `0023` (enums) → `0024` (constraints/tablas) compatible con PostgreSQL/Prisma en instalación limpia y actualización poblada.

---

## Project Structure

### Documentation (this feature)

```text
specs/011-dni-adapter/
├── spec.md                                 # Especificación aclarada (sin cambios en remediación)
├── checklists/requirements.md              # Checklist de calidad (16/16 PASS)
├── plan.md                                 # Este plan técnico remediado
├── research.md                             # Decisiones R-01..R-06 (OBS-011-05..12)
├── data-model.md                           # Migraciones 0023 + 0024, constraints, cuotas y constancias
├── quickstart.md                           # Guía reproducible (local aislado y CI)
└── contracts/
    ├── dni-lookup-openapi.yaml             # OpenAPI 3.1 (oneOf MATCHED/NOT_FOUND, ApiErrorBody plano)
    └── internal-fastapi-contract.md        # Contrato interno identity_net, HMAC+replay, .pe y UI
```

### Source Code (planned for implementation phase — NO files modified in Plan)

```text
apps/api/
├── prisma/migrations/
│   ├── 0023_spec011_dni_adapter_enums/     # Valores aditivos HospitalRecordDataSource y AuditAction
│   └── 0024_spec011_dni_adapter_governance/# CHECK constraints actualizados + quota, attestations, consumptions
├── src/modules/hospital-records/
│   ├── dni-adapter.client.ts               # HMAC interno + AbortSignal <=3.5s + DniAdapterConcurrencyGate (1..8)
│   ├── dni-provenance.service.ts           # HMAC-SHA256 dominio separado (DNI_PROVENANCE_SEAL_KEY, <=5 min)
│   ├── dni-quota.repository.ts             # Reserva atómica UTC (sin sobrescritura de daily_limit)
│   ├── dni-attestation.repository.ts       # Constancia puntual + invalidación en servidor (sin DNI/nombre en claro)
│   ├── dni-lookup.service.ts               # Orquestador 3 pasos (0 transacciones SQL durante I/O)
│   ├── dni-lookup.routes.ts                # POST .../dni-lookup y POST .../dni-lookup/invalidate
│   └── hospital-record-admin.service.ts    # Consumo único idempotente de provenanceReceipt en RF-009/RF-013
├── src/shared/security/abuse-protection.ts # Política 'dni_adapter_lookup' (threshold=11 -> 1..10 admitidos, 11 bloquea 15m)
└── tests/
    ├── support/spec011-dni-lab.ts          # Harness aislado (FastAPI + 2 Express + PG efímero + reloj/fallos solo en test)
    ├── unit/dni-provenance-and-config.unit.test.ts
    ├── integration/dni-lookup-express-fastapi.test.ts
    └── topology/spec011-dni-topology.test.ts

services/dni-adapter/                       # Python 3.12 + FastAPI (uvicorn --workers 1, USER appuser)
├── Dockerfile                              # Multi-stage python:3.12-slim, sin puertos públicos ni drivers DB/Redis
├── pyproject.toml
├── requirements.lock                       # Lock completo transitivo con hashes (--require-hashes)
├── app/
│   ├── main.py                             # /internal/v1/dni/lookup (<=1 KiB, HMAC+replay) y /internal/v1/health
│   ├── config.py                           # Fail-closed (stub obligatorio en entornos sintéticos)
│   ├── internal_auth.py                    # HMAC-SHA256 + registro anti-replay atómico (asyncio.Lock, TTL 65s, máx 4096)
│   ├── normalizer.py                       # Validación ^9[0-9]{7}$ en stub, correspondencia documento y proyección mínima
│   ├── stub_provider.py                    # Fixtures deterministas 91000001..91999999 (sin colisión con 90000001..03)
│   └── apiperu_provider.py                 # Contrato .pe (POST /dni, Bearer, asyncio.timeout(3.0), 404 ambiguo -> 502)
└── tests/
    ├── test_internal_auth_replay.py        # Duplicación concurrente de nonce, ±30s, capacidad 4096 fail-closed
    ├── test_stub_and_normalizer.py
    └── test_apiperu_mock_transport.py      # httpx.MockTransport (.pe 200, 404 ambiguo->502, 401/403, 429, 5xx, timeout)

apps/web/
└── src/features/patient-portal/            # Integración en AdminPatientsPage.tsx, patient-portal.api.ts y portal-status-labels.ts (sin duplicar SOURCE_LABELS ni crear otra vista de Admisión)
    ├── dni-lookup.api.ts                   # Cliente lookup + invalidate con secuencia contra respuestas tardías
    └── DniLookupPanel.tsx                  # Panel accesible WCAG 2.2 AA con estado solo en memoria React
```

---

## Architectural Policies & Controls

1. **Aislamiento de Red (`OBS-011-06`)**: `identity_net` (`internal: true`) exclusiva entre `dni-adapter`, `api-1` y `api-2`. `dni-adapter` sin acceso a `edge_net`, `data_net`, PostgreSQL, Redis ni egress; arranque/readiness de Express 100% independiente de `dni-adapter`.
2. **Autenticación Interna y Anti-Replay (`OBS-011-07`)**: HMAC-SHA256 + `X-Hra-Internal-Ts` (`±30 s`) + `X-Hra-Internal-Nonce` verificado en registro en memoria atómico (`uvicorn --workers 1`, `asyncio.Lock`, `time.monotonic()`, TTL `65 s`, máx. `4096`, fail-closed `503`), cuerpo `<= 1 KiB`, comparación constante y límite ante reinicio explícitamente documentado.
3. **Constancia Puntual, Procedencia e Invalidación (`OBS-011-08`, `OBS-011-09`)**:
   - `dni_lookup_attestations` valida y registra la constancia puntual en PostgreSQL (`clock_timestamp()`, unicidad de `attestation_id`, sin DNI/nombre en claro). Las invalidaciones afectan `PENDING` y `ACTIVE`; la transición `PENDING → ACTIVE` es atómica condicional y las transiciones por sesión se serializan con `pg_advisory_xact_lock` solo en transacciones cortas (nunca durante I/O HTTP). Expiración efectiva `min(attestation.expires_at, receipt.expires_at)` (`<= 5 min`; `OBS-011-15`).
   - `ProvenanceReceipt` firmado con `DNI_PROVENANCE_SEAL_KEY` (dato sensible legible, `no-store`, sin `sessionId` reutilizable en claro), matriz cerrada finalidad→operación (`ADMISSION_NEW_RECORD`→`RF-009`, `ADMISSION_RECORD_CORRECTION`→`RF-013`, `ADMISSION_IDENTITY_ASSISTANCE`→solo consulta), regla inequívoca ante nombre editado (`400 PROVENANCE_NAME_MISMATCH`), consumo único + replay idempotente autorizado en `dni_provenance_consumptions` y manejo explícito en UI de respuestas tardías y fallos de invalidación remota.
4. **Cuotas, Anti-Abuso y Activación Externa Prohibida (`OBS-011-10`, `OBS-011-13`, `OBS-011-17`, `OBS-011-18`)**:
   - `dni_adapter_daily_quota` (`100`/día UTC): algoritmo único autoritativo con una sola evaluación de `(clock_timestamp() AT TIME ZONE 'UTC')::date` por transacción, `daily_limit` no sobrescribible por réplicas (`503 DNI_QUOTA_CONFIG_MISMATCH`), `COMMIT` previo al despacho, sin retry ni devolución.
   - `AbuseProtectionStore` política `'dni_adapter_lookup'` con `threshold = 11` (`points = 10` → admite `1..10`, intento `11` bloquea `15 min`), fuera de rollback de negocio y sin alterar `SPEC-006`.
   - En la versión entregable de `SPEC-011`, `sandbox` y `live` se rechazan en **todos** los entornos ejecutables (`OBS-011-18`); ningún cambio aislado de variables habilita consultas reales. `ApiPeruDniClient` exige `success === true` y `data.numero === dniSolicitado` (`OBS-011-13`) y se valida solo con `httpx.MockTransport`.
   - Cuarentena monotónica de arranque de `65 s` en `POST /internal/v1/dni/lookup` (`503 INTERNAL_STARTUP_QUARANTINE` + `Retry-After`; `OBS-011-14`) cerrando replay inter-reinicio sin afectar `/internal/v1/health`, `/ready` de Express ni el flujo manual; migración `0024` extiende `hospital_record_corrections.data_source` CHECK sin debilitar `trg_hospital_record_corrections_append_only` (`OBS-011-16`).
5. **Resiliencia y Auditoría (`OBS-011-11`)**: Flujo 3 pasos (`0` transacciones SQL durante I/O), deadlines absolutos efectivos (`<= 3000 ms` FastAPI, `<= 3500 ms` Express), `0` reintentos externos, `DniAdapterConcurrencyGate` (`1..8`, liberación garantizada en `finally`), auditoría minimizada fail-closed en `security_audit_logs` y `Cache-Control: no-store` también en errores.

---

## Testing & CI Proportionality Strategy (`OBS-011-12`)

| Capa | Alcance y Escenarios Verificables |
|---|---|
| **Unitarias Node + Python** | Validación fail-closed env/modos, HMAC + anti-replay concurrente (`asyncio.Lock`, ventana `±30 s`, capacidad `4096`), `ProvenanceReceipt` (expiración `5 min`, replay, cruce de actor/sesión/finalidad/DNI/nombre editado), `ApiPeruDniClient` con `httpx.MockTransport` (`.pe` `200`, `404` ambiguo → `502`, `401/403`, `429`, `5xx`, deadline absoluto `3.0 s`, cuerpo `> 64 KiB`). |
| **Integración Real Express ↔ FastAPI** | `api-1` + `api-2` + FastAPI `stub` + PostgreSQL real: `MATCHED`/`NOT_FOUND`/errores (`ApiErrorBody` plano + `no-store`), intentos `1..10` admitidos / intento `11` bloqueado `15 min` entre 2 réplicas, cuota `100`/día UTC y fallo por discrepancia `daily_limit`, barrera causal de revocación antes de Fase 3, fallo de auditoría fail-closed, `0` transacciones SQL durante I/O (`pg_stat_activity`), consumo único + replay idempotente en `RF-009`/`RF-013`, invalidación al cambiar DNI/cerrar sesión y regresión `SPEC-006` + upgrade poblado `0023`/`0024`. |
| **Topología Docker (`identity_net`)** | Conectividad negativa causal desde `dni-adapter` hacia `postgres:5432`, `redis:6379` y egress (todos rechazados/inalcanzables), `0` puertos publicados, arranque/readiness y operación de Express independientes con `dni-adapter` detenido, Stop/Clean. |
| **E2E y WCAG 2.2 AA (`Playwright`)** | Teclado completo en escritorio, `360 CSS px` y reflujo `320 CSS px`, limpieza en memoria + `POST .../invalidate` al cambiar DNI, `0` infracciones automatizadas WCAG 2.2 AA aplicables. |
| **CI Proporcional** | En implementación: extender `detect-changes` para `services/`, `requirements.lock`, contratos OpenAPI y Dockerfiles; añadir job `dni-adapter-checks` (Python 3.12 + `pip --require-hashes` + `ruff` + `pytest`) conectado fail-closed a `ci-summary`, sin duplicar suites ni prometer duración no medida y preservando `SPEC-009`/`SPEC-010`. |

---

## Traceability Matrix (`OBS-011-12`)

| Referencia | Cobertura en Plan |
|---|---|
| `COM-121` *(orientativa D4/I.7: especificar integración DNI en FastAPI)* | `contracts/dni-lookup-openapi.yaml`, `contracts/internal-fastapi-contract.md`, `plan.md`. |
| `COM-122` *(orientativa D4/I.7: inicializar servicio Python)* | `services/dni-adapter/` (`Dockerfile`, `pyproject.toml`, `requirements.lock`, `app/main.py`, `internal_auth.py`), red `identity_net`. |
| `COM-123` *(orientativa D4/I.7: simular proveedor y errores)* | `stub_provider.py` (`91000001`–`91999999`), `normalizer.py`, `test_stub_and_normalizer.py`. |
| `COM-124` *(orientativa D4/I.7: conectar API Perú)* | `apiperu_provider.py` (contrato `.pe` F03, `HTTP 404` ambiguo → `502`, `asyncio.timeout(3.0)`) + `test_apiperu_mock_transport.py`. |
| `COM-125` *(orientativa D4/I.7: validar permisos y propósito)* | `hospital_record:dni_adapter_lookup`, `hospital_record_scopes`, `dni_lookup_attestations`, `dni_adapter_daily_quota`, `RateLimiterPostgres` (`threshold=11`), `dni-lookup.service.ts`. |
| `COM-126` *(orientativa D4/I.7: ofrecer registro manual)* | Continuidad manual `RF-009`/`RF-013`, `ProvenanceReceipt` + `dni_provenance_consumptions`, panel WCAG 2.2 AA en `apps/web`. |
| `RF-010`–`RF-012`, `FR-001`–`FR-016`, `NFR-001`–`NFR-008`, `AC-001`–`AC-018`, `SC-001`–`SC-008` | 100% trazados y verificables en las 4 capas de prueba anteriores. |

---

## Residual Risks & Explicit Boundaries

1. **Cuarentena de arranque tras reinicio (`65 s`)**: tras un reinicio de `dni-adapter`, `POST /internal/v1/dni/lookup` responde `503 INTERNAL_STARTUP_QUARANTINE` durante `65 s` monotónicos (cerrando el replay inter-reinicio) mientras el núcleo Express y el registro manual `RF-009`/`RF-013` operan con normalidad.
2. **Contrato real `.pe` y `HTTP 404`**: antes de habilitar `sandbox` o `live` en el futuro (fuera de alcance actual), deberá verificarse con documentación primaria vigente y autorización independiente si existe código estructurado de no encontrado en `.pe`; mientras tanto todo `404` ambiguo falla cerrado a `502`.
3. **Retiro visual en pantalla**: la invalidación en servidor (`dni_lookup_attestations`) y la limpieza del estado React impiden reutilización posterior, pero no pueden borrar datos ya leídos visualmente por el operador.
4. **Capacidad y tiempos de CI/BD**: las latencias reales de transacciones SQL, impacto en `max_connections=80` y duración del job `dni-adapter-checks` se medirán empíricamente en implementación sin asumir cifras no verificadas.
