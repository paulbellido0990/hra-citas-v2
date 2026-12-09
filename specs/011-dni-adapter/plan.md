# Implementation Plan: SPEC-011 — Adaptador de Consulta Autorizada de DNI mediante FastAPI y API Perú

**Branch**: `011-dni-adapter` | **Date**: 2026-12-09 | **Spec**: [spec.md](./spec.md)  
**Input**: Feature specification from `specs/011-dni-adapter/spec.md` (Status: `Clarified`, SHA `ca96db291b78d4b34240a8ba75a425f2dd8703f6`, `US=6`, `FR=16`, `NFR=8`, `AC=18`, `SC=8`, `Q=6`, checklist `16/16`).

---

## Summary

Incorporar la consulta puntual y autorizada de DNI sintético para `ADMISION_HRA` (`RF-010`, `RF-011`, `RF-012`) manteniendo a **Express** como única autoridad de autorización, reglas de negocio, auditoría y transacciones en **PostgreSQL**, e introduciendo un servicio auxiliar interno **FastAPI** (`services/dni-adapter/`, Python 3.12) aislado en `data_net` (`internal: true`), autenticado mediante HMAC-SHA256 servicio-a-servicio, sin puertos públicos ni acceso a PostgreSQL/Redis. En desarrollo, pruebas, CI y demostración opera obligatoriamente en modo `stub` local determinista; el adaptador concreto `ApiPeruDniClient` se diseña y prueba mediante transporte HTTP controlado (`httpx.MockTransport`) sin ejecutar llamadas reales ni habilitar `sandbox`/proveedor real. La cuota global diaria (`100`/día UTC) y el control anti-abuso por actor (`10` intentos / `15 min` / bloqueo `15 min`) se coordinan atómicamente en PostgreSQL entre ambas réplicas Express, con `ProvenanceReceipt` HMAC sin PII (`<= 5 min`, un solo uso), cero transacciones SQL abiertas durante I/O externo y continuidad total del flujo manual (`RF-009`/`RF-013`).

---

## Technical Context

**Language/Version**: TypeScript 5.x / Node.js 24 LTS (`apps/api`, `apps/web`) + Python 3.12 LTS (`services/dni-adapter`)  
**Primary Dependencies**: Express 5, Prisma 7, Zod, `rate-limiter-flexible` (`RateLimiterPostgres`), React 19 (existentes) + FastAPI, Pydantic v2, `httpx`, `uvicorn`, `pytest`, `ruff` (nuevas en `services/dni-adapter/`, fijadas en `requirements.lock`)  
**Storage**: PostgreSQL 16 (única fuente de verdad: migración aditiva `0023_spec011_dni_adapter_governance`, `0001–0022` inmutables; cero almacenamiento intermedio de identidad en PostgreSQL o Redis)  
**Testing**: Vitest (`unit`, `api` integration, `topology`), `pytest` + `httpx.MockTransport` (Python), Playwright + `@axe-core/playwright` (`WCAG 2.2 AA`)  
**Target Platform**: Topología Docker Compose de `SPEC-010` (NGINX + 2 réplicas Express + PostgreSQL 16 + Redis 8.12 + servicio auxiliar interno `dni-adapter` en `data_net` `internal: true`)  
**Project Type**: Monolito modular (`apps/api`, `apps/web`) + servicio auxiliar interno (`services/dni-adapter`)  
**Performance Goals**: Timeout proveedor FastAPI `<= 3000 ms` (`connect 1.5s`, `read 2.5s`), timeout Express → FastAPI `3500 ms`, `0` reintentos externos automáticos, concurrencia acotada `8` in-flight por réplica, `0` transacciones SQL abiertas durante I/O externo  
**Constraints**: Datos 100% sintéticos y `$0` créditos externos en dev/test/CI/demo; `stub` obligatorio por defecto; `sandbox`/`live` deshabilitados hasta autorización independiente; `no-store`; WCAG 2.2 AA (`0` infracciones automatizadas aplicables); preservar `SPEC-009` abierta (`103/119`, `SC-005 NO ACREDITADO`) y `SPEC-010` cerrada (`34/34`)  
**Scale/Scope**: 1 endpoint público Express (`POST /api/v1/admin/hospital-records/dni-lookup`), extensión opcional `provenanceReceipt` en `RF-009`/`RF-013`, 1 servicio auxiliar interno (`services/dni-adapter`), 1 migración aditiva (`0023`), 1 vista/panel administrativo accesible en `apps/web`

---

## Constitution Check

### Pre-Design Gate (Antes del Diseño)

| Principio Constitucional | Evaluación | Estado |
|---|---|---|
| **I. Alcance exclusivo HRA, datos sintéticos, asistencia administrativa** | Solo apoyo administrativo de Admisión HRA; `stub` sintético obligatorio en dev/test/CI/demo; sin DNI reales, sin clínica, sin RENIEC/SIS oficial. | **PASS** |
| **II. Monolito modular, autoridad única Express, evolución progresiva** | Express concentra autorización, negocio, cuota y transacciones; FastAPI es servicio auxiliar interno sin acceso a PostgreSQL ni exposición pública. | **PASS** |
| **III. SDD nativo e incrementos atómicos** | Flujo estricto Specify → Clarify → Plan (actual) con trazabilidad completa y commits atómicos. | **PASS** |
| **IV. Seguridad por diseño, privacidad e integridad transaccional** | MFA + RBAC (`ADMISION_HRA`, nunca automático a `ADMIN_SEGURIDAD`) + concesión individual + CSRF + HMAC servicio-a-servicio + `no-store` + auditoría minimizada fail-closed + cero transacciones SQL durante I/O externo. | **PASS** |
| **V. Simplicidad (YAGNI) y cero redundancia documental** | Reutiliza `RateLimiterPostgres`, `HospitalRecordScope`, `HospitalRecordDataSource`, patrón HMAC de `report-seal.ts` y red `data_net` de `SPEC-010`. | **PASS** |
| **VI. Calidad verificable, WCAG 2.2 AA y CI proporcional** | Pruebas deterministas sobre `stub` y `httpx.MockTransport`, WCAG 2.2 AA (`0` infracciones aplicables), detección proporcional de `services/` en CI. | **PASS** |
| **VII. Criterios estables y revisión proporcional al riesgo** | Alto riesgo (frontera Express/FastAPI, RBAC/MFA, cuotas, privacidad) → revisión exhaustiva y pruebas causales planificadas sin alterar criterios ratificados. | **PASS** |

### Post-Design Gate (Después del Diseño)

Reevaluados [research.md](./research.md), [data-model.md](./data-model.md) y [contracts/](./contracts/):
- **Cero violaciones constitucionales** y **cero excepciones** requeridas.
- Confirmada ausencia total de PII en `ProvenanceReceipt`, `dni_provenance_consumptions`, `dni_adapter_daily_quota`, `security_audit_logs`, URLs y almacenamiento del navegador.
- Confirmada inmutabilidad de migraciones `0001–0022`, `docker/docker-compose.yml` personal y criterios de `SPEC-001`–`SPEC-010`.

---

## Project Structure

### Documentation (this feature)

```text
specs/011-dni-adapter/
├── spec.md                                 # Especificación aclarada (Clarified)
├── checklists/requirements.md              # Checklist de calidad (16/16 PASS)
├── plan.md                                 # Este plan técnico
├── research.md                             # Decisiones R-01..R-06 y alternativas descartadas
├── data-model.md                           # Migración aditiva 0023 y entidades transitorias
├── quickstart.md                           # Guía reproducible de validación
└── contracts/
    ├── dni-lookup-openapi.yaml             # Contrato público Express (OpenAPI 3.1)
    └── internal-fastapi-contract.md        # Contrato interno Express↔FastAPI, mapeo API Perú, env y UI
```

### Source Code (planned for implementation phase — NO files modified in Plan)

```text
apps/api/
├── prisma/migrations/0023_spec011_dni_adapter_governance/
├── src/modules/hospital-records/
│   ├── dni-adapter.client.ts               # Cliente HTTP interno firmado HMAC + concurrencia acotada (8) + timeout 3.5s
│   ├── dni-provenance.service.ts           # Firma/verificación HMAC-SHA256 sin PII (DNI_PROVENANCE_SEAL_KEY, <=5 min)
│   ├── dni-quota.repository.ts             # Reserva atómica PostgreSQL (dni_adapter_daily_quota, corte UTC)
│   ├── dni-lookup.service.ts               # Orquestador 3 pasos (pre-auth+cuota -> I/O sin SQL -> re-auth+audit)
│   ├── dni-lookup.routes.ts                # POST /api/v1/admin/hospital-records/dni-lookup
│   └── hospital-record-admin.service.ts    # Integración aditiva opcional de provenanceReceipt en RF-009 y RF-013
├── src/shared/security/abuse-protection.ts # Política independiente 'dni_adapter_lookup' (10 / 15 min / 15 min)
└── tests/
    ├── unit/dni-provenance-and-config.unit.test.ts
    ├── integration/dni-lookup-express-fastapi.test.ts
    └── topology/spec011-dni-topology.test.ts

services/dni-adapter/                       # Servicio auxiliar interno Python 3.12 + FastAPI (sin DB/Redis)
├── Dockerfile                              # Multi-stage python:3.12-slim, USER appuser, sin puertos públicos
├── pyproject.toml
├── requirements.lock
├── app/
│   ├── main.py                             # FastAPI app (/internal/v1/dni/lookup, /internal/v1/health)
│   ├── config.py                           # Validación fail-closed (stub obligatorio en entornos sintéticos)
│   ├── internal_auth.py                    # Verificación HMAC-SHA256 + ventana ±30s
│   ├── normalizer.py                       # Validación de correspondencia de documento y proyección mínima
│   ├── stub_provider.py                    # Proveedor sintético determinista (MATCHED, NOT_FOUND, fallos simulables)
│   └── apiperu_provider.py                 # Adaptador concreto API Perú (Bearer, desambiguación HTTP 404, 0 reintentos)
└── tests/
    ├── test_internal_auth.py
    ├── test_stub_and_normalizer.py
    └── test_apiperu_mock_transport.py      # httpx.MockTransport (200, 404 doc vs 404 auth/ruta, 401/403, 429, 5xx, timeout)

apps/web/
└── src/features/admission/                 # Panel accesible WCAG 2.2 AA de consulta puntual + limpieza en memoria + fallback manual
```

---

## Architectural Policies & Controls

1. **Autorización y RBAC**: Reutiliza sesión vigente, MFA obligatorio, CSRF, rol `ADMISION_HRA`, nuevo permiso `hospital_record:dni_adapter_lookup` (nunca asignado automáticamente a `ADMIN_SEGURIDAD`) y concesión individual `hospital_record_scopes (action='dni_adapter_lookup')` sin concesiones globales. Exige `purposeCode` controlado y `consentAttestation` puntual sintética independiente de `RF-015` y conformidades `SPEC-004`/`SPEC-005`.
2. **Cuotas y Anti-Abuso (PostgreSQL como autoridad única)**:
   - Por actor: `RateLimiterPostgres` política `'dni_adapter_lookup'` (`10` intentos / `15 min` → bloqueo `15 min`), compartida entre `api-1` y `api-2`, aislada de `'hospital_record_lookup'` (`SPEC-006`) y sin afectar `RF-009`/`RF-013`.
   - Cuota global: `dni_adapter_daily_quota` (`100`/día UTC configurable), reserva atómica `COMMIT` **antes** de invocar a FastAPI (contabiliza misses, errores y timeouts; `0` consumo en inválidas/no autorizadas; `0` reintentos externos automáticos; fallo cerrado `503 DNI_QUOTA_CONTROL_UNAVAILABLE` si falla PostgreSQL).
3. **Procedencia y Transitoriedad**: `ProvenanceReceipt` HMAC-SHA256 (`DNI_PROVENANCE_SEAL_KEY`, dominio `'HRA_DNI_PROVENANCE_V1'`, `<= 5 min`, cero PII, consumo único vía `dni_provenance_consumptions`). Express jamás confía en `dataSource`/`observedAt` del cliente. UI mantiene resultado solo en estado de memoria React y lo limpia al expirar `5 min`, cambiar DNI, perder autorización o cerrar sesión (sin prometer retirar datos ya leídos visualmente).
4. **Resiliencia y Auditoría Fail-Closed**: 3 fases sin transacción SQL abierta durante I/O HTTP (`3500 ms` Express → FastAPI; `<= 3000 ms` FastAPI → proveedor; máx. `8` concurrentes/réplica). En Fase 3, Express revalida sesión/MFA/permiso/concesión/constancia y persiste evento minimizado en `security_audit_logs` (`no-store`, sin DNI completo ni nombres ni tokens ni carga cruda); si falla reautorización o auditoría, descarta el resultado sin entregarlo.

---

## Testing & CI Proportionality Strategy

| Capa | Alcance y Escenarios Clave |
|---|---|
| **Unitarias Node + Python** | Validación fail-closed de env/modos (`stub` vs `sandbox`/`live`), firma/verificación HMAC interna y `ProvenanceReceipt` (expiración `5 min`, replay, cruce de actor/sesión/DNI/nombre), normalizador y desambiguación `HTTP 404` de `ApiPeruDniClient` con `httpx.MockTransport` (`200`, `404 document_not_found`, `404` HTML/auth, `401/403`, `429`, `5xx`, timeout). |
| **Integración Real Express ↔ FastAPI** | Dos procesos/instancias reales (`api-1`, `api-2`) + FastAPI `stub` real + PostgreSQL real: `MATCHED`/`NOT_FOUND`/errores, `no-store`, ausencia de eco de DNI, concurrencia entre 2 réplicas para `10/15m` y cuota `100/día` UTC, revocación concurrente mediante barrera causal antes de Fase 3, fallo de auditoría fail-closed, fallo de control de cuota fail-closed, `0` transacciones SQL durante I/O (`pg_stat_activity`), consumo único de `ProvenanceReceipt` en `RF-009`/`RF-013` y no regresión `SPEC-006`. |
| **Topología Docker (`SPEC-010` + `dni-adapter`)** | Aislamiento en `data_net` (`internal: true`), `0` puertos publicados en `dni-adapter`, rechazo directo sin HMAC, continuidad de citas/portal/manual con `dni-adapter` detenido, Stop/Clean. |
| **E2E y WCAG 2.2 AA (`Playwright`)** | Recorrido completo de `ADMISION_HRA` por teclado (éxito, sin coincidencia, error/cuota → flujo manual, expiración/limpieza al cambiar DNI), escritorio, `360 CSS px` y reflujo `320 CSS px`, `0` infracciones automatizadas WCAG 2.2 AA aplicables. |
| **CI Proporcional** | Extender `detect-changes` en `.github/workflows/ci.yml` para detectar `services/` y añadir job ligero `dni-adapter-checks` (Python 3.12 + caché `pip` + `ruff` + `pytest`, ~30–45 s), preservando el pipeline optimizado de `SPEC-010` sin ejecutar campañas pesadas de `SPEC-009` ni aumentar gasto. |

---

## Traceability Matrix

| Origen / Criterio | Diseño en Plan |
|---|---|
| `RF-010`, `FR-001`–`FR-005`, `COM-121`–`COM-123` | Express único orquestador + `services/dni-adapter` FastAPI interno (`data_net`), HMAC servicio-a-servicio, `ApiPeruDniClient` (con desambiguación `404`) + normalizador mínimo + `no-store`. |
| `RF-011`, `FR-006`, `FR-013`, `SC-005`, `COM-126` | `ProvenanceReceipt` HMAC (`DNI_PROVENANCE_SEAL_KEY`, `<= 5 min`, cero PII), `dni_provenance_consumptions` (un solo uso), enum aditivo `HospitalRecordDataSource`, inmutabilidad de DNI/historia HRA. |
| `RF-012`, `FR-007`–`FR-008`, `SC-002`–`SC-003`, `COM-124` | `RateLimiterPostgres` (`dni_adapter_lookup`, `10/15m/15m`), `dni_adapter_daily_quota` (`100`/día UTC atómico en PostgreSQL), `AuditAction` minimizado fail-closed. |
| `FR-009`–`FR-012`, `FR-014`, `SC-001`, `SC-004`, `COM-125` | Flujo 3 pasos sin transacción SQL en I/O, reautorización final (sesión/MFA/permiso/constancia), constancia puntual independiente de `RF-015`/`SPEC-004`/`SPEC-005`, continuidad manual `RF-009`/`RF-013`. |
| `FR-015`–`FR-016`, `NFR-001`–`NFR-008`, `SC-006`–`SC-008` | `stub` determinista obligatorio, `sandbox`/`live` deshabilitados por defecto, avisos anti-RENIEC/SIS, aislamiento Docker `0` puertos, WCAG 2.2 AA (`0` infracciones aplicables). |

---

## Residual Risks & Constraints

1. **Variaciones futuras del proveedor externo API Perú**: al no ejecutarse llamadas reales en `SPEC-011`, cualquier cambio comercial o de contrato en producción requerirá verificación previa contra documentación primaria y autorización independiente antes de habilitar `sandbox` o `live`.
2. **Retiro visual de datos ya leídos por el operador**: la invalidación en servidor (`<= 5 min`, consumo único) y limpieza automática del estado React impiden el uso posterior del resultado, pero no pueden borrar información ya observada visualmente por el usuario.
3. **Presupuesto mensual de CI**: al implementar código en fases futuras, el job ligero `dni-adapter-checks` (~30–45 s) y las pruebas de integración deben ejecutarse de forma consolidada sin pushes especulativos para respetar la cuota mensual disponible.
