# Implementation Plan: SPEC-009 — Shared Cache, Performance and Scaling

**Branch**: `009-cache-and-scaling` | **Date**: 2026-12-02 (Lima) | **Spec**: [spec.md](spec.md)

**Input**: Especificación ratificada en b09975282a0c67af3fe79708d890ebfd34205075; base main 67021c71087c928bdde98060acc15947a4ddfd34. Spec Kit 1.4.5.dev0. setup-plan.ps1 -Json resolvió FEATURE_SPEC, FEATURE_DIR, IMPL_PLAN y BRANCH al directorio canónico specs/009-cache-and-scaling y compuso el plan-template nativo. Árbol inicialmente limpio; no hooks before_plan registrados.

## Summary

Plan de caché compartida auxiliar, acceso SQL eficiente y límites globales para acreditar directamente 2000 usuarios activos con dos Express sin afinidad, preservando Q1/Q2/Q3. PostgreSQL conserva verdad/autorización/transacciones. No se atribuye capacidad a números de VU ni se adelanta balanceador de SPEC-010.

Seleccionar cache-aside de tres consultas institucionales existentes; generaciones durables sharded y snapshots coherentes garantizan frescura frente a commits, repoblación, fallos y tiempo. Un GET mantiene autorización y vector desde primario, nunca confianza en Redis. Deadlines reales destruyen sockets fallidos, colas/admisión acotadas y breaker/probes protegen persistencia. Mantener locks e idempotencia existentes; optimizar solo con planes/mediciones TEST.

Phase 0 produjo [research.md](research.md), con decisiones R1–R10, alternativas, riesgos y fuentes oficiales. Phase 1 produce [data-model.md](data-model.md), [contratos](contracts/cache-performance.md), [schema](contracts/performance.schema.json) y [quickstart.md](quickstart.md). Son artefactos de diseño; no se ejecutaron instalación, migración, carga ni acceso a bases.

## Technical Context

**Language/Version**: Node 24 LTS, TypeScript estricto, Express/React existentes. Node activo de preparación 26.13.1 no sustituye la versión requerida. Seleccionar patch exacto de Node24 en manifiesto futuro, sin cambiar entorno en Plan.

**Primary Dependencies**: Lockfile vigente Express5, React19, Prisma7/adapter-pg/pg, Zod, Pino, rate-limiter-flexible. Nueva dependencia de implementación justificada: @redis/client 6.4.0 exacta. Redis8.12.0 y k6 2.4.0 como herramientas/auxiliar fijados y verificados en R1; no instalados. No upgrade ajeno de dependencias.

**Storage**: PostgreSQL16, tabla técnica cache_generations posterior a0020 con67 filas/HRA, diseñada sin SQL ejecutable; Redis TEST exclusivo DB0, maxmemory256MiB/allkeys-lru, sin rol durable. Las20 migraciones previas y modelos de negocio se preservan.

**Testing**: Vitest/Supertest/AJV/PostgreSQL/Playwright/axe existentes; nuevos tests deterministas de carreras y laboratorio k6. Base histórica378 API+47 Chromium; no suites ni k6 ejecutados en Plan. Separar CI ordinaria y lane intensivo controlado, nunca2000VU automático por cambio documental.

**Target Platform**: Desarrollo Windows/PowerShell; laboratorio TEST exclusivo, servicio16vCPU/32GiB y generador aparte8vCPU/16GiB como asignación inicial de diseño, no mínimo demostrado. Detalle y límites de validez en quickstart.

**Project Type**: Monorepo web de monolito modular, dos procesos del mismo backend, React conservado; sin microservicios, Kubernetes, Kafka o frontend nuevo.

**Performance Goals**: A conserva catálogos p95<800ms, reserva<1500ms e inesperados<1%; C≥2000 activos≥30min, mezcla70/20/10, pausas1–3s, consultas frecuentes≤500ms, propias≤800ms y cada mutación exitosa≤2000ms, unión de técnico/saturación<1% y cero descartes. G hits válidos≥90% y ahorro SQL neto. H plazos1/2/30s, caída≥5min/readiness≤5s. Spec es autoridad; no se rebajan criterios.

**Constraints**: Q3 poscommit estricta, RBAC/MFA/revocación, autorización en SQL incluso en hit, integridad/recibos/evidencia de notificaciones, reportes/CSV y privacidad; no secretos/datos propios/contactos en Redis. Honor de plazos requiere cancelación efectiva de sockets, no promesas abandonadas.

**Scale/Scope**: 6 US,23 FR,24 AC,12 SC,perfiles A–H y estrés3000 exploratorio. Comparación directa1/2 APIs. NGINX/distribución/despliegue y acreditación integral en SPEC-010. RF-062 pendiente de ubicación formal; RF-063 regresión; RNF-016/017 SPEC-011/012; RF-031 excluido.

## Constitution Check

Puerta inicial evaluada antes de investigación al leer Constitución v1.0.0/AGENTS/spec/checklist. Revisión final sobre los artefactos Phase1:

| Principio | Inicial | Final | Evidencia de diseño |
| --- | --- | --- | --- |
| I — HRA/sintéticos/asistencia | PASA | PASA | Solo proyecciones institucionales y TEST propios, sin paciente/contactos/IA; modelo§1 y quickstart§1–3 |
| II — Monolito/autoridad | PASA | PASA | Express decide y PostgreSQL confirma; Redis copia; generaciones transaccionales R3/R4 sin negocio en triggers |
| III — SDD/atomicidad | PASA | PASA | Specify/Clarify ratificados, setup nativo; Phase0/1 documental y commits separados, sin Tasks/código |
| IV — Seguridad/integridad | PASA | PASA | Hit revalida acceso, fuentes excluidas, locks/recibos/worker durable conservados; R2/R3/R7 |
| V — Simplicidad/no redundancia | PASA | PASA | Un cliente Redis; tres rutas existentes; sin CDC/outbox nuevo; artefactos canónicos con responsabilidad separada |
| VI — Calidad/WCAG/trazabilidad | PASA | PASA | Oráculos independientes, contratos compatibles, matrices FR/AC/SC y regresión accesibilidad; quickstart§5–7 |
| VII — Aceptación estable | PASA | PASA | Q1/Q2/Q3 y A–H intactos; límites técnicos iniciales declarados antes de pruebas, sin reinterpretar rechazo como éxito |

Ninguna excepción constitucional ni modificación de spec/checklist requerida. Sus notas históricas permanecen por el ciclo anterior;16/16 marcas vigentes y ratificación explícita autorizan esta fase. Estas puertas acreditan coherencia documental, no seguridad o capacidad ejecutada.

## Project Structure

### Documentation (this feature)

~~~text
specs/009-cache-and-scaling/
├── spec.md                           # Ratificado, sin cambios en Plan
├── checklists/requirements.md         # 16/16; sin cambios en Plan
├── plan.md                           # Arquitectura y trazabilidad
├── research.md                       # Decisiones técnicas R1–R10
├── data-model.md                     # Familias, generaciones y escritores
├── contracts/
│   ├── cache-performance.md          # Interfaces/configuración/harness
│   └── performance.schema.json       # Nueva representación negociada
└── quickstart.md                     # Protocolo futuro, no evidencia ejecutada
~~~

tasks.md no se crea: requiere autorización de fase posterior. No nuevos documentos de roadmap/ADR paralelos: research es fuente de decisiones.

### Source Code (repository root)

~~~text
apps/api/src/
├── config/env.ts
├── shared/db/prisma.ts
├── shared/security/abuse-protection.ts
├── shared/observability/{metrics,readiness,operation-registry}.ts
├── modules/catalogs/
├── modules/medical-schedules/
├── modules/appointments/
├── modules/referrals/
├── modules/notifications/
└── modules/reports/
apps/api/prisma/{schema.prisma,migrations/}
apps/api/tests/{unit,contract,integration,load}/
apps/web/src/shared/api/httpClient.ts
apps/web/tests/e2e/
docker/docker-compose.yml
.github/workflows/ci.yml
~~~

**Structure Decision**: Extender el monolito y sus puertos existentes. En implementación, un módulo compartido de caché/admisión en apps/api/src/shared y adaptaciones pequeñas a servicios elegibles; generación aditiva posterior a0020; harness previsto scripts/performance/spec009.ps1 y scripts/tests de carga bajo tests/load. Son ubicaciones propuestas, no archivos creados ni Tasks. Docker TEST de laboratorio se aislará del Compose actual que tiene base personal por defecto. No cambios React necesarios salvo regresión accesible de errores existentes.

## Complexity Tracking

Sin violaciones constitucionales. Complejidad necesaria: generaciones y triggers técnicos para Q3 en múltiples escritores; dispatcher de recursos porque existen clientes fuera del pool; negociación de media para no romper JSON cerrado. Alternativas más simples insuficientes y verificaciones están en R3/R4/R6/R8; no se crean brokers, caches de autorización ni coordinadores de negocio nuevos.

## Arquitectura y unidades de diseño

| Unidad | Responsabilidad/decisión | Fuente única |
| --- | --- | --- |
| U1 — Catálogos/oferta | Elegibilidad real, payload mínimo, namespace/version/canonicalización/TTL/cuotas, no HTTP cache | data-model§1/4; R1/R2/R4 |
| U2 — Coherencia | Generación durable por cambio, snapshot payload/vector, gate por solicitud y frontera temporal | R3/R4; data-model§2/3 |
| U3 — Redis seguro | Comandos/sockets acotados, breaker/probes, coalescencia/locks auxiliares sin autoridad | R5; contracts§3 |
| U4 — Presupuesto compartido | Admisión total, clases pool/dedicadas, reportes globales y shutdown | R6; data-model§5 |
| U5 — SQL/integridad | Medir HRA/checkout/SQL, conservar invariantes/RateLimiterPostgres/workers y decidir optimización basada en evidencia | R7; quickstart§6 |
| U6 — Evidencia | Diagnóstico negociado, métricas limitadas, datos/sesiones reales, A–H/C/estrés y oráculos | R8/R9/R10; contracts§2/4; quickstart |

Flujo hit: recepción → admisión y gate primario → clave generacional → GET acotado/validación → cierre de autorización transaccional vigente con vector/tiempo → DTO contractual. No mantener lease SQL durante red auxiliar. Si el candidato perdió vigencia, usar SQL bajo la autorización final sin otro retry Redis. Miss: snapshot nuevo coherente autorizado → consulta SQL existente y frontera temporal → recheck actual antes de publicar → publicación auxiliar acotada. Contar todos los gates en G. Todo resultado conserva su observación; caché no confirma modificaciones.

Escritura: ruta existente/locks/autorización/negocio/recibo/auditoría → triggers de generaciones en misma transacción → COMMIT. A partir de él, solicitud nueva no puede admitir vector anterior; DEL es opcional. SET tardío tras fallo puede dejar bytes antiguos SOLO bajo clave inaccesible, nunca repoblar caché activa. Ese límite explícito evita afirmar atomicidad distribuida. Carreras y reloj se prueban como R3/R4.

## Recursos y laboratorio

Presupuesto inicial PG80 = 2×(pool24 + dedicadas3) + mantenimiento4 + observación2 + margen20; detalle por clase y ajuste previo en R6. Reportes global4/uno por sesión, guard en lease actual; conservar límites/respuestas SPEC-008. Redis4datos+1sonda/API,256MiB maxmemory/512MiB contenedor,4096claves/64KiB payload, cola/disciplina R5. Todos son diseños medibles;2000 usuarios no implican2000 conexiones.

La continuidad H usa demanda admitida y protección sobrecarga separadas. R5 y spec definen t0/t1,tD/tG,tS/tR: se prueban simultáneamente en dos procesos; ningún retry o offline queue evade1s/2s/30s. La API sana no necesita dejar de cachear si solo falla otra, pero ambas mantienen ruta de protección y evidencia por instancia.

En C usar credenciales/CSRF/cookies reales, sesiones activas individuales y fixture calculada para no agotar oferta. Macroplan Q1, fases/cortes/demanda complementaria y3repeticiones están en quickstart§3–5. En F recursos/PG explícitos y alternancia por solicitud, nunca afinidad ni balanceador. El estrés3000 prueba degradación segura, no capacidad garantizada.

## Trazabilidad de diseño y verificación prevista

La matriz enlaza requisitos ratificados con unidades y oráculos. US/AC/SC se preservan sin renumerar. Los tests descritos son trabajo futuro para Tasks, no tests ejecutados.

| FR | US | AC | SC | Unidad y verificación |
| --- | --- | --- | --- | --- |
| FR-001 | US1/US2 | AC-001/004/005/023 | SC-001/011 | U1/U6: matriz de rutas, permisos y campos cerrados |
| FR-002 | US1/US2/US5 | AC-001/005/017 | SC-001/006 | U1/U2: igualdad con/sin caché, filtro/cursor/total |
| FR-003 | US1/US2/US3 | AC-002/006/013 | SC-002 | U2: escritor antes/después, ACK tardío, commit→DEL |
| FR-004 | US1/US2 | AC-003/006/007 | SC-002 | U2: reloj, vacío/página fuera de frontera |
| FR-005 | US1/US3/US5 | AC-003/011/019/022 | SC-008/010 | U1/U3/U4: cuotas4096/bytes, expiración masiva, G |
| FR-006 | US3 | AC-010/011/013 | SC-002/008 | U3: blackhole≥5min, deadline socket real y recuperación |
| FR-007 | US1/US2/US4/US6 | AC-004/007/014/023 | SC-001/003/007 | U2/U5: revocación/MFA con hits y dos instancias |
| FR-008 | US2 | AC-007/008/009 | SC-003/011 | U5: recibos, D/E y commit incierto |
| FR-009 | US2/US4/US6 | AC-009/015/023 | SC-003/007/011 | U5/U6: referencias, workers, reportes/CSV al corte |
| FR-010 | US2/US5 | AC-008/018 | SC-003/010 | U5: tiempos lock/SQL y oráculos independientes |
| FR-011 | US3/US4 | AC-012/014 | SC-007 | U4/U5: RateLimiterPostgres alternado sin elusión |
| FR-012 | US3/US4/US5 | AC-011/016/019 | SC-007/008 | U4: fórmula global, parR+P, reserva/cierre |
| FR-013 | US5 | AC-017 | SC-006 | U5:100000filas, conjunto fijo y scopes |
| FR-014 | US5 | AC-018 | SC-010 | U5: EXPLAIN antes/después y costo de escritura |
| FR-015 | US4 | AC-014/015/016 | SC-003/007 | U4/U5: F, sesión alternada y equivalencia |
| FR-016 | US2/US4 | AC-009/015 | SC-003/007/011 | U5: dos workers/sweeps, evidencia/fences |
| FR-017 | US3/US6 | AC-010/011/013/023 | SC-008 | U3/U4: readiness≤5s, health independiente |
| FR-018 | US6 | AC-022/023 | SC-005/009 | U6: contrato viejo intacto, counters sin PII |
| FR-019 | US5/US6 | AC-018/020/022/024 | SC-004/009/010/012 | U6: manifiesto/repeticiones, invalidar generador insuficiente |
| FR-020 | US6 | AC-021/024 | SC-005 | U6: C2000/30min, actividad y denominadores exactos |
| FR-021 | US2/US6 | AC-008/020/021 | SC-004/005 | U5/U6: A/C/D separados, percentil por operación |
| FR-022 | US3/US4/US6 | AC-010/015/024 | SC-009/012 | U4/U6: recursosTEST propios, identidad antes de secundarios |
| FR-023 | US1/US2/US6 | AC-004/009/023 | SC-001/011 | U1/U6: sentinel privacidad/accesibilidad y acceso diagnóstico |

AC-001–024 están cubiertos y SC-001–012 aparecen al menos una vez. Matriz maestra D3/D4 permanece en spec§Fuentes; R1–R10 incluyen los requisitos y prueba de cada decisión. Q1 se operacionaliza en U6; Q2 en U3/U4/U6; Q3 en U1/U2. RNF-008/009:A;010:D/E;011:F;012:US5;013:R7;014/015:H. RF-065:R7. RF-062 queda pendiente formal sin declararlo cumplido; RF-063 conserva SPEC-003/004 y regresión de invalidación. RNF-016/017 y SPEC-011/012 fuera del incremento; COM-098/101 y NGINX/distribución corresponden a SPEC-010 por decisión expresa.

## Puertas de finalización de Plan

- Phase0 R1–R10 resuelve decisiones técnicas con fuentes oficiales/alternativas y riesgos; ninguna pregunta material abierta.
- Phase1 define modelos, escritores, cuotas, contratos compatibles y guía de validación sin código ejecutable ni migraciones.
- Validar Markdown/JSONSchema/referencias, cobertura de IDs y gate constitucional inicial/final; no ejecutar2000VU ni suites que abran bases en esta fase.
- Contratos nuevos requieren implementación futura y validación RED/GREEN; no se afirman disponibles.
- Dos commits lógicos: investigación y diseño; publicar solo rama009, comprobar CI documental.
- GO para Tasks tras revisión de estos artefactos; no ejecutar Tasks/Analyze/Implement/Converge, no PR/merge.

Riesgos residuales: contención HRA, costo SQL de gate/triggers, amplitud de invalidación64shards, infra/generador y cuotas iniciales pueden impedir SC-005/010; eso es falta de acreditación, no razón para bajar requisitos. Mantener GHSA/CVE heredados, OBS-008-09 y evidencia humana limitada, sin certificación productiva. No hay bloqueo documental conocido; permanecen mediciones futuras y la ubicación formal de RF-062 fuera de esta entrega.
