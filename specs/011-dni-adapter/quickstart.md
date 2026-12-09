# Quickstart & Validation Guide: SPEC-011 (Adaptador de Consulta Autorizada de DNI)

**Branch**: `011-dni-adapter` | **Date**: 2026-12-09 | **Plan**: [plan.md](./plan.md) | **Spec**: [spec.md](./spec.md)

> **Frontera estricta**: Toda validación local, en pruebas automatizadas, CI y demostración opera exclusivamente en modo **`stub` local determinista** sobre **datos sintéticos**, con `0` llamadas externas reales, `0` DNI reales y `$0` en créditos externos. `sandbox` externo y proveedor real permanecen deshabilitados por defecto. `SPEC-009` permanece abierta (`103/119`, `SC-005 NO ACREDITADO`) y `SPEC-010` cerrada (`34/34`).

---

## 1. Prerrequisitos (Fase de Implementación)

- Node.js 24 LTS + npm 10+ (`apps/api`, `apps/web`).
- Python 3.12 LTS (`services/dni-adapter/`).
- Docker Engine + Docker Compose v2 (preservando `docker/docker-compose.yml` personal).
- Variables externalizadas sintéticas conformes a [internal-fastapi-contract.md §4](./contracts/internal-fastapi-contract.md):
  - `DNI_ADAPTER_MODE=stub`
  - `DNI_ADAPTER_INTERNAL_SECRET` (>= 32 caracteres sintéticos, sin placeholders)
  - `DNI_PROVENANCE_SEAL_KEY` (64 hex en minúscula sintético, distinto de `REPORT_SEAL_KEY`)
  - `DNI_ADAPTER_DAILY_QUOTA=100`

---

## 2. Escenarios de Validación Reproducibles (Planificados)

### 2.1 Servicio Auxiliar FastAPI (`services/dni-adapter`)

1. Ejecutar pruebas unitarias y de transporte controlado (`pytest` sobre `stub_provider.py`, `internal_auth.py`, `normalizer.py` y `apiperu_provider.py` con `httpx.MockTransport`).
2. **Resultado esperado**:
   - Rechazo `401` ante firma HMAC ausente, alterada o timestamp fuera de ventana `±30 s`.
   - `ApiPeruDniClient` distingue `HTTP 404` con `code="document_not_found"` (`NOT_FOUND`) de `HTTP 404` HTML/vacío/auth (`502 PROVIDER_AUTH_OR_CONFIG_ERROR`), valida `data.numero === dni` y descarta campos excedentes.
   - `DNI_ADAPTER_MODE=sandbox|live` rechazado al arranque en entornos sintéticos.

### 2.2 Integración Real Express ↔ FastAPI + Dos Réplicas + PostgreSQL

1. Aplicar migración aditiva `0023_spec011_dni_adapter_governance` (confirmando `0001–0022` intactas).
2. Ejecutar suite de integración contra Express (`api-1` y `api-2`) + FastAPI `stub` + PostgreSQL real verificando:
   - Consulta autorizada `ADMISION_HRA` con MFA, permiso `hospital_record:dni_adapter_lookup`, concesión individual y constancia puntual → `200`, `Cache-Control: no-store`, proyección mínima sin eco de DNI, `ProvenanceReceipt` válido `<= 5 min` y auditoría minimizada sin PII.
   - Denegación previa de `PACIENTE`, `ADMIN_SEGURIDAD` sin concesión explícita, sin MFA o sin finalidad/constancia (`0` consumo de cuota).
   - Anti-abuso `10` intentos / `15 min` → bloqueo `15 min` coordinado entre `api-1` y `api-2`, sin afectar `RF-009`/`RF-013` ni `hospital_record_lookup`.
   - Cuota global `100`/día UTC contabilizada atómicamente antes de invocar (incluidos misses/errores/timeouts), fallo cerrado si falla control de cuota, `0` reintentos externos.
   - Revocación concurrente mediante barrera causal antes de Fase 3 → denegación sin entrega de datos; fallo de auditoría → fallo cerrado sin entrega.
   - `0` transacciones SQL abiertas durante el I/O hacia FastAPI (`pg_stat_activity`).
   - Consumo único de `ProvenanceReceipt` en `RF-009`/`RF-013`, rechazo de recibo expirado/reusado/manipulado e inmutabilidad de DNI y código de historia HRA.

### 2.3 Topología Docker, Aislamiento y Accesibilidad WCAG 2.2 AA

1. Levantar la topología con `dni-adapter` en `data_net` (`internal: true`):
   - `docker inspect` confirma `0` puertos publicados en `dni-adapter` y ausencia de credenciales PostgreSQL/Redis.
   - Con `dni-adapter` detenido, el portal del paciente, reservas y registro manual `RF-009` continúan operando normalmente.
2. Ejecutar pruebas Playwright E2E y `@axe-core/playwright` sobre la interfaz administrativa de consulta de DNI y transición al flujo manual:
   - `0` infracciones automatizadas WCAG 2.2 AA aplicables en escritorio, `360 CSS px` y reflujo `320 CSS px`, navegación completa por teclado y limpieza automática en memoria al cambiar DNI o expirar `5 min`.
3. Ejecutar Stop/Clean y verificar `0` contenedores/redes/volúmenes huérfanos y servicios personales intactos.
