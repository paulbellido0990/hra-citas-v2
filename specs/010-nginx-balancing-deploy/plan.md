# Implementation Plan: Proxy Inverso, Balanceo de Carga y Despliegue Reproducible (SPEC-010)

**Branch**: `010-nginx-balancing-deploy` | **Date**: 2026-12-08 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/010-nginx-balancing-deploy/spec.md`

## Summary

Implementar la topología de borde y despliegue reproducible de HRA Citas V2 con **NGINX** sirviendo el frontend compilado (`apps/web`) y balanceando sin afinidad (`least_conn`, HTTP/1.1 `keepalive`, `proxy_next_upstream` sin `non_idempotent`) hacia **dos réplicas sin estado de `apps/api`**, respaldadas por **PostgreSQL 16** y **Redis 8.12.0** (digest fijado) en una red interna aislada (`data_net` `internal: true`). Se incorporan seguridad de borde (perfiles HTTP y TLS 1.2/1.3, encabezados confiables anti-suplantación `X-Forwarded-For: $remote_addr` + `TRUST_PROXY=172.28.10.10`, límites `64k`, cookies/CSRF/CORS en mismo origen), validación fail-closed de configuración externalizada, procedimiento automatizado y verificable de respaldo/restauración (`RF-062`), pruebas deterministas de topología balanceada y **optimización prioritaria de CI/CD** (paralelización en `ubuntu-latest` + caché de `k6` y Playwright + cancelación de concurrencia) para reducir el tiempo de muro de ~58 min a ~18–22 min sin eliminar cobertura ni incrementar costos. `SPEC-009` permanece formalmente abierta (`103/119`, `16` tareas diferidas, `SC-005 NO ACREDITADO`).

## Technical Context

**Language/Version**: TypeScript 5.8 / Node.js 24 LTS (`apps/api`, `apps/web`), NGINX `1.27-alpine`, Bash / PowerShell 5.1+ (scripts de validación y `RF-062`), Docker Compose v2.

**Primary Dependencies**: Express (monolito modular sin estado), React 19 + Vite (activos estáticos servidos por NGINX), Prisma 7, PostgreSQL `16-alpine`, Redis `8.12.0@sha256:56a1737794e36c3ebe8a4544a8ab421af3ab1a6488fb2238aec228c404933fed`, Vitest, Playwright Chromium, `k6 v2.4.0`.

**Storage**: PostgreSQL 16 (`max_connections=80`, migraciones `0001–0022` intactas — **cero nuevas migraciones en SPEC-010**) + Redis 8.12.0 auxiliar (caché/coordinación tolerante a caída).

**Testing**: Vitest (`tests/unit`, `tests/contract`, `tests/integration`, `spec009-isolated`, más nueva suite de topología `SPEC-010`), Playwright Chromium (47 E2E + WCAG 2.2 AA, incluyendo verificación a través del borde NGINX) y pruebas automatizadas de respaldo/restauración `RF-062`.

**Target Platform**: Linux (contenedores Docker en despliegue y CI `ubuntu-latest`) con compatibilidad de invocación local desde Windows/PowerShell y WSL2.

**Project Type**: Web application (monorepo `apps/api` + `apps/web` + capa de despliegue `docker/` + scripts operativos `scripts/deploy/`).

**Performance Goals**: Distribución balanceada entre 2 réplicas (`SC-001`), exclusión por failover en `< 10 s` (`SC-002`), `100` contendientes por `1` cupo con `1 × 201 + 99 × 409` y `0` duplicaciones (`SC-003`), arranque reproducible desde cero `< 5 min` (`SC-005`), retroalimentación rápida de CI en `~2–3 min` y CI integral en `~18–22 min` (`SC-008`). *(Capacidad objetivo `2000` usuarios permanece en frontera `SPEC-009/SC-005` diferida a laboratorio dedicado.)*

**Constraints**: Cero secretos en repositorio; únicamente datos sintéticos; cero puertos expuestos en `api-1`, `api-2`, `postgres`, `redis`; prohibido `proxy_next_upstream ... non_idempotent`; prohibido `TRUST_PROXY=true`; cero nuevas migraciones SQL; cero reducción de cobertura CI/CD; `$0` de gasto adicional no autorizado; preservación intacta de servicios personales locales (`docker/docker-compose.yml`).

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
└── nginx/
    ├── Dockerfile                  # NUEVO: build multi-stage (apps/web + nginx:1.27-alpine)
    ├── nginx.conf                  # NUEVO: configuración base (server_tokens off, logs JSON, upstream)
    └── templates/
        ├── http.conf.template      # NUEVO: perfil HTTP reproducible (local/CI)
        └── tls.conf.template       # NUEVO: perfil TLS 1.2/1.3 + HSTS + redirect 301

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
└── integration/
    └── spec010-topology.test.ts           # NUEVO: distribución 2 réplicas, failover <10s, 100 contendientes,
                                           #        anti-suplantación XFF, headers, aislamiento y RF-062

.github/workflows/
└── ci.yml                          # OPTIMIZADO: jobs paralelos + sharding api + caché k6/Playwright + spec010-topology
```

**Structure Decision**: Se adopta la estructura existente del monorepo (`apps/api`, `apps/web`, `docker/`, `scripts/`, `.github/workflows/`) agregando únicamente un archivo de despliegue aislado (`docker/docker-compose.deploy.yml`), imágenes multi-stage dedicadas (`docker/api/`, `docker/nginx/`) y scripts operativos bajo `scripts/deploy/`. No se modifica `docker/docker-compose.yml` ni ninguna migración de PostgreSQL (`0001–0022`).

## Architecture & Implementation Phases

### Fase A — Imágenes, Topología NGINX y Aislamiento de Red (`FR-001`–`FR-003`, `FR-009`–`FR-011`)
1. Crear `docker/api/Dockerfile` (multi-stage Node 24 LTS, `npm ci`, `prisma generate`, compilación TS, usuario no-root en runtime, sin devDependencies ni `.env` embebido).
2. Crear `docker/nginx/Dockerfile` (stage 1 compila `apps/web` con `VITE_API_BASE_URL=/api/v1`; stage 2 copia `dist/` a `nginx:1.27-alpine` con plantillas `http.conf.template` y `tls.conf.template`).
3. Crear `docker/docker-compose.deploy.yml` con:
   - `edge_net` (`172.28.10.0/24`, `nginx` en `172.28.10.10`) y `data_net` (`internal: true`).
   - `postgres` (`max_connections=80`, sin puertos al host), `redis` (digest fijado de SPEC-009, sin puertos al host), `migrate` (efímero `prisma migrate deploy`), `api-1` y `api-2` (sin puertos al host, `healthcheck` real sobre `/ready`, `TRUST_PROXY=172.28.10.10`), y `nginx` como único punto expuesto.
4. Crear `docker/.env.deploy.example` y `scripts/deploy/validate-env.{sh,ps1}` (fail-closed, sin fugas de secretos).

### Fase B — Balanceo sin Afinidad, Failover, Seguridad de Borde y Preservación de Contratos (`FR-004`–`FR-008`, `FR-013`)
1. Configurar `upstream hra_api_upstream` (`least_conn`, `keepalive 32`, `max_fails=2 fail_timeout=5s`) y `proxy_next_upstream error timeout http_502 http_503 http_504` **sin** `non_idempotent`, con timeouts acotados (`2s`/`10s`/`15s`).
2. Implementar endurecimiento de borde: `server_tokens off`, `client_max_body_size 64k` en `/api/`, cabeceras de seguridad en web, preservación de `helmet`/`Cache-Control: no-store` en API, sobrescritura estricta `X-Forwarded-For $remote_addr` y `X-Correlation-Id $request_id`, bloqueo público de `/health` y `/ready`, y respuestas sanitizadas `413`/`502`/`503`/`504`.
3. Verificar compatibilidad total de cookies de sesión, CSRF (`WEB_BASE_URL` = origen NGINX), CORS y antiabuso PostgreSQL (`req.ip`) entre `api-1` y `api-2` sin afinidad.

### Fase C — Respaldo y Restauración Verificable `RF-062` (`FR-012`)
1. Implementar `scripts/deploy/backup-db.sh` (`pg_dump --format=custom`, `SHA-256`, `pg_restore --list`, manifiesto JSON con `latestMigration`, `tableCounts` y `syntheticOnly: true`).
2. Implementar `scripts/deploy/restore-db.sh` (verificación fail-closed de `SHA-256`, estructura y `syntheticOnly` antes de tocar la BD; restauración `--clean --if-exists --single-transaction --exit-on-error`; comprobación post-restauración de conteos, integridad referencial y `/ready` de ambas réplicas).
3. Proveer envoltorio `scripts/deploy/db-backup-restore.ps1` para operadores en Windows.

### Fase D — Optimización Prioritaria de CI/CD (`FR-016`, `SC-008`)
1. Actualizar `.github/workflows/ci.yml` preservando 100% de invariantes de `spec009-ci-scope.unit.test.ts` y `intensive-campaign-manual`:
   - `concurrency` con `cancel-in-progress` en ramas distintas de `main`.
   - **`fast-checks`** (~2–3 min): `lint`, `typecheck`, `build`, `docker compose config -q` y pruebas unitarias (`tests/unit/**`).
   - **`api-regression`** (matrix `shard: [1, 2]`, paralelo, ~12–15 min): `--project api --shard=${{ matrix.shard }}/2` con servicios PostgreSQL + Redis (digest fijado) + Mailpit propios por shard.
   - **`spec009-isolated`** (paralelo, ~15–18 min): `k6 v2.4.0` cacheado (con `sha256sum -c`) + `DA-01` + `--project spec009-isolated` (`fileParallelism: false, maxWorkers: 1`, preserva `F-006`).
   - **`web-e2e-wcag`** (paralelo, ~3–4 min): Playwright Chromium cacheado (`actions/cache@v4`) + `npm run test:e2e` (47 pruebas).
   - **`spec010-topology`** (paralelo, ~4–6 min): pruebas automatizadas de topología NGINX + `RF-062` con limpieza `down -v` garantizada en `always()`.
   - **`ci-summary`**: agregador final determinista.
2. **Validación**: comprobar que ningún test existente se omite, que `spec009-ci-scope.unit.test.ts` pasa sin relajarse y que el tiempo de muro baja de ~58 min a ~18–22 min con `$0` de incremento de gasto.

### Fase E — Suite Automatizada SPEC-010 y Verificación Integral (`FR-014`–`FR-015`, `SC-001`–`SC-008`)
1. `apps/api/tests/unit/spec010-deploy-config.unit.test.ts`: pruebas estáticas de configuración NGINX (ausencia de `non_idempotent`, presencia de `server_tokens off`, `X-Forwarded-For $remote_addr`, `64k`), aislamiento en `docker-compose.deploy.yml`, validación `validate-env` y cobertura CI/CD.
2. `apps/api/tests/integration/spec010-topology.test.ts`: pruebas reales contra la topología levantada (distribución entre `api-1` y `api-2`, failover `< 10 s` + recuperación tras `/ready`, `100` contendientes `1 × 201 + 99 × 409`, anti-suplantación `X-Forwarded-For`, rechazo `413`, aislamiento de puertos, degradación controlada de Redis tras NGINX y ciclo completo + rechazo corrupto de `RF-062`).
3. Validación E2E/WCAG 2.2 AA del portal servido desde el borde NGINX.
4. Registro explícito de entorno y frontera `SPEC-009` (`SC-005 NO ACREDITADO`, 16 tareas diferidas intactas).

## Complexity Tracking

*No existen violaciones a la Constitución v1.0.0; no se requieren excepciones ni complejidad adicional justificada.*
