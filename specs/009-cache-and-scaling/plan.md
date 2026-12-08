# Implementation Plan: SPEC-009 — Shared Cache, Performance and Scaling

**Branch**: `009-cache-and-scaling` | **Date**: 2026-12-03 (Lima) | **Spec**: [spec.md](spec.md)

**Input**: Clarify correctivo ratificado en 42533a203872f9b728cf90cbe56b608c9c9197e6; base main 67021c71087c928bdde98060acc15947a4ddfd34 y CI Clarify47045240248 SUCCESS. Constitución1.0.0 y Spec Kit1.4.5.dev0. setup-plan.ps1 -Json ejecutado una vez: FEATURE_SPEC/IMPL_PLAN/FEATURE_DIR/BRANCH canónicos; plan existente, copia de template omitida y template nativo leído. Árbol inicial limpio; sin hooks before_plan. Se leyeron spec, AGENTS, Constitución, Plan original, research, modelo, contratos/schema, quickstart y Tasks. Investigación Phase0 con agentes de solo lectura sobre guard, HTTP y capacidad; fuentes primarias consolidadas en research.

**Estado vigente:** remediación arquitectónica post-Analyze; spec/checklist y las113 tareas pendientes quedan intactos. R6 original de locks transaccionales y R5 de recarga global se sustituyen como se documenta en research; historial Git conserva Plan original6fbc501 y research ad32482. Diseño remediado, no implementación ni capacidad probada. NO-GO para Implement hasta Tasks, Analyze y aprobación posterior.

## Summary

Plan de caché compartida auxiliar, acceso SQL eficiente y límites globales para acreditar directamente 2000 usuarios activos con dos Express sin afinidad, preservando Q1 refinada expresamente por A1 y Q2/Q3. PostgreSQL conserva verdad/autorización/transacciones. No se atribuye capacidad a números de VU ni se adelanta balanceador de SPEC-010.

Seleccionar cache-aside de tres consultas institucionales existentes; generaciones durables sharded y snapshots coherentes garantizan frescura frente a commits, repoblación, fallos y tiempo. Un GET mantiene autorización y vector desde primario, nunca confianza en Redis. Deadlines reales destruyen sockets fallidos, colas/admisión acotadas y breaker/probes protegen persistencia. Mantener locks e idempotencia existentes; optimizar solo con planes/mediciones TEST.

El guard durable de cuatro slots, la finalización independiente y el fixture temprano corrigen dependencias operativas sin añadir funcionalidades de negocio. Phase 0 remedia [research.md](research.md), con decisiones R1–R10, alternativas, riesgos y fuentes oficiales. Phase 1 produce [data-model.md](data-model.md), [contratos](contracts/cache-performance.md), [schema](contracts/performance.schema.json) y [quickstart.md](quickstart.md). Son artefactos de diseño; no se ejecutaron instalación, migración, carga ni acceso a bases.

## Technical Context

**Language/Version**: Node 24 LTS, TypeScript estricto, Express/React existentes. Node activo de preparación 26.13.1 no sustituye la versión requerida. Seleccionar patch exacto de Node24 en manifiesto futuro, sin cambiar entorno en Plan.

**Primary Dependencies**: Lockfile vigente Express5, React19, Prisma7/adapter-pg/pg, Zod, Pino, rate-limiter-flexible. Nueva dependencia de implementación justificada: @redis/client 6.4.0 exacta. Redis8.12.0 y k6 2.4.0 como herramientas/auxiliar fijados y verificados en R1; no instalados. No upgrade ajeno de dependencias.

**Storage**: PostgreSQL16: 0021 cache_generations con67 filas/HRA, 0022 ReportAdmissionGuard con4slots globales/HRA; ambos modelos técnicos, sin SQL ejecutable. 0001–0020 inmutables; 0023/siguiente libre solo por optimización medida. Redis TEST DB0 exclusivo,256MiB/allkeys-lru, sin autoridad durable. Modelos de negocio y contratos heredados intactos.

**Testing**: Vitest/Supertest/AJV/PostgreSQL/Playwright/axe existentes; nuevos tests deterministas de carreras y laboratorio k6. Base histórica378 API+47 Chromium; no suites ni k6 ejecutados en Plan. Separar CI ordinaria y lane intensivo controlado, nunca2000VU automático por cambio documental.

**Target Platform**: Desarrollo Windows/PowerShell; laboratorio TEST exclusivo, servicio16vCPU/32GiB y generador aparte8vCPU/16GiB como asignación inicial de diseño, no mínimo demostrado. Detalle y límites de validez en quickstart.

**Project Type**: Monorepo web de monolito modular, dos procesos del mismo backend, React conservado; sin microservicios, Kubernetes, Kafka o frontend nuevo.

**Performance Goals**: A conserva catálogos p95<800ms, reserva<1500ms e inesperados<1%; tres C individuales≥2000activos≥1800s, mezcla objetivo70/20/10 con tolerancia global inclusiva±0,5pp/categoría/corrida por fórmulas enteras A1, macrociclo21/6/3 y pausas1–3s. Frecuentes≤500ms, propias≤800ms y cada mutación exitosa≤2000ms; T/S disjuntos segúnA2, tasa<1%, cero descartes y ceros independientes de integridad. G hits≥90% y ahorro SQL neto; H1/2/30s,caída≥5min/readiness≤5s. Conservar A–H,Stress3000 y diagnóstico800solicitudes/s5min sin elevarlo aSLO nuevo.

**Constraints**: PG80 fijo sin conexiones extra; guard durable hasta cleanup real, no TTL/heartbeat; cierre y custodia7d independientes de ACCEPT. Cohorte por emisión incluye censura/bordes; conciliación favorable no borra fallos. Q3 poscommit estricta, RBAC/MFA/revocación, autorización en SQL incluso en hit, integridad/recibos/evidencia de notificaciones, reportes/CSV y privacidad; no secretos/datos propios/contactos en Redis. Honor de plazos requiere cancelación efectiva de sockets, no promesas abandonadas.

**Scale/Scope**: 6 US,23 FR,24 AC,12 SC,perfiles A–H y estrés3000 exploratorio. Comparación directa1/2 APIs. NGINX/distribución/despliegue y acreditación integral en SPEC-010. RF-062 pendiente de ubicación formal; RF-063 regresión; RNF-016/017 SPEC-011/012; RF-031 excluido.

## Constitution Check

Puerta inicial evaluada antes de investigación al leer Constitución v1.0.0/AGENTS/spec/checklist. Revisión final sobre los artefactos Phase1:

| Principio | Inicial | Final | Evidencia de diseño |
| --- | --- | --- | --- |
| I — HRA/sintéticos/asistencia | PASA | PASA | Solo proyecciones institucionales y TEST propios, sin paciente/contactos/IA; modelo§1 y quickstart§1–3 |
| II — Monolito/autoridad | PASA | PASA | Express decide y PostgreSQL confirma; Redis copia; generaciones transaccionales R3/R4 sin negocio en triggers |
| III — SDD/atomicidad | PASA | PASA | Specify/Clarify ratificados, setup nativo; Phase0/1 documental en incremento lógico de remediación, sin ejecutar ni modificar Tasks/código |
| IV — Seguridad/integridad | PASA | PASA | Hit revalida acceso, fuentes excluidas, locks/recibos/worker durable conservados; R2/R3/R7 |
| V — Simplicidad/no redundancia | PASA | PASA | Guard técnico4slots necesario para cleanup global; alternativas simples insuficientes R6; tres consultas, sin CDC/outbox ni documentos paralelos |
| VI — Calidad/WCAG/trazabilidad | PASA | PASA | Oráculos independientes, contratos compatibles, matrices FR/AC/SC y regresión accesibilidad; quickstart§5–7 |
| VII — Aceptación estable | PASA | PASA | A1/A2/custodia ratificados antes del diseño; restantes Q2/Q3/A–H intactos; aceptación no se infiere de cierre/CI |

Ninguna excepción constitucional ni modificación de spec/checklist requerida. Sus notas históricas permanecen por el ciclo anterior;16/16 marcas vigentes y ratificación explícita autorizan esta fase. Puertas inicial y final reevaluadas sobre esta remediación: conformidad de diseño, sin acreditar seguridad, equidad, cierre remoto o capacidad ejecutadas.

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
├── quickstart.md                     # Protocolo futuro, no evidencia ejecutada
└── tasks.md                          # 113 pendientes históricas; NO modificado en Plan
~~~

tasks.md existe con113pendientes y requiere reconciliación nativa posterior; no se modifica ni se impone123 como cantidad futura. No nuevos documentos de roadmap/ADR paralelos: research es fuente de decisiones.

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

Sin violaciones constitucionales ni excepciones propuestas. Complejidad necesaria: generaciones/triggers por Q3, dispatcher porque hay clientes fuera del pool, negociación para JSON cerrado y propiedad durable para la admisión global ratificada.

| Complejidad añadida | Necesidad | Alternativa insuficiente y límite |
| --- | --- | --- |
| ReportAdmissionGuard4filas/HRA | Retener exclusividad más allá del COMMIT hasta cleanup | Xact-lock termina demasiado pronto; lock de sesión contamina pool o libera antes; conexión dedicada excede presupuesto |
| Tracker≤4/API y reparador de vuelo único | API viva con ACK/release fallido no puede olvidar propiedad | TTL/heartbeat no prueban cierre; supervisor solo de muertos no resuelve API viva |
| Canal A,R,A,C sobre reserva existente | Control y auditoría progresan sin nuevo pool | Prioridad estricta puede inanir una clase; el diseño equitativo requiere pruebas bajo condiciones de dependencia accesible |

No plataforma genérica de locks, nuevo servicio de negocio, brokers, caché de autorización ni documento paralelo. Solo componentes técnicos necesarios en el monolito/harness existentes; fuentes únicas en research/modelo/contratos/guía.

## Arquitectura y unidades de diseño

| Unidad | Responsabilidad/decisión | Fuente única |
| --- | --- | --- |
| U1 — Catálogos/oferta | Elegibilidad real, payload mínimo, namespace/version/canonicalización/TTL/cuotas, no HTTP cache | data-model§1/4; R1/R2/R4 |
| U2 — Coherencia | Generación durable por cambio, snapshot payload/vector, gate por solicitud y frontera temporal | R3/R4; data-model§2/3 |
| U3 — Redis seguro | Comandos/sockets acotados, breaker/probes, coalescencia/locks auxiliares sin autoridad | R5; contracts§3 |
| U4 — Presupuesto compartido | Admisión total, clases pool/dedicadas, guard durable y recuperación, auditoría equitativa, shutdown | R6; data-model§5; contracts§5 |
| U5 — SQL/integridad | Medir HRA/checkout/SQL, conservar invariantes/RateLimiterPostgres/workers y decidir optimización basada en evidencia | R7; quickstart§6 |
| U6 — Evidencia | Diagnóstico negociado, métricas limitadas, datos/sesiones reales, A–H/C/estrés y oráculos | R8/R9/R10; contracts§2/4; quickstart |

Flujo hit: recepción → admisión y gate primario → clave generacional → GET acotado/validación → cierre de autorización transaccional vigente con vector/tiempo → DTO contractual. No mantener lease SQL durante red auxiliar. Si el candidato perdió vigencia, usar SQL bajo la autorización final sin otro retry Redis. Miss: snapshot nuevo coherente autorizado → consulta SQL existente y frontera temporal → recheck actual antes de publicar → publicación auxiliar acotada. Contar todos los gates en G. Todo resultado conserva su observación; caché no confirma modificaciones.

Escritura: ruta existente/locks/autorización/negocio/recibo/auditoría → triggers de generaciones en misma transacción → COMMIT. A partir de él, solicitud nueva no puede admitir vector anterior; DEL es opcional. SET tardío tras fallo puede dejar bytes antiguos SOLO bajo clave inaccesible, nunca repoblar caché activa. Ese límite explícito evita afirmar atomicidad distribuida. Carreras y reloj se prueban como R3/R4.

## Recursos y laboratorio

Presupuesto inicial PG80 = 2×(pool24 + dedicadas3) + mantenimiento4 + observación2 + margen20; detalle por clase y ajuste previo en R6. Reportes global4/uno por sesión con propiedad durable0022 separada de transacción; control secuencial sobre reserva auditoría1/API, tracker≤4 y mantenimiento dentro de4global. Conservar8s/1scierre y códigos/auditoría SPEC-008; cleanup pendiente retiene propiedad tras HTTP, no amplía deadline. Redis4datos+1sonda/API,256MiB maxmemory/512MiB contenedor,4096claves/64KiB payload, cola/disciplina R5. Todos son diseños medibles;2000 usuarios no implican2000 conexiones.

La continuidad H usa demanda admitida y protección sobrecarga separadas. R5 y spec definen t0/t1,tD/tG,tS/tR: se prueban simultáneamente en dos procesos; ningún retry o offline queue evade1s/2s/30s. La API sana no necesita dejar de cachear si solo falla otra, pero ambas mantienen ruta de protección y evidencia por instancia.

En C usar credenciales/CSRF/cookies reales, sesiones activas individuales y fixture calculada para no agotar oferta. Macrociclo21/6/3, fórmulas enteras de toleranciaA1, cohorteEMIT y cuatro dimensionesA2, fases/cortes/demanda complementaria y3repeticiones están en quickstart§3–5/modelo§6. No usar timestamps finales k6 para cohortes ni borrar un fallo por reconciliación posterior. En F recursos/PG explícitos y alternancia por solicitud, nunca afinidad ni balanceador. El estrés3000 prueba degradación segura, no capacidad garantizada.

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
| FR-018 | US6 | AC-022/023 | SC-005/009 | U6: cuatro dimensionesA2/ledger EMIT-FIN-RECONCILE, contrato viejo intacto y counters sin PII |
| FR-019 | US5/US6 | AC-018/020/022/024 | SC-004/009/010/012 | U6: manifiesto/repeticiones, invalidar generador insuficiente |
| FR-020 | US6 | AC-021/024 | SC-005 | U6: tres C2000/1800s, toleranciaA1 entera/corrida, actividad y T/S disjuntos sin borrar fallos |
| FR-021 | US2/US6 | AC-008/020/021 | SC-004/005 | U5/U6: A/C/D separados, percentil por operación |
| FR-022 | US3/US4/US6 | AC-010/015/024 | SC-009/012 | U4/U6: identidad antes de secundarios, Stop independiente, custodia mínima7d y Clean elegible |
| FR-023 | US1/US2/US6 | AC-004/009/023 | SC-001/011 | U1/U6: sentinel privacidad/accesibilidad y acceso diagnóstico |

AC-001–024 están cubiertos y SC-001–012 aparecen al menos una vez. Matriz maestra D3/D4 permanece en spec§Fuentes; R1–R10 incluyen los requisitos y prueba de cada decisión. Q1 se operacionaliza en U6; Q2 en U3/U4/U6; Q3 en U1/U2. RNF-008/009:A;010:D/E;011:F;012:US5;013:R7;014/015:H. RF-065:R7. RF-062 queda pendiente formal sin declararlo cumplido; RF-063 conserva SPEC-003/004 y regresión de invalidación. RNF-016/017 y SPEC-011/012 fuera del incremento; COM-098/101 y NGINX/distribución corresponden a SPEC-010 por decisión expresa.

## Disposición de hallazgos y prerrequisitos de Tasks

Disposición de DISEÑO, no afirmación de implementación/pruebas. Spec y sus IDs son autoridad normativa; esta matriz permite revisar cada corrección sin informes paralelos.

| Hallazgo | Disposición vigente | Fuente canónica | Traza principal |
| --- | --- | --- | --- |
| A1 | Tolerancia inclusiva por corrida, cohortes completas y enteros, macrociclo exacto | research R9; modelo§6; quickstart§4 | FR-019/020/021; AC-021/022/024; SC-005/009 |
| A2 | Cuatro dimensiones, T/S exclusivos, fallo no borrado al conciliar | research R9; modelo§6; quickstart§4 | FR-018/020; AC-009/021/022; SC-003/005/009/011 |
| I1 | Fixture real dos procesos antes de consumidores US1 | research R9; quickstart§2 | FR-007/015/022; AC-014–016/024; SC-007/012 |
| I2 | Cuatro slots durables, CAS, tracker acotado, recuperación siete casos y dispatcher A,R,A,C | research R6; modelo§5 | FR-009/012/015; AC-009/015/016/019; SC-007/008/011 |
| I3 | Coalescencia local, origen duplicable acotado, NX solo publicadores y un GET | research R5; modelo§4; contrato§3 | FR-003/005/006; AC-002/003/010/013/019; SC-002/008/010 |
| I4 | Finalización idempotente antes de efectos/campañas, independiente de ACCEPT y Clean condicionado | research R9; modelo§6; quickstart§7 | FR-019/022; AC-024; SC-009/012 |
| U1 | Inventario contrastado109/107 y gate antes de parsers con auditoría, perfiles y recorridos adicionales | contracts/cache-performance.md§5 | FR-006/007/012/023; AC-004/011/012/023; SC-007/008/011 |
| I5 | Preflight básico, volumen antes100000, intensivo antesmasivo y preparación final | research R9; quickstart§1/3 | FR-013/019/020/022; AC-017/021/024; SC-005/006/009/012 |
| U2 | 0021 generaciones y0022guard definitivas limpias/upgrade/checksums, luego aditivas | research R10; modelo§5 | FR-003/008/012; AC-002/009/019; SC-002/003/008 |
| A3 | Accept específico/q0/duplicados/gramática/desempate y400/406 tras autorización, Vary acumulado | research R8; contrato§2 | FR-007/018/023; AC-004/022/023; SC-009/011 |

Tasks debe reconciliar113pendientes, sin copiar un número futuro impuesto. Necesidades de descomposición/dependencias (no nuevas tareas ejecutadas):

1. Guardas/configuración → RED de finalización → implementación y CHECK de provisión parcial/Stop/Clean → fundamentos. Todos los modos con efectos deben usar ese cierre desde el inicio, no esperar a T111/T112.
2. Tras fundamentos T025 histórico, mover el núcleo de T055 a fixture temprano con RED previo y CHECK de dos encarnaciones antes de T027–T051. T052 valida sesiones/revocación sobre fixture ya existente. Conservar consumidores cruzados US4/5 y campañas.
3. MatrizHTTP RED por operación/recorrido → formalización futura de los ocho contratos y gate GREEN, cubriendo middleware/prefilters/errores antes de aceptar nuevas respuestas. Revisar T030/T038 para evitar trabajos duplicados; regresiones ya verdes no son RED fabricado.
4. Preflight de volumen/factibilidad ANTES de T061/T064; intensivo ANTES de T074/T075; preparación final después de seed/login antes de cada Run. Infra insuficiente bloquea trabajo condicionado, no Stop.
5. T010–T014 como incremento coherente0021; RED/GREEN/CHECK propio de0022 antes de guardruntime. T068 condicional solo0023/siguiente, si beneficio medido; no tocar históricos. Citas explícitas de cada Entity.field de modelo§5/6 en sus tareas implementadoras; conservar las citas existentes de generaciones/envelope.
6. RED de guard global/recuperación/canal equitativo → modelo/admisión GREEN → CHECK causal antes de campañas. Incluir API viva con release fallido, adquisición aún capaz de confirmar, checkout tardío y backend remoto; no basta muerte de proceso.
7. Ledger/cortes/reloj/legitimidad/cuatro dimensiones/oráculo antes de runners. Runners dependen de código/pruebas/recursos válidos, no de éxito del ACCEPT previo. F reutiliza runnersA/C/E disponibles; Stress/diagnóstico reutilizan componentes listos sin exigir aprobaciónC. No campañas simultáneas en mismos recursos.
8. ACCEPT fallido queda pendiente; Collect/Reconcile/Stop y Clean elegible siguen accesibles. Cierre final exige todos los SC/evidencia/disposición; custodia incompatible impide declararlo. Mantener separación de regresión/CI ordinaria y lane intensivo.

## Puertas de finalización de Plan

- Phase0 R1–R10 remediadas con decisiones/alternativas/fuentes oficiales, sin preguntas normativas nuevas. Phase1 contiene campos/constraints, protocolos y pruebas futuras; no SQL/código ejecutable.
- Spec42533a2, checklist, Tasks113pendientes y ocho contratos heredados permanecen byte a byte intactos. performance.schema.json se conserva porque las nuevas dimensiones A2 están en el ledger y la negociación no requiere otro cuerpo de suplemento.
- Validar inventario contractual, campos/transiciones, fórmulas/umbrales, enlaces, trazabilidad, presupuesto80 y relaciones de orden de adquisición; demostrar documentalmente consistencia no equivale a ejecutar tests de locks/equidad/capacidad.
- Un commit lógico de remediación de los cinco artefactos editados; publicar solo rama009 y verificar CI documental. Sin instalaciones, servicios, DB, seeds, cargas o suites de código.
- GO documental para remediación nativa de Tasks tras revisión de este Plan. NO-GO para Implement hasta Tasks, Analyze y aprobación posterior. STOP al concluir Plan; no ejecutar Tasks/Analyze/Implement/Converge, PR o merge.

Riesgos residuales: contención HRA/generaciones y vector completo64shards, costoSQL de doblegate/control, presión de reserva independiente, fallo persistente de release y prueba de cierre remoto, reloj/generador y factibilidad de oferta pueden impedir SC-005/010 u otros criterios. No se rebajan ni se declaran medidos. Conservar GHSA/CVE heredados, OBS-008-09, timeouts y evidencia humana limitada; sin certificación productiva. Infraestructura intensiva y ubicación formal deRF-062 siguen pendientes; son restricciones de acreditación/disposición, no autorización para ampliar alcance. No contradicción normativa nueva identificada; garantías de ejecución requieren RED/GREEN/CHECK/ACCEPT reales.
