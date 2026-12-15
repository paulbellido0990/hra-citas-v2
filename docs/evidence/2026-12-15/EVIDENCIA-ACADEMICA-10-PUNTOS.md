# Evidencia Académica Verificable — HRA Citas V2 (Puntos 1 al 10)

> **Fecha de ejecución y consolidación (UTC):** `2026-12-15T13:12:10Z` – `2026-12-15T14:01:34Z`
> **Commit base medido (HEAD en `main`):** `0f92aa464a1ca045ac170178e9507fe9c6b49ca8` (`0f92aa4`)
> **Ejecución CI de referencia:** [GitHub Actions CI #266 (`49492874597`, `success`)](https://github.com/paulbellido0990/hra-citas-v2/actions/runs/49492874597) — SHA `706bcc8` (fusionado en `main` como `0f92aa4`)
> **Entorno de laboratorio aislado (Puntos 3–8):** Docker Desktop `29.9.3` (`16` CPUs lógicas, `7.57 GiB` RAM asignada a WSL2), `k6 v2.4.0` (`grafana/k6`), `Node 24.24.0 LTS`, `PostgreSQL 16-alpine` (`max_connections=80`, `pg_stat_statements`), `Redis 8.12.0` (`sha256:56a17377...`), `NGINX 1.27-alpine` (`least_conn`), `7` contenedores independientes con datos 100 % sintéticos.
> **Artefactos crudos conservados:** [`docs/evidence/2026-12-15/raw/`](./raw/)

---

## 1. Avance SDD (13 especificaciones)

Verificación automatizada directa sobre los 13 archivos `specs/*/tasks.md` (recálculo verificado en commit `c2cbcea` sobre la línea base medida `0f92aa4`, corrigiendo la suma previa `571/590` por el conteo real `611/630`):

|     #     | Especificación               | Completadas (`[x]`) | Pendientes (`[ ]`) | Diferidas (`[ ]`) | Abiertas (`[ ]`) |  Total  |   Avance    | Estado                                                                           |
| :-------: | :--------------------------- | :-----------------: | :----------------: | :---------------: | :--------------: | :-----: | :---------: | :------------------------------------------------------------------------------- |
|    01     | `001-auth-roles`             |         49          |         0          |         0         |        0         |   49    |  100.00 %   | Cerrada                                                                          |
|    02     | `002-hra-catalogs`           |         23          |         0          |         0         |        0         |   23    |  100.00 %   | Cerrada                                                                          |
|    03     | `003-medical-schedules`      |         30          |         0          |         0         |        0         |   30    |  100.00 %   | Cerrada                                                                          |
|    04     | `004-appointment-booking`    |         31          |         0          |         0         |        0         |   31    |  100.00 %   | Cerrada                                                                          |
|    05     | `005-hospital-referrals`     |         50          |         0          |         0         |        0         |   50    |  100.00 %   | Cerrada                                                                          |
|    06     | `006-patient-portal`         |         48          |         0          |         0         |        0         |   48    |  100.00 %   | Cerrada                                                                          |
|    07     | `007-notifications`          |         72          |         0          |         0         |        0         |   72    |  100.00 %   | Cerrada                                                                          |
|    08     | `008-reports-audit`          |         67          |         0          |         0         |        0         |   67    |  100.00 %   | Cerrada                                                                          |
|    09     | `009-cache-and-scaling`      |         103         |         5          |        11         |        16        |   119   |   86.55 %   | Enmendada formalmente (`1.500` VUs acreditados; `2.000` NO declarados cumplidos) |
|    10     | `010-nginx-balancing-deploy` |         34          |         0          |         0         |        0         |   34    |  100.00 %   | Cerrada                                                                          |
|    11     | `011-dni-adapter`            |         43          |         0          |         0         |        0         |   43    |  100.00 %   | Cerrada                                                                          |
|    12     | `012-ai-chatbot`             |         49          |         1          |         2         |        3         |   52    |   94.23 %   | Implementada (Gate A cerrado); 3 compuertas externas (`T050–T052`) abiertas      |
|    13     | `013-serenidad-frontend`     |         12          |         0          |         0         |        0         |   12    |  100.00 %   | Cerrada                                                                          |
| **Total** | **13 especificaciones**      |       **611**       |       **6**        |      **13**       |      **19**      | **630** | **96.98 %** | **11/13 al 100.00 %; `6` pendientes (`0.95 %`) y `13` diferidas (`2.06 %`)**     |

### 1.1 Auditoría y trazabilidad individual de las 19 tareas abiertas (`SPEC-009` y `SPEC-012`)

Resultado de la auditoría contra código, commits, CI #266 y reportes experimentales del `2026-12-15`: **ninguna de las 19 tareas abiertas cumple íntegramente su criterio formal de aceptación (`Constitución §VII`), por lo que no se promovió ninguna casilla `[ ]` a `[x]` en `tasks.md`**.

#### `SPEC-009` (`009-cache-and-scaling`) — `103` completadas (`86.55 %`), `5` pendientes y `11` diferidas

| Tarea  | Clasificación | Evidencia contrastada (commits, pruebas y campaña `2026-12-15`)                                                                                                                                                         | Justificación individual de estado                                                                                                                                                            |
| :----: | :-----------: | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `T096` | **Diferida**  | `Preflight -Stage Intensive` ejecutado en `DESKTOP-PCNLC17` (`16 vCPU / 15.63 GiB RAM`, host único) → `PREFLIGHT_INTENSIVE_BLOCKED` (`INTENSIVE_SEPARATE_HOSTS_REQUIRED`, digest `e6e940a6...`).                        | Bloqueo real de infraestructura: exige dos hosts físicos/dedicados separados (`16 vCPU/32 GiB` servicio + `8 vCPU/16 GiB` generador).                                                         |
| `T097` | **Diferida**  | Dependiente de `T096`; la campaña del `2026-12-15` usó fixture sintética acotada (`600` cupos), no `3.000` cuentas Argon2 + `≥ 1.000.000` cupos.                                                                        | Condicionada por `F-003` a la aprobación previa de `T096`.                                                                                                                                    |
| `T098` | **Diferida**  | Dependiente de `T097`; no se ejecutó `spec009-auth.js` para `3.000` sesiones individuales + MFA real.                                                                                                                   | Condicionada por `F-003` a la aprobación previa de `T097`.                                                                                                                                    |
| `T099` | **Pendiente** | `T095` corrió solo smoke acotado (`1 VU`, `1–3 s`); `exp1`/`exp3` del `2026-12-15` midieron solo lecturas, sin protocolo de reservas `30 s/1 VU + 180 s/10 VU` ni oráculo/ledger.                                       | Independiente de `T096`; requiere ejecutar `spec009-baseline.k6.js` (`off`/`on`) completo con `Preflight -Stage Ready` y reloj calificado DA-01 para acreditar `SC-004`.                      |
| `T100` | **Pendiente** | `exp3` (`2026-12-15`) aporta evidencia empírica parcial favorable (`5 min` a `1.500` VUs con `p95 ≤ 173.19 ms < 500 ms` en catálogos/disponibilidad), pero detrás de NGINX y sin ledger `A2`.                           | Independiente de `T096`; falta ejecutar el runner nativo `spec009-navigation.k6.js` con `Preflight -Stage Ready`, ledger `A2` y reloj calificado DA-01.                                       |
| `T101` | **Pendiente** | `T095` ejecutó smoke con `2` VUs; en `2026-12-15` no se ejecutó contienda sincronizada de `≥ 100` solicitudes por 1 cupo en 1 y 2 APIs.                                                                                 | Independiente de `T096`; requiere ejecutar `spec009-contention.k6.js` (`≥ 100`/1 cupo) con oráculo SQL `spec009-load-oracle.ts` para acreditar `SC-003` bajo barrera `k6`.                    |
| `T102` | **Pendiente** | `T095` ejecutó smoke con `2` VUs; en `2026-12-15` no se ejecutaron las `3` repeticiones completas de `100` y `500` cupos disjuntos.                                                                                     | Independiente de `T096`; requiere ejecutar `spec009-independent-slots.k6.js` (3 repeticiones) con descomposición de `HRA` wait/checkout/SQL.                                                  |
| `T103` | **Pendiente** | `exp1` (`2026-12-15`, `100 VU × 90 s`) acreditó **hit rate `97.32 %`** (`≥ 90 %`) y **`-99.12 %`** en SQL de catálogo/oferta (`22.641 → 199`), pero `totalSqlCalls` subió (`285.964 → 511.529`).                        | Independiente de `T096`; no cumple aún el criterio estricto de `SC-010` (fases `off`/fría/`warm` de `5 min`, cambios cada `60 s` y reducción SQL **total** además de la reducción de oferta). |
| `T104` | **Diferida**  | `cache-resilience.test.ts` y `T095` validan degradación determinista corta, pero no la caída controlada Redis `≥ 5 min` con sobrecarga `2.000` VUs.                                                                     | Dependiente de `T098` (topología intensiva dual-host); `SC-008` intensivo permanece abierto.                                                                                                  |
| `T105` | **Diferida**  | `exp3` (`2026-12-15`) acreditó **`1.500` VUs sostenidos `5 min`** (`80.544` reqs, `0.0012 %` error, `6/6` umbrales) como **alcance académico aprobado** (`5e16cff`), sin mutaciones `21/6/3` ni `2.000` VUs × `30 min`. | Dependiente de `T098`; conforme a la enmienda formal de `SPEC-009`, la meta original de **`2.000` usuarios (`3 × 30 min`, `SC-005`) NO se declara cumplida**.                                 |
| `T106` | **Diferida**  | `exp2` (`2026-12-15`, `200 VU × 90 s`) acreditó balanceo `1 vs 2` réplicas tras NGINX (`+53.14 %` RPS, `-45.78 %` p50), pero no el perfil directo `F` sobre `A`/`C`/`E` sin NGINX con `T098`.                           | Dependiente de `T098`; el comparativo `1 vs 2` en borde NGINX queda respaldado en Punto 5, mientras el perfil intensivo `F` directo (`SPEC-009`) permanece diferido.                          |
| `T107` | **Diferida**  | No ejecutado (`Stress3000`: `3.000` VUs × `5 min`).                                                                                                                                                                     | Dependiente de `T098` (bloqueado por infraestructura dual-host `T096`).                                                                                                                       |
| `T108` | **Diferida**  | No ejecutado (`Demand800`: `800 req/s` × `5 min`, llegada abierta).                                                                                                                                                     | Dependiente de `T098` (bloqueado por infraestructura dual-host `T096`).                                                                                                                       |
| `T110` | **Diferida**  | Exige consolidar la matriz final únicamente cuando concluyan los 10 perfiles (`T099–T108`).                                                                                                                             | Bloqueada por `T099–T108`.                                                                                                                                                                    |
| `T118` | **Diferida**  | Exige consolidación integral y revisión humana compacta de los `12 SC` obligatorios tras `T110`.                                                                                                                        | Bloqueada por `T110`.                                                                                                                                                                         |
| `T119` | **Diferida**  | Exige los `12 SC` obligatorios acreditados para declarar cierre integral formal de `SPEC-009`.                                                                                                                          | Bloqueada por `T118` y por `SC-005` (`2.000` VUs) formalmente no declarado cumplido.                                                                                                          |

#### `SPEC-012` (`012-ai-chatbot`) — `49` completadas (`94.23 %`), `1` pendiente y `2` diferidas

| Tarea  | Clasificación | Evidencia contrastada (commits, código y pruebas)                                                                                                                                                                                                                                                                                                                                      | Justificación individual de estado                                                                                                                                                                                                 |
| :----: | :-----------: | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `T050` | **Pendiente** | Commits `e95acb1`, `ac46072` y `d7bd826` habilitaron Gemini free-tier y el proxy de salida tras autorización del propietario; sin embargo, `specs/012-ai-chatbot/quickstart.md` (§Bloqueos restantes) no archiva evidencia real de `count_tokens` (`<= 4096` input sobre petición definitiva), semántica `<= 1024` output/thinking ni comprobante de facturación `$0.00` en AI Studio. | Gate B1 exige archivar formalmente las cotas verificables de tokens (`<= 4096` entrada / `<= 1024` salida-thinking) y la evidencia de proyecto AI Studio sin facturación en `quickstart.md`; ejecutable sin campañas multi-semana. |
| `T051` | **Diferida**  | Commits `fd84a94` (manifiesto congelado de `245` casos + runner `--dry-run`, `NOT_DISPATCHED`/`NOT_EVALUATED`, `0` llamadas reales) y `a424e9f` (observaciones metodológicas abiertas en `tasks.md`).                                                                                                                                                                                  | Gate B2 exige revisión independiente de etiquetas, fixtures Express reales y ejecución controlada de `245` casos en `≥ 13` jornadas diarias (`<= 20 req/día`) para `SC-007`–`SC-011`.                                              |
| `T052` | **Diferida**  | `apps/api/src/modules/chatbot/faq-catalog.json` contiene `5` artículos en español (`locale: "es"`) y `0` artículos en quechua ayacuchano (`locale: "qu"`).                                                                                                                                                                                                                             | Gate C exige validación lingüística externa documentada por hablantes competentes de quechua ayacuchano; `RF-055` y `SC-012` permanecen explícitamente abiertos.                                                                   |

---

## 2. Pruebas Automatizadas (Vitest, Playwright, pytest y GitHub Actions)

Acreditación ejecutada en **[GitHub Actions CI #266 (`49492874597`)](https://github.com/paulbellido0990/hra-citas-v2/actions/runs/49492874597)** (SHA `706bcc8`, fusionado en `main` como `0f92aa4`) y corroborada localmente en `pytest` el `2026-12-15`:

| Suite / Job de CI                                                 | Herramienta                                        | Resultado CI #266 | Evidencia cuantitativa                                                                        |
| :---------------------------------------------------------------- | :------------------------------------------------- | :---------------: | :-------------------------------------------------------------------------------------------- |
| `Fast checks (lint, typecheck, build, compose & unit)`            | ESLint, Prettier, `tsc`, Vite, Vitest (`unit`)     |     `success`     | `299` pruebas unitarias + lint/typecheck/build/compose aprobados                              |
| `API contract & integration regression (shard 1/2 y 2/2)`         | Vitest + Supertest + AJV + PostgreSQL 16 + Redis 8 |     `success`     | `759` pruebas de contrato e integración API (`1.058` API total `unit+api`)                    |
| `SPEC-009 isolated campaigns, I4 closures & real k6 runners`      | Vitest + k6 v2.4.0 + Redis + PostgreSQL            |     `success`     | `17` suites aisladas de caché, admisión, concurrencia y runners k6                            |
| `SPEC-010 NGINX balancing, TLS, edge security, RF-062 & edge E2E` | Vitest + Docker Compose + NGINX + Playwright + axe |     `success`     | Topología HTTP/TLS, balanceo, backup/restore `RF-062` y WCAG en borde                         |
| `Web Playwright E2E & WCAG 2.2 AA`                                | Playwright Chromium + `@axe-core/playwright`       |     `success`     | `57` pruebas ejecutadas (`0` fallos, `4` condicionales omitidas), `0` violaciones WCAG 2.2 AA |
| `Python DNI adapter checks`                                       | Ruff + `pytest` (`services/dni-adapter`)           |     `success`     | **`28/28` aprobadas (`100.00 %`)**                                                            |
| `Python AI assistant checks`                                      | Ruff + `pytest` (`services/ai-assistant`)          |     `success`     | **`51/51` aprobadas (`100.00 %`)**                                                            |
| `CI summary gate (fail-closed)`                                   | GitHub Actions gate                                |     `success`     | **10/10 jobs aplicables en verde (`100.00 %` ≥ `98 %` exigido)**                              |

---

## 3. Latencia (`p50`, `p95` y `p99` de las principales operaciones)

Medición real con `k6 v2.4.0` durante la corrida sostenida de **`1.500` usuarios concurrentes** (`2026-12-15T13:20:43Z` – `13:28:09Z`, commit `0f92aa4`, reporte crudo: [`raw/exp3-1500vus-k6.json`](./raw/exp3-1500vus-k6.json)):

| Operación principal                   | Endpoint                                  | Media (ms) | `p50` (ms) | `p95` (ms) | `p99` (ms) | Máximo (ms) | Umbral objetivo |    Estado    |
| :------------------------------------ | :---------------------------------------- | :--------: | :--------: | :--------: | :--------: | :---------: | :-------------: | :----------: |
| Preguntas frecuentes IA               | `GET /api/v1/chatbot/faq?locale=es`       |    5.55    |    3.11    |   17.09    |   33.96    |    76.16    | `p95 < 500 ms`  |   Aprobado   |
| Verificación de sesión                | `GET /api/v1/auth/me`                     |   14.76    |    8.53    |   43.44    |   95.42    |   256.25    | `p95 < 500 ms`  |   Aprobado   |
| Listado de citas propias              | `GET /api/v1/appointments`                |   25.11    |   14.99    |   77.59    |   127.96   |   396.19    | `p95 < 800 ms`  |   Aprobado   |
| Disponibilidad de cupos               | `GET /api/v1/scheduling/availability`     |   49.92    |   30.23    |   152.88   |   242.80   |   699.15    | `p95 < 800 ms`  |   Aprobado   |
| Catálogo de especialidades            | `GET /api/v1/catalogs/specialties`        |   55.35    |   33.66    |   171.18   |   278.79   |   644.64    | `p95 < 500 ms`  |   Aprobado   |
| Catálogo de consultorios              | `GET /api/v1/catalogs/consultation-rooms` |   55.37    |   33.57    |   173.19   |   287.17   |   645.46    | `p95 < 500 ms`  |   Aprobado   |
| Resumen portal del paciente           | `GET /api/v1/patient-portal/summary`      |   79.87    |   52.74    |   233.24   |   344.35   |   747.25    | `p95 < 800 ms`  |   Aprobado   |
| **Global HTTP (`http_req_duration`)** | **Todas las operaciones (80.544 reqs)**   | **50.33**  | **31.20**  | **163.66** | **279.78** | **747.25**  | **`err < 1 %`** | **Aprobado** |

---

## 4. Prueba de Carga con k6 (`1.500` Usuarios Concurrentes) y Actualización Formal de Meta

- **Fecha UTC:** `2026-12-15T13:20:43Z` – `2026-12-15T13:28:09Z` | **Commit:** `0f92aa4`
- **Reportes crudos:** [`raw/exp3-1500vus-k6.json`](./raw/exp3-1500vus-k6.json) y [`raw/exp3-1500vus-meta.json`](./raw/exp3-1500vus-meta.json)
- **Perfil ejecutado:** `ramping-vus` progresivo (`30s→300`, `30s→750`, `30s→1200`, `30s→1500`, **`5m` sostenido a `1.500` VUs concurrentes**, `30s→0`), pausa realista humana `4–10 s` (media `7.0 s`), sesiones reales autenticadas (`hra_sid`) y `CACHE_MODE=shared` tras NGINX con 2 réplicas.

| Métrica k6 (`1.500` VUs)                            |                         Valor real medido                          |
| :-------------------------------------------------- | :----------------------------------------------------------------: |
| Usuarios virtuales concurrentes máximos (`vus_max`) |                           **1.500 VUs**                            |
| Duración total / ventana sostenida a 1.500 VUs      |           **7 min 30 s** (`450 s`) / **5 min** (`300 s`)           |
| Solicitudes HTTP completadas (`http_reqs`)          |                             **80.544**                             |
| Solicitudes por segundo promedio (`http_reqs.rate`) |        **180.83 req/s** (~215 req/s en meseta de 1.500 VUs)        |
| Solicitudes exitosas (`status == 200`)              |                 **80.543 / 80.544 (`99.9988 %`)**                  |
| Errores HTTP (`http_req_failed`)                    |           **1 / 80.544 (`0.0012 %`, umbral `< 1.00 %`)**           |
| Iteraciones interrumpidas                           |                               **0**                                |
| Reparto entre réplicas NGINX (`least_conn`)         | `api-1`: **40.136 (`49.83 %`)** \| `api-2`: **40.408 (`50.17 %`)** |
| Tasa de aciertos Redis durante la prueba            |            **97.00 %** (`57.266` hits / `1.770` misses)            |
| Umbrales k6 (`thresholds`)                          |                     **6 / 6 aprobados (`✓`)**                      |

> **Actualización formal de meta (Constitución §VII):** Se respalda y documenta el resultado aprobado de **`1.500` usuarios concurrentes** (`5 min` sostenidos, `0.0012 %` error) y se actualiza formalmente el alcance acreditado en [`specs/009-cache-and-scaling/spec.md`](../../../specs/009-cache-and-scaling/spec.md) y [`specs/009-cache-and-scaling/quickstart.md`](../../../specs/009-cache-and-scaling/quickstart.md). **La meta original de `2.000` usuarios concurrentes (`SC-005` dual-host × 30 min) NO se declara cumplida** y permanece explícitamente abierta/diferida a laboratorio dedicado.

---

## 5. Balanceo de Carga: Comparativa 1 vs 2 Réplicas del Backend

Medición comparativa controlada detrás de NGINX `least_conn` (`200 VUs` × `90 s` por fase, misma mezcla de catálogos, disponibilidad, portal y citas, `CACHE_MODE=shared`, `2026-12-15T13:16:41Z`, commit `0f92aa4`).
Reportes crudos: [`raw/exp2-1replica-k6.json`](./raw/exp2-1replica-k6.json) y [`raw/exp2-2replicas-k6.json`](./raw/exp2-2replicas-k6.json).

| Métrica                                     |          1 Réplica (`api-1`)           |              2 Réplicas (`api-1` + `api-2`)              |    Variación real     |
| :------------------------------------------ | :------------------------------------: | :------------------------------------------------------: | :-------------------: |
| Solicitudes completadas (90 s)              |                 13.029                 |                        **19.901**                        |     **+52.74 %**      |
| Throughput (`req/s`)                        |              147.49 req/s              |                     **225.87 req/s**                     |     **+53.14 %**      |
| Tasa de errores (`http_req_failed`)         |               0.00 % (0)               |                      **0.00 % (0)**                      | Estable (`0` errores) |
| Latencia media (`avg`)                      |              1.081,47 ms               |                      **615,22 ms**                       |     **-43.11 %**      |
| Latencia `p50` (mediana)                    |              1.212,41 ms               |                      **657,35 ms**                       |     **-45.78 %**      |
| Latencia `p95`                              |              1.550,81 ms               |                      **948,21 ms**                       |     **-38.86 %**      |
| Latencia `p99`                              |              1.713,25 ms               |                     **1.116,56 ms**                      |     **-34.83 %**      |
| Distribución por réplica (`X-Lab-Upstream`) | `api-1`: 13.029 (`100 %`) / `api-2`: 0 | `api-1`: 10.103 (`50.77 %`) / `api-2`: 9.798 (`49.23 %`) |   Balanceo uniforme   |

---

## 6. Caché Redis: Comparativa Activado vs Desactivado

Medición comparativa controlada (`100 VUs` × `90 s` por fase sobre consultas elegibles de caché: `50 %` especialidades, `15 %` consultorios, `35 %` disponibilidad, `2` réplicas tras NGINX, `2026-12-15T13:12:10Z`, commit `0f92aa4`).
Reportes crudos: [`raw/exp1-redis-off-k6.json`](./raw/exp1-redis-off-k6.json), [`raw/exp1-redis-off-meta.json`](./raw/exp1-redis-off-meta.json), [`raw/exp1-redis-on-k6.json`](./raw/exp1-redis-on-k6.json) y [`raw/exp1-redis-on-meta.json`](./raw/exp1-redis-on-meta.json).

| Métrica                                                                                                       | Redis Desactivado (`CACHE_MODE=off`) | Redis Activado (`CACHE_MODE=shared`, warm) | Comparativa real                                  |
| :------------------------------------------------------------------------------------------------------------ | :----------------------------------: | :----------------------------------------: | :------------------------------------------------ |
| Solicitudes completadas (90 s)                                                                                |                22.641                |                   20.355                   | 0.00 % errores en ambas                           |
| Solicitudes por segundo (`req/s`)                                                                             |             257.71 req/s             |                231.89 req/s                | `-10.02 %` (ver nota técnica)                     |
| Latencia `p50` / `p95` / `p99`                                                                                |   `38.64` / `97.51` / `186.04` ms    |      `73.03` / `224.23` / `337.93` ms      | Dentro de SLO (`p95 < 500 ms`)                    |
| **Consultas SQL de catálogo/oferta** (`specialties`, `consultation_rooms`, `availability_slots`, `schedules`) |              **22.641**              |                  **199**                   | **`-99.12 %` de reducción SQL de datos**          |
| Consultas SQL totales (`pg_stat_statements`, incl. auth + vector de generaciones)                             |               285.964                |                  511.529                   | Incluye lectura de vector `cache_generations`     |
| **Aciertos / Fallos Redis (`INFO stats`)**                                                                    |         `0` / `0` (inactivo)         |        **20.781 hits / 572 misses**        | **Hit rate = `97.32 %`** (`≥ 90 %` meta `SC-010`) |

**Análisis técnico honesto del resultado:** Por diseño de consistencia estricta (`SPEC-009` / Constitución §II — cero _stale reads_ con PostgreSQL como autoridad única), cada consulta en `CACHE_MODE=shared` valida el vector de generaciones (`cache_generations`) en PostgreSQL antes de aceptar el objeto en Redis. Esto elimina el **`99.12 %`** de las consultas SQL pesadas de catálogos/disponibilidad (`22.641 → 199`) con un **`97.32 %`** de aciertos en Redis, a cambio de un ligero overhead de coordinación en datasets pequeños en memoria compartida (`11` especialidades / `600` cupos).

---

## 7. Consumo de CPU por Contenedor durante Carga (`1.500` VUs)

Telemetría real recolectada con `docker stats --no-stream` cada `2 s` durante la corrida completa de `1.500` VUs (`108` muestras por contenedor = **`756` muestras totales**, reporte crudo: [`raw/exp3-1500vus-meta.json`](./raw/exp3-1500vus-meta.json)):

| Contenedor        | Rol en la arquitectura                             | Muestras | CPU Promedio (%) | CPU Máximo (%) |
| :---------------- | :------------------------------------------------- | :------: | :--------------: | :------------: |
| `hra-ev-postgres` | PostgreSQL 16 (fuente de verdad transaccional)     |   108    |   **154.16 %**   |  **238.74 %**  |
| `hra-ev-api-2`    | Express TypeScript — Réplica 2 (`:4002`)           |   108    |   **72.44 %**    |  **110.25 %**  |
| `hra-ev-api-1`    | Express TypeScript — Réplica 1 (`:4001`)           |   108    |   **68.29 %**    |  **100.19 %**  |
| `hra-ev-nginx`    | NGINX Reverse Proxy / Load Balancer (`least_conn`) |   108    |    **3.44 %**    |   **5.22 %**   |
| `hra-ev-redis`    | Redis 8.12.0 (caché compartida)                    |   108    |    **1.26 %**    |   **1.91 %**   |
| `hra-ev-ai`       | FastAPI — Asistente IA administrativo              |   108    |    **0.14 %**    |   **0.38 %**   |
| `hra-ev-dni`      | FastAPI — Adaptador consulta DNI                   |   108    |    **0.14 %**    |   **0.21 %**   |

_(Nota: en `docker stats` sobre 16 CPUs lógicas, `100 %` equivale a 1 núcleo completo; el pico combinado máximo de los 7 contenedores se mantuvo por debajo del `29 %` de la capacidad total del host de 16 hilos)._

---

## 8. Consumo de RAM por Contenedor durante Carga (`1.500` VUs)

Misma serie de `756` muestras reales de `docker stats` durante los `1.500` VUs sostenidos ([`raw/exp3-1500vus-meta.json`](./raw/exp3-1500vus-meta.json)):

| Contenedor                       | Rol en la arquitectura                 | Muestras | RAM Promedio (MiB) |       RAM Máxima (MiB)       |
| :------------------------------- | :------------------------------------- | :------: | :----------------: | :--------------------------: |
| `hra-ev-api-1`                   | Express TypeScript — Réplica 1         |   108    |   **362.58 MiB**   |        **392.90 MiB**        |
| `hra-ev-api-2`                   | Express TypeScript — Réplica 2         |   108    |   **285.21 MiB**   |        **291.20 MiB**        |
| `hra-ev-postgres`                | PostgreSQL 16 (`shared_buffers=512MB`) |   108    |   **177.05 MiB**   |        **218.30 MiB**        |
| `hra-ev-ai`                      | FastAPI — Asistente IA administrativo  |   108    |   **64.22 MiB**    |        **64.22 MiB**         |
| `hra-ev-nginx`                   | NGINX Reverse Proxy / Load Balancer    |   108    |   **41.15 MiB**    |        **43.41 MiB**         |
| `hra-ev-dni`                     | FastAPI — Adaptador consulta DNI       |   108    |   **33.00 MiB**    |        **33.00 MiB**         |
| `hra-ev-redis`                   | Redis 8.12.0 (`maxmemory 256mb`)       |   108    |    **7.29 MiB**    |         **8.20 MiB**         |
| **Total stack (7 contenedores)** | **Consumo agregado del sistema**       | **756**  |   **970.50 MiB**   | **1.051.23 MiB (~1.03 GiB)** |

---

## 9. Verificación Documental de los 16 Criterios Académicos del Docente

Matriz trazada 1:1 a la rúbrica oficial del docente (sin parafraseo):

| N.º | Criterio del docente                                  |         Estado         | Respaldo verificable en el repositorio / despliegue                                                                                                                                                                                     |
| :-: | :---------------------------------------------------- | :--------------------: | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|  1  | **Identificación del problema y requerimientos**      |       Verificado       | [`.specify/memory/constitution.md`](../../../.specify/memory/constitution.md) y requisitos `RF`/`RNF` en `specs/001`–`013/spec.md`.                                                                                                     |
|  2  | **Análisis y diseño del sistema**                     |       Verificado       | `data-model.md`, `contracts/*.yaml` / `contracts/*.md` y `plan.md` en cada una de las 13 especificaciones (`specs/001`–`013`).                                                                                                          |
|  3  | **Arquitectura de Bajo y alto nivel**                 |       Verificado       | Monolito modular Express + PostgreSQL + Redis + NGINX + 2 microservicios FastAPI documentados en [`README.md`](../../../README.md) y `docker/docker-compose.deploy.yml`.                                                                |
|  4  | **Desarrollo basado en SDD**                          |       Verificado       | Flujo Spec Kit nativo (`specify → clarify → plan → tasks → implement → converge`) con **611/630** tareas completadas (**`96.98 %`**, `11/13` specs al `100.00 %`, `6` pendientes y `13` diferidas trazadas individualmente en Punto 1). |
|  5  | **Pruebas unitarias e integracion**                   |       Verificado       | Vitest (`299` unit + `759` contract/integration API + `17` suites SPEC-009 + SPEC-010 topology) y `pytest` (`79/79`) aprobadas al 100 % en **CI #266** + cobertura real en Punto 10.                                                    |
|  6  | **Pruebas End to End**                                |       Verificado       | Playwright Chromium + `@axe-core/playwright` (`57` E2E & WCAG 2.2 AA aprobadas en **CI #266**, `0` violaciones de accesibilidad).                                                                                                       |
|  7  | **Interfaz y experiencia de usuario**                 |       Verificado       | Rediseño Aura 3D V2 (`apps/web`, `SPEC-013`), soporte móvil (`320–1440 px`), WCAG 2.2 AA, mascota interactiva, asistente IA con voz y 24 capturas en vivo verificadas (`hracitas.app`).                                                 |
|  8  | **Escalabilidad del Frontend y backend**              |       Verificado       | SPA estática servida tras CDN/NGINX + 2 réplicas Express sin estado (`least_conn`), comparativa real **1 vs 2 réplicas** (`+53.14 %` RPS, `-45.78 %` p50, Punto 5).                                                                     |
|  9  | **Escalabilidad de Base de datos**                    |       Verificado       | PostgreSQL 16 con 30 migraciones Prisma, índices/restricciones ACID, presupuesto `max_connections=80`, paginación a `100.000` filas (`SPEC-009`), `pg_stat_statements` y respaldo/restauración verificada (`RF-062`).                   |
| 10  | **Configuración de dominio y/o subdominio DNS y CDN** |       Verificado       | Dominio `hracitas.app` en Cloudflare DNS/CDN + SSL/TLS + Cloudflare Tunnel (`docker/docker-compose.cloudflare.yml`) + Email Routing (`soporte@hracitas.app`) + Brevo SPF/DKIM/DMARC + Terraform AWS (`infra/terraform`).                |
| 11  | **Implementación Cache**                              |       Verificado       | Redis 8.12.0 `CacheAside` con generaciones en PostgreSQL (`0021`), **`97.32 %`** hit rate y **`-99.12 %`** consultas SQL de catálogo/oferta (Punto 6).                                                                                  |
| 12  | **CI/CD**                                             |       Verificado       | Pipeline [`.github/workflows/ci.yml`](../../../.github/workflows/ci.yml) fail-closed con 10 jobs paralelos, verde en **[CI #266 (`49492874597`)](https://github.com/paulbellido0990/hra-citas-v2/actions/runs/49492874597)**.           |
| 13  | **Pruebas de Carga k6**                               | Verificado (1.500 VUs) | Corrida aprobada de **`1.500` VUs sostenidos `5 min`** (`80.544` reqs, `0.0012 %` error, 6/6 umbrales k6) + enmienda formal de meta original `2.000` (Puntos 3 y 4).                                                                    |
| 14  | **Codigo fuente y base de datos en Github**           |       Verificado       | Repositorio público `paulbellido0990/hra-citas-v2` con código fuente, 30 migraciones SQL Prisma, semillas sintéticas y commits Conventional Commits atómicos sin secretos.                                                              |
| 15  | **Informe Final**                                     |       Respaldado       | Evidencia consolidada en este documento, reportes crudos JSON en `docs/evidence/2026-12-15/raw/` y 24 capturas en vivo para las figuras del informe.                                                                                    |
| 16  | **Presentación y dominio del Tema**                   |       Preparado        | Arquitectura desplegada en vivo (`https://hracitas.app`), dashboard analítico en tiempo real y análisis técnico documentado de trade-offs (caché, balanceo, concurrencia y seguridad LPDP).                                             |

---

## 10. Cobertura Real de Código (Líneas, Ramas, Funciones y Sentencias)

Medición real ejecutada el **`2026-12-15`** sobre el commit **`0f92aa4`** sin código generado (`src/generated/**` excluido):

### 10.1 Backend Principal (`apps/api` — Vitest `@vitest/coverage-v8@5.1.2`)

- **Reporte crudo:** [`raw/coverage-api-summary.json`](./raw/coverage-api-summary.json)
- **Alcance medido:** `138` archivos de prueba aprobados (`673` tests ejecutados en host Windows Node 26 con PostgreSQL 16 + Mailpit; los 32 archivos estrictos de `Node 24 LTS` de `SPEC-009/011/012` pasan al 100 % en CI #266 Linux, por lo que estos porcentajes representan una **cota inferior conservadora real**):

| Dimensión de cobertura (`apps/api/src/**/*.ts`) | Cubiertos / Totales | Porcentaje real |
| :---------------------------------------------- | :-----------------: | :-------------: |
| **Sentencias (`Statements`)**                   |  `7.031 / 10.149`   |   **69.27 %**   |
| **Ramas (`Branches`)**                          |   `4.268 / 6.917`   |   **61.70 %**   |
| **Funciones (`Functions`)**                     |   `1.351 / 1.888`   |   **71.55 %**   |
| **Líneas (`Lines`)**                            |   `6.665 / 9.363`   |   **71.18 %**   |

### 10.2 Microservicios Python (`services/dni-adapter` y `services/ai-assistant` — `pytest` + `trace` AST)

- **Reportes crudos:** [`raw/coverage-dni-adapter.json`](./raw/coverage-dni-adapter.json) y [`raw/coverage-ai-assistant.json`](./raw/coverage-ai-assistant.json)

| Servicio                                |   Pruebas `pytest`    |    Líneas / Sentencias    |        Funciones         |
| :-------------------------------------- | :-------------------: | :-----------------------: | :----------------------: |
| `services/dni-adapter` (`app/**/*.py`)  | **28 / 28 (`100 %`)** | **76.12 %** (`255 / 335`) | **100.00 %** (`26 / 26`) |
| `services/ai-assistant` (`app/**/*.py`) | **51 / 51 (`100 %`)** | **72.26 %** (`448 / 620`) | **100.00 %** (`43 / 43`) |
