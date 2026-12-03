# SPEC-009 — Investigación y decisiones técnicas

**Fecha vigente**: 2026-12-03 (Lima). **Base**: 42533a203872f9b728cf90cbe56b608c9c9197e6. **Estado**: Phase 0 de remediación completada documentalmente; ninguna medición, instalación ni acceso a bases. Investigación original del 02/12/2026 en ad32482; el historial Git conserva sus decisiones sustituidas. R5/R6/R9/R10 siguientes son la autoridad técnica vigente, subordinada al Clarify ratificado.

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

Coalescencia SQL local por clave: ≤ 128 claves cargándose, ≤ 32 seguidores por clave y espera ≤ 100 ms dentro del presupuesto acumulado. Recargas de origen ≤ 8 activas/API y cola ≤ 16; no eludir esa cota llamando fallback a otra recarga elegible. Las dos APIs pueden cargar el mismo origen: no hay un lector SQL global único. El foreground hace un GET y, tras miss/error/candidato inválido, SQL autorizado; no NX, segundo GET, SET ni DEL adicionales. Si no admite origen dentro de las cotas, rechazo explícito según contrato, nunca cola ilimitada.

Después de liberar los leases SQL, un publicador auxiliar admite como máximo 16 trabajos por API. Presupuesto absoluto de 1250 ms desde encolado, incluidos espera y recheck SQL; cada comando Redis ≤ 750 ms y limitado al remanente. NX con token y TTL 1500 ms coordina exclusivamente PUBLICADORES: adquisición Lua corta con cuota DBSIZE → recheck durable de vector/vigencia → liberar lease SQL → publicación Lua compare-token/cuota/tamaño bajo la clave capturada → compare-delete. No mantener leases durante Redis, renovar locks, copiar payload a otro vector ni publicar sin propiedad. Timeout, expulsión de lock, cola llena, falta de presupuesto o cambio de vector/frontera descartan publicación. La liberación y DEL de corruptas son best-effort auxiliares dentro de esa misma cota. Se preservan 850 ms acumulados por solicitud y un solo GET; los 1250 ms no se suman ocultamente a su espera. R2 cuenta envelopes Y locks atómicamente; no usar un índice expulsable de cuotas.

La decisión anterior de coordinar recargas SQL interinstancia mediante NX queda sustituida por coordinación de publicadores. Duplicar recarga dentro de cotas puede reducir ahorro y se mide. TTL con jitter únicamente negativo hasta 10 %, sin prolongar validez; vacío válido solo con vector/frontera y máximo 5 s.
Breaker local abre ante primer error transporte/deadline; descarta cola auxiliar y deja pasar solo sondas. Cada API sonda cada 250 ms incluso sin tráfico, también al estar saludable. Con deadline 750 ms, ambas detectan caída completa en menos del margen de 2 s desde primera detección, sujeto a verificar event-loop y relojes; una partición asimétrica se informa por instancia y el modo admitido sigue operativo en la sana. Tres sondas exitosas y lectura/renovación generacional de control validan recuperación en ≤ 30 s desde tS. No precalentar masivamente al cerrar breaker. Redis no es criterio obligatorio de readiness transaccional; mantener su límite de 5 s.

**Alternativas.** Reconexión automática/offline queue puede acumular trabajo; cancelar solo una promesa deja comandos pendientes; Pub/Sub no es autoridad durable ni detector suficiente. Circuit breaker sofisticado no es necesario.

**Riesgos/límites.** Timeout destruye también comandos compañeros del socket; todos cuentan como fallo/fallback, jamás éxitos. OOM/evicción/lock perdido no autoriza datos obsoletos. Lecturas directas están protegidas por R6. Los plazos son diseño verificable, no resultado medido.

**Requisitos/verificación.** FR-005/006/012/017, AC-003/010–013/019, SC-008. Caída/blackhole ≥ 5 min, deadlines reales, contadores de colas, dos procesos y cierre de sockets.

**Fuentes primarias:** [configuración cliente fijada](https://raw.githubusercontent.com/redis/node-redis/redis%406.4.0/docs/client-configuration.md), [evicción Redis](https://redis.io/docs/latest/develop/reference/eviction/), [locks y tokens](https://redis.io/docs/latest/develop/clients/patterns/distributed-locks/).

## R6 — Presupuesto global, admisión y guard durable

**Decisión.** PostgreSQL TEST conserva `80 = 2 × (24 + 3) + 4 + 2 + 20`. Cada pool compartido de 24 se particiona 17 foreground + 1 background + 4 reportes + 1 auditoría/control independiente + 1 readiness. Background incluye descubrimiento worker/sweep y rechecks de publicación con prioridad al trabajo durable; publicación se descarta si no admite su deadline. Dedicadas: reservar par R+P antes de abrir (2) y recuperación (1). Mantenimiento global 4, observación 2 y margen 20 (incluidas ≥ 3 reservas administrativas). No nuevos pools, clientes de escape ni incremento silencioso del presupuesto. F mantiene cupos y techo 80 aun con una sola API.

HTTP por API conserva 256 activos, 128 esperando y espera ≤ 100 ms. Admisión por trabajo/checkout cubre Prisma/pg, contexto de sesión, parsers con auditoría, auth, antiabuso, reportes, probes y fallos. Contexto de sesión, autenticación, antiabuso y prefilters de reporte usan clase foreground17 con el deadline aplicable; el guard global4 protege la ejecución principal y su cleanup, no convierte prefiltros en reportes completos. RA también usa foreground; control independiente y rechecks auxiliares usan sus clases indicadas. No adquirir otro token por statement de una transacción admitida. Checkout ≤ 1 s; readiness interno 4 s y HTTP ≤ 5 s; reportes mantienen 8 s totales desde recepción y reserva de cierre 1 s. Reintento/fallback comparten deadline, sin otro pool. Todas las clases conservan token hasta cleanup real. Configuración inválida o mayor presupuesto requiere decisión previa, nunca ajuste durante Run.

**I2 — Propiedad.** ReportAdmissionGuard en 0022 contiene exactamente cuatro slots físicos por HRA y exclusividad física por sesión, no cuatro por API/run. Modelo canónico y transiciones en data-model §5. La identidad opaca deriva de UUID estable de fila sessions y HRA con separador de propósito SHA-256; no cookie ni secreto efímero que cambie al reiniciar. Un lock advisory transaccional try de sesión serializa solo la adquisición breve, y selección de fila libre con SKIP LOCKED evita espera por slots. Restricciones únicas y CHECKs siguen siendo la protección física. El token durable representa la propiedad hasta el cierre, NO la duración de esos locks.

Antes de adquirir se reserva una entrada local: máximo cuatro/API, incluidas adquisiciones con ACK incierto, ejecución, cleanup y liberación pendiente. No abrir SQL de reporte hasta confirmar adquisición. El token cubre la petición completa y, como máximo, los dos intentos permitidos por SPEC-008: un retry solo para 40001/40P01 con rollback y cleanup confirmados, autorización/snapshot nuevos y mismo deadline. Nunca retry de commit incierto. No perder propiedad por COMMIT/ROLLBACK, HTTP terminado, abort, TTL o heartbeat.

**Orden y presupuesto del canal independiente.** Un único dispatcher usa la reserva auditoría/control de 1/API en turnos A,R,A,C: auditoría obligatoria, reparación/liberación, auditoría, adquisición. FIFO por clase, omitir vacías y solicitudes cuyo plazo expiró. Con todas no vacías, A recibe dos de cada cuatro despachos y R/C uno cada una; eso garantiza oportunidades de despacho, no persistencia dentro de8s si expiró el deadline o PG está caído. A tiene hasta HTTP_ACTIVE_MAX contextos (256 inicialmente), vinculados a trabajo admitido y retenidos mientras su auditoría independiente está pendiente; C y R hasta cuatro cada una, deduplicadas por entrada/token, sin añadir entradas por retry. Los rechazos externos ilimitados no crean otra cola: si no hay cupo para su auditoría, registrar la limitación operativa/correlación sin afirmar evidencia persistida. Conservar el comportamiento de fallo auditable SPEC-008 y no entregar éxito que requiera evidencia inexistente.

Cada despacho ocupa una sola operación SQL breve con checkout/plazo ≤ min(1 s, remanente aplicable), termina su transacción y limpia el lease antes de otro despacho. Control de guard no bloquea cuentas, sesiones ni dominio; no hace auditoría dentro de la transacción de adquisición/liberación. Se mantiene la evidencia independiente correspondiente a la petición. Adquirir/limpiar control → adquirir/limpiar lease de reporte → solicitar auditoría/control de cierre; nunca esperar el canal independiente reteniendo SQL del reporte, ni adquirir reportes/foreground/dedicadas desde el canal. Auditoría de éxito de negocio permanece en su transacción existente, sin segundo checkout. Una operación de control con cleanup incierto retiene su token de clase y suspende nuevos despachos hasta acreditar cierre: no abrir conexión de reemplazo que exceda 24. Para no exigir al canal suspendido probar su propio cierre, el supervisor delega esa prueba/conciliación a UNA conexión dentro de las cuatro de mantenimiento ya reservadas, sin retener otro lease. Solo tras acreditar desaparición del backend/fin de la transacción iniciadora libera el token de clase y reanuda A,R,A,C. Si supervisor o PG no responden, conservar pendiente/custodia, no una espera circular dentro del canal.

Esta relación de adquisición es acíclica por diseño; el turno A,R,A,C ofrece despacho de ambas clases de control y de auditoría bajo PostgreSQL accesible y operaciones terminales acotadas. No usar prioridad estricta ni reservar el lease durante backoff. La equidad de despacho no promete persistencia con PostgreSQL caído ni auditoría dentro de 8 s ante demanda infinita. Las colas son finitas; presupuesto agotado produce fallo explícito, no pérdida silenciosa ni éxito. Probar causalmente ausencia de interbloqueo e inanición: es obligación pendiente, no resultado demostrado.

**Cierre y ACK incierto.** La liberación CAS usa HRA+slot+token+owner_run_id+owner_instance_id y solo se solicita tras todos los intentos y checkouts tardíos liquidados. COMMIT/ROLLBACK confirmado y cliente ocioso devuelto establecen cierre normal; en descarte, end local no prueba por sí solo fin del backend: verificar ausencia del backend/trabajo identificado mediante el canal independiente. Registrar application_name por encarnación y PID+backend_start cuando exista, nunca PID solo. La conexión posterior de control no ejecuta de nuevo el reporte; por ello liberar el permiso después de cleanup no traslada la carrera al release del lease protegido.

Conciliar adquisición por token solo después de terminar/limpiar su operación iniciadora o demostrar que ya no puede confirmar más tarde. No interpretar una ausencia provisional como adquisición fallida mientras su COMMIT pueda seguir en vuelo. Propiedad confirmada sin trabajo iniciado se libera con CAS. Ante ACK incierto de liberación, consultar por token; ausencia estable o token diferente demuestra que el antiguo no posee el slot. No liberar otro token ni borrar filas para reparar.

| Recuperación | Conducta diseñada |
| --- | --- |
| API terminada | Supervisor prueba encarnación exacta, proceso terminado, conexiones/trabajo concluidos e imposibilidad de reapertura; después CAS de sus tokens. Una conexión ya presupuestada de mantenimiento, nunca un pool nuevo. |
| API viva, cleanup concluido, release fallido | Reparador local único mantiene RELEASE_PENDING, hasta cuatro entradas/API y reintentos CAS/consulta por token. Backoff 250–1000 ms limita trabajo sin expirar propiedad; cada intento usa canal R y deadline interno ≤ 1 s, sin reabrir reporte ni ampliar sus 8 s. Tracker lleno rechaza nueva admisión propia de la ruta. |
| API inaccesible pero potencialmente activa | Retener propiedad; no inferir muerte ni usar edad/heartbeat. Custodia e investigación del supervisor. |
| PostgreSQL caído | No nuevas adquisiciones ni éxito desde Redis; conservar seguimiento/evidencia y reparar al regresar. |
| Reserva independiente saturada | Turnos equitativos, FIFO y deadlines; no conexión extra ni liberación prematura. |
| Supervisor fallido | Retener propiedad; reconstruir inventario desde manifiesto y filas al reanudar. Si no acredita encarnación/cierre, mantener custodia. |
| Token antiguo | CAS no modifica propiedad posterior; conciliar como token no propietario, sin tocarla. |

El reparador conserva desde el inicio la entrada original, incluidos ACK inciertos; jamás la expulsa para aceptar más. Persistencia de propiedad + registro de procesos permite recuperación tras muerte del proceso; no se persiste un nuevo modelo de negocio. Escalar custodia antes de siete días, sin renovación automática de retención. El deadline HTTP sigue siendo 8 s aun si el guard permanece conservadoramente ocupado después.

**Compatibilidad.** Agregados/exportación mantienen 429 REPORT_BUSY para su admisión; filtros mantienen 503 REPORT_UNAVAILABLE. El gate temprano y errores de persistencia se distinguen según contracts §5. RA (capabilities/diagnóstico/catálogo de auditoría) no ocupa automáticamente los cuatro slots de ejecución. Actor del rechazo anterior a autenticación es null. No sustituir abuso por saturación ni viceversa.

Redis conserva 256 MiB maxmemory, 512 MiB de contenedor, maxclients 32, DB0 exclusivo, allkeys-lru, 4096 claves y 65536 bytes/envelope. Restantes cotas R5 y contrato §3.

**Alternativas y sustitución histórica.** El guard de R6 original basado solo en advisory_xact_lock se sustituye: termina con la transacción y no cubre cleanup posterior. Unlock de sesión antes de devolver cliente deja la misma ventana; devolverlo bloqueado contamina el pool; conexión dedicada adicional viola presupuesto. Filas durables permiten CAS después de cerrar el lease. Redis no puede ser autoridad de integridad. El guard añade una tabla técnica pequeña y reparación necesaria para la garantía ratificada, no una plataforma genérica de locks.

**Verificación futura.** Dos APIs, cuatro slots y quinta admisión; misma sesión concurrente; commit con barrera de cleanup; checkout tardío; retry sin soltar guard; ACK de claim/release perdido y operación iniciadora aún viva; API viva con release fallido; backend remoto aún activo tras end local; muerte/reinicio/supervisor caído; token antiguo; PG caído; A continua con R/C pendientes y R continua con A pendiente; colas llenas/deadlines; máximo físico 80 y sin leases extra. FR-009/012/015–017; AC-009/011/015/016/019; SC-007/008/011/012.

**Fuentes primarias:** [Pool API](https://node-postgres.com/apis/pool), [dimensionamiento](https://node-postgres.com/guides/pool-sizing), [locks PostgreSQL16](https://www.postgresql.org/docs/16/explicit-locking.html#ADVISORY-LOCKS), [identidad backend](https://www.postgresql.org/docs/16/monitoring-stats.html#MONITORING-PG-STAT-ACTIVITY-VIEW), [SKIP LOCKED](https://www.postgresql.org/docs/16/sql-select.html). El ciclo durable y el dispatcher son diseño del proyecto, todavía sin pruebas ejecutadas.

## R7 — SQL, singleton y RF-065

**Decisión.** Conservar inicialmente FOR UPDATE del establecimiento. Medir D/E con descomposición: admisión HTTP, checkout, duración SQL, adquisición/retención HRA, wait_event, blocking_pids, deadlocks/reintentos y p95/p99. EXPLAIN (ANALYZE, BUFFERS) solo en TEST futuro; índices candidatos sobre planes reales, selectividad, tamaño y costo de escritura. No añadir índices hipotéticos en este Plan.

El singleton protege agregados de capacidad, solapes médico/consultorio, política/excepciones frente a elegibilidad, snapshot antes/después de citas afectadas, supresiones/impactos, checkpoint de conciliación y vínculos/referencias. Catálogos también lo toman (catalogs.routes.ts adminMutation); notificaciones usa gate 17007, resource fence 17008 y HRA FOR SHARE. Orden vigente: barrera de elegibilidad → idempotencia → cuentas ordenadas → sesión/roles/permisos → HRA → dominio. Mantener restricciones físicas de 0003/0005, exclusiones y FKs diferidas.

No se selecciona refactor de locks sin evidencia. Si C falla y medición demuestra serialización dominante, diseñar refinamiento dentro del mismo alcance solo después de inventariar TODOS los escritores y sustitutos de invariantes, revisión de orden/deadlocks y prueba RED/GREEN. No cambiar aceptación ni asumir que slot locks sustituyen HRA; si el refinamiento exige nueva decisión normativa, es bloqueo real antes de ese incremento.

**Contabilidad SQL neta.** Comparar recorrido original, hit, miss y fallback por familia y agregado: autorización inicial/final, gates, vector, payload, rechecks, publicación descartada y triggers. Contar sentencias SQL y transacciones (BEGIN/COMMIT/ROLLBACK) por separado, costo de ejecución, planes y ocupación/espera de conexión. Los triggers son trabajo SQL aunque no constituyan otro roundtrip del cliente. No contar solo consultas pesadas evitadas ni trasladar trabajo al auxiliar para ocultarlo. El doble gate puede neutralizar ahorro en oferta; fusionar lecturas con autorización existente sin perder locks/Q3. Si G no demuestra reducción total y por consulta elegible, SC-010 no pasa, aunque hit ratio alcance 90 %.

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

**Negociación A3.** Contrato§2 fija rango más específico, q entero0–1000/exclusión0, parámetros, duplicados conservadores q mínimo, headers repetidos, sintaxis inválida400 y falta de candidato406, con autorización previa a la nueva decisión y Vary acumulado. Duplicados q mínimo,400 y desempateJSON son políticas de servidor, no mandatos RFC. Pruebas deterministas allí; no se cambia el cuerpoJSON legado ni schema de suplemento. Fuentes primarias: [RFC9110§5.2/5.3](https://www.rfc-editor.org/rfc/rfc9110.html#section-5.2), [§12.4.2](https://www.rfc-editor.org/rfc/rfc9110.html#section-12.4.2), [§12.5.1](https://www.rfc-editor.org/rfc/rfc9110.html#section-12.5.1).

## R9 — Capacidad, ledger y finalización

**Decisión.** Conservar k6 2.4.0 cerrado por usuarios reales y diagnóstico separado de 800 solicitudes/s durante 5 min. A1/A2 del spec son autoridad de aceptación; quickstart §4 es protocolo y data-model §6 define el ledger. Cada una de tres C conserva ≥ 2000 activos, ≥ 1800 s y pausas 1–3 s, macrociclo 21/6/3 y tolerancia global inclusiva de ±0,5 puntos porcentuales por categoría. No promediar corridas ni introducir barreras para completar ciclos. Cohorte por emisión [inicio,corte), incluye ciclos incompletos y respuestas posteriores. Fórmulas enteras exactas en quickstart, sin porcentajes redondeados.

Los cuatro scripts históricos sirven para A/D, NO para C: D histórico usa un VU con batch100 y fixtures con sesiones de servicio/hashes ficticios. Preparar credenciales Argon2, contacto/vínculo/eligibilidad válidos y login/CSRF/cookies por rutas normales; MFA real en escenarios privilegiados. Idle30 min/absoluto8 h no se amplían; autenticar/renovar antes de CADA Run, fuera de su mezcla de negocio y sin eludir antiabuso.

Ledger append-only con EMIT antes del transporte, FIN al terminar y RECONCILE independiente. Cada intento separa operación observada, HTTP completo/incompleto, resultado durable y aceptación; T/S disjuntos y fallo observado no se borra por confirmación posterior. Defecto de fixture que impide actividad invalida el perfil; defecto del servicio no retira intentos legítimos de L. N de mezcla y L de aceptación tienen propósitos distintos. SharedArray solo distribuye fixtures de lectura, no es contador global mutable entre VUs.

En k6 2.4.0 http_req_* se fecha al FINAL y http_req_duration no incluye todo bloqueo/conexión. Registrar Date.now() inmediatamente antes/después de HTTP síncrono para emittedAtUtc/finishedAtUtc y latencia completa observada; conservar timings nativos aparte. Connecting/TLS son subintervalos de blocked, no sumarlos otra vez. No suponer performance.now ni monotonicidad de currentTestRunDuration. Preflight y supervisor contrastan UTC con cronómetro monotónico de runtime verificado y vigilan discontinuidades durante toda la ejecución; salto, retroceso o imposibilidad de acreditar el reloj invalidan evidencia temporal, sin corregir muestras retrospectivamente. Registrar resolución del reloj y no atribuir precisión superior a ella.

**I1/I5.** Fixture mínimo de dos procesos disponible tras fundamentos y ANTES de US1: mismo run/configuración/secretos efímeros, distinto UUID de arranque/PID/puerto, guardas antes de cada child y cierre parcial probado. No sustituir por dos objetos en un PID ni por lanzar workers/k6. Preflight progresivo: básico antes de Provision, volumen ANTES de las 100000 filas de US5, intensivo antes de millón de cupos y 3000 logins, preparación final antes de cada Run. Validar horizonte/calendario real, turnos y capacidad no solapada, unicidad paciente/especialidad/día y recursos/oferta; bound no acredita factibilidad. Node26, 15,63 GiB/16 procesadores y ausencia de k6/host separado observados no acreditan el laboratorio diseñado.

**I4.** Desde el primer modo con efectos, envoltorio de finalización obligatorio e idempotente, independiente de ACCEPT. Detener emisiones → registrar pendientes → drenaje/interrupción acotada predeclarada → Collect/Reconcile donde sea posible → Stop y prueba de cierre → Clean solo elegible. PG caído o incertidumbre no bloquea detener carga/APIs; sí bloquea destruir evidencia necesaria. Registrar aceptación, integridad y finalización por separado. Custodia mínima con dueño/identidad/ubicación/motivo/pendientes/condición de disposición y vencimiento a siete días; escalar antes, sin ampliar unilateralmente. Manifiesto medido inmutable; progreso/recursos/custodia en registro operacional append-only separado del contenido medido, fuera del repo.

**Alternativas.** Timestamp final de métricas nativas cambia la cohorte; filtrar ciclos completos oculta demanda; SharedArray mutable no existe; barrera final reduce actividad; limpiar después de aprobar C no protege fallos. Estas alternativas quedan rechazadas. Runners/diagnósticos pueden construirse y ejecutarse sin depender de ACCEPT anteriores siempre que código, seguridad, recursos y oráculos requeridos sigan válidos. C fallida sigue pendiente; no continuar sobre una falla de aislamiento/integridad que afecte la siguiente corrida.

**Verificación futura.** Límites inclusivos y justo fuera, N=0, grandes enteros, emisiones en inicio/corte, FIN tardío/censura, timeout+commit posterior, parcial200, saturación429/503, negativa incorrecta, fixture vs servicio, recolector duplicado y descarte no emitido; relojes, cierre parcial y Clean bajo incertidumbre. Mantener A–H, Stress3000 y todos los resultados. FR-018–023; AC-020–024; SC-004/005/009/012.

**Fuentes primarias:** [modelos abiertos/cerrados](https://grafana.com/docs/k6/latest/using-k6/scenarios/concepts/open-vs-closed/), [métricas k6](https://grafana.com/docs/k6/latest/using-k6/metrics/reference/), [tracer exacto v2.4.0](https://raw.githubusercontent.com/grafana/k6/v2.4.0/lib/netext/httpext/tracer.go), [SharedArray](https://grafana.com/docs/k6/latest/javascript-api/k6-data/sharedarray/), [graceful stop](https://grafana.com/docs/k6/latest/using-k6/scenarios/concepts/graceful-stop/). El control de reloj es validación del laboratorio, no monotonicidad garantizada por k6.

## R10 — Alcance de persistencia, compatibilidad y riesgos

**Decisión vigente.** 0001–0020 inmutables; 0021 para generaciones, 0022 para ReportAdmissionGuard y 0023/siguiente libre solo si una optimización medida requiere persistencia; contratos del auxiliar; ningún cambio a modelos clínicos, tokens, sellos o fuente de verdad. Preservar firmas/secrets comunes entre APIs mediante configuración efímera, nunca repo. RF-062 pendiente formal; RF-063/las 20 migraciones y SPEC-008 conservan semántica.

**Alternativas.** Replicar sesiones en Redis, introducir outbox de invalidación obligatorio o sustituir mecanismos de notificaciones no está justificado.

**Riesgos/límites.** Persisten GHSA-7589-6fvf-x4pw/CVE-2026-121707, Prisma → @prisma/config → Effect y exposición HTTP no demostrada, OBS-008-09, timeouts heredados y límites de evidencia humana. No actualizaciones automáticas, certificación productiva ni capacidad demostrada en Plan.

**Requisitos/verificación.** Constitución I–VII, FR-007–009/016/022/023. Upgrade futuro desde 0020 sin modificar checksums, privacidad, permisos, idempotencia, conciliación y cierre. Ninguna excepción constitucional propuesta.

**U2 — Bootstrap y consolidación.** 0002 crea hra_establishment pero synthetic.seed.ts crea HRA después de migrar. Backfill0021/0022 inicializa HRA existentes; en limpio, paso técnico explícito del harness con rol migrador crea/verifica67+4 tras seed y antes de Start. Todo camino de creación TEST lo exige; repetición nunca resetea generación ni guard ocupado. No lectores previos ni upsert por request; ausencia/corrupción bloquea inicio. Se prefiere ese paso controlado a otro trigger sobre HRA.

T010–T014 deben reconciliarse como incremento lógico de 0021. Versiones provisionales solo en TEST propios desechables recreados, sin editar historial Prisma para simular upgrade. Versión definitiva probada desde instalación limpia y 0020 poblado antes del commit; después, inmutable y ajustes aditivos. Igual para 0022: instalación limpia con cadena completa, upgrade desde 0021 poblada y preservación de todos los checksums previos. No crear migraciones en Plan.

Las decisiones están resueltas para diseño; Tasks conserva 113 tareas históricas pendientes que requieren reconciliación posterior, no se considera alineado por esta remediación. Quedan resultados empíricos por obtener, no preguntas de requisitos: dimensionamiento óptimo, beneficio SQL y posible límite del singleton. Si fallan criterios, se informa capacidad no acreditada y se mide/ajusta dentro de los límites autorizados.
