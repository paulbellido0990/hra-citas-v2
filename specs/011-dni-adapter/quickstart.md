# Quickstart & Validation Guide: SPEC-011 (Adaptador de Consulta Autorizada de DNI)

**Branch**: `011-dni-adapter` | **Date**: 2026-12-09 (Remediación `OBS-011-11`) | **Plan**: [plan.md](./plan.md) | **Spec**: [spec.md](./spec.md)

> **Frontera estricta**: Toda validación en desarrollo local, pruebas automatizadas, CI y demostración opera exclusivamente en modo **`stub` local determinista** sobre el rango sintético `^9[0-9]{7}$` (`91000001`–`91999999`), con `0` llamadas externas reales, `0` DNI reales, `$0` en créditos externos y sin modificar el stack personal (`docker/docker-compose.yml`). `sandbox` externo y proveedor real permanecen deshabilitados. `SPEC-009` permanece abierta (`103/119`, `SC-005 NO ACREDITADO`) y `SPEC-010` cerrada (`34/34`).

---

## 1. Prerrequisitos y Laboratorio Aislado

- Node.js 24 LTS + npm 10+ (`apps/api`, `apps/web`).
- Python 3.12 LTS con entorno virtual aislado (`services/dni-adapter/.venv`, no versionado).
- Docker Engine + Docker Compose v2 con proyecto aislado (`-p hra-spec011-dev` / `-p hra-spec011-ci`, sin tocar `hra-citas-v2-local-postgres-1` ni `hra-citas-v2-local-mailpit-1`).
- Archivo de entorno sintético fuera de Git conforme a [internal-fastapi-contract.md §4](./contracts/internal-fastapi-contract.md):
  - `DNI_ADAPTER_MODE=stub`
  - `DNI_ADAPTER_BASE_URL=http://dni-adapter:8000` (o `http://127.0.0.1:18000` en prueba local aislada)
  - `DNI_ADAPTER_INTERNAL_SECRET` (`>= 32` chars sintéticos)
  - `DNI_PROVENANCE_SEAL_KEY` (`64` hex minúscula sintético, distinto de `REPORT_SEAL_KEY`)
  - `DNI_ADAPTER_DAILY_QUOTA=100`, `DNI_ADAPTER_ABUSE_THRESHOLD=11`, `DNI_ADAPTER_MAX_CONCURRENCY=8`, `DNI_ADAPTER_TIMEOUT_MS=3500`

---

## 2. Validación Local y en CI (Comandos Planificados para Implementación)

### 2.1 Servicio Auxiliar FastAPI (`services/dni-adapter`)

```bash
# Instalación reproducible con hashes verificados en entorno virtual aislado
python3.12 -m venv services/dni-adapter/.venv
services/dni-adapter/.venv/bin/pip install --require-hashes -r services/dni-adapter/requirements.lock

# Lint y pruebas unitarias + transporte controlado (httpx.MockTransport, 0 llamadas reales)
services/dni-adapter/.venv/bin/ruff check services/dni-adapter
services/dni-adapter/.venv/bin/pytest services/dni-adapter/tests -v
```

**Resultados esperados**:
- Rechazo `401` ante firma HMAC inválida, timestamp fuera de `±30 s` y replay concurrente de `X-Hra-Internal-Nonce`; fallo cerrado `503` al alcanzar capacidad `4096`.
- `ApiPeruDniClient` con `httpx.MockTransport` (contrato `.pe` exacto `OBS-011-13`): `200` con `success === true` y `data.numero === solicitado`, `HTTP 404` ambiguo → `502 PROVIDER_AUTH_OR_CONFIG_ERROR`, `429` → `429 PROVIDER_QUOTA_EXCEEDED`, timeout absoluto `> 3.0 s` → `504 PROVIDER_TIMEOUT` (`0` reintentos).
- Cuarentena monotónica de arranque `65 s` (`503 INTERNAL_STARTUP_QUARANTINE`) verificada con reloj inyectado sin esperas reales; `sandbox`/`live` rechazados al arranque en **todos** los entornos ejecutables (`OBS-011-18`).

### 2.2 Migraciones Aditivas (`0023` y `0024`) e Integración Real Express ↔ FastAPI

```bash
# Aplicar migraciones sobre base de pruebas aislada (instalación limpia y upgrade poblado)
npm run db:migrate --workspace apps/api

# Pruebas unitarias e integración real Express (api-1, api-2) <-> FastAPI stub + PostgreSQL
npx --workspace apps/api vitest run --project unit tests/unit/dni-provenance-and-config.unit.test.ts
npx --workspace apps/api vitest run --project api tests/integration/dni-lookup-express-fastapi.test.ts
```

**Resultados esperados**:
- `0001–0022` intactas; `0023` (enums) y `0024` (constraints `CHECK` + `dni_adapter_daily_quota`, `dni_lookup_attestations`, `dni_provenance_consumptions`) aplican limpiamente.
- `ADMISION_HRA` con MFA + permiso `hospital_record:dni_adapter_lookup` + concesión individual + constancia puntual recibe `200 MATCHED` / `NOT_FOUND` con `Cache-Control: no-store`, sin eco de DNI y auditoría minimizada; intentos `1..10` admitidos, intento `11` bloqueado `15 min` entre `api-1` y `api-2`; cuota `100`/día UTC atómica (fail-closed ante discrepancia de `daily_limit`); revocación concurrente y fallo de auditoría fallan cerrado sin entregar datos; `0` transacciones SQL abiertas durante I/O (`pg_stat_activity`); consumo único + replay idempotente en `RF-009`/`RF-013` y `400 PROVENANCE_NAME_MISMATCH` si se edita el nombre con recibo adjunto.

### 2.3 Topología Docker (`identity_net`), E2E/WCAG 2.2 AA y Stop/Clean

```bash
# Suite de topología Docker aislada (red identity_net internal: true, conectividad negativa, caída de dni-adapter)
npx --workspace apps/api vitest run --config vitest.topology.config.ts tests/topology/spec011-dni-topology.test.ts

# E2E y WCAG 2.2 AA (escritorio, 360 CSS px, reflujo 320 CSS px)
npx --workspace apps/web playwright test tests/e2e/spec011-dni-adapter.spec.ts

# Stop/Clean garantizado (verificar 0 huérfanos y servicios personales intactos)
docker compose -p hra-spec011-dev -f docker/docker-compose.deploy.yml --env-file .env.spec011.local down -v --remove-orphans
```

**Resultados esperados**:
- Sondas negativas desde `dni-adapter` confirman inalcanzabilidad hacia `postgres:5432`, `redis:6379` y egress externo; `0` puertos publicados en `dni-adapter`; Express arranca y opera citas/portal/registro manual con `dni-adapter` detenido.
- `0` infracciones automatizadas WCAG 2.2 AA aplicables, teclado completo y limpieza de estado React + `POST .../dni-lookup/invalidate` al cambiar DNI o vencer `5 min`.
- Servicios personales (`hra-citas-v2-local-postgres-1`, `hra-citas-v2-local-mailpit-1`) intactos y saludables.
