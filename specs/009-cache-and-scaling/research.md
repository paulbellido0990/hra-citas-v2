# SPEC-009 — Investigación y decisiones técnicas

**Fecha**: 2026-12-02 (Lima). **Base**: b09975282a0c67af3fe79708d890ebfd34205075. **Estado**: Phase 0 completada documentalmente; ninguna medición, instalación ni acceso a bases.

Las decisiones R1–R10 resuelven los desconocidos técnicos para Plan. Son diseño y presupuestos iniciales, no evidencia de capacidad. Se inspeccionaron spec/checklist, contratos SPEC-001–008, Prisma y 20 migraciones, rutas/servicios/pruebas pertinentes y originales D3/D4 mediante XML en memoria. D4 §11 y el mapa 009 se conservan; RF-062 sigue pendiente de ubicación, RF-063 es regresión, RNF-016/017 se difieren. Constitución y Q1/Q2/Q3 gobiernan el diseño.

## R1 — Cliente, auxiliar y ciclo de vida

**Decisión.** Añadir en implementación únicamente @redis/client 6.4.0, cliente oficial con TypeScript, junto a Redis Open Source 8.12.0. Fijar versiones exactas y digests del contenedor al provisionar TEST; no actualizar Prisma ni dependencias ajenas. Laboratorio k6 2.4.0. Mantener Node 24 LTS y PostgreSQL 16 de la línea base, sin afirmar que el Node 26 local es comparable.

**Justificación.** Son versiones estables verificadas en sus fuentes oficiales; el cliente acepta Node ≥ 20. Su API de cancelación no debe confundirse con deshacer un comando ya enviado: la cancelación in-flight es experimental. Se selecciona destrucción de la conexión ante deadline con límites definidos en R5.

**Alternativas.** ioredis añade otra API sin necesidad identificada; caché local depende de instancia; colas de mensajes, Redis Cluster y Sentinel no son necesarios para este laboratorio auxiliar.

**Riesgos/límites.** La caída Redis es deliberadamente soportada, no se promete alta disponibilidad del auxiliar. Destruir el socket no revierte un SET que el servidor recibió; R3 asegura que una escritura tardía no se vuelve válida.

**Requisitos/verificación.** FR-001/005/006/015/019; AC-010/013/016; comprobar versiones, error listeners, destrucción/close y cliente compatible en TEST futuro.

**Fuentes primarias:** [node-redis 6.4.0](https://github.com/redis/node-redis/releases/tag/redis%406.4.0), [package del cliente](https://raw.githubusercontent.com/redis/node-redis/redis%406.4.0/packages/client/package.json), [Redis 8.12.0](https://github.com/redis/redis/releases/tag/8.12.0), [k6 2.4.0](https://github.com/grafana/k6/releases/tag/v2.4.0), [uso en producción](https://redis.io/docs/latest/develop/clients/nodejs/produsage/).

## R2 — Elegibilidad y límite de caché

**Decisión.** Cache-aside de proyecciones de datos de tres rutas reales: GET /api/v1/catalogs/specialties, /catalogs/consultation-rooms y /scheduling/availability. Agendas publicadas se representan por la tercera; no se inventa otro endpoint. Matriz completa de filtros, TTL, invalidación y exclusiones en data-model.md. Autorizar cada solicitud en PostgreSQL antes de admitir un hit. Mantener no-store HTTP, contratos y forma de errores existentes; no cachear respuesta HTTP, headers ni sesión.

**Justificación.** Establecimiento devuelve address/contactChannel, excluidos por FR-023; lista administrativa de agendas contiene preparación/borradores. Solo el contenido institucional elegible puede compartirse.

**Alternativas.** Cachear establecimiento completo o páginas administrativas viola minimización. Cachear datos propios, sellos o referencias privadas queda excluido. La caché del navegador no cumple coordinación compartida.

**Cota efectiva.** Redis TEST usa exclusivamente DB 0. Toda creación de clave (payload o lock) pasa por script Lua corto que comprueba existencia y DBSIZE antes de crear: con 4096 claves presentes no crea otra y omite la publicación/coordinación auxiliar. La comprobación y creación son atómicas en Redis. No mantener un índice de cuotas expulsable que pueda perder el conteo bajo allkeys-lru; las operaciones normales siguen por SQL si no hay espacio. También se aplica maxmemory para bytes y límite 64 KiB por envelope. No hay SCAN por solicitud ni etiquetas con filtros crudos.

**Riesgos/límites.** Los nombres institucionales de médicos sintéticos ya forman parte de oferta autorizada; nunca incluir pacientes/contactos en el envelope. Filtros arbitrarios siguen válidos por SQL, pero no todos se almacenan.

**Requisitos/verificación.** FR-001/002/007/023, AC-001/004/005; igualdad contractual, campos cerrados y sentinelas privados en TEST.

## R3 — Frescura Q3 y publicación coherente

**Decisión.** Persistir generaciones técnicas por HRA y familia: especialidades, consultorios, control de oferta y 64 shards de oferta por scheduleId. Cada modificación relevante incrementa su generación dentro de la misma transacción de negocio. La invalidación semántica ocurre al commit PostgreSQL; DEL posterior es solo limpieza. Sin contador global actualizado en cada reserva.

Inicio de consulta = recepción en Express. Toda lectura obtiene después un snapshot nuevo del primario, jamás réplica ni vector local/Redis. El gate integra autorización vigente, vector durable y clock_timestamp; en hit no se omite autorización. Las claves incluyen digest del vector completo aplicable y filtros canónicos. En miss, vector y contenido se leen en el MISMO snapshot Repeatable Read iniciado después de recibir la solicitud; no ligar payload anterior a vector nuevo. Al terminar se vuelve a leer vector actual; si cambió se descarta publicación. No se retiene una conexión SQL durante GET/SET Redis ni se reetiqueta un payload con un vector más nuevo.

Un escritor puede confirmar entre recheck y SET: una escritura tardía solo ocupa una clave de generación antigua inaccesible a lectores actuales. La caché activa es el conjunto admitido por vector durable y tiempo, no todo byte residual en Redis. Esto evita repoblar la generación activa con contenido obsoleto incluso con ACK perdido. No se promete atomicidad distribuida ni cancelación retroactiva del SET. Ninguna lectura posterior al commit puede construir la clave anterior; una lectura iniciada antes puede conservar su snapshot y observación, como permite Q3.

**Cierre de autorización.** Tras obtener el candidato Redis, ejecutar la autorización transaccional final vigente con el mismo orden de locks y punto de decisión que el servicio previo, junto al vector/reloj actual. El gate inicial no sustituye esa decisión final; ninguna espera Redis mantiene sus leases. Si el vector/frontera ya no admite el candidato, descartarlo y usar SQL dentro de la transacción autorizada, sin otro retry Redis. El miss obtiene contenido/vector coherentes y autorización en su transacción SQL; cualquier publicación ocurre después, fuera de sus locks. No entregar datos si esa autorización falla. Medir también este gate adicional: puede neutralizar ahorro de cantidad SQL en oferta, y G debe demostrar ahorro neto agregado real, no solo consultas pesadas evitadas.

**Secuencias de prueba.**

| Carrera | Resultado exigido |
| --- | --- |
| Escritor confirma antes de inicio lector | Gate ve generación nueva y solo admite contenido nuevo. |
| Lector captura v; escritor confirma v+1 antes de recheck | Recheck rechaza publicación v; no copiar contenido viejo a v+1. |
| Escritor confirma después de recheck; SET v se demora | Puede quedar residuo v con TTL, nunca hit activo v+1. |
| Snapshot viejo seguido de lectura nueva de generación | Prohibido; probar barrera que habría producido esa mezcla. |
| Rollback | Datos y generaciones retroceden juntos; nada se publica como cambio confirmado. |
| Commit incierto | Recuperación por recibo/estado durable; Redis no decide confirmación. |
| Commit seguido de fallo DEL o Redis recupera claves viejas | Gate actual las vuelve inaccesibles; no se requiere flush global. |

**Alternativas.** TTL/DEL eventual falla ante commit→invalidación y repoblación. Mantener FOR SHARE SQL durante SET prolonga locks y tampoco demuestra rollback de comandos remotos ante ACK perdido. Un contador global para todas las reservas añadiría contención. CDC u outbox nuevo no es necesario para la autoridad de generaciones síncronas.

**Riesgos/límites.** Cada hit conserva costo SQL. Fusionar lectura de vector con el último statement de autorización existente, sin saltar sus locks/revalidaciones; medir el ahorro SQL NETO incluyendo gates y triggers. Si no disminuye total/consulta elegible en G, no pasa SC-010. Generaciones bigint nunca se convierten en Number JS.

**Requisitos/verificación.** FR-002–004/008/014; AC-002/006–009/018; SC-001–003/010/011. Barreras antes/después del commit y simulación de SET tardío, sin sleeps como evidencia de orden.

**Fuentes primarias:** [snapshots PostgreSQL 16](https://www.postgresql.org/docs/16/transaction-iso.html), [locks](https://www.postgresql.org/docs/16/explicit-locking.html). El protocolo de generaciones es diseño del proyecto, no una garantía automática de esas tecnologías.

## R4 — Escrituras y tiempo sin escritura

**Decisión.** Diseñar una migración aditiva posterior a 0020, sin crear SQL ejecutable en Plan: tabla de generaciones más triggers técnicos por statement/transition tables donde aplique, que cubran todas las escrituras de las tablas inventariadas en data-model.md. Express mantiene reglas de negocio. Incrementar una vez por shard afectado por statement y tomar múltiples filas en orden canónico (familia, shard); un incremento conservador en un no-op es seguro. Replays sin escritura no publican otro resultado.

Ocupación crea/elimina un shard, movimiento toca origen/destino; política/recursos/relaciones tocan control de oferta, cambios de catálogo su familia y control. Usar triggers reduce el riesgo de olvidar escritores directos presentes o futuros; verificar el orden con barreras y deadlocks. Estado inicial precreado, filas no eliminables por el rol API; restaurar un dataset requiere un nuevo run namespace exclusivo, sin reutilizar Redis anterior.

Para oferta, validUntil es mínimo de TTL, próximo inicio de cupo del conjunto completo que determina total/paginación, medianoche America/Lima que cambia horizonte y siguiente effective_from/effective_until aplicable. Incluye conjunto vacío y cupos fuera de página. El envelope almacena frontera temporal calculada desde SQL. Gate usa reloj DB más tiempo monotónico transcurrido para rechazar un hit que cruza frontera antes de entregarse; reloj Node no concede vigencia. asOf se construye desde observación validada, no se conserva una fecha vieja como si fuera actual. Si no se puede acreditar frontera temporal, esa consulta va por SQL sin caché.

**Alternativas.** Incrementos solo en controladores omiten llamadas de programación referida y SQL directo; ventanas temporales por TTL no cubren vigencia estricta. Barrer periódicamente no acredita la primera consulta posterior.

**Riesgos/límites.** Triggers son integridad técnica, no reglas hospitalarias; aumentan escritura y necesitan medir contención por shard. Cambios de catálogo/control son infrecuentes pero invalidan ampliamente. No tocar las 20 migraciones anteriores.

**Requisitos/verificación.** FR-003/004/009/010/015, AC-006/009/015/018. Probar cada familia escritora, reloj en frontera, página no primera, vacío, catálogos y reservas referidas.

**Fuentes primarias:** [triggers y transition tables](https://www.postgresql.org/docs/16/sql-createtrigger.html), [relojes SQL](https://www.postgresql.org/docs/16/functions-datetime.html).

## R5 — Ráfagas y degradación acotada

**Decisión.** Por API, cuatro conexiones de datos Redis y una de sonda. Máximo 16 comandos admitidos por conexión; cola interna ≤ 64, offline queue deshabilitada, connectTimeout 250 ms, reconnectStrategy desactivada. Un supervisor externo a la solicitud reconecta con jitter 250–1000 ms y una sola conexión en curso por slot. Deadline absoluto de comando 750 ms desde admisión, incluida espera: destruir el socket al vencer y terminar todas sus promesas; no basta Promise.race. Sin reintento Redis dentro de solicitud. Presupuesto Redis total por solicitud ≤ 850 ms; si hay miss no hacer otro intento remoto en ese flujo, publicar en cola auxiliar acotada de 16 trabajos que se descarta al llenarse.

Coalescencia local por clave: ≤ 128 claves cargándose, ≤ 32 seguidores por clave, espera ≤ 100 ms dentro del presupuesto; origen compartido ≤ 8 recargas/API y cola ≤ 16. Para duplicación entre APIs usar lock Redis SET NX PX de 1500 ms con token aleatorio y compare-and-delete Lua; no renovar. Perder propiedad impide publicar por ese intento; generaciones R3 siguen siendo la garantía. El otro proceso espera como máximo 100 ms y después usa SQL bajo admisión, nunca espera indefinidamente. Locks auxiliares pueden expulsarse: duplicar una recarga acotada no afecta consistencia. TTL tiene jitter negativo de hasta 10 %, sin prolongar validez. Sin negative cache de entradas inválidas; un resultado vacío válido solo con versión/frontera temporal y TTL máximo 5 s.

Breaker local abre ante primer error transporte/deadline; descarta cola auxiliar y deja pasar solo sondas. Cada API sonda cada 250 ms incluso sin tráfico, también al estar saludable. Con deadline 750 ms, ambas detectan caída completa en menos del margen de 2 s desde primera detección, sujeto a verificar event-loop y relojes; una partición asimétrica se informa por instancia y el modo admitido sigue operativo en la sana. Tres sondas exitosas y lectura/renovación generacional de control validan recuperación en ≤ 30 s desde tS. No precalentar masivamente al cerrar breaker. Redis no es criterio obligatorio de readiness transaccional; mantener su límite de 5 s.

**Alternativas.** Reconexión automática/offline queue puede acumular trabajo; cancelar solo una promesa deja comandos pendientes; Pub/Sub no es autoridad durable ni detector suficiente. Circuit breaker sofisticado no es necesario.

**Riesgos/límites.** Timeout destruye también comandos compañeros del socket; todos cuentan como fallo/fallback, jamás éxitos. OOM/evicción/lock perdido no autoriza datos obsoletos. Lecturas directas están protegidas por R6. Los plazos son diseño verificable, no resultado medido.

**Requisitos/verificación.** FR-005/006/012/017, AC-003/010–013/019, SC-008. Caída/blackhole ≥ 5 min, deadlines reales, contadores de colas, dos procesos y cierre de sockets.

**Fuentes primarias:** [configuración cliente fijada](https://raw.githubusercontent.com/redis/node-redis/redis%406.4.0/docs/client-configuration.md), [evicción Redis](https://redis.io/docs/latest/develop/reference/eviction/), [locks y tokens](https://redis.io/docs/latest/develop/clients/patterns/distributed-locks/).

## R6 — Presupuesto global y admisión

**Decisión.** PostgreSQL TEST max_connections 80: 2 × (24 pool + 3 dedicadas) + 4 mantenimiento + 2 observación + 20 margen = 80. Margen incluye ≥ 3 conexiones reservadas administrativas; no son conexiones de carga. Pool por API: foreground 17, background 1 compartido por descubrimiento worker/sweep, reportes hasta 4, auditoría independiente 1, readiness 1. Suman 24; no crear pools adicionales que dupliquen cupo. Adaptador/admisión alrededor del trabajo y checkout debe cubrir Prisma, prefilters, auth, antiabuso, reportes, fallos y sondas. Una transacción ya admitida no toma otro token por cada statement; auditoría independiente usa su reserva después de liberar el lease fallido.

Dedicadas por API: reservar par R+P antes de abrir ninguna (2), recuperación (1). Ningún new Client evita la admisión; permiso solo se libera al terminar end/destroy confirmado. Conservar xid/fence y watchdog. HTTP foreground inicial 256 activos + 128 esperando/API, espera ≤ 100 ms; cola llena rechaza explícitamente. Respuestas grandes existentes conservan sus propios límites. Checkout PG 1 s; reportes 8 s con reserva de cierre 1 s; readiness vuelo único 4 s, HTTP ≤ 5 s. Presupuesto fallback compartido, no otro pool ilimitado.

Reportes mantienen Set local y hold de cleanup; máximo global 4 y uno por sesión entre APIs mediante pg_try_advisory_xact_lock sobre cuatro slots y guard de sesión en el mismo lease, sin conexión extra. Guard de sesión se toma primero y nunca espera. Colisión de hash puede rechazar conservadoramente, no permitir concurrencia. Si falta slot, conservar respuesta de admisión propia de cada ruta (agregado 429 REPORT_BUSY, catálogo de filtros 503) y evidencia independiente. No mover contadores locales a Redis para imponer integridad.

Comparación F conserva techo PostgreSQL 80 y cupos/API; no reasignar silenciosamente cupos vacantes en la corrida de una instancia. Recursos CPU/RAM exactos se declaran junto a esa diferencia. Límites de ajuste pre-run: pool 16–32/API, foreground 128–512, siempre recalcular fórmula y conservar ≥ 20 margen o ampliar infraestructura explícitamente; nunca ajustar durante una corrida ni bajar criterios. Redis maxmemory 256 MiB, proceso/container 512 MiB, maxclients 32, política allkeys-lru; sin persistencia auxiliar necesaria en TEST. Límite lógico de claves 4096 y payload 64 KiB en R2/data-model, más límites de bytes/evicción física.

**Alternativas.** Miles de conexiones por 2000 usuarios confunden concurrencia con transacciones simultáneas. Solo dimensionar pool omite clientes dedicados. Redis para límites de integridad deja hueco durante caída.

**Riesgos/límites.** Son valores iniciales no medidos. La partición exige pruebas de que Prisma no crea otro pool ni deadlocks de tokens; un fallo de admisión legítima en C contribuye al < 1 %. Redis maxmemory no limita todo RSS; conservar margen del contenedor.

**Requisitos/verificación.** FR-005/012/015–017; AC-011/015/016/019; SC-007/008. Saturación de cada clase, máxima ocupación global, cierre, reserva R+P y recuperación.

**Fuentes primarias:** [Pool API](https://node-postgres.com/apis/pool), [dimensionar todos los pools](https://node-postgres.com/guides/pool-sizing), [locks transaccionales](https://www.postgresql.org/docs/16/explicit-locking.html).

## R7 — SQL, singleton y RF-065

**Decisión.** Conservar inicialmente FOR UPDATE del establecimiento. Medir D/E con descomposición: admisión HTTP, checkout, duración SQL, adquisición/retención HRA, wait_event, blocking_pids, deadlocks/reintentos y p95/p99. EXPLAIN (ANALYZE, BUFFERS) solo en TEST futuro; índices candidatos sobre planes reales, selectividad, tamaño y costo de escritura. No añadir índices hipotéticos en este Plan.

El singleton protege agregados de capacidad, solapes médico/consultorio, política/excepciones frente a elegibilidad, snapshot antes/después de citas afectadas, supresiones/impactos, checkpoint de conciliación y vínculos/referencias. Catálogos también lo toman (catalogs.routes.ts adminMutation); notificaciones usa gate 17007, resource fence 17008 y HRA FOR SHARE. Orden vigente: barrera de elegibilidad → idempotencia → cuentas ordenadas → sesión/roles/permisos → HRA → dominio. Mantener restricciones físicas de 0003/0005, exclusiones y FKs diferidas.

No se selecciona refactor de locks sin evidencia. Si C falla y medición demuestra serialización dominante, diseñar refinamiento dentro del mismo alcance solo después de inventariar TODOS los escritores y sustitutos de invariantes, revisión de orden/deadlocks y prueba RED/GREEN. No cambiar aceptación ni asumir que slot locks sustituyen HRA; si el refinamiento exige nueva decisión normativa, es bloqueo real antes de ese incremento.

Mantener RateLimiterPostgres y claves HMAC opacas. Probar alternancia usuario/ruta sin resetear límites para carga; separar tasas de abuso intencional de C útil. Comparar SQL/latencia compartida existente frente a Redis como alternativa rechazada por ahora: añadir dependencia auxiliar al control crítico no aporta beneficio medido y aumenta modos de fallo.

**Riesgos/límites.** Lock global, auth SQL y antiabuso pueden limitar C; hoy son hipótesis. No prometer que caché solucionará contención de escrituras.

**Requisitos/verificación.** FR-008–014/016/021; AC-008/009/012/017–020; SC-003/004/006/010/011. Oráculos, revocación concurrente, reportes y workers con dos APIs.

**Fuentes primarias:** [pg_locks](https://www.postgresql.org/docs/16/view-pg-locks.html), [estadísticas](https://www.postgresql.org/docs/16/monitoring-stats.html), [EXPLAIN](https://www.postgresql.org/docs/16/using-explain.html).

## R8 — Observabilidad compatible

**Decisión.** Reutilizar registry/logger/correlación y mantener íntegro GET /api/v1/admin/observability/metrics con Accept JSON/default. Añadir representación negociada application/vnd.hra.performance.v1+json en esa MISMA ruta, con el mismo MFA + diagnostics_read + auditoría/no-store; no nuevo endpoint ni query params. Contrato de campos acotados en contracts/cache-performance.md.

Suplemento: ≤ 32 operaciones registradas, tres familias cache y resultados finitos, ventana de 5 min/instance/boot/corte, gauges pool/colas y counters de fallo de caché/admisión. Máximo 4 MiB memoria y 256 KiB respuesta. Reutilizar histograma de operación cuando sea apropiado; laboratorio conserva muestras de todos los intentos y calcula p50/p95/p99 exactos. No prometer percentil exacto a partir de buckets gruesos ni mezclar ventanas superpuestas; combinar muestras/histogramas compatibles, no promediar percentiles.

CPU/RAM, generador, servidor PostgreSQL, Redis INFO y pg_stat_statements son instrumentos externos TEST restringidos; no exponerlos sin permiso ni etiquetas personales. Mantener métrica counter.saturated separada de overloadRejected. SQL etiquetado por operación normalizada y consultas totales, incluidos autorización, generaciones, triggers y auxiliares.

**Alternativas.** Añadir campos al JSON cerrado de SPEC-008 rompe contrato; endpoint duplicado innecesario; etiquetas por URL/query/account/key generan privacidad/cardinalidad inseguras.

**Riesgos/límites.** Instrumentar cuesta recursos; medir diferencia con/sin captura y límites del recolector. No se requiere plataforma externa de observabilidad para producto.

**Requisitos/verificación.** FR-018/019/023; AC-022–024; SC-009. Contrato anterior sin cambios, nueva representación con grant/revocación, ausencia de sentinelas y memoria máxima.

## R9 — Carga y datos útiles

**Decisión.** k6 cerrado por usuarios activos con sesiones reales, más comprobación independiente de demanda ofrecida. Hardware y protocolo exactos en quickstart.md. Separar servicio/generador para que la máquina local no determine aceptación.

Los cuatro scripts históricos sirven para A/D y oráculos, NO para C: D usa un VU con batch100, no 2000 sesiones activas; fixtures históricas crean sesiones de servicio y hashes ficticios, no prueban login real. Nuevas fixtures C provisionan cuentas sintéticas con Argon2 válido, contacto verificado/vínculo/eligibilidad reales y login/CSRF mediante rutas normales. MFA real para escenarios privilegiados de regresión. No usar tokens inventados ni bypass. TTL estándar actual idle30 min/absoluto8 h; actividad real debe renovarla y una expiración se maneja por rutas normales, sin ampliar TTL para pasar.

C mezcla por bloque de 30 solicitudes/usuario: 15 especialidades (50 %), 3 consultorios (10 %), 3 disponibilidad (10 %), 3 resumen propio y 3 listado propio (20 %), reserva/reprogramación/cancelación una cada una (10 %), intercaladas con dependencias y pausas uniformes deterministas 1–3 s por solicitud. Cambiar destinos de mutación por ciclo sin solapes/agotamiento y respetar reglas previas. Alternar API por ordinal de solicitud; no afinidad.

**Alternativas.** Solo cache hits o llegada abierta no demuestra sesiones; VU cerrados por sí solos esconden caída de demanda. No usar step scheduling que descarte iteraciones y aun declare válido C.

**Riesgos/límites.** Generador puede fallar antes del servicio, fixtures enormes pueden requerir más recursos y el lote 70/20/10 exacto se coteja sobre medición real. No se ajusta retrospectivamente perfil.

**Requisitos/verificación.** FR-019–022; AC-020–024; SC-004/005/009/012. Oráculos por intento y recibo, contabilidad de pausas/sesiones, configuración previa firmada por hash.

**Fuentes primarias:** [modelos abiertos/cerrados](https://grafana.com/docs/k6/latest/using-k6/scenarios/concepts/open-vs-closed/), [ramping-vus](https://grafana.com/docs/k6/latest/using-k6/scenarios/executors/ramping-vus/), [métricas integradas](https://grafana.com/docs/k6/latest/using-k6/metrics/reference/).

## R10 — Alcance de persistencia, compatibilidad y riesgos

**Decisión.** Adición de generaciones técnica posterior a migración 0020 y contratos del auxiliar; ningún cambio a modelos clínicos, tokens, sellos o fuente de verdad. Preservar firmas/secrets comunes entre APIs mediante configuración efímera, nunca repo. RF-062 pendiente formal; RF-063/las 20 migraciones y SPEC-008 conservan semántica.

**Alternativas.** Replicar sesiones en Redis, introducir outbox de invalidación obligatorio o sustituir mecanismos de notificaciones no está justificado.

**Riesgos/límites.** Persisten GHSA-7589-6fvf-x4pw/CVE-2026-121707, Prisma → @prisma/config → Effect y exposición HTTP no demostrada, OBS-008-09, timeouts heredados y límites de evidencia humana. No actualizaciones automáticas, certificación productiva ni capacidad demostrada en Plan.

**Requisitos/verificación.** Constitución I–VII, FR-007–009/016/022/023. Upgrade futuro desde 0020 sin modificar checksums, privacidad, permisos, idempotencia, conciliación y cierre. Ninguna excepción constitucional propuesta.

Las decisiones están resueltas para diseño. Quedan resultados empíricos por obtener, no preguntas de requisitos: dimensionamiento óptimo, beneficio SQL y posible límite del singleton. Si fallan criterios, se informa capacidad no acreditada y se mide/ajusta dentro de los límites autorizados.
