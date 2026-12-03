---
description: "Tareas ejecutables de SPEC-009, pendientes de Analyze y autorización de implementación"
---

# Tasks: SPEC-009 — Shared Cache, Performance and Scaling

**Input**: [spec.md](spec.md), [plan.md](plan.md), [research.md](research.md), [data-model.md](data-model.md), [contratos](contracts/cache-performance.md), [schema](contracts/performance.schema.json), [quickstart.md](quickstart.md) y checklist vigente, leídos directamente.

**Prerequisites**: Base ratificada `6fbc501c6768ca846622cdd57a574d2d4cb2db9f`, main `67021c71087c928bdde98060acc15947a4ddfd34`, rama `009-cache-and-scaling`, Constitución 1.0.0, Spec Kit 1.4.5.dev0. `setup-tasks.ps1 -Json` resolvió FEATURE_DIR absoluto, TASKS_TEMPLATE y TASKS_TEMPLATE_CONTENT compuesta; AVAILABLE_DOCS contiene research.md/data-model.md/contracts/quickstart.md.

**Tests**: TDD solicitado expresamente. RED/GREEN/CHECK/ACCEPT son tipos de actividad, no estados ya alcanzados. Las 113 tareas nacen pendientes; ninguna prueba/carga/instalación/base se ejecuta en Tasks. No generar commits rojos inválidos: mantener evidencia RED y confirmar el incremento lógico solo tras GREEN/CHECK.

**Organization**: Nueve fases por dependencia real; US1–US4 P1, US5–US6 P2. El único archivo creado en esta fase es tasks.md. No ejecutar Analyze/Implement/Converge ni crear PR/merge.

## Format: `[ID] [P?] [Story] Description`

Todas las líneas de tarea usan checkbox pendiente, ID secuencial y, en fases de historia, [USn]. [P] solo en pares de pruebas sobre archivos/recursos diferentes cuyo prerrequisito común ya terminó. Las citas FR/AC/SC y R son locales a SPEC-009; IDs abreviados por barra conservan el prefijo, por ejemplo AC-001/004 significa AC-001 y AC-004.

Cada tarea especifica tipo, archivos, dependencias y resultado/evidencia. CHECK es comprobación futura, ACCEPT ejecución futura de perfil; no se admite éxito por diseño ni porque CI ordinaria pase. RED debe fallar por comportamiento faltante real; regresiones que ya pasan se registran como baseline sin inventar fallos artificiales. Un test nuevo se escribe antes de su GREEN.

## Path Conventions

Rutas relativas al repositorio: apps/api/src, apps/api/tests, apps/api/prisma, apps/web/tests, docker, scripts/performance y specs/009-cache-and-scaling. Rutas fuente actuales se comprobaron por inventario; los archivos nuevos nombrados son destinos propuestos para Implement, no archivos existentes ni comandos acreditados. La migración 0021 es nueva y aditiva;0022 es condicional, no se crea sin evidencia. Cualquier ajuste de ubicación preserva responsabilidad/traza y se registra antes de modificar.

**Fuentes de restricciones de campos.** Las tareas GREEN citan explícitamente data-model.md y Entity.field para todos los campos tipados de CacheGeneration y CacheEnvelope. Esas citas son normativas; no repetir ni cambiar sus constraints. PerfilRun.runId cita la entidad de evidencia y el namespace UUID del modelo. WorkToken, ReportGuard y NotificationLease siguen data-model.md §5 y R6; no crearles campos de negocio nuevos.

**Evidencia futura.** Archivos de datos crudos/credenciales quedan fuera del repo en el directorio restringido del run definido por quickstart; tasks.md conserva solo resumen sanitizado y enlaces/hashes. No crear documentos paralelos de evidencia. Las tareas que modifican OpenAPI/guía/contratos son futuras; esta generación no los toca.

## Protocolo de ejecución Redis que deben resolver T020 y sus pruebas

Se aplica R5 sin ampliar 850 ms por solicitud ni hacer retry/segundo GET tras miss:

1. La solicitud admite trabajo y obtiene gate primario, luego ejecuta UN GET con deadline absoluto min(750 ms, presupuesto Redis restante), incluida cola. Coalescencia local espera≤100 ms dentro del presupuesto acumulado. Ningún socket offline/Promise.race deja trabajo pendiente.
2. Hit valida envelope y termina autorización/vector/tiempo SQL antes de entregar. Miss/error/candidato inválido carga SQL coherente bajo admisión/coalescencia; no realiza NX, otro GET, DEL o SET remotos adicionales en el flujo foreground. Perdida de validez final usa SQL sin bucle Redis.
3. Tras liberar leases SQL, un trabajo auxiliar admite como máximo la cola 16 y captura clave/vector/payload/validUntil; si está lleno o breaker abierto descarta publicación sin bloquear la respuesta. Para coordinar publicadores entre APIs: NX con token y TTL 1500 ms → recheck durable sin lease durante Redis → Lua de publicación con compare-token, cuota DBSIZE y payload capturado → compare-delete seguro. Perder propiedad/vigencia descarta; nunca renovar lock ni reetiquetar payload viejo. Las recargas SQL entre APIs pueden duplicarse solo dentro de cotas R5, sin prometer un único lector global.
4. Como refinamiento técnico interno, no nuevo SLO, cada trabajo auxiliar expira a 1250 ms desde encolarse, con cada comando≤750 ms y timeout limitado al remanente; no adquirir otro permiso anidado mientras retiene el anterior. No iniciar publicación/liberación si no queda margen; el lock expira y un SET tardío solo puede producir residuo generacional inaccesible. DELETE de corruptas y release son best-effort dentro de trabajo auxiliar acotado, nunca sumados clandestinamente a la espera del request.
5. Preservar R5/R6:4 datos+1 sonda por API,16 comandos/conexión, cola 64, connect 250 ms, reconexión supervisada 250–1000 ms, recarga 8/cola 16, coalescencia 128 claves/32 seguidores, Redis 256 MiB/512 MiB/4096 claves/65536 bytes. La cuota Lua cuenta envelopes Y locks atómicamente con DB 0 exclusivo; evicción no resetea un índice de cuotas ficticio. Deadline destruye socket y termina promesas, no revierte un comando que Redis ya recibió.

La secuencia solo concreta el orden/las cotas internas de tareas, sin cambiar Plan/Q3. Pruebas registran todos los comandos, tiempos y permisos para demostrar que separar trabajo auxiliar no oculta espera foreground ni costo SQL.

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Preparar herramientas y TEST exclusivo con guardas negativas antes de cualquier proceso secundario.

**Independent Test**: Preflight rechaza destinos ajenos, secretos expuestos, versiones y presupuestos inválidos antes de conectar; provisión autorizada acredita identidad/propietario.

- [ ] T001 CHECK — Verificar rama/base ratificadas, árbol y artefactos; registrar hash inicial y alcance autorizado sin modificar criterios. **Archivos:** `specs/009-cache-and-scaling/tasks.md`. **Dependencias:** ninguna. **Evidencia:** Hash, scope y prerrequisitos verificables en bitácora del incremento. **Traza:** FR-022/023; AC-024; SC-012; R1/R9/R10.
- [ ] T002 CHECK — Revisar antes de implementar cualquier modo del harness el corte de ventana, macroplan/mezcla observada y denominadores exactos del spec/quickstart; si el protocolo exige una tolerancia o interpretación material no ratificada, identificarla y obtener decisión antes de codificar, sin cambiar Plan silenciosamente. **Archivos:** `specs/009-cache-and-scaling/tasks.md`. **Dependencias:** T001. **Evidencia:** Regla de medición/corte predeclarada o bloqueo real identificado; ninguna tolerancia unilateral ni eliminación retrospectiva de intentos. **Traza:** FR-019/020/021; AC-021/022/024; SC-005/009; R9.
- [ ] T003 RED — Añadir negativas de URL personal/residual, run ajeno, propietario/destino discordantes, NODE_ENV incorrecto y credenciales en argumentos; comprobar rechazo antes de lanzar child/abrir socket, sin acceso a recursos excluidos. **Archivos:** `apps/api/tests/unit/spec009-lab-guards.unit.test.ts`. **Dependencias:** T002. **Evidencia:** Fallos por guardas faltantes, con contadores de llamadas prohibidas en cero; no errores de imports. **Traza:** FR-022/023; AC-024; SC-012; R1/R9/R10.
- [ ] T004 GREEN — Implementar validación del manifiesto y de procesos secundarios; extender comprobación exacta de destino creado y propietario, secretos externos y namespace por run, antes de migrar/sembrar/start/oráculo. **Archivos:** `scripts/performance/spec009-guards.ps1`, `apps/api/tests/support/test-database-target.ts`. **Dependencias:** T003. **Evidencia:** Negativas pasan; identidad real solo se consulta en TEST creado explícitamente, nunca base personal ni ocho residuales. **Traza:** FR-022/023; AC-024; SC-012; R1/R9/R10.
- [ ] T005 RED — Probar Node 24, pins/digests, suma global y clases, cotas Redis/HTTP, secretos y ausencia de defaults peligrosos; rechazo offline de configuración incompatible. **Archivos:** `apps/api/tests/unit/spec009-config.unit.test.ts`. **Dependencias:** T004. **Evidencia:** Tabla de casos límite de contracts/cache-performance.md §3 y R1/R5/R6, sin instalar en RED. **Traza:** FR-005/012/022; AC-019/024; SC-008/012; R1/R5/R6.
- [ ] T006 GREEN — Instalar reproduciblemente Node 24 verificable y @redis/client 6.4.0 exacto; configurar validación y Compose TEST independiente con PostgreSQL 16, Redis 8.12.0/k6 2.4.0 y digests anotados, sin upgrades ajenos. **Archivos:** `apps/api/package.json`, `package-lock.json`, `apps/api/src/config/env.ts`, `docker/docker-compose.spec009-test.yml`. **Dependencias:** T005. **Evidencia:** Versiones/digests, npm ci reproducible, config negativa/positiva y fórmula 80/24 verificadas; sin usar Compose personal. **Traza:** FR-005/012/022; AC-019/024; SC-008/012; R1/R5/R6.
- [ ] T007 GREEN — Implementar Provision/Start/Stop/Clean del harness bajo guardas, manifiesto inicial exclusivo y entorno explícito; arrancar con build/Node 24, retirar solo recursos propios y limpiar parcialmente si falla. **Archivos:** `scripts/performance/spec009.ps1`, `scripts/performance/spec009-resources.ps1`. **Dependencias:** T006. **Evidencia:** Dos recursos aislados y una API mínima; cierre/rollback de provisión sin wildcard, FLUSHALL compartido ni laboratorio humano. **Traza:** FR-022/023; AC-024; SC-012; R1/R9/R10.
- [ ] T008 CHECK — Ejecutar guardas y preflight básico; verificar credenciales fuera del repo y herencia explícita del entorno en todos los children; dejar recursos TEST con identidad registrada para fundamentos. **Archivos:** `apps/api/tests/unit/spec009-lab-guards.unit.test.ts`, `scripts/performance/spec009.ps1`. **Dependencias:** T007. **Evidencia:** Suite de guardas, puertos/propietario correctos y ningún acceso a recursos excluidos. **Traza:** FR-022/023; AC-024; SC-012; R1/R9/R10.

**Checkpoint:** T008 acredita esta fase únicamente con resultados reales. Conservar garantías de las fases previas.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Implementar piezas comunes de persistencia, cliente y admisión; bloquean las historias.

**Independent Test**: Upgrade/clean install y tests de límites reales pasan; la caché sigue desactivada por defecto hasta integrar una historia.

**CRITICAL**: Completar este checkpoint antes de integrar historias. Ningún GREEN elude aislamiento o simula una capacidad aún no medida.

- [ ] T009 CHECK — Contrastar cada escritor HTTP/no HTTP de data-model.md §3 con router/servicios/tablas y ordenar locks de dominio/generación; conservar HRA, gate 17007 y fence 17008 antes de diseñar triggers. **Archivos:** `apps/api/tests/support/spec009-writer-inventory.ts`, `apps/api/src/modules/medical-schedules/scheduling-transaction.ts`, `apps/api/src/modules/appointments/appointment-transaction.ts`. **Dependencias:** T008. **Evidencia:** Inventario ejecutable de casos y orden sin ciclos, incluyendo programación referida, resultados administrativos y SQL directo. **Traza:** FR-003/004/008; AC-002/006/007/009; SC-002/003; R3/R4/R7/R10.
- [ ] T010 RED — Probar instalación limpia y upgrade desde 0020 poblado, checksums previos, filas obligatorias, bigint, FK/PK/restricciones, permisos sin delete/reset y bypass seguro si falta una fila; cero upsert perezoso. **Archivos:** `apps/api/tests/integration/cache-generation-migration.test.ts`. **Dependencias:** T009. **Evidencia:** RED específico por estructura/garantía ausente; oráculo SQL independiente y datos sintéticos preservados. **Traza:** FR-003/004/008; AC-002/006/007/009; SC-002/003; R3/R4/R7/R10.
- [ ] T011 GREEN — Crear tabla/inicialización/privilegios aditivos posteriores a0020 y mapeo Prisma; implementar lectura decimal sin Number ni creación de filas por request. **Archivos:** `apps/api/prisma/migrations/0021_shared_cache_generations/migration.sql`, `apps/api/prisma/schema.prisma`, `apps/api/src/shared/cache/cache-generations.ts`. **Dependencias:** T010. **Evidencia:** Upgrade y clean install acreditan 67 filas/HRA y protección de generaciones sin alterar 0001–0020. **Traza:** FR-003/004/008; AC-002/006/007/009; SC-002/003; R3/R4/R7/R10. **Campos canónicos:** [data-model.md §2 — CacheGeneration.establishment_id](data-model.md#2-cachegeneration-durable); [data-model.md §2 — CacheGeneration.family](data-model.md#2-cachegeneration-durable); [data-model.md §2 — CacheGeneration.shard](data-model.md#2-cachegeneration-durable); [data-model.md §2 — CacheGeneration.generation](data-model.md#2-cachegeneration-durable); [data-model.md §2 — CacheGeneration.updated_at](data-model.md#2-cachegeneration-durable).
- [ ] T012 RED — Probar matriz de tablas escritoras, incrementos atómicos/ordenados, movimiento entre shards, no-op/replay, rollback y commit incierto; incluir escrituras SQL no HTTP y restauración con namespace nuevo. **Archivos:** `apps/api/tests/integration/cache-generation-writers.test.ts`. **Dependencias:** T011. **Evidencia:** Cada fila del inventario tiene caso y barrera; fallo de trigger identificado, nunca sleeps como prueba causal. **Traza:** FR-003/004/008; AC-002/006/007/009; SC-002/003; R3/R4/R7/R10.
- [ ] T013 GREEN — Implementar triggers técnicos/transition tables, hash unsigned estable y orden family/shard para todo el inventario; sin reglas de negocio ni Redis en SQL. **Archivos:** `apps/api/prisma/migrations/0021_shared_cache_generations/migration.sql`, `apps/api/src/shared/cache/cache-generations.ts`. **Dependencias:** T012. **Evidencia:** Vector coherente con commit, ambos destinos de reprogramación y restricciones intactas. **Traza:** FR-003/004/008; AC-002/006/007/009; SC-002/003; R3/R4/R7/R10. **Campos canónicos:** [data-model.md §2 — CacheGeneration.family](data-model.md#2-cachegeneration-durable); [data-model.md §2 — CacheGeneration.shard](data-model.md#2-cachegeneration-durable); [data-model.md §2 — CacheGeneration.generation](data-model.md#2-cachegeneration-durable); [data-model.md §2 — CacheGeneration.updated_at](data-model.md#2-cachegeneration-durable).
- [ ] T014 CHECK — Ejecutar upgrade/instalación/privilegios y carreras de triggers contra PostgreSQL TEST real; detectar deadlocks y revisar dependencia entre locks de dominio/generación antes de continuar. **Archivos:** `apps/api/tests/integration/cache-generation-migration.test.ts`, `apps/api/tests/integration/cache-generation-writers.test.ts`. **Dependencias:** T013. **Evidencia:** Checksums históricos, datos existentes, generación durable y orden de locks acreditados. **Traza:** FR-003/004/008; AC-002/006/007/009; SC-002/003; R3/R4/R7/R10.
- [ ] T015 RED — Probar canonicalización exacta, default/null/UUID/cursor, digest, campos cerrados, familia/ruta, vacío, tiempo, bytes corruptos/oversize y ausencia de secretos, sin convertir error en 200 vacío. **Archivos:** `apps/api/tests/unit/cache-envelope.unit.test.ts`. **Dependencias:** T014. **Evidencia:** Casos equivalentes y no equivalentes de filtros y sentinelas privados fallan por validación aún ausente. **Traza:** FR-001/002/004/023; AC-001/003/004/005; SC-001/002/011; R2/R4/R5.
- [ ] T016 GREEN — Implementar tipos/validadores de envelope, canonicalización y claves inmutables; aplicar formato de fuente canónica, exclusiones y TTL/jitter por familia. **Archivos:** `apps/api/src/shared/cache/cache-envelope.ts`, `apps/api/src/shared/cache/cache-key.ts`. **Dependencias:** T015. **Evidencia:** Validación semántica cerrada, key sin filtros crudos, bigints sin pérdida y sin renovar vigencia en hits. **Traza:** FR-001/002/004/023; AC-001/003/004/005; SC-001/002/011; R2/R4/R5. **Campos canónicos:** [data-model.md §4 — CacheEnvelope.schemaVersion](data-model.md#4-cacheenvelope-y-clave-redis); [data-model.md §4 — CacheEnvelope.family](data-model.md#4-cacheenvelope-y-clave-redis); [data-model.md §4 — CacheEnvelope.vectorDigest](data-model.md#4-cacheenvelope-y-clave-redis); [data-model.md §4 — CacheEnvelope.queryDigest](data-model.md#4-cacheenvelope-y-clave-redis); [data-model.md §4 — CacheEnvelope.observedAt](data-model.md#4-cacheenvelope-y-clave-redis); [data-model.md §4 — CacheEnvelope.validUntil](data-model.md#4-cacheenvelope-y-clave-redis); [data-model.md §4 — CacheEnvelope.payload](data-model.md#4-cacheenvelope-y-clave-redis); [data-model.md §4 — CacheEnvelope.payloadBytes](data-model.md#4-cacheenvelope-y-clave-redis).
- [ ] T017 RED — Probar en Redis TEST/socket controlado listener de errores, blackhole, comando en vuelo/cola, timeout efectivo y destroy; demostrar que Promise.race/abort solo no basta y que cada promesa termina. **Archivos:** `apps/api/tests/integration/cache-client-deadline.test.ts`. **Dependencias:** T016. **Evidencia:** Medición monotónica real de abandono y sockets pendientes; mocks de reloj solo como complemento. **Traza:** FR-005/006/017; AC-003/010/013/019; SC-008; R1/R5/R6.
- [ ] T018 GREEN — Implementar 4 clientes de datos+1 sonda/API, offlineQueue=false, sin reconexión/retry de request, admisión 16/conexión y cola 64; connect 250 ms, deadline 750 ms incluida espera y supervisor jitter 250–1000 ms. **Archivos:** `apps/api/src/shared/cache/redis-runtime.ts`. **Dependencias:** T017. **Evidencia:** Ningún comando falla esperando>1 s; al vencer se destruye socket y se rechazan compañeros; ausencia de trabajo huérfano. **Traza:** FR-005/006/017; AC-003/010/013/019; SC-008; R1/R5/R6.
- [ ] T019 RED — Probar cuotas de claves/bytes con concurrencia+evicción, token perdido, lock expulsado, expiración simultánea, cola auxiliar llena y presupuesto acumulado del request, incluyendo publicación tardía. **Archivos:** `apps/api/tests/integration/cache-pipeline-bounds.test.ts`. **Dependencias:** T018. **Evidencia:** Cap 4096 incluyendo locks y snapshot de todos los comandos/tiempos por solicitud/auxiliar. **Traza:** FR-003/005/006; AC-002/003/006/011/013/019; SC-002/008; R2/R3/R5/R6.
- [ ] T020 GREEN — Implementar protocolo de solicitud/auxiliar definido abajo: un GET foreground, coalescencia/SQL bajo admisión y publicación auxiliar capturada con NX/token, recheck, Lua condicionado y compare-delete; colas acotadas y cierre. **Archivos:** `apps/api/src/shared/cache/cache-coalescer.ts`, `apps/api/src/shared/cache/cache-publisher.ts`, `apps/api/src/shared/cache/cache-quota.lua`. **Dependencias:** T019. **Evidencia:** Presupuesto Redis acumulado≤850 ms/request, comandos≤750 ms, sin segundo GET/retry ni SQL sostenido durante Redis; cuotas R2/R5/R6 reales. **Traza:** FR-003/005/006; AC-002/003/006/011/013/019; SC-002/008; R2/R3/R5/R6. **Campos canónicos:** [data-model.md §4 — CacheEnvelope.vectorDigest](data-model.md#4-cacheenvelope-y-clave-redis); [data-model.md §4 — CacheEnvelope.queryDigest](data-model.md#4-cacheenvelope-y-clave-redis); [data-model.md §4 — CacheEnvelope.validUntil](data-model.md#4-cacheenvelope-y-clave-redis); [data-model.md §4 — CacheEnvelope.payloadBytes](data-model.md#4-cacheenvelope-y-clave-redis).
- [ ] T021 RED — Probar partición 17+1+4+1+1, pool compartido, foreground 256/wait 128/100 ms y todos los consumidores; añadir negativas de tokens anidados, ciclo entre clases, cancelación y cleanup aún pendiente. **Archivos:** `apps/api/tests/integration/resource-admission.test.ts`. **Dependencias:** T020. **Evidencia:** Oráculo de leases detecta duplicación de pool, escape de clase o liberación antes de cleanup, sin bloquear reservado audit/readiness. **Traza:** FR-012/016/017; AC-010/011/015/019; SC-007/008; R5/R6/R10.
- [ ] T022 GREEN — Implementar WorkToken/dispatcher por trabajo/lease compartido Prisma/pg, prefilters/auth/antiabuso/reportes/sondas y auditoría; sin token por cada statement anidado ni pools duplicados, y auditar tras liberar lease fallido. **Archivos:** `apps/api/src/shared/db/resource-admission.ts`, `apps/api/src/shared/db/prisma.ts`, `apps/api/src/modules/access-control/authz.middleware.ts`, `apps/api/src/modules/audit/audit.repository.ts`, `apps/api/src/shared/observability/readiness.ts`, `apps/api/src/shared/security/abuse-protection.ts`. **Dependencias:** T021. **Evidencia:** Fórmula global 80 y reserva por clase; token retenido hasta cleanup real. Cualquier saturación legítima queda separada de abuso. **Traza:** FR-012/016/017; AC-010/011/015/019; SC-007/008; R5/R6/R10.
- [ ] T023 RED — Probar rechazo previo a abrir R+P si no hay par disponible y recuperación separada; route-triggered recovery no evita la cota; mantener xid/fence y detectar conexión sin end. **Archivos:** `apps/api/tests/integration/notification-connection-budget.test.ts`. **Dependencias:** T022. **Evidencia:** Picos dedicados≤3/API y fallos antes de crear cliente; sin reconexión automática ni reutilizar identidad. **Traza:** FR-012/016/017; AC-010/011/015/019; SC-007/008; R5/R6/R10.
- [ ] T024 GREEN — Envolver todos los clientes dedicados con NotificationLease: reservarR+P atómicamente y recovery 1, liberar solo tras end/destroy; preservar watchdog/transacciones SPEC-007. **Archivos:** `apps/api/src/modules/notifications/notification-resource-session.ts`, `apps/api/src/modules/notifications/notification-attempt.service.ts`, `apps/api/src/modules/notifications/notification-recovery.service.ts`, `apps/api/src/shared/db/resource-admission.ts`. **Dependencias:** T023. **Evidencia:** Cap 3/API con callbacks de error/cierre seguros, sin perder evidencia durable. **Traza:** FR-012/016/017; AC-010/011/015/019; SC-007/008; R5/R6/R10.
- [ ] T025 CHECK — Ejecutar fundamentos con PostgreSQL/Redis reales y reservas agotadas; comprobar client.close/destroy, checkout 1 s, readiness≤5 s, pool y dedicated sin leaks; caché aún desactivada hasta US1. **Archivos:** `apps/api/tests/integration/resource-admission.test.ts`, `apps/api/tests/integration/cache-client-deadline.test.ts`, `apps/api/tests/integration/notification-connection-budget.test.ts`. **Dependencias:** T024. **Evidencia:** Fundamentos en verde, memoria/colas acotadas y sin cambios a reglas/aceptación. **Traza:** FR-012/016/017; AC-010/011/015/019; SC-007/008; R5/R6/R10.

**Checkpoint:** T025 acredita esta fase únicamente con resultados reales. Conservar garantías de las fases previas.

---

## Phase 3: User Story 1 — Catálogos confiables (Priority: P1) — MVP

**Goal**: Entregar las dos consultas institucionales con iguales resultados, permisos y frescura.

**Independent Test**: Ausente/fría/caliente equivalentes; CRUD confirmado cambia ambas APIs, lector antiguo no repuebla y revocación entre GET/autorización final deniega.

- [ ] T026 [P] [US1] RED — Ampliar contrato de ambos GET preservando DTO/orden/cursor/filtros/no-store; documentar casos de saturación nuevos y exclusión establecimiento/contactos. **Archivos:** `apps/api/tests/contract/cache-catalogs.contract.test.ts`. **Dependencias:** T025. **Evidencia:** RED por comportamiento nuevo faltante y regresión exacta del JSON actual. **Traza:** FR-001/002/003/023; AC-001/002/003/004; SC-001/002/011; R2/R3/R4.
- [ ] T027 [P] [US1] RED — Comparar paginación/normalización/empty/off/cold/warm y CRUD de especialidades/consultorios; usar casos independientes de SQL y capturas de campos prohibidos. **Archivos:** `apps/api/tests/integration/cache-catalogs.test.ts`. **Dependencias:** T025. **Evidencia:** Igualdad y invalidación por creación/actualización/desactivación/reactivación con fixtures TEST propias. **Traza:** FR-001/002/003/023; AC-001/002/003/004; SC-001/002/011; R2/R3/R4.
- [ ] T028 [US1] RED — Añadir barreras para commit antes del lector, snapshot antiguo/vector nuevo, escritura entre recheck/SET, ACK perdido, rollback y commit incierto; Redis recuperado con claves viejas nunca es hit activo. **Archivos:** `apps/api/tests/integration/cache-q3-races.test.ts`. **Dependencias:** T025. **Evidencia:** Orden causal acreditado; distinguir residuo físico inaccesible de contenido activo obsoleto. **Traza:** FR-002/003/007; AC-002/004; SC-001/002; R3/R4.
- [ ] T029 [US1] RED — Revocar sesión/rol/MFA o concesión entre GET y cierre autorizado; repetir hit frío/caliente con cuenta ajena y comprobar audit/denegación sin datos. **Archivos:** `apps/api/tests/integration/cache-final-authorization.test.ts`. **Dependencias:** T025. **Evidencia:** Pruebas fallan por ventana insegura real y no por headers artificialmente inválidos. **Traza:** FR-007/023; AC-004; SC-001/003; R3/R10.
- [ ] T030 [US1] GREEN — Formalizar 503 de saturación en contratos OpenAPI afectados antes de acreditar compatibilidad, manteniendo envelope/code/correlation/no-store y429 de abuso separado. **Archivos:** `specs/002-hra-catalogs/contracts/catalogs-openapi.yaml`, `specs/009-cache-and-scaling/contracts/cache-performance.md`. **Dependencias:** T026. **Evidencia:** Contrato y pruebas acuerdan código adicional; ninguna ruptura del DTO de éxito. **Traza:** FR-001/002/003/023; AC-001/002/003/004; SC-001/002/011; R2/R3/R4.
- [ ] T031 [US1] GREEN — Implementar gate primario, snapshot coherente payload/vector y cierre autorizado final; recheck y publicación bajo vector capturado fuera de lease, fallback SQL si cambia sin retry Redis. **Archivos:** `apps/api/src/shared/cache/cache-aside.ts`, `apps/api/src/shared/cache/cache-generations.ts`, `apps/api/src/modules/access-control/transactional-authz.ts`. **Dependencias:** T028, T029, T030. **Evidencia:** Q3 y revocación pasan incluso con SET tardío; Redis jamás autoriza negocio. **Traza:** FR-002/003/007; AC-002/004; SC-001/002; R3/R4. **Campos canónicos:** [data-model.md §2 — CacheGeneration.generation](data-model.md#2-cachegeneration-durable); [data-model.md §4 — CacheEnvelope.observedAt](data-model.md#4-cacheenvelope-y-clave-redis); [data-model.md §4 — CacheEnvelope.validUntil](data-model.md#4-cacheenvelope-y-clave-redis); [data-model.md §4 — CacheEnvelope.vectorDigest](data-model.md#4-cacheenvelope-y-clave-redis); [data-model.md §4 — CacheEnvelope.payload](data-model.md#4-cacheenvelope-y-clave-redis).
- [ ] T032 [US1] GREEN — Integrar exclusivamente listActive de especialidades/consultorios y dependencias en app, preservando parsers/cursor/DTO; activar familias configuradas y respetar bypass de search libre/entradas inválidas. **Archivos:** `apps/api/src/modules/catalogs/specialty.service.ts`, `apps/api/src/modules/catalogs/consultation-room.service.ts`, `apps/api/src/modules/catalogs/catalogs.routes.ts`, `apps/api/src/app.ts`. **Dependencias:** T031, T027. **Evidencia:** Dos rutas entregan contenido idéntico y autorizado; no cachear establecimiento ni respuestas HTTP. **Traza:** FR-001/002/003/023; AC-001/002/003/004; SC-001/002/011; R2/R3/R4.
- [ ] T033 [US1] CHECK — Ejecutar contratos/igualdad/carreras/revocación con los fundamentos reales y registrar RED/GREEN del MVP antes del commit lógico. **Archivos:** `apps/api/tests/contract/cache-catalogs.contract.test.ts`, `apps/api/tests/integration/cache-catalogs.test.ts`, `apps/api/tests/integration/cache-q3-races.test.ts`, `apps/api/tests/integration/cache-final-authorization.test.ts`. **Dependencias:** T032. **Evidencia:** US1 independiente en verde; no declarar acreditados 2000 usuarios. **Traza:** FR-001/002/003/023; AC-001/002/003/004; SC-001/002/011; R2/R3/R4.

**Checkpoint:** T033 acredita esta fase únicamente con resultados reales. MVP limitado a US1; no acredita 2000 usuarios.

---

## Phase 4: User Story 2 — Disponibilidad y reserva segura (Priority: P1)

**Goal**: Extender caché a la oferta real y preservar transacciones y todos sus escritores.

**Independent Test**: Contenido/total/cursor/tiempo coherentes y Q3 en cada escritor, incluida referencia/SQL directo; reservas solo por validación PostgreSQL.

- [ ] T034 [P] [US2] RED — Probar contrato cerrado de availability, filtro/cursor/total/asOf/zone y503 documentado; mantener admin scheduling y datos propios fuera de la caché. **Archivos:** `apps/api/tests/contract/cache-availability.contract.test.ts`. **Dependencias:** T033. **Evidencia:** RED de representación/degradación faltante sin cambiar autorización de lectura paciente. **Traza:** FR-001/002/007/023; AC-005/007; SC-001/011; R2/R3.
- [ ] T035 [P] [US2] RED — Probar frontera de inicio de cupo, medianoche/horizonte, policy effective_from/until, resultado vacío y elementos fuera de página; invalidar todo el total/cursor, no solo filas devueltas. **Archivos:** `apps/api/tests/integration/cache-offer-time.test.ts`. **Dependencias:** T033. **Evidencia:** Reloj DB y barreras controladas detectan entradas aún con TTL pero temporalmente inválidas. **Traza:** FR-002/003/004; AC-005/006; SC-001/002; R3/R4.
- [ ] T036 [US2] RED — Instanciar cada fila de data-model.md §3 en ambas APIs y SQL no HTTP: catálogo/establecimiento/médico/cobertura/política/agenda/excepción/ocupación/supresión/resultado/referencia, preservando privacidad. **Archivos:** `apps/api/tests/integration/cache-offer-writers.test.ts`, `apps/api/tests/support/spec009-writer-inventory.ts`. **Dependencias:** T033. **Evidencia:** Inventario completo compara vector y contenido/total; movimiento invalida origen/destino; writer sin cobertura falla explícitamente. **Traza:** FR-002/003/004/008/009; AC-005/006/007/009; SC-001/002/003/011; R3/R4/R7.
- [ ] T037 [US2] RED — Añadir contienda inicial≥100 por un cupo y cupos independientes, replay/cambio de intención, rollback y commit incierto con consultas obsoletas; no convertir disponibilidad en confirmación. **Archivos:** `apps/api/tests/integration/cache-booking-integrity.test.ts`. **Dependencias:** T033. **Evidencia:** Una confirmación/resto conflictos en cupo único; cero pérdidas/duplicados/accesos indebidos con oráculo independiente. **Traza:** FR-008/010; AC-007/008/009; SC-003/011; R3/R4/R7.
- [ ] T038 [US2] GREEN — Formalizar 503 y preservar errores/DTO vigentes en contrato scheduling; registrar compatibilidad sin nuevos endpoints ni agenda administrativa cacheada. **Archivos:** `specs/003-medical-schedules/contracts/schedules-openapi.yaml`, `specs/009-cache-and-scaling/contracts/cache-performance.md`. **Dependencias:** T034. **Evidencia:** Contrato y prueba RED acordados antes de aceptación HTTP. **Traza:** FR-001/002/007/023; AC-005/007; SC-001/011; R2/R3.
- [ ] T039 [US2] GREEN — Extender consulta canónica existente para contenido, total, cursor y próxima frontera del conjunto completo en mismo snapshot; comprobar vector control+64 y usar reloj DB/asOf validado. **Archivos:** `apps/api/src/modules/medical-schedules/availability.service.ts`, `apps/api/src/shared/cache/offer-validity.ts`. **Dependencias:** T035, T038. **Evidencia:** No duplicar elegibilidad; entradas vacías/otras páginas respetan tiempo y payload. **Traza:** FR-002/003/004; AC-005/006; SC-001/002; R3/R4. **Campos canónicos:** [data-model.md §4 — CacheEnvelope.observedAt](data-model.md#4-cacheenvelope-y-clave-redis); [data-model.md §4 — CacheEnvelope.validUntil](data-model.md#4-cacheenvelope-y-clave-redis); [data-model.md §4 — CacheEnvelope.payload](data-model.md#4-cacheenvelope-y-clave-redis); [data-model.md §4 — CacheEnvelope.vectorDigest](data-model.md#4-cacheenvelope-y-clave-redis).
- [ ] T040 [US2] GREEN — Integrar cache-aside en availability preservando autorización final y fallback dentro de su transacción; reconstruir asOf solo tras validar vector/tiempo y limitar a consulta elegible. **Archivos:** `apps/api/src/modules/medical-schedules/scheduling.routes.ts`, `apps/api/src/shared/cache/cache-aside.ts`, `apps/api/src/app.ts`. **Dependencias:** T039, T036, T037. **Evidencia:** Ruta es compatible y writer test pasa sin modificar reglas de reserva, HRA o idempotencia. **Traza:** FR-002/003/004/008/009; AC-005/006/007/009; SC-001/002/003/011; R3/R4/R7.
- [ ] T041 [US2] CHECK — Ejecutar carrera lector/escritor, ACK perdido, recuperación y fronteras para oferta; verificar que cada trigger técnico cubre la tabla aunque su llamador no sea HTTP. **Archivos:** `apps/api/tests/integration/cache-offer-writers.test.ts`, `apps/api/tests/integration/cache-q3-races.test.ts`, `apps/api/tests/integration/cache-offer-time.test.ts`. **Dependencias:** T040. **Evidencia:** Cero admisiones de generación antigua; evidencia de residuos inaccesibles, sin afirmar ausencia de bytes antiguos. **Traza:** FR-002/003/004/008/009; AC-005/006/007/009; SC-001/002/003/011; R3/R4/R7.
- [ ] T042 [US2] CHECK — VerificarD de integridad y reserva/reprogramación/cancelación con recibos/eventos/ocupaciones, autorización vigente y destinos independientes; registrar latencias aparte del perfilA. **Archivos:** `apps/api/tests/integration/cache-booking-integrity.test.ts`, `apps/api/tests/integration/appointments-load-oracle.ts`. **Dependencias:** T041. **Evidencia:** Una confirmación por cupo y trazabilidad de cada intento/recibo; sin pérdida tras commit incierto. **Traza:** FR-008/010; AC-007/008/009; SC-003/011; R3/R4/R7.
- [ ] T043 [US2] CHECK — Repetir regresiones de referencias, notificación durable y reportes/CSV al corte con caché activa y revocación; no cachear ningún dato protegido ni activar envío operativo. **Archivos:** `apps/api/tests/integration/referrals-scheduling.test.ts`, `apps/api/tests/integration/notification-referred-confirmation.test.ts`, `apps/api/tests/integration/report-export.integration.test.ts`. **Dependencias:** T042. **Evidencia:** Semánticas SPEC-004–008 intactas y evidencia correlacionada. **Traza:** FR-007/009/016/023; AC-004/009/015; SC-003/011; R7/R10.
- [ ] T044 [US2] CHECK — Consolidar contratos, escritores, tiempo e integridad y verificar que no se retiraron bloqueos/restricciones por hipótesis de rendimiento. **Archivos:** `apps/api/tests/integration/cache-offer-writers.test.ts`, `apps/api/src/modules/medical-schedules/scheduling-transaction.ts`. **Dependencias:** T043. **Evidencia:** US2 independiente en verde con inventario de escritores certificado y sin ampliar alcance. **Traza:** FR-002/003/004/008/009; AC-005/006/007/009; SC-001/002/003/011; R3/R4/R7.

**Checkpoint:** T044 acredita esta fase únicamente con resultados reales. Conservar garantías de las fases previas.

---

## Phase 5: User Story 3 — Continuidad ante fallos y ráfagas (Priority: P1)

**Goal**: Mantener servicio esencial admitido y proteger persistencia ante fallo Redis.

**Independent Test**: Blackhole/socket/expiración/saturación producen deadlines reales y recuperación sin datos obsoletos; H completo se acredita después en US6.

- [ ] T045 [P] [US3] RED — Probar Redis lento/caído/blackhole real con colas y sockets en vuelo, idle segunda API, recuperación y entradas antiguas; capturar t0/t1, tD/tG, tS/tR sin reloj simulado como única evidencia. **Archivos:** `apps/api/tests/integration/cache-resilience.test.ts`. **Dependencias:** T044. **Evidencia:** Casos de plazos 1/2/30 s fallan por transición/cancelación faltante, no por contenedor mal preparado. **Traza:** FR-005/006/017; AC-003/010/013/019; SC-008; R1/R5/R6.
- [ ] T046 [P] [US3] RED — Probar expiración masiva, evicción/corrupción, cuota concurrente 4096 incluidos locks, recarga/seguidores al máximo, HTTP 256+128 y fallback sin cola ilimitada; toda negativa mantiene causa. **Archivos:** `apps/api/tests/integration/cache-overload.test.ts`. **Dependencias:** T044. **Evidencia:** Picos de claves/bytes/recargas/esperas, publicación descartada y ninguna saturación declarada como éxito. **Traza:** FR-005/006/012; AC-003/010/011/019; SC-008; R2/R5/R6.
- [ ] T047 [US3] GREEN — Implementar NORMAL/DEGRADED/RECOVERING/CLOSED, probes 250 ms incluso sin usuarios,3 éxitos+lectura/renovación coherente y reconexión supervisada acotada; sin precalentamiento masivo. **Archivos:** `apps/api/src/shared/cache/cache-health.ts`, `apps/api/src/shared/cache/redis-runtime.ts`. **Dependencias:** T045. **Evidencia:** Ambas instancias cumplen detección/protección y recuperación; particiones asimétricas registradas por instancia; no reconectar dentro de negocio. **Traza:** FR-005/006/017; AC-003/010/013/019; SC-008; R1/R5/R6.
- [ ] T048 [US3] GREEN — Integrar fallback SQL bajo el mismo presupuesto finito y503 correlacionado/no-store/Retry-After 1 antes de iniciar trabajo; mantener 429 abuso y respuestas propias de reportes. **Archivos:** `apps/api/src/shared/db/resource-admission.ts`, `apps/api/src/shared/http/errors.ts`, `apps/api/src/shared/cache/cache-aside.ts`. **Dependencias:** T046, T047. **Evidencia:** Cola llena/tiempo agotado rechaza explícitamente; operación confirmada no se pierde ni se convierte en rollback ficticio. **Traza:** FR-005/006/012; AC-003/010/011/019; SC-008; R2/R5/R6.
- [ ] T049 [US3] GREEN — Conectar stop/drain del auxiliar y jobs con cierre API: detener admisión, drenajeRedis≤250 ms y destroy pendiente; leasesSQL/dedicados conservan cleanup durable antes de liberar tokens. **Archivos:** `apps/api/src/server.ts`, `apps/api/src/app.ts`, `apps/api/src/shared/cache/cache-publisher.ts`. **Dependencias:** T048. **Evidencia:** Cierre con comandos, publicación y transacción en vuelo termina sin fugas ni reintentos infinitos. **Traza:** FR-005/006/017; AC-003/010/013/019; SC-008; R1/R5/R6.
- [ ] T050 [US3] CHECK — Ejecutar pruebas de fallo/evicción/colas y cierre con servicios reales; comprobar cada plazo H en escenarios cortos controlados, readiness≤5 s y health independiente. **Archivos:** `apps/api/tests/integration/cache-resilience.test.ts`, `apps/api/tests/integration/cache-overload.test.ts`. **Dependencias:** T049. **Evidencia:** US3 funcional en verde; la caída≥5 min y sobrecarga del perfilH quedan en su aceptación US6, sin fingir completarla aquí. **Traza:** FR-005/006/017; AC-003/010/013/019; SC-008; R1/R5/R6.
- [ ] T051 [US3] CHECK — Conservar RF-065 bajo Redis caído: usuario/ruta abusivo recibe 429, tráfico legítimo y saturación se clasifican aparte; PostgreSQL caído no habilita acceso desde caché. **Archivos:** `apps/api/tests/integration/abuse-protection.integration.test.ts`, `apps/api/tests/integration/cache-resilience.test.ts`. **Dependencias:** T050. **Evidencia:** RateLimiterPostgres/no bypass y ceros de integridad, sin relajar umbrales de seguridad. **Traza:** FR-007/011/017; AC-004/010/012; SC-003/007/008; R6/R7.

**Checkpoint:** T051 acredita esta fase únicamente con resultados reales. Conservar garantías de las fases previas.

---

## Phase 6: User Story 4 — Operación con dos instancias (Priority: P1)

**Goal**: Acreditar continuidad de sesión/negocio y límites globales mediante procesos independientes.

**Independent Test**: Solicitudes alternadas conservan permisos, idempotencia y efectos; reportes≤4 global y≤1/sesión, workers/fences durables y presupuesto global intactos.

- [ ] T052 [P] [US4] RED — Probar dos procesos con login/cookies/CSRF reales y secretos efímeros comunes; alternar peticiones, revocar sesión/rol/MFA/grant y repetir idempotencia desde otra instancia. **Archivos:** `apps/api/tests/integration/cache-two-api-auth.test.ts`. **Dependencias:** T051. **Evidencia:** Cuentas legítimas funcionan antes de revocación; negativas cruzadas y un resultado durable después. **Traza:** FR-007/011/015; AC-012/014/016; SC-003/007; R6/R7/R10.
- [ ] T053 [P] [US4] RED — Probar máximo 4 reportes globales y1/sesión, colisiones conservadoras, cancelación/cleanup, cuatro slots y respuestas específicas por ruta; guards no consumen conexión extra. **Archivos:** `apps/api/tests/integration/report-global-admission.test.ts`. **Dependencias:** T051. **Evidencia:** RED demuestra bypass actual entre procesos; auditar rechazos antes de entregar y mantener 8 s/cierre 1 s. **Traza:** FR-009/012/015; AC-009/015/016/019; SC-007/008/011; R6/R8.
- [ ] T054 [US4] RED — Probar 2 workers/sweeps y route-recovery bajo saturación: candidates SKIP LOCKED, parR+P, recuperación, checkpoint y notificación/conciliación sin efectos duplicados. **Archivos:** `apps/api/tests/integration/cache-two-api-workers.test.ts`. **Dependencias:** T051. **Evidencia:** Barreras y oráculo de evidencia/recibos cubren pérdidas de proceso y trabajo pendiente, sin activar operación real. **Traza:** FR-009/012/016; AC-009/015/019; SC-003/007/011; R6/R7/R10.
- [ ] T055 [US4] GREEN — Completar Start/Stop con dos Express realmente independientes y puertos alternados, misma configuración/secretos no versionados, validación antes de cada child y registro de identidad. **Archivos:** `scripts/performance/spec009.ps1`, `scripts/performance/spec009-resources.ps1`. **Dependencias:** T052. **Evidencia:** Dos PIDs y dos instanceIDs, ninguna afinidad ni NGINX; sesiones válidas por rutas normales. **Traza:** FR-007/011/015; AC-012/014/016; SC-003/007; R6/R7/R10.
- [ ] T056 [US4] GREEN — Implementar guard de sesión primero y try-lock de 4 slots transaccionales sin espera en el lease existente; conservar Set local hasta cleanup y respuestas/auditoría SPEC-008. **Archivos:** `apps/api/src/modules/reports/report-transaction.ts`. **Dependencias:** T053, T055. **Evidencia:** Máximo global y por sesión con cierre automático; no duplicar pool/lease ni cambiar presupuesto. **Traza:** FR-009/012/015; AC-009/015/016/019; SC-007/008/011; R6/R8.
- [ ] T057 [US4] GREEN — Integrar token background único compartido por source-discovery/worker y sweep por proceso, sin sostenerlo al adquirir parR+P; preservar orden de locks/fences y evidencia durable. **Archivos:** `apps/api/src/modules/notifications/notification-worker.ts`, `apps/api/src/modules/notifications/notification-dispatch.service.ts`, `apps/api/src/modules/appointments/appointment-impact-sweep.ts`, `apps/api/src/server.ts`. **Dependencias:** T054, T056. **Evidencia:** No ciclo foreground/background/dedicadas; par reservado antes de abrir, sin duplicados con 2 procesos. **Traza:** FR-009/012/016; AC-009/015/019; SC-003/007/011; R6/R7/R10.
- [ ] T058 [US4] CHECK — Ejecutar sesiones, revocación, recibos y RF-065 alternados, cache compartida y secretos coherentes; observar presupuesto global, no solo sumas de configuración. **Archivos:** `apps/api/tests/integration/cache-two-api-auth.test.ts`, `apps/api/tests/integration/abuse-protection.integration.test.ts`. **Dependencias:** T057. **Evidencia:** Equivalencia y negativas entre instancias; no nueva autoridad de acceso en Redis. **Traza:** FR-007/011/015; AC-012/014/016; SC-003/007; R6/R7/R10.
- [ ] T059 [US4] CHECK — Verificar guardas de reportes/catálogo/exportación ante timeout, rollback, commit incierto, cliente cortado y cleanup lento, con slot/session retenidos hasta liberación real. **Archivos:** `apps/api/tests/integration/report-global-admission.test.ts`, `apps/api/tests/integration/report-transaction-budget.integration.test.ts`. **Dependencias:** T058. **Evidencia:** Máximo 4 global y1 sesión con respuestas existentes y evidencia persistida; sin leaks postrespuesta. **Traza:** FR-009/012/015; AC-009/015/016/019; SC-007/008/011; R6/R8.
- [ ] T060 [US4] CHECK — Ejecutar regresiones SPEC-007 y conciliación con dos APIs y fallos de proceso; verificar que cada fuente/efecto conserva identidad y confirmación independiente de timers locales. **Archivos:** `apps/api/tests/integration/cache-two-api-workers.test.ts`, `apps/api/tests/integration/notification-contention.test.ts`. **Dependencias:** T059. **Evidencia:** US4 completa, límites globales y cero pérdida/duplicación; F de rendimiento queda para US6. **Traza:** FR-009/012/016; AC-009/015/019; SC-003/007/011; R6/R7/R10.

**Checkpoint:** T060 acredita esta fase únicamente con resultados reales. Conservar garantías de las fases previas.

---

## Phase 7: User Story 5 — Listados voluminosos y optimización (Priority: P2)

**Goal**: Medir costos reales y mejorar únicamente lo justificado sin perder integridad.

**Independent Test**: Paginación 100000 sin pérdida y medición separada de gates/SQL/locks; ningún índice/lock se altera sin evidencia antes/después.

- [ ] T061 [P] [US5] RED — Extender prueba de 100000 filas con caché/dosAPI/carga ajena, cursores cruzados y límites sin instantánea inventada; cotejar todo el conjunto fijo con SQL independiente. **Archivos:** `apps/api/tests/integration/cache-pagination-scale.test.ts`. **Dependencias:** T060. **Evidencia:** RED por cobertura/garantía nueva ausente, no exigir que falle el recorrido ya acreditado. **Traza:** FR-002/013/019; AC-017/024; SC-006/009; R7/R9.
- [ ] T062 [P] [US5] RED — Probar observador que cuente auth inicial/final, gate/vector, payload, recheck, triggers y auxiliares sin duplicar; separar checkout/SQL/HRAwait/hold/deadlocks/retries y no usar queries crudas como labels. **Archivos:** `apps/api/tests/integration/cache-sql-accounting.test.ts`. **Dependencias:** T060. **Evidencia:** Oráculo de sentencias conocido contrasta counters; fallo por instrumentos faltantes. **Traza:** FR-005/010/014/019; AC-003/008/018/019/022; SC-003/009/010; R3/R4/R6/R7.
- [ ] T063 [US5] GREEN — Implementar medición acotada de SQL/esperas y colector TEST pg_stat_activity/locks/blocking_pids/stat_statements; clasificar por operación estática sin secretos. **Archivos:** `apps/api/src/shared/db/query-observer.ts`, `scripts/performance/spec009-sql-observer.ps1`. **Dependencias:** T062. **Evidencia:** Costos totales y p95/p99 descompuestos, incluyendo todos los gates y generación; instrumentación declarada. **Traza:** FR-005/010/014/019; AC-003/008/018/019/022; SC-003/009/010; R3/R4/R6/R7.
- [ ] T064 [US5] GREEN — Preparar fixture/oráculo de volumen y resolver solo regresiones demostradas de paginación/ámbitos sin alterar orden/contrato ni cachear referencias privadas. **Archivos:** `apps/api/tests/integration/cache-pagination-scale.test.ts`, `apps/api/tests/integration/referrals-pagination-scale.test.ts`. **Dependencias:** T061, T063. **Evidencia:** Recorrido 100000 comparado íntegro con carga externa; si servicio previo ya cumple, no forzar cambio productivo. **Traza:** FR-002/013/019; AC-017/024; SC-006/009; R7/R9.
- [ ] T065 [US5] CHECK — Medir off/fría/caliente por familia y D/E con fixture acotada, manteniendo HRA y RateLimiterPostgres; comparar número SQL total/consulta elegible y costo del vector 64 con cambios de oferta. **Archivos:** `apps/api/tests/integration/cache-sql-accounting.test.ts`, `apps/api/tests/integration/cache-booking-integrity.test.ts`. **Dependencias:** T064. **Evidencia:** Baseline antes de optimizar, EXPLAIN/ANALYZE solo TEST, selectividad/costo de escritura y waits observados; no es todavía G intensivo. **Traza:** FR-005/010/014/019; AC-003/008/018/019/022; SC-003/009/010; R3/R4/R6/R7.
- [ ] T066 [US5] CHECK — Decidir con resultados si hay beneficio SQL neto y cuello probado; registrar hipótesis/planes/datos y disposición en bitácora de tasks, sin orden incondicional de retirar HRA o añadir índices. **Archivos:** `specs/009-cache-and-scaling/tasks.md`, `apps/api/src/modules/medical-schedules/scheduling-transaction.ts`. **Dependencias:** T065. **Evidencia:** Si no cumple SC-010, bloquear solo incremento afectado y justificar refinamiento dentro de alcance; decisión normativa nueva requiere propietario. **Traza:** FR-005/010/014/019; AC-003/008/018/019/022; SC-003/009/010; R3/R4/R6/R7.
- [ ] T067 [US5] RED — Solo si la decisión documentada justifica refinamiento, añadir barreras/regresiones de todos los escritores y sus invariantes sustitutos antes de tocar locks/índices; si no procede, registrar no aplicabilidad razonada. **Archivos:** `apps/api/tests/integration/cache-query-refinement.test.ts`. **Dependencias:** T066. **Evidencia:** RED causal del problema medido, o disposición sin ejecutar test inventado; ningún cambio silencioso a criterios. **Traza:** FR-005/010/014/019; AC-003/008/018/019/022; SC-003/009/010; R3/R4/R6/R7.
- [ ] T068 [US5] GREEN — Aplicar únicamente refinamiento previamente justificado de consulta/índice/locks con todas las garantías sustitutas; si requiere persistencia usar migración nueva posterior a0021, nunca editar una ya aplicada. **Archivos:** `apps/api/src/modules/medical-schedules/availability.service.ts`, `apps/api/src/modules/medical-schedules/scheduling-transaction.ts`, `apps/api/prisma/migrations/0022_measured_query_refinement/migration.sql`. **Dependencias:** T067. **Evidencia:** Antes/después y escritura/integridad acreditados, o ausencia de cambio justificada. No crear 0022 si no hay optimización demostrada. **Traza:** FR-005/010/014/019; AC-003/008/018/019/022; SC-003/009/010; R3/R4/R6/R7.
- [ ] T069 [US5] CHECK — Repetir mediciones y todas las carreras afectadas con datos/demanda iguales; verificar ahorro SQL neto, p95/p99 y costo de escritura, conservando limitadores y restricciones. **Archivos:** `apps/api/tests/integration/cache-sql-accounting.test.ts`, `apps/api/tests/integration/cache-query-refinement.test.ts`, `apps/api/tests/integration/cache-generation-writers.test.ts`. **Dependencias:** T068. **Evidencia:** Refinamiento útil o disposición sin cambio, sin claims de mejora no medida ni pérdida de invariantes. **Traza:** FR-005/010/014/019; AC-003/008/018/019/022; SC-003/009/010; R3/R4/R6/R7.
- [ ] T070 [US5] CHECK — Cerrar US5 con paginación completa, exposición/cursor, instrumentos y comparación verificable; remitir evidencia agregada a tasks sin documentos paralelos. **Archivos:** `apps/api/tests/integration/cache-pagination-scale.test.ts`, `specs/009-cache-and-scaling/tasks.md`. **Dependencias:** T069. **Evidencia:** SC-006 probado y medición lista para G/C; si persiste ahorro insuficiente se mantiene bloqueo del incremento y no se declara SC-010. **Traza:** FR-002/013/019; AC-017/024; SC-006/009; R7/R9.

**Checkpoint:** T070 acredita esta fase únicamente con resultados reales. Conservar garantías de las fases previas.

---

## Phase 8: User Story 6 — Evaluación de capacidad (Priority: P2)

**Goal**: Implementar observabilidad/harness y acreditar todos los perfiles con datos útiles e independientes.

**Independent Test**: 2000 sesiones activas≥30 min, Q1 real, métricas por operación y oráculos; si falta infraestructura/validez no se aprueba SC-005 aunque CI sea verde.

- [ ] T071 [P] [US6] RED — Probar modos Preflight/Provision/Start/Run/Reconcile/Collect/Stop/Clean, manifiesto inmutable, run cruzado, archivos de sesión expuestos y child con entorno erróneo; rechazo antes de efecto. **Archivos:** `apps/api/tests/unit/spec009-harness.unit.test.ts`. **Dependencias:** T070. **Evidencia:** Cada modo tiene positivos/negativos verificables; no invocar herramientas reales contra destinos ficticios. **Traza:** FR-019/020/022/023; AC-021/024; SC-005/009/012; R1/R6/R9/R10.
- [ ] T072 [P] [US6] RED — Probar factibilidad de 3000 actores y bound de cupos bajo políticas/horizonte/recursos/especialidad/día/solapes; rechazar hashes ficticios, agotamiento, fixtures ilegítimas y cambios de perfil. **Archivos:** `apps/api/tests/integration/spec009-fixture-validity.test.ts`. **Dependencias:** T070. **Evidencia:** RED por provisión insuficiente sin desactivar restricciones/triggers; escenario privilegiado exige MFA real. **Traza:** FR-019/020/022/023; AC-021/024; SC-005/009/012; R1/R6/R9/R10.
- [ ] T073 [US6] GREEN — Completar manifiesto inmutable, Preflight/Run dispatcher y entorno de todos los modos; fijar SHA/configuración, hardware, identidades, presupuesto y archivos secretos externos antes de probar. **Archivos:** `scripts/performance/spec009.ps1`, `scripts/performance/spec009-manifest.ps1`. **Dependencias:** T071. **Evidencia:** Cada modo valida hash/run/propietario; Start heredado usa configuración compatible y ningún secreto aparece en CLI/logs. **Traza:** FR-019/020/022/023; AC-021/024; SC-005/009/012; R1/R6/R9/R10. **Campos canónicos:** [data-model.md §6 — PerfilRun.runId](data-model.md#6-evidencia-y-estados-de-operación).
- [ ] T074 [US6] GREEN — Implementar seed de rendimiento válida por chunks y particiones/SharedArray; preparar 3000 cuentas Argon 2/contacto/verificación/vínculo/eligibilidad reales y oferta según bound del quickstart, sin omitir reglas ni reset en medida. **Archivos:** `apps/api/prisma/seeds/spec009-performance.seed.ts`, `scripts/performance/spec009-fixtures.ps1`. **Dependencias:** T072, T073. **Evidencia:** Inicial≈1 millóncupos solo si factible y suficiente para V/D; parámetros quedan fijados antes de correr. Fuentes modelo§6 y quickstart§3. **Traza:** FR-019/020/022/023; AC-021/024; SC-005/009/012; R1/R6/R9/R10.
- [ ] T075 [US6] GREEN — Preautenticar mediante login/CSRF normales y cookies propias; renovar por rutas reales y medir actividad sin ampliarTTL; MFA real para regresiones privilegiadas y ningún token fabricado. **Archivos:** `apps/api/tests/load/spec009-auth.js`, `scripts/performance/spec009-fixtures.ps1`. **Dependencias:** T074. **Evidencia:** 3000 sesiones individualizadas con idle/absoluto vigentes y secretos restringidos; hashes ficticios históricos no usados enC. **Traza:** FR-019/020/022/023; AC-021/024; SC-005/009/012; R1/R6/R9/R10.
- [ ] T076 [US6] CHECK — Ejecutar Preflight de servicio/generador separados y versiones/digests; verificar 16 vCPU/32 GiB y8 vCPU/16 GiB como diseño inicial, disco/red/CPU/RAM y capacidad real del generador, antes de carga intensiva. **Archivos:** `scripts/performance/spec009.ps1`, `scripts/performance/spec009-manifest.ps1`. **Dependencias:** T075. **Evidencia:** Si falta infraestructura, registrar bloqueo de acreditación/SC-005 pendiente; no simular resultados ni reducir usuarios/duración. **Traza:** FR-019/020/022/023; AC-021/024; SC-005/009/012; R1/R6/R9/R10.
- [ ] T077 [US6] RED — Probar denominadores L, T, S, A, E, clasificación excluyente, reintentos/censura/incertidumbre, resultados por operación, mezcla observada/bordes y actividad individual; incluir errores que no pueden desaparecer del conteo. **Archivos:** `apps/api/tests/unit/spec009-evidence.unit.test.ts`. **Dependencias:** T076. **Evidencia:** Casos conocidos muestran dobleconteo, ocultación de fallos o selección de percentiles si el evaluador es incorrecto. **Traza:** FR-009/018/019/020; AC-009/021/022/024; SC-003/005/009/011/012; R8/R9/R10.
- [ ] T078 [US6] GREEN — Implementar ledger/redactor/evaluador de evidencia y Collect: todos los intentos, tiempos/causas, muestras para percentiles globales sin promediarlos, sesión activa versus VU/in-flight y datos agotados/generador limitante. **Archivos:** `scripts/performance/spec009-evidence.ps1`, `apps/api/tests/load/spec009-ledger.js`. **Dependencias:** T077. **Evidencia:** Reintentos e incertidumbre no inflan éxitos; archivos restringidos/sanitizados y retención 7 d. Fuente data-model.md §6, PerfilRun e Intento. **Traza:** FR-009/018/019/020; AC-009/021/022/024; SC-003/005/009/011/012; R8/R9/R10.
- [ ] T079 [US6] GREEN — Implementar Reconcile con consultas independientes sobre recibos/citas/asignaciones/ocupación/eventos/referencias/notificaciones/auditoría/CSV; cotejar emitidos/recibidos/confirmados y resolver commit incierto. **Archivos:** `apps/api/tests/integration/spec009-load-oracle.ts`, `scripts/performance/spec009-reconcile.ps1`. **Dependencias:** T078. **Evidencia:** Todo éxito emitido tiene respaldo durable único y toda diferencia queda explicada; no reutilizar evaluador de negocio como su propio oráculo. **Traza:** FR-009/018/019/020; AC-009/021/022/024; SC-003/005/009/011/012; R8/R9/R10.
- [ ] T080 [US6] RED — Probar representación negociada y la anterior exacta: Accept/Content-Type/Vary/no-store/406/query 400, MFA/diagnostics_read/revocación/audit antes de entrega, schema cerrado y sentinelas. **Archivos:** `apps/api/tests/contract/spec009-diagnostics.contract.test.ts`, `apps/api/tests/integration/spec009-diagnostics.test.ts`. **Dependencias:** T079. **Evidencia:** RED antes de tocar contrato/código; app anterior no gana campos en application/json. **Traza:** FR-007/018/023; AC-004/022/023; SC-009/011; R8/R10.
- [ ] T081 [US6] GREEN — Formalizar media negociada/406 y refs del schema en OpenAPI de reportes, preservando respuesta JSON anterior cerrada y compatibilidad; documentar en contratos cualquier 503 justificado no cubierto. **Archivos:** `specs/008-reports-audit/contracts/reports-openapi.json`, `specs/009-cache-and-scaling/contracts/performance.schema.json`, `specs/009-cache-and-scaling/contracts/cache-performance.md`. **Dependencias:** T080. **Evidencia:** Todas las respuestas nuevas están en contratos y pruebas; no solo en código ni tests. **Traza:** FR-007/018/023; AC-004/022/023; SC-009/011; R8/R10.
- [ ] T082 [US6] GREEN — Implementar suplemento acotado de diagnóstico en la ruta existente, registry estático/3 familias/contadores/gauges/latenciaRedis, con acceso y auditoría actuales; separar overloadRejected de counterSaturated. **Archivos:** `apps/api/src/shared/observability/cache-performance.ts`, `apps/api/src/modules/reports/diagnostics.routes.ts`, `apps/api/src/app.ts`. **Dependencias:** T081. **Evidencia:** Schema y semántica/ventana/tipos/fechas validados;≤32 operaciones,256 KiBrespuesta y4 MiBmemoria auxiliar, sin PII/keys/rawqueries. **Traza:** FR-007/018/023; AC-004/022/023; SC-009/011; R8/R10.
- [ ] T083 [US6] CHECK — Verificar semántica y cotas de memoria/cardinalidad, reinicio/ventanas, overflow/interrupciones y permiso revocado; cotejar counters con ledger y conservar contratos SPEC-008. **Archivos:** `apps/api/tests/integration/spec009-diagnostics.test.ts`, `apps/api/tests/contract/spec009-diagnostics.contract.test.ts`. **Dependencias:** T082. **Evidencia:** Media vieja intacta y nueva autorizada, datos sin secretos y percentiles de laboratorio independientes. **Traza:** FR-007/018/023; AC-004/022/023; SC-009/011; R8/R10.
- [ ] T084 [US6] RED — Probar configuraciones A–H/Stress 3000/demanda 800 rps: etapas/pausas/mezcla/cortes/permisos/stop, falta de oferta/generador y descarte; detectar interpretación material no ratificada antes de implementar runners. **Archivos:** `apps/api/tests/unit/spec009-profiles.unit.test.ts`. **Dependencias:** T083. **Evidencia:** Thresholds/casos inválidos prefijados. Si exactitud de mezcla requiere tolerancia no aprobada, escalar antes de harness, sin inventarla. **Traza:** FR-018/019/020/021/022; AC-021/022/024; SC-005/009/012; R6/R8/R9.
- [ ] T085 [US6] GREEN — Implementar runnerA reutilizando protocolo/oráculos de los 4 scripts históricos, manteniendo 30 s/1 VU, gap 5 s,180 s/10 VU/pausa 1,25 s para reserva y catálogos 10 VU/3 min por separado. **Archivos:** `apps/api/tests/load/spec009-baseline.k6.js`. **Dependencias:** T084. **Evidencia:** ConfiguraciónA versionada, actor/slots suficientes y caché off/on comparable; el batch 100 histórico no se presenta como 100 sesiones. **Traza:** FR-019/021; AC-020/022/024; SC-004/009; R7/R9.
- [ ] T086 [US6] ACCEPT — Ejecutar perfilA y cotejar oráculo/ledger: catálogos p95<800 ms, reserva<1500 ms, inesperados<1 %, sin conflictos por agotamiento artificial ni mezclarD. **Archivos:** `apps/api/tests/load/spec009-baseline.k6.js`, `specs/009-cache-and-scaling/tasks.md`. **Dependencias:** T085. **Evidencia:** ResultadosA completos por operación/caché con hardware/SHA, incluidos fallos; SC-004 no se infiere deCI. **Traza:** FR-019/021; AC-020/022/024; SC-004/009; R7/R9.
- [ ] T087 [US6] GREEN — Implementar B con demanda/operaciones/filtros predeclarados,5 min y muestras completas de catálogo/disponibilidad sin sustituir carga mixta. **Archivos:** `apps/api/tests/load/spec009-navigation.k6.js`. **Dependencias:** T086. **Evidencia:** Cada operación tiene muestra/resultado propio, sin mezclar percentiles para ocultar lentitud. **Traza:** FR-019/021; AC-020/022/024; SC-009; R9.
- [ ] T088 [US6] ACCEPT — EjecutarB y exigir consultas frecuentes p95≤500 ms por operación, semántica/frescura/permisos vigentes y conteos de todos los intentos. **Archivos:** `apps/api/tests/load/spec009-navigation.k6.js`, `specs/009-cache-and-scaling/tasks.md`. **Dependencias:** T087. **Evidencia:** ReporteB válido y ningún error rápido contado como atención exitosa. **Traza:** FR-019/021; AC-020/022/024; SC-009; R9.
- [ ] T089 [US6] GREEN — ImplementarD con≥100 solicitudes elegibles por un cupo, barrera observable, sin retry inicial y variantes 1/2 API; separar replay idempotente en otro caso. **Archivos:** `apps/api/tests/load/spec009-contention.k6.js`. **Dependencias:** T088. **Evidencia:** Esquemas/correlación/oráculo conocidos, no incremento de la población por reintentos. **Traza:** FR-008/010/019; AC-007/008/018/024; SC-003/009; R7/R9.
- [ ] T090 [US6] ACCEPT — EjecutarD con 1/2 API, registrar una confirmación y resto conflictos legítimos, cero duplicados/pérdidas/filtraciones y latencia aparte deA/C. **Archivos:** `apps/api/tests/load/spec009-contention.k6.js`, `apps/api/tests/integration/spec009-load-oracle.ts`. **Dependencias:** T089. **Evidencia:** Barrera y oráculo independientes prueban conteo exacto; no inferir 2000 usuarios. **Traza:** FR-008/010/019; AC-007/008/018/024; SC-003/009; R7/R9.
- [ ] T091 [US6] GREEN — ImplementarE con 100/500 reservas a cupos disjuntos y3 repeticiones, demanda/recursos fijados, medición checkout/HRAwait/hold/SQL/retries. **Archivos:** `apps/api/tests/load/spec009-independent-slots.k6.js`. **Dependencias:** T090. **Evidencia:** Oferta suficiente y sesiones válidas; no asumir cuello demostrado. **Traza:** FR-008/010/019; AC-007/008/018/024; SC-003/009; R7/R9.
- [ ] T092 [US6] ACCEPT — EjecutarE y reconciliar confirmaciones independientes, waits/throughput/latencia y las 3 repeticiones; no borrar una mala ni mezclar contienda artificial. **Archivos:** `apps/api/tests/load/spec009-independent-slots.k6.js`, `specs/009-cache-and-scaling/tasks.md`. **Dependencias:** T091. **Evidencia:** Datos brutos/agregados explican contribución de locks y cero conflictos artificiales. **Traza:** FR-008/010/019; AC-007/008/018/024; SC-003/009; R7/R9.
- [ ] T093 [US6] GREEN — ImplementarG off/fría/warm 5 min cada fase,100 VU, mezcla 50/10/40 y conjunto predeclarado 2 páginas especialidades/1 consultorios/5 oferta; cambio válido cada 60 s y expiraciones contadas. **Archivos:** `apps/api/tests/load/spec009-cache-efficiency.k6.js`. **Dependencias:** T092. **Evidencia:** DenominadorE no excluye errores/invalidaciones/misses; query observer cuenta ambos gates/triggers/auxiliares por familia. **Traza:** FR-002/003/004/005/014/019; AC-001/003/005/006/018/022/024; SC-001/002/009/010; R2/R3/R4/R7/R9.
- [ ] T094 [US6] ACCEPT — EjecutarG con mismos datos/demanda: A/E≥90 % en precalentado, reducción SQL total y por consulta elegible, igualdad y Q3; medir familias separadas y amplitud 64 shards bajo cambios. **Archivos:** `apps/api/tests/load/spec009-cache-efficiency.k6.js`, `scripts/performance/spec009-sql-observer.ps1`, `specs/009-cache-and-scaling/tasks.md`. **Dependencias:** T093. **Evidencia:** SC-010 requiere ahorro NETO, no solo evitar una consulta pesada; si falla bloquear/refinar incremento justificado, sin retocar criterios. **Traza:** FR-002/003/004/005/014/019; AC-001/003/005/006/018/022/024; SC-001/002/009/010; R2/R3/R4/R7/R9.
- [ ] T095 [US6] GREEN — ImplementarH con inyección de caída/blackhole≥5 min, sondas independientes y t0/t1, tD/tG, tS/tR; continuidad 100 VU y sobrecarga 2000 separadas en 2 APIs. **Archivos:** `apps/api/tests/load/spec009-cache-fault.k6.js`, `scripts/performance/spec009-faults.ps1`. **Dependencias:** T094. **Evidencia:** No conectar destinos ajenos; trazas de red/socket/colas y retorno con claves anteriores. **Traza:** FR-005/006/012/017/019; AC-010/011/013/019/022/024; SC-002/003/008/009; R5/R6/R9.
- [ ] T096 [US6] ACCEPT — EjecutarH: falloRedis≤1 s, ambas degradadas≤2 s, caída≥5 min, recuperación≤30 s, readiness≤5 s, health independiente; cotas reales y cero corrupción/duplicados/pérdida/stale. **Archivos:** `apps/api/tests/load/spec009-cache-fault.k6.js`, `scripts/performance/spec009-faults.ps1`, `specs/009-cache-and-scaling/tasks.md`. **Dependencias:** T095. **Evidencia:** SC-008 con puntos observables exactos, rechazo válido de sobrecarga no cuenta como éxitoC. **Traza:** FR-005/006/012/017/019; AC-010/011/013/019/022/024; SC-002/003/008/009; R5/R6/R9.
- [ ] T097 [US6] GREEN — ImplementarC con sesiones reales, macroplan 30 intercalado, etapas 100/500/1000/1500/2000,30 min efectivos y pausas 1–3 s; alternanciaAPI por petición, oferta disjunta y control de actividad/mezcla sin recorte retrospectivo. **Archivos:** `apps/api/tests/load/spec009-capacity.k6.js`, `apps/api/tests/load/spec009-ledger.js`. **Dependencias:** T096. **Evidencia:** Generador y reglas de bordes/ventanas validan Q1 sin tolerancia unilateral; ningún agotamiento reduce demanda. **Traza:** FR-018/019/020/021/022; AC-021/022/024; SC-005/009/012; R6/R8/R9.
- [ ] T098 [US6] ACCEPT — Ejecutar 3 corridasC frescas con 2000 activos≥30 min: frecuentes≤500 ms, propias≤800 ms, cada mutación exitosa≤2000 ms, p95 poroperación; uniónT/S<1 % deL, cero descartes/duplicados/pérdidas/accesosindebidos. **Archivos:** `apps/api/tests/load/spec009-capacity.k6.js`, `scripts/performance/spec009-reconcile.ps1`, `specs/009-cache-and-scaling/tasks.md`. **Dependencias:** T097. **Evidencia:** Guardar 3 resultados completos, latencia de todos los intentos/censurados/inciertos y oráculo; infraestructura/perfil/generador inválidos dejan SC-005 pendiente. **Traza:** FR-018/019/020/021/022; AC-021/022/024; SC-005/009/012; R6/R8/R9.
- [ ] T099 [US6] GREEN — ImplementarF que orqueste A/C/E con 1/2 APIs y misma demanda/datos/budgetPG, configuraciones predeclaradas; no reasignar silenciosamente cupos al correr unaAPI. **Archivos:** `scripts/performance/spec009-compare.ps1`. **Dependencias:** T098. **Evidencia:** Recursos exactos, alternancia/sesiones y trazabilidad de corridas; caracterización deunaAPI no promete escalarlineal. **Traza:** FR-007/009/011/012/015/016/019; AC-012/014/015/016/022/024; SC-003/007/009/011; R6/R7/R9.
- [ ] T100 [US6] ACCEPT — EjecutarF y cotejar equivalencia/throughput/latencias/recursos; verificar sesión/revocación/worker y comparar presupuesto global, manteniendo separado fracaso de capacidad deunaAPI y acreditación directa dedos. **Archivos:** `scripts/performance/spec009-compare.ps1`, `specs/009-cache-and-scaling/tasks.md`. **Dependencias:** T099. **Evidencia:** RNF-011 con evidencia y sin NGINX/distribuciónproxy; no duplicar conexiones para fabricar ganancia. **Traza:** FR-007/009/011/012/015/016/019; AC-012/014/015/016/022/024; SC-003/007/009/011; R6/R7/R9.
- [ ] T101 [US6] GREEN — ImplementarStress 3000 con fixture fresca/ramp 30 s/hold 5 min/descenso 60 s, observar límites de memoria/conexiones/rechazos/recuperación y conservar integridad. **Archivos:** `apps/api/tests/load/spec009-stress.k6.js`. **Dependencias:** T100. **Evidencia:** No aplicar thresholdsC ni declarar soporte 3000 por degradaciónsegura. **Traza:** FR-008/018/019/022; AC-008/022/024; SC-003/009/012; R6/R9/R10.
- [ ] T102 [US6] ACCEPT — EjecutarStress 3000 y registrar saturación/latencias/recursos/protección/recuperación con oráculo de integridad y seguridad; conservar todos los resultados, también limitación de infraestructura. **Archivos:** `apps/api/tests/load/spec009-stress.k6.js`, `specs/009-cache-and-scaling/tasks.md`. **Dependencias:** T101. **Evidencia:** Exploración documentada, sin convertir rechazo controlado en capacidad demostrada. **Traza:** FR-008/018/019/022; AC-008/022/024; SC-003/009/012; R6/R9/R10.
- [ ] T103 [US6] GREEN — Implementar diagnóstico separado de 800 solicitudes de negocio/s durante 5 min, misma mezcla y datos frescos, prefijado en manifiesto; confrontar intended/actualstarts, pausas y throughput del modelo cerrado. **Archivos:** `apps/api/tests/load/spec009-demand.k6.js`. **Dependencias:** T102. **Evidencia:** Llegadas no se cuentan como sesiones; droppediterations de diagnóstico se informan aparte sin ocultar los deC. **Traza:** FR-008/018/019/022; AC-008/022/024; SC-003/009/012; R6/R9/R10.
- [ ] T104 [US6] ACCEPT — Ejecutar diagnóstico 800 rps/5 min y contrastar presión ofrecida conC y capacidad del generador, sin elevarlo aSLO nuevo ni sustituir 30 min/2000 usuarios. **Archivos:** `apps/api/tests/load/spec009-demand.k6.js`, `specs/009-cache-and-scaling/tasks.md`. **Dependencias:** T103. **Evidencia:** Validación independiente detecta caída artificial de demanda, cola de muestras o cuello del generador. **Traza:** FR-008/018/019/022; AC-008/022/024; SC-003/009/012; R6/R9/R10.
- [ ] T105 [US6] CHECK — Reconciliar e integrar A–H/Stress 3000/demanda, todos los intentos/corridas y métricas acotadas; verificar cada modo del harness y que no hay solicitudes lentas excluidas ni mezcla corregida a posteriori. **Archivos:** `scripts/performance/spec009.ps1`, `scripts/performance/spec009-evidence.ps1`, `specs/009-cache-and-scaling/tasks.md`. **Dependencias:** T104. **Evidencia:** US6 cierra solo con evidencia completa; CI verde por sí sola no acreditaSC-005. Confirmación humana solo ante decisión/evidencia indispensable. **Traza:** FR-018/019/020/021/022; AC-021/022/024; SC-005/009/012; R6/R8/R9.

**Checkpoint:** T105 acredita esta fase únicamente con resultados reales. SC-005 permanece pendiente si el laboratorio/perfil/evidencia no permite acreditarlo.

---

## Phase 9: Polish & Cross-Cutting Concerns — Validación transversal y cierre

**Purpose**: Consolidar regresión/CI/evidencia y retirar únicamente TEST propio.

**Independent Test**: DoceSC con evidencia real y estado explícito; no considerar la especificación completa sin capacidad obligatoria acreditada.

- [ ] T106 CHECK — Ejecutar lint/Prettier/typecheck/build, contratos/OpenAPI/schema, migraciónlimpia/upgrade, unitarias/integraciónPostgreSQL/Redis y regresiones SPEC-001–008 sobre TEST verificado; comparar con 378 API+47 Chromium como antecedente. **Archivos:** `package.json`, `apps/api/tests/integration/cache-generation-migration.test.ts`, `apps/api/tests/contract/spec009-diagnostics.contract.test.ts`, `specs/009-cache-and-scaling/tasks.md`. **Dependencias:** T105. **Evidencia:** Resultados reales por suite/SHA; no reportar baselinehistórico como ejecución nueva. **Traza:** FR-001/002/003/004/005/006/007/008/009/010/011/012/013/014/015/016/017/018/019/020/021/022/023; AC-001/002/003/004/005/006/007/008/009/010/011/012/013/014/015/016/017/018/019/020/021/022/023/024; SC-001/002/003/004/005/006/007/008/009/010/011/012; R1/R2/R3/R4/R5/R6/R7/R8/R9/R10.
- [ ] T107 CHECK — Ejecutar Playwright/axe de flujos existentes y errores/degradación con backendreal: permisos/MFA/foco/anuncios/reflujo/WCAG 2.2 AA, sin añadir UI innecesaria. **Archivos:** `apps/web/tests/e2e/spec009-cache-regression.spec.ts`, `apps/web/playwright.config.ts`. **Dependencias:** T106. **Evidencia:** Accesibilidad/compatibilidad vigentes. Intervención humana solo si comprobación no automatizable resulta indispensable. **Traza:** FR-007/023; AC-004/023/024; SC-011/012; R10.
- [ ] T108 RED — Probar clasificación de cambios/guardas y lane CI ordinaria con Redis TEST aislado; demostrar que docs no ejecuta 2000 VU y que corrida intensiva requiere recursos/configvalidos. **Archivos:** `apps/api/tests/unit/spec009-ci-scope.unit.test.ts`. **Dependencias:** T107. **Evidencia:** Casosdoc/code/manual distinguidos y secretos nunca publicados. **Traza:** FR-019/022/023; AC-022/024; SC-009/012; R1/R6/R8/R9/R10.
- [ ] T109 GREEN — Integrar Redis TEST/versiones/identidad en lane ordinaria y laneintensivo controlado separado; mantener documentación proporcional, build/test/compose y publicación de evidencia sanitizada porSHA. **Archivos:** `.github/workflows/ci.yml`, `docker/docker-compose.spec009-test.yml`. **Dependencias:** T108. **Evidencia:** CIordinaria reproduce nuevos tests/aislamiento; capacidad intensiva no corre en cada cambio documental. **Traza:** FR-019/022/023; AC-022/024; SC-009/012; R1/R6/R8/R9/R10.
- [ ] T110 CHECK — Revisar cobertura de 12 SC,23 FR,24 AC,Q1–Q3/R1–R10, enlaces aRED/GREEN/corridas y oráculos; actualizar guía solo con comandos ya implementados y verificados, sin claims productivos. **Archivos:** `specs/009-cache-and-scaling/tasks.md`, `specs/009-cache-and-scaling/quickstart.md`. **Dependencias:** T109. **Evidencia:** Matriz final con evidencia real por criterio; resultados inválidos/faltantes se mantienen pendientes y riesgos heredados siguen visibles. **Traza:** FR-001/002/003/004/005/006/007/008/009/010/011/012/013/014/015/016/017/018/019/020/021/022/023; AC-001/002/003/004/005/006/007/008/009/010/011/012/013/014/015/016/017/018/019/020/021/022/023/024; SC-001/002/003/004/005/006/007/008/009/010/011/012; R1/R2/R3/R4/R5/R6/R7/R8/R9/R10.
- [ ] T111 CHECK — Ejecutar Stop con procesos/worker/comandos pendientes y verificar tokens/leases/sockets liberados tras cleanup; conservar evidencia agregada antes de retirar recursos. **Archivos:** `scripts/performance/spec009.ps1`, `scripts/performance/spec009-resources.ps1`. **Dependencias:** T110. **Evidencia:** Sin procesospuertos/leases huérfanos, cierreRedisacotado y estado durable conciliado. **Traza:** FR-006/012/016/022/023; AC-013/015/019/024; SC-008/011/012; R5/R6/R10.
- [ ] T112 CHECK — Ejecutar Clean validando runId/identidad/propietario, retirar solo recursos/secretosTEST creados y retención 7 d; probar rechazo de manifiesto ajeno sin contacto con base personal/residuales. **Archivos:** `scripts/performance/spec009.ps1`, `scripts/performance/spec009-guards.ps1`. **Dependencias:** T111. **Evidencia:** Inventario antes/después limitado alrun, sin wildcard/dropglobal/FLUSHALLcompartido ni laboratorio humano. **Traza:** FR-006/012/016/022/023; AC-013/015/019/024; SC-008/011/012; R5/R6/R10.
- [ ] T113 CHECK — Cerrar bitácora/commits lógicos y publicación de rama con hashes/CI/resultados/riesgos; verificar RF-062 pendienteformal, RF-063/065 conservados, RNF-016/017 diferidos y fronteraSPEC-010 intacta. **Archivos:** `specs/009-cache-and-scaling/tasks.md`. **Dependencias:** T112. **Evidencia:** Aceptar cierre solo con SC obligatorios probados; si faltaCno declarar completadaSPEC-009. Preparar revisión siguiente sin ejecutarConverge/PR/merge ni imponer aprobaciónhumana extra. **Traza:** FR-001/002/003/004/005/006/007/008/009/010/011/012/013/014/015/016/017/018/019/020/021/022/023; AC-001/002/003/004/005/006/007/008/009/010/011/012/013/014/015/016/017/018/019/020/021/022/023/024; SC-001/002/003/004/005/006/007/008/009/010/011/012; R1/R2/R3/R4/R5/R6/R7/R8/R9/R10.

**Checkpoint:** T113 acredita esta fase únicamente con resultados reales. Cierre condicionado a criterios obligatorios; no ejecutar fases posteriores por esta lista.

---

## Dependencies & Execution Order

### Phase Dependencies

| Fase | Tareas | Entrada / salida |
| --- | --- | --- |
| 1 — Setup | T001–T008 | Base ratificada → T008 |
| 2 — Fundamentos | T009–T025 | T008 → T025 |
| 3 — US1 | T026–T033 | T025 → T033 |
| 4 — US2 | T034–T044 | T033 → T044 |
| 5 — US3 | T045–T051 | T044 → T051 |
| 6 — US4 | T052–T060 | T051 → T060 |
| 7 — US5 | T061–T070 | T060 → T070 |
| 8 — US6 | T071–T105 | T070 → T105 |
| 9 — Cierre | T106–T113 | T105 → T113 |

### User Story Dependencies

Setup → Fundamentos → US1 → US2 → US3 → US4 → US5 → US6 → Cierre. Reutilizar motor/gates en US2, resiliencia en US3, reportes/workers en US4 e instrumentos en US6 evita duplicar componentes. Independencia significa que cada historia tiene un checkpoint y prueba propios sobre fundamentos anteriores, no reimplementar esos fundamentos.

El grafo de fase es:

~~~mermaid
graph LR
  Setup --> Fundamentos --> US1 --> US2 --> US3 --> US4 --> US5 --> US6 --> Cierre
~~~

El DAG de tareas está definido por cada campo Dependencias; IDs aumentan topológicamente. Camino de bloqueo obligatorio: T001 → T002 → T008 → T025 → T033 → T044 → T051 → T060 → T070 → T076 → T094 → T098 → T105 → T113. Los pasos intermedios se recorren por las dependencias explícitas, sin saltar RED/GREEN/CHECK. No es estimación de duración.

### Within Each User Story

Prueba RED causal → contrato/modelo/servicio GREEN → CHECK. ACCEPT de perfiles usa runners y oráculos ya verdes; cada corrida se valida antes de atribuir capacidad. Preservar evidencia deRED sin hacer commits intermedios inválidos. app.ts, env.ts, prisma.ts,0021 y archivos decontrato compartidos se editan secuencialmente; no usar[P] para un mismo archivo o transición de persistencia.

Refinamiento condicionado T066–T069: si no hay necesidad/beneficio probado, registrar disposición de noaplicabilidad y no crear migración/refactor ni testficticio. Si falta ahorroSC-010 o una decisión excede alcance, bloquear solo incremento afectado, justificar antes de tocar integridad y no bajarcriterios. Una tarea condicional puede registrar resolución sin cambio; jamás marcar un SC faltante como acreditado.

Infraestructura insuficiente bloquea ACCEPT T098 y SC-005, no habilita dar por terminada la especificación. La preparación de laboratorio/corridas no concede acceso a base personal/ochoTEST residuales ni reactiva laboratorio humano.

### Parallel Opportunities

- US1: T026 + T027 después de T025; archivos distintos y recursos TEST exclusivos por prueba. El resto de esta historia sigue el DAG serial.
- US2: T034 + T035 después de T033; archivos distintos y recursos TEST exclusivos por prueba. El resto de esta historia sigue el DAG serial.
- US3: T045 + T046 después de T044; archivos distintos y recursos TEST exclusivos por prueba. El resto de esta historia sigue el DAG serial.
- US4: T052 + T053 después de T051; archivos distintos y recursos TEST exclusivos por prueba. El resto de esta historia sigue el DAG serial.
- US5: T061 + T062 después de T060; archivos distintos y recursos TEST exclusivos por prueba. El resto de esta historia sigue el DAG serial.
- US6: T071 + T072 después de T070; archivos distintos y recursos TEST exclusivos por prueba. El resto de esta historia sigue el DAG serial.

No paralelizar migraciones/seed sobre la misma base, ni 2 corridasintensivas sobre los mismos recursos. Pruebas[P] solo pueden arrancar juntas al terminar sus prerrequisitos; no implican permiso para delegar agentes durante implementación.

## Parallel Examples by User Story

| Historia | Pareja segura | Ejemplo operativo |
| --- | --- | --- |
| US1 | T026 / T027 | Escribir/verificar `apps/api/tests/contract/cache-catalogs.contract.test.ts` y `apps/api/tests/integration/cache-catalogs.test.ts` en paralelo, después del checkpoint común y con fixtures aisladas. |
| US2 | T034 / T035 | Escribir/verificar `apps/api/tests/contract/cache-availability.contract.test.ts` y `apps/api/tests/integration/cache-offer-time.test.ts` en paralelo, después del checkpoint común y con fixtures aisladas. |
| US3 | T045 / T046 | Escribir/verificar `apps/api/tests/integration/cache-resilience.test.ts` y `apps/api/tests/integration/cache-overload.test.ts` en paralelo, después del checkpoint común y con fixtures aisladas. |
| US4 | T052 / T053 | Escribir/verificar `apps/api/tests/integration/cache-two-api-auth.test.ts` y `apps/api/tests/integration/report-global-admission.test.ts` en paralelo, después del checkpoint común y con fixtures aisladas. |
| US5 | T061 / T062 | Escribir/verificar `apps/api/tests/integration/cache-pagination-scale.test.ts` y `apps/api/tests/integration/cache-sql-accounting.test.ts` en paralelo, después del checkpoint común y con fixtures aisladas. |
| US6 | T071 / T072 | Escribir/verificar `apps/api/tests/unit/spec009-harness.unit.test.ts` y `apps/api/tests/integration/spec009-fixture-validity.test.ts` en paralelo, después del checkpoint común y con fixtures aisladas. |

## Implementation Strategy

### MVP First (User Story 1 Only)

Completar Setup/Fundamentos y US1 (T033); demostrar dos catálogos confiables y autorización final sin pérdida decontratos. Confirmar incremento lógico después de sus controles. Este MVP es un corte de entrega verificable, no aceptación completa deSPEC-009 ni permiso para despliegue/PR.

### Incremental Delivery

Continuar US2 oferta/seguridad → US3 fallos → US4 multiinstancia → US5 medición/optimización → US6 acreditación → regresión/CI/limpieza. Tras cada checkpoint conservar un repositorio válido y evidencia trazable, sin mezclar cambios ajenos. El alcance de Implement debe autorizarse después de Analyze; esta lista no lo inicia.

### Parallel Team Strategy

Si se autoriza trabajo paralelo posteriormente, usar solo las 6 parejas[P] y sus condiciones. Compartir archivos de ensamblaje/configuración/migraciones secuencialmente; cada actor posee su TEST. No asumir paralelismo de historias completas que comparten gates/cliente/prisma/app.

## Trazabilidad bidireccional

Cada tarea remite a FR/AC/SC/R y archivo. Las matrices inversas siguientes permiten recorrer requisito→tareas; rangos conservan el prefijo. US y perfiles se detallan por fase y por runners/ACCEPT.

| Requisito | Tareas |
| --- | --- |
| FR-001 | T015–T016, T026–T027, T030, T032–T034, T038, T106, T110, T113 |
| FR-002 | T015–T016, T026–T028, T030–T036, T038–T041, T044, T061, T064, T070, T093–T094, T106, T110, T113 |
| FR-003 | T009–T014, T019–T020, T026–T028, T030–T033, T035–T036, T039–T041, T044, T093–T094, T106, T110, T113 |
| FR-004 | T009–T016, T035–T036, T039–T041, T044, T093–T094, T106, T110, T113 |
| FR-005 | T005–T006, T017–T020, T045–T050, T062–T063, T065–T069, T093–T096, T106, T110, T113 |
| FR-006 | T017–T020, T045–T050, T095–T096, T106, T110–T113 |
| FR-007 | T028–T029, T031, T034, T038, T043, T051–T052, T055, T058, T080–T083, T099–T100, T106–T107, T110, T113 |
| FR-008 | T009–T014, T036–T037, T040–T042, T044, T089–T092, T101–T104, T106, T110, T113 |
| FR-009 | T036, T040–T041, T043–T044, T053–T054, T056–T057, T059–T060, T077–T079, T099–T100, T106, T110, T113 |
| FR-010 | T037, T042, T062–T063, T065–T069, T089–T092, T106, T110, T113 |
| FR-011 | T051–T052, T055, T058, T099–T100, T106, T110, T113 |
| FR-012 | T005–T006, T021–T025, T046, T048, T053–T054, T056–T057, T059–T060, T095–T096, T099–T100, T106, T110–T113 |
| FR-013 | T061, T064, T070, T106, T110, T113 |
| FR-014 | T062–T063, T065–T069, T093–T094, T106, T110, T113 |
| FR-015 | T052–T053, T055–T056, T058–T059, T099–T100, T106, T110, T113 |
| FR-016 | T021–T025, T043, T054, T057, T060, T099–T100, T106, T110–T113 |
| FR-017 | T017–T018, T021–T025, T045, T047, T049–T051, T095–T096, T106, T110, T113 |
| FR-018 | T077–T084, T097–T098, T101–T106, T110, T113 |
| FR-019 | T002, T061–T079, T084–T106, T108–T110, T113 |
| FR-020 | T002, T071–T079, T084, T097–T098, T105–T106, T110, T113 |
| FR-021 | T002, T084–T088, T097–T098, T105–T106, T110, T113 |
| FR-022 | T001, T003–T008, T071–T076, T084, T097–T098, T101–T106, T108–T113 |
| FR-023 | T001, T003–T004, T007–T008, T015–T016, T026–T027, T029–T030, T032–T034, T038, T043, T071–T076, T080–T083, T106–T113 |
| AC-001 | T015–T016, T026–T027, T030, T032–T033, T093–T094, T106, T110, T113 |
| AC-002 | T009–T014, T019–T020, T026–T028, T030–T033, T106, T110, T113 |
| AC-003 | T015–T020, T026–T027, T030, T032–T033, T045–T050, T062–T063, T065–T069, T093–T094, T106, T110, T113 |
| AC-004 | T015–T016, T026–T033, T043, T051, T080–T083, T106–T107, T110, T113 |
| AC-005 | T015–T016, T034–T036, T038–T041, T044, T093–T094, T106, T110, T113 |
| AC-006 | T009–T014, T019–T020, T035–T036, T039–T041, T044, T093–T094, T106, T110, T113 |
| AC-007 | T009–T014, T034, T036–T038, T040–T042, T044, T089–T092, T106, T110, T113 |
| AC-008 | T037, T042, T062–T063, T065–T069, T089–T092, T101–T104, T106, T110, T113 |
| AC-009 | T009–T014, T036–T037, T040–T044, T053–T054, T056–T057, T059–T060, T077–T079, T106, T110, T113 |
| AC-010 | T017–T018, T021–T025, T045–T051, T095–T096, T106, T110, T113 |
| AC-011 | T019–T025, T046, T048, T095–T096, T106, T110, T113 |
| AC-012 | T051–T052, T055, T058, T099–T100, T106, T110, T113 |
| AC-013 | T017–T020, T045, T047, T049–T050, T095–T096, T106, T110–T113 |
| AC-014 | T052, T055, T058, T099–T100, T106, T110, T113 |
| AC-015 | T021–T025, T043, T053–T054, T056–T057, T059–T060, T099–T100, T106, T110–T113 |
| AC-016 | T052–T053, T055–T056, T058–T059, T099–T100, T106, T110, T113 |
| AC-017 | T061, T064, T070, T106, T110, T113 |
| AC-018 | T062–T063, T065–T069, T089–T094, T106, T110, T113 |
| AC-019 | T005–T006, T017–T025, T045–T050, T053–T054, T056–T057, T059–T060, T062–T063, T065–T069, T095–T096, T106, T110–T113 |
| AC-020 | T085–T088, T106, T110, T113 |
| AC-021 | T002, T071–T079, T084, T097–T098, T105–T106, T110, T113 |
| AC-022 | T002, T062–T063, T065–T069, T077–T088, T093–T106, T108–T110, T113 |
| AC-023 | T080–T083, T106–T107, T110, T113 |
| AC-024 | T001–T008, T061, T064, T070–T079, T084–T113 |
| SC-001 | T015–T016, T026–T036, T038–T041, T044, T093–T094, T106, T110, T113 |
| SC-002 | T009–T016, T019–T020, T026–T028, T030–T033, T035–T036, T039–T041, T044, T093–T096, T106, T110, T113 |
| SC-003 | T009–T014, T029, T036–T037, T040–T044, T051–T052, T054–T055, T057–T058, T060, T062–T063, T065–T069, T077–T079, T089–T092, T095–T096, T099–T104, T106, T110, T113 |
| SC-004 | T085–T086, T106, T110, T113 |
| SC-005 | T002, T071–T079, T084, T097–T098, T105–T106, T110, T113 |
| SC-006 | T061, T064, T070, T106, T110, T113 |
| SC-007 | T021–T025, T051–T060, T099–T100, T106, T110, T113 |
| SC-008 | T005–T006, T017–T025, T045–T051, T053, T056, T059, T095–T096, T106, T110–T113 |
| SC-009 | T002, T061–T106, T108–T110, T113 |
| SC-010 | T062–T063, T065–T069, T093–T094, T106, T110, T113 |
| SC-011 | T015–T016, T026–T027, T030, T032–T034, T036–T038, T040–T044, T053–T054, T056–T057, T059–T060, T077–T083, T099–T100, T106–T107, T110–T113 |
| SC-012 | T001, T003–T008, T071–T079, T084, T097–T098, T101–T113 |
| R1 | T001, T003–T008, T017–T018, T045, T047, T049–T050, T071–T076, T106, T108–T110, T113 |
| R2 | T015–T016, T019–T020, T026–T027, T030, T032–T034, T038, T046, T048, T093–T094, T106, T110, T113 |
| R3 | T009–T014, T019–T020, T026–T042, T044, T062–T063, T065–T069, T093–T094, T106, T110, T113 |
| R4 | T009–T016, T026–T028, T030–T033, T035–T037, T039–T042, T044, T062–T063, T065–T069, T093–T094, T106, T110, T113 |
| R5 | T005–T006, T015–T025, T045–T050, T095–T096, T106, T110–T113 |
| R6 | T005–T006, T017–T025, T045–T060, T062–T063, T065–T069, T071–T076, T084, T095–T106, T108–T113 |
| R7 | T009–T014, T036–T037, T040–T044, T051–T052, T054–T055, T057–T058, T060–T070, T085–T086, T089–T094, T099–T100, T106, T110, T113 |
| R8 | T053, T056, T059, T077–T084, T097–T098, T105–T106, T108–T110, T113 |
| R9 | T001–T004, T007–T008, T061, T064, T070–T079, T084–T106, T108–T110, T113 |
| R10 | T001, T003–T004, T007–T014, T021–T025, T029, T043, T052, T054–T055, T057–T058, T060, T071–T083, T101–T104, T106–T113 |

### Perfiles y aceptación

| Perfil | Implementar | Acreditar | Restricción principal |
| --- | --- | --- | --- |
| A | T085 | T086 | Protocolo maestro<800/<1500 ms,<1 %; sin degradarlo porC |
| B | T087 | T088 | Frecuentes≤500 ms, demanda predeclarada |
| C | T097 | T098 | 2000 activos≥30 min,70/20/10,1–3 s,3 corridas,500/800/2000 ms,<1 % uniónT/S, cero descartes |
| D | T089 | T090 | ≥100 por 1 cupo,1 confirmación, restoconflictos, sin retry inicial |
| E | T091 | T092 | 100/500 independientes,3 corridas, waits/oráculo |
| F | T099 | T100 | 1/2 API, igualdemanda/datos, PGglobal, sinafinidad/NGINX |
| G | T093 | T094 | Hitsválidos≥90 %, reducciónSQLneta,Q3, fallos/invalidaciones enE |
| H | T095 | T096 | Caída≥5 min;fallo≤1 s, degradación≤2 s, recuperación≤30 s, ready≤5 s |
| Stress 3000 | T101 | T102 | Exploratorio, integridad/recuperación, noSLO de C |
| Demanda complementaria | T103 | T104 | 800 requests/s×5 min;diagnóstico, no 2000 sesionesniSLOextra |

### Campos canónicos del modelo

| Campo definido en data-model.md | Tarea GREEN con cita resoluble |
| --- | --- |
| [data-model.md §2 — CacheGeneration.establishment_id](data-model.md#2-cachegeneration-durable) | T011 |
| [data-model.md §2 — CacheGeneration.family](data-model.md#2-cachegeneration-durable) | T011, T013 |
| [data-model.md §2 — CacheGeneration.shard](data-model.md#2-cachegeneration-durable) | T011, T013 |
| [data-model.md §2 — CacheGeneration.generation](data-model.md#2-cachegeneration-durable) | T011, T013, T031 |
| [data-model.md §2 — CacheGeneration.updated_at](data-model.md#2-cachegeneration-durable) | T011, T013 |
| [data-model.md §4 — CacheEnvelope.schemaVersion](data-model.md#4-cacheenvelope-y-clave-redis) | T016 |
| [data-model.md §4 — CacheEnvelope.family](data-model.md#4-cacheenvelope-y-clave-redis) | T016 |
| [data-model.md §4 — CacheEnvelope.vectorDigest](data-model.md#4-cacheenvelope-y-clave-redis) | T016, T020, T031, T039 |
| [data-model.md §4 — CacheEnvelope.queryDigest](data-model.md#4-cacheenvelope-y-clave-redis) | T016, T020 |
| [data-model.md §4 — CacheEnvelope.observedAt](data-model.md#4-cacheenvelope-y-clave-redis) | T016, T031, T039 |
| [data-model.md §4 — CacheEnvelope.validUntil](data-model.md#4-cacheenvelope-y-clave-redis) | T016, T020, T031, T039 |
| [data-model.md §4 — CacheEnvelope.payload](data-model.md#4-cacheenvelope-y-clave-redis) | T016, T031, T039 |
| [data-model.md §4 — CacheEnvelope.payloadBytes](data-model.md#4-cacheenvelope-y-clave-redis) | T016, T020 |
| [data-model.md §6 — PerfilRun.runId](data-model.md#6-evidencia-y-estados-de-operación) | T073 |

### Constitución y fronteras

I(soloHRA/sintéticos): T004,T074,T112; II(autoridad/monolito): T031,T040,T057; III(SDD/atomicidad): T001,T110,T113; IV(seguridad/integridad): T011,T029,T042,T079; V(simplicidad): T066,T068; VI(calidad/WCAG): T106,T107,T109; VII(aceptaciónestable): T002,T098,T110.

RF-062 permanece pendiente de ubicaciónformal, sin tarea de implementarlo arbitrariamente; RF-063 conserva excepciones/regresión en T036/T041; RF-065 conserva antiabuso compartido en T051/T058. RNF-008/009:A;RNF-010:D/E;RNF-011:F;RNF-012:paginación;RNF-013:SQL/EXPLAIN;RNF-014/015:H. RNF-016/017 siguen SPEC-011/012. NGINX, proxy, despliegue y acreditaciónintegral se reservan aSPEC-010; RF-031 excluido.

## Inventario y control documental de esta generación

| Fase | Total | RED | GREEN | CHECK | ACCEPT |
| --- | --- | --- | --- | --- | --- |
| 1 — Setup | 8 | 2 | 3 | 3 | 0 |
| 2 — Fundamentos | 17 | 7 | 7 | 3 | 0 |
| 3 — US1 | 8 | 4 | 3 | 1 | 0 |
| 4 — US2 | 11 | 4 | 3 | 4 | 0 |
| 5 — US3 | 7 | 2 | 3 | 2 | 0 |
| 6 — US4 | 9 | 3 | 3 | 3 | 0 |
| 7 — US5 | 10 | 3 | 3 | 4 | 0 |
| 8 — US6 | 35 | 5 | 17 | 3 | 10 |
| 9 — Cierre | 8 | 1 | 1 | 6 | 0 |
| Total | 113 | 31 | 43 | 29 | 10 |

Las 113 tareas están pendientes: el inventario describe trabajo, no ejecución. Validar IDs/checkboxes/storylabels/paths/dependencias/DAG/REDantesGREEN,13 campos tipados+runId,23 FR/24 AC/12 SC/R1–R10 y6 parejas[P], formato y diff. Revisar hooksafter_tasks antes de cierre. No hay extensions.yml en el precheck; si sigue ausente no corresponde ejecutar hooks.

## Notes

Conservar riesgos GHSA-7589-6 fvf-x4 pw/CVE-2026-121707, cadenaPrisma→@prisma/config→Effect/exposiciónHTTPnodemostrada, OBS-008-09, timeoutsheredados y evidenciahumana limitada. Node 26/k6 fueradePATH son diferencias actuales que Setup futuro resolverá; no modificarlas enTasks. La capacidadde 2000 y ahorroSQLpueden fallar por HRA/gates/shards/infra; medir, justificar y no inventar éxito.

Los 12 SC obligatorios necesitan evidencia real. No confundir revisión documental, CIordinaria o haber diseñado el harness con capacidad acreditada. Automatizar lo razonable y reservar al propietario solo decisiones o evidencia/aceptación indispensable, sin laboratoriomanual redundante. Final de esta fase: publicar únicamente tasks.md, commitdocumental y CI; GO/NO-GOparaAnalyze, sin ejecutarlo.
