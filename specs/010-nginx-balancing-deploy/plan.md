# Implementation Plan: Proxy Inverso, Balanceo de Carga y Despliegue Reproducible (SPEC-010)

**Branch**: `010-nginx-balancing-deploy` | **Date**: 2026-12-08 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/010-nginx-balancing-deploy/spec.md`

## Summary

Implementar la topología de borde y despliegue reproducible de HRA Citas V2 con **NGINX Open Source** sirviendo el frontend compilado (`apps/web`) y balanceando sin afinidad (`least_conn`, HTTP/1.1 `keepalive`, supervisor de readiness real `/ready` con re-resolución DNS ante reinicios/cambios de IP y `proxy_next_upstream off` para toda escritura sin ocultar `RESOURCE_BUSY`/`REPORT_BUSY`) hacia **dos réplicas sin estado de `apps/api`**, respaldadas por **PostgreSQL 16** y **Redis 8.12.0** (digest fijado) en una red interna aislada (`data_net` `internal: true`). Se incorporan seguridad de borde (perfiles HTTP y TLS 1.2/1.3, encabezados confiables anti-suplantación `X-Forwarded-For: $remote_addr` + `TRUST_PROXY=172.28.10.10`, correlación segura, límites `64k`, cookies/CSRF/CORS en mismo origen), validación fail-closed de configuración externalizada, procedimiento automatizado y verificable de respaldo/restauración en destino aislado con rollback seguro (`RF-062`), pruebas deterministas de topología balanceada y **optimización prioritaria de CI/CD desde los primeros bloques** (separación de proyectos Vitest sin duplicar unit tests, jobs paralelos en `ubuntu-latest`, caché `k6`/Playwright y cancelación de concurrencia; metas de *wall time* y *minutos facturables* pendientes de medición real en CI). `SPEC-009` permanece formalmente abierta (`103/119`, `16` tareas diferidas, `SC-005 NO ACREDITADO`).

## Technical Context

**Language/Version**: TypeScript 5.8 / Node.js 24 LTS (`apps/api`, `apps/web`), NGINX `1.27-alpine`, Bash / PowerShell 5.1+ (scripts de validación y `RF-062`), Docker Compose v2.

**Primary Dependencies**: Express (monolito modular sin estado), React 19 + Vite (activos estáticos servidos por NGINX), Prisma 7, PostgreSQL `16-alpine`, Redis `8.12.0@sha256:56a1737794e36c3ebe8a4544a8ab421af3ab1a6488fb2238aec228c404933fed`, Vitest, Playwright Chromium, `k6 v2.4.0`.

**Storage**: PostgreSQL 16 (`max_connections=80`, migraciones `0001–0022` intactas — **cero nuevas migraciones en SPEC-010**) + Redis 8.12.0 auxiliar (caché/coordinación tolerante a caída).

**Testing**: Vitest (`tests/unit`, `tests/contract`, `tests/integration`, `spec009-isolated`, más nueva suite de topología `SPEC-010`), Playwright Chromium (47 E2E + WCAG 2.2 AA, incluyendo verificación a través del borde NGINX) y pruebas automatizadas de respaldo/restauración `RF-062`.

**Target Platform**: Linux (contenedores Docker en despliegue y CI `ubuntu-latest`) con compatibilidad de invocación local desde Windows/PowerShell y WSL2.

**Project Type**: Web application (monorepo `apps/api` + `apps/web` + capa de despliegue `docker/` + scripts operativos `scripts/deploy/`).

**Performance Goals**: Distribución balanceada entre 2 réplicas (`SC-001`), exclusión por failover vía `/ready` en `< 10 s` (`SC-002`), `100` contendientes por `1` cupo con `1 × 201 + 99 × 409` y `0` duplicaciones (`SC-003`), arranque reproducible desde cero `< 5 min` (`SC-005`); metas hipotéticas de CI/CD (`fast-checks` ~2–3 min, *wall time* integral ~18–22 min) y control de *minutos facturables* a medir antes de acreditar (`SC-008`). *(Capacidad objetivo `2000` usuarios permanece en frontera `SPEC-009/SC-005` diferida a laboratorio dedicado.)*

**Constraints**: Cero secretos en repositorio; únicamente datos sintéticos; cero puertos expuestos en `api-1`, `api-2`, `postgres`, `redis`; `proxy_next_upstream off` en toda escritura y `proxy_intercept_errors off` (no ocultar `RESOURCE_BUSY`/`REPORT_BUSY`); prohibido `TRUST_PROXY=true`; sin NGINX Plus ni dependencias pagas; cero nuevas migraciones SQL; cero reducción de cobertura CI/CD ni duplicación de unit tests; sin habilitar gastos adicionales no autorizados; preservación intacta de servicios personales locales (`docker/docker-compose.yml`).

**Scale/Scope**: 6 servicios en `docker/docker-compose.deploy.yml` (`nginx`, `api-1`, `api-2`, `migrate`, `postgres`, `redis`), 2 perfiles (`http` y `tls`), 16 requisitos funcionales (`FR-001`–`FR-016`), 8 criterios de éxito (`SC-001`–`SC-008`) y cobertura explícita de `RF-062`.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principio Constitucional | Evaluación Pre-Diseño (Phase 0) | Evaluación Post-Diseño (Phase 1) |
| :--- | :--- | :--- |
| **I. Alcance HRA, Datos Sintéticos y Asistencia Administrativa** | PASS — Solo infraestructura de borde/despliegue del HRA; exige `SYNTHETIC_DATA_ONLY=true` y datos sintéticos en pruebas y respaldos `RF-062`. | PASS — `data-model.md` y `quickstart.md` imponen verificación `syntheticOnly: true` y prohíben datos reales. |
| **II. Monolito Modular, Autoridad Única y Evolución Progresiva** | PASS — Express conserva negocio/autorización/transacciones en 2 réplicas sin estado; PostgreSQL sigue siendo única verdad; NGINX se incorpora progresivamente como proxy/balanceador. | PASS — `nginx` no accede a `data_net` (`postgres`/`redis`); ninguna regla de negocio migra a NGINX. |
| **III. SDD e Incrementos Atómicos** | PASS — Flujo nativo Spec Kit en rama dedicada `010-nginx-balancing-deploy` desde `main` (`c0ebfd3`). | PASS — Artefactos `spec.md`, `research.md`, `data-model.md`, `contracts/`, `quickstart.md`, `plan.md` trazables y listos para `$speckit-tasks`. |
| **IV. Seguridad por Diseño, Privacidad e Integridad Transaccional** | PASS — Aislamiento de red, `TRUST_PROXY` por IP exacta, anti-suplantación `X-Forwarded-For`, TLS 1.2/1.3, sin secretos en Git, prohibición de reintentos no idempotentes. | PASS — `contracts/edge-and-deploy.md` fija headers, límites `64k`, respuestas sanitizadas, fail-closed en `validate-env` y atomicidad `--single-transaction` en `RF-062`. |
| **V. Simplicidad, Soluciones Maduras y Cero Redundancia** | PASS — NGINX `1.27-alpine`, Docker Compose v2, `pg_dump`/`pg_restore` estándar; sin Kubernetes, Kafka ni NGINX Plus. | PASS — Estáticos de React servidos directamente por NGINX (sin contenedor Node adicional); sin nueva migración ni abstracciones especulativas. |
| **VI. Calidad Verificable, Accesibilidad, CI/CD y Cumplimiento Académico** | PASS — Pruebas deterministas de topología, preservación WCAG 2.2 AA, cobertura de `RF-062` y optimización de CI/CD con 100% cobertura y `$0` costo extra. | PASS — Plan CI/CD conserva todos los checks de `spec009-ci-scope.unit.test.ts`, `F-006` (`spec009-isolated`) y los 47 E2E/WCAG. |
| **VII. Criterios Estables y Revisiones Proporcionales al Riesgo** | PASS — Área clasificada como **alto riesgo** (balanceo NGINX/réplicas, frontera seguridad/red); exige revisión exhaustiva y pruebas de regresión completas. | PASS — Criterios `SC-001`–`SC-008` inalterados; frontera `SPEC-009/SC-005` preservada explícitamente. |

**Resultado de Puerta Constitucional**: **PASS** (0 violaciones).

## Project Structure

### Documentation (this feature)

```text
specs/010-nginx-balancing-deploy/
├── plan.md                         # Este archivo ($speckit-plan)
├── research.md                     # Decisiones arquitectónicas y diagnóstico CI/CD (Phase 0)
├── data-model.md                   # Entidades de topología, configuración, RF-062 y evidencia (Phase 1)
├── quickstart.md                   # Guía reproducible de validación y limpieza (Phase 1)
├── contracts/
│   └── edge-and-deploy.md          # Contratos de borde NGINX, seguridad, CLI RF-062 y CI/CD (Phase 1)
├── checklists/
│   └── requirements.md             # Checklist de calidad de especificación (16/16 PASS)
└── tasks.md                        # Salida futura de $speckit-tasks (NO creado en plan)
```

### Source Code & Deployment Layout (repository root)

```text
docker/
├── docker-compose.yml              # Intacto (servicios locales de desarrollo personal)
├── docker-compose.spec009-test.yml # Intacto (harness SPEC-009)
├── docker-compose.deploy.yml       # NUEVO: topología balanceada SPEC-010 (edge_net + data_net internal)
├── .env.deploy.example             # NUEVO: plantilla externalizada sin secretos
├── api/
│   └── Dockerfile                  # NUEVO: build multi-stage Node 24 LTS para apps/api (sin estado)
├── nginx/
│   ├── Dockerfile                  # NUEVO: build multi-stage (apps/web + nginx:1.27-alpine)
│   ├── entrypoint.sh               # NUEVO: arranque coordinado de readiness-watcher + NGINX
│   ├── readiness-watcher.sh        # NUEVO: probe POSIX /ready + DNS dinámico + reload atómico
│   ├── nginx.conf                  # NUEVO: configuración base (server_tokens off, logs JSON, upstream)
│   └── templates/
│       ├── http.conf.template      # NUEVO: perfil HTTP reproducible (local/CI)
│       └── tls.conf.template       # NUEVO: perfil TLS 1.2/1.3 + HSTS + redirect 301

scripts/
└── deploy/
    ├── validate-env.sh             # NUEVO: validación fail-closed de entorno (Linux/CI)
    ├── validate-env.ps1            # NUEVO: envoltorio/validación Windows PowerShell
    ├── backup-db.sh                # NUEVO: respaldo RF-062 (pg_dump custom + SHA-256 + manifiesto)
    ├── restore-db.sh               # NUEVO: restauración verificable RF-062 (--single-transaction)
    └── db-backup-restore.ps1       # NUEVO: envoltorio operativo Windows para RF-062

apps/api/tests/
├── unit/
│   ├── spec009-ci-scope.unit.test.ts      # Existente (preservar compatibilidad estricta)
│   └── spec010-deploy-config.unit.test.ts # NUEVO: validación estática de NGINX, Compose, env y CI
└── topology/
    └── spec010-topology.test.ts           # NUEVO: aislado de --project api; corre contra docker-compose.deploy.yml
                                           #        (distribución 2 réplicas, /ready failover <10s, 100 contendientes,
                                           #        anti-suplantación XFF, headers, aislamiento y RF-062)

.github/workflows/
└── ci.yml                          # OPTIMIZADO: jobs paralelos + sharding api + caché k6/Playwright + spec010-topology
```

**Structure Decision**: Se adopta la estructura existente del monorepo (`apps/api`, `apps/web`, `docker/`, `scripts/`, `.github/workflows/`) agregando únicamente un archivo de despliegue aislado (`docker/docker-compose.deploy.yml`), imágenes multi-stage dedicadas (`docker/api/`, `docker/nginx/`) y scripts operativos bajo `scripts/deploy/`. No se modifica `docker/docker-compose.yml` ni ninguna migración de PostgreSQL (`0001–0022`).

## Architecture & Implementation Phases

### Fase A (Prioritaria) — Optimización CI/CD y Separación Vitest sin Duplicación (`FR-016`, `SC-008`)
1. Separar `apps/api/vitest.config.ts` en 3 proyectos (`unit`, `api`, `spec009-isolated`) sin duplicar `tests/unit/**` entre `fast-checks` y `api-regression`, preservando `F-006` (`fileParallelism: false, maxWorkers: 1` en `spec009-isolated`) y paridad de `npm test` local.
2. Refactorizar `.github/workflows/ci.yml` en paralelo (`fast-checks`, `api-regression` sharded `1/2`–`2/2` con migraciones + seed idempotente, `spec009-isolated` con `k6` cacheado + SHA-256 + `DA-01` + `I4`, `web-e2e-wcag` con Playwright cacheado, `ci-summary`), manteniendo intactos `spec009-ci-scope.unit.test.ts` e `intensive-campaign-manual`. Medir *wall time* y *minutos facturables* reales antes de declarar acreditado `SC-008`.

### Fase B — Imágenes, Topología NGINX, Readiness Real `/ready` y Aislamiento (`FR-001`–`FR-004`, `FR-009`–`FR-011`)
1. Crear `docker/api/Dockerfile`, `docker/nginx/Dockerfile`, `docker/nginx/entrypoint.sh` y `docker/nginx/readiness-watcher.sh` (probe real `GET /ready` cada `2 s` con re-resolución DNS interna ante reinicios/cambios de IP + actualización atómica de `upstream-active.inc` + `nginx -t && nginx -s reload`).
2. Crear `docker/docker-compose.deploy.yml` (`edge_net` `172.28.10.0/24` + `data_net` `internal: true`), `docker/.env.deploy.example` y `scripts/deploy/validate-env.{sh,ps1}` fail-closed.

### Fase C — Balanceo Seguro, Preservación de Contratos y Seguridad de Borde (`FR-005`–`FR-008`, `FR-013`)
1. Configurar `least_conn` + `keepalive 32`, `proxy_intercept_errors off` (no ocultar `RESOURCE_BUSY`/`REPORT_BUSY` ni `4xx`/`5xx` de Express), `proxy_next_upstream off` para toda escritura (`POST`/`PUT`/`PATCH`/`DELETE`) y `proxy_next_upstream error timeout http_502 http_504` (sin `http_503`) para solo lectura.
2. Implementar endurecimiento de borde (`server_tokens off`, `64k`, `X-Forwarded-For $remote_addr`, `X-Correlation-Id` validado/generado, perfiles HTTP y TLS 1.2/1.3, cookies/CSRF/CORS en mismo origen, bloqueo público de `/health` y `/ready`).

### Fase D — Respaldo y Restauración Verificable `RF-062` con Destino Aislado y Rollback (`FR-012`)
1. Implementar `scripts/deploy/backup-db.sh` (snapshot consistente `pg_dump --format=custom` + `SHA-256` + `pg_restore --list` + manifiesto JSON).
2. Implementar `scripts/deploy/restore-db.sh` (patrón *stage-verify-swap*: pre-validación → restauración en base temporal `hra_restore_staging_<id>` → verificación de `_prisma_migrations`, FKs y conteos → *swap* con base de rollback `hra_rollback_<id>` → verificación `/ready` y rollback automático ante fallo) y envoltorio `scripts/deploy/db-backup-restore.ps1`.

### Fase E — Suite Automatizada SPEC-010, Integración en `ci.yml` y Verificación Integral (`FR-014`–`FR-015`, `SC-001`–`SC-008`)
1. Integrar job `spec010-topology` en `.github/workflows/ci.yml` con limpieza `down -v` en `always()`.
2. Ejecutar `spec010-deploy-config.unit.test.ts`, `spec010-topology.test.ts` (incluyendo reinicio/cambio de IP, preservación `RESOURCE_BUSY`/`REPORT_BUSY`, no reintentos de escrituras y rollback de `RF-062`) y validación E2E/WCAG 2.2 AA a través de NGINX.
3. Registrar tiempos reales (*wall time* y *minutos facturables*), cobertura íntegra y frontera abierta de `SPEC-009` (`103/119`, `16` tareas diferidas, `SC-005 NO ACREDITADO`).

## Complexity Tracking

*No existen violaciones a la Constitución v1.0.0; no se requieren excepciones ni complejidad adicional justificada.*
