# SPEC-009 — Modelo de datos e invalidación

Diseño Phase 1 remediado el 03/12/2026 sobre Clarify 42533a2; no es migración ni cambio al esquema ejecutable. [Spec](spec.md), [decisiones R1–R10](research.md) y [contratos](contracts/cache-performance.md) gobiernan nombres y límites.

## 1. Consultas reales y elegibilidad

Prefijo común /api/v1. Toda ruta conserva sesión, autorización PostgreSQL, errores/cursores y Cache-Control: no-store. Solo se guarda proyección institucional ya autorizable; jamás la decisión de acceso.

| Ruta y módulo | Permiso/semántica y datos | Filtros/paginación | Identidad, vigencia e invalidación | Riesgo/beneficio a probar |
| --- | --- | --- | --- | --- |
| GET /catalogs/specialties; catalogs/specialty.service.ts | hra_catalog:read_active; especialidades activas HRA, código/nombre/descripción/estado/fechas/IDs institucionales | search, cursor UUID, limit; orden normalizado existente | Familia specialties, generación especialidades; TTL máximo 1800 s y jitter negativo 10 %; cambios create/update/deactivate/reactivate invalidan al commit | No pacientes/contactos. Ahorro de consulta de establecimiento, cursor/página; cotejo exacto de DTO y SQL neto |
| GET /catalogs/consultation-rooms; catalogs/consultation-room.service.ts | hra_catalog:read_active; consultorios activos y su relación con especialidad | search, specialtyId, cursor UUID, limit; orden existente | Familia rooms, vector especialidades+consultorios; TTL 1800 s, mismo jitter; cambio propio o especialidad invalida | No copiar DTO de establecimiento. Ahorro de joins/paginación, probar cambios de especialidad |
| GET /scheduling/availability; medical-schedules/availability.service.ts | availability:read; oferta de agendas publicadas, cupos/horarios y nombres institucionales, total, cursor, zone/asOf; sin paciente | date, physicianId, specialtyId, cursor base64url ligado a filtros, limit; orden startsAt/id | Familia offer; vector control+64 shards, TTL máximo 5 s y frontera temporal R4. Toda ocupación/programación/recurso relevante invalida | Consulta SQL compleja actual; ahorro no demostrado. Total/fronteras sobre todo el conjunto, no solo página |
| GET /establishment | hra_establishment:read, DTO incluye address/contactChannel | No aplica | Excluido completo por FR-023; no cambiar su contrato para cachearlo | Contactos vedados |
| GET /admin/scheduling/schedules y demás administración | Permisos administrativos y MFA, incluye borradores/preparación | Contratos actuales | Excluido. La oferta publicada se atiende por availability | No ampliar acceso ni inventar GET published |
| /appointments, /patient-portal/summary, referencias, reportes, exportaciones, auth y diagnóstico | Datos propios/protegidos o decisiones de negocio | Contratos anteriores | Excluidos de payload cache. Sirven como carga útil/regresión sin caché | Tokens/sellos/contactos/pacientes nunca en Redis |

Almacenamiento inicial: consultas sin search libre (no search o vacío normalizado), limit ≤ 100 ya permitido por contrato y parámetros válidos; resto sigue por SQL, con contador bypass. Cursores completos se validan primero mediante esquema/relación contractual; clave usa digest, nunca raw cursor. El conjunto elegible de G se fija antes de medir e incluye estos límites; todos sus errores/misses quedan en E. No ampliar ni reducir elegibilidad durante ejecución. Una consulta elegible puede no almacenarse por tamaño/cupo, sigue siendo miss/fallback para G.

Canonicalización: aplicar los parsers actuales, defaults explícitos, UUID minúscula, fecha ISO validada, cadenas normalizadas exactamente como el contrato; serializar tupla ordenada (family, establishment, date, physicianId, specialtyId, search, cursor, limit) con null para ausente. No eliminar filtros significativos ni reordenar valores de cursores opacos. Digest SHA-256 de bytes UTF-8; esquema y familia impiden colisiones semánticas. Una entrada guarda digest y vector para comprobar coherencia, no parámetros sensibles.

## 2. CacheGeneration durable

Relación técnica propuesta cache_generations, aditiva posterior a 0020:

| Campo | Tipo y validación | Relación |
| --- | --- | --- |
| establishment_id | UUID obligatorio, HRA sintético | FK hra_establishment, sin cascada de pérdida de historial |
| family | enum técnico specialties, rooms, offer_control, offer_shard | Sin regla clínica |
| shard | smallint; 0 para familias no sharded, 0–63 para offer_shard | Parte de PK |
| generation | bigint positivo, inicial 1, incrementado SQL; decimal string fuera de PostgreSQL | No Number JS ni generación local |
| updated_at | timestamptz del cambio | Observabilidad interna, sin datos del actor/paciente |

PK (establishment_id, family, shard), 67 filas/HRA: 2 catálogos + 1 control + 64 shards. Backfill en migración para HRA existentes y bootstrap técnico de instalación limpia descrito en §5, siempre antes de habilitar lectores; no crear filas perezosamente con upserts por solicitud. Rol API no borra filas ni resetea generaciones. Si faltan filas, bypass caché y diagnóstico seguro; una restauración TEST exige runId nuevo y namespace exclusivo. Mantener checksums de 0001–0020 y compatibilidad de datos; índices de esta PK no constituyen una optimización especulativa.

Shard = primer entero unsigned de 32 bits del MD5 del UUID de schedule en su representación canónica minúscula, módulo 64. Definir mismo algoritmo en SQL/test/adaptador; usar entero unsigned en ambos. Movimiento de cita ordena y actualiza ambos shards distintos una vez por statement. Lectura de availability inicialmente valida los 64 shards + control en un statement de gate, incluso con filtros: evita inventar un índice de scopes que omita agendas nuevas. No almacena ese vector localmente entre solicitudes. Su costo y amplitud de invalidación son riesgos medibles; solo se afina granularidad después de evidencia y sin perder nuevos candidatos.

Generaciones se modifican por triggers técnicos en la MISMA transacción que la tabla origen. No consultas Redis dentro de triggers, ni reloj TTL usado como sustituto. Bloquear generaciones en orden family/shard al finalizar el statement; investigar/testear que el orden global de escritores no produce deadlock entre dominio y esos incrementos. Todo cambio directo TEST de tabla cubierta también genera invalidación. Sentencias no-op pueden incrementar conservadoramente; un replay sin escritura no requiere cambio.

## 3. Matriz de escritores y cobertura

Todas las rutas usan prefijo /api/v1. Enumerar y probar sus operaciones concretas al implementar, con test que contraste router/tabla origen; esta matriz no permite olvidar accesos no HTTP.

| Familia y rutas/operaciones actuales | Tablas que alteran pertenencia/contenido | Generaciones en misma transacción |
| --- | --- | --- |
| POST /admin/specialties; PATCH /admin/specialties/:id; POST deactivate/reactivate | specialties y supresiones/impactos invocados por wrapper | specialties + offer_control; las supresiones también cubiertas |
| POST /admin/consultation-rooms; PATCH /admin/consultation-rooms/:id; POST deactivate/reactivate | consultation_rooms, especialidad/estado y supresiones | rooms + offer_control |
| PUT /admin/establishment | hra_establishment | No cachear DTO; invalidar offer_control conservadoramente, sin inventar nuevo criterio de elegibilidad |
| POST/PATCH /admin/scheduling/physicians; PUT /physicians/:id/availability | physicians, physician_specialties, physician_availability | offer_control (estado/nombre/relaciones/cobertura) |
| PUT /admin/scheduling/policy | scheduling_policy_revisions, scheduling_shift_windows, scheduling_calendar_overrides | offer_control; publicar fronteras effective_from/until |
| POST/PATCH /admin/scheduling/schedules; POST /:id/publish/withdraw/resume | schedules, schedule_revisions, schedule_revision_slots, availability_slots, schedule_occupancies | shard de cada schedule afectado; nuevo schedule también |
| POST /admin/scheduling/exceptions; POST /exceptions/:id/end | schedule_exceptions, slot_suppressions y operaciones de reanudación | offer_control para excepción por recurso; shard para supresión con schedule conocido; invalidar conservadoramente control si no es resoluble |
| confirmOwnAppointment, confirmAssistedAppointment y programación referida que llama confirmAppointment | appointment_occupancies insert; assignments/citas/eventos/recibos en misma transacción | shard del schedule del cupo |
| cancelOwnAppointment; rescheduleOwnAppointment; rescheduleImpactedAppointment | appointment_occupancies delete/update; destinos anteriores/nuevos | shards del schedule original y destino, ordenados |
| recordAppointmentOutcome | appointment_occupancies delete | shard del cupo liberado |
| Supresión desde catálogos/programación y source/impact flows | slot_suppressions (insert/delete si existe un camino autorizado) | shard de availability_slots.schedule_id |
| Sweep de impactos cada 30 s, notificaciones y corrección de vínculos/referencias sin cambiar oferta | impacts/checkpoints/notices y estados protegidos | No invalidar por dato privado sin dependencia real; si invocan ocupación, se cubren triggers de esa tabla |
| Migración/fixture sintética y mantenimiento TEST autorizado | Cualquier tabla origen cubierta | Triggers siguen activos; nunca desactivarlos para falsear perfil |

El singleton HRA sigue protegiendo sus invariantes; cache_generations no sustituye locks, restricciones, FKs o validación transaccional. Solo se almacena una copia auxiliar. No convertir cambios de roles/sesión/MFA en generaciones de contenido: se evalúan en vivo antes de cada hit.

Después del GET auxiliar, el cierre autorizado vuelve a validar permiso/vector/tiempo en transacción SQL antes de entregar, sin sostener el lease durante Redis. Si el candidato perdió validez, resolver por SQL bajo esa autorización y no abrir un bucle remoto. El costo de los dos gates se cuenta en la reducción neta de G, sin ocultarlo por nombre de consulta.

## 4. CacheEnvelope y clave Redis

Clave: hra:spec009:{runId}:v1:{family}:{vectorDigest}:{queryDigest}. runId es UUID exclusivo de recurso TEST, v1 versión de formato. Sin identificadores de pacientes, correo, tokens, sellos ni filtro legible. Evitar cluster hash tags porque no hay Redis Cluster; los dos puntos aquí son delimitadores literales.

| Campo | Regla |
| --- | --- |
| schemaVersion | Entero 1 exacto; rechazar versión desconocida |
| family | specialties, rooms u offer; debe coincidir con ruta |
| vectorDigest | SHA-256 de vector ordenado; comprobar contra gate primario |
| queryDigest | SHA-256 de canonicalización; comprobar coincidencia |
| observedAt | UTC del snapshot de origen, no promesa de observación actual |
| validUntil | UTC calculada, máxima min(TTL, frontera temporal); no renovar al leer |
| payload | Proyección DTO cerrada según contrato de familia; para offer no almacenar asOf de respuesta como dato actual |
| payloadBytes | Tamaño UTF-8 verificado; envelope completo ≤ 65536 bytes |

Validar estructura, tipos, cardinalidad del array conforme al limit original, integridad de total/cursor/zone, máximos de longitud y campos permitidos antes de deserializar/devolver. No permitir propiedades adicionales sensibles. Entrada corrupta/antigua/oversize → miss + borrado best effort solo auxiliar acotado, nunca un 200 inventado. No compression ni serialización binaria nueva. Envelope vacío válido máximo 5 s y fronteras completas.

Al publicar, recheck vector y vigencia; si cambiaron, descartar. SET solo bajo clave del vector capturado. Publicación Lua incorpora cuota DBSIZE ≤ 4096 y tamaño, además de compare-token obligatorio de lock de publicación auxiliar. NX no coordina ni impide recargas SQL entre APIs; protocolo y plazos en R5. No existe alias mutable current o generación guardada solo en Redis. SET tardío desconocido no puede poblar vector vigente; quedan residuos inaccesibles hasta TTL/evicción. Límite 4096 incluye envelopes/locks; memoria máxima física 256 MiB y RSS reservado 512 MiB; allkeys-lru puede convertir cualquier resultado en miss seguro.

## 5. Estado de servicio y admisión

NORMAL → DEGRADED al primer timeout/transporte; no offline queue. DEGRADED → RECOVERING tras sonda satisfactoria; tres sondas y lectura/renovación coherente → NORMAL. Otro fallo vuelve a DEGRADED; cierre → CLOSED, drain Redis máximo 250 ms y destroy restante. Ninguna transición cambia verdad durable o resultado de commit.

WorkToken es permiso local por trabajo/lease, retenido hasta cleanup efectivo, no solo HTTP terminado. NotificationLease reserva R+P antes de abrir y conserva xid/fence. R5/R6 son fuente de cotas; no nuevas conexiones/pools. El ReportGuard transaccional del diseño original queda sustituido por la entidad técnica durable siguiente; no se cambian modelos de negocio/sesión/notificación.

**ReportAdmissionGuard — campos canónicos de 0022.** Una fila por slot global del HRA; la ocupación no pertenece a un pool ni a un run distinto de cuatro slots.

| Campo | Tipo y restricción física | Semántica |
| --- | --- | --- |
| establishment_id | UUID NOT NULL, FK hra_establishment sin borrado en cascada | Parte de PK; HRA sintético autorizado |
| slot | smallint NOT NULL, CHECK 1–4 | PK (establishment_id, slot); exactamente cuatro filas precreadas/HRA |
| token | UUID nullable, UNIQUE parcial cuando no nulo | Token aleatorio nuevo por petición; propiedad completa, no por retry |
| session_digest | text nullable, CHECK 64 hex minúsculos cuando ocupado; UNIQUE parcial (establishment_id, session_digest) | SHA-256 de JSON array UTF-8 sin espacios ["spec009-report-session-v1", HRA UUID minúsculo, UUID minúsculo estable de fila sessions] |
| owner_run_id | UUID nullable | Recurso TEST propietario; no particiona el límite global |
| owner_instance_id | UUID nullable | Encarnación de arranque API, distinta incluso si se reutiliza PID |
| acquired_at | timestamptz nullable | Adquisición UTC; nunca fecha de expiración |
| updated_at | timestamptz NOT NULL | Última transición técnica |

CHECK conjunto: token/session_digest/owner_run_id/owner_instance_id/acquired_at son TODOS NULL (LIBRE) o TODOS NOT NULL (OCUPADO); no estados parciales. Cantidad protegida por PK, CHECK slot y cuatro filas iniciales; rol API no inserta ni borra slots. Acceso de modificación limitado a operaciones técnicas de adquisición/liberación condicionadas, sin UPDATE arbitrario de propietario. No FK al token cookie ni secreto HMAC de arranque: la misma sesión conserva digest tras rotación de cookie/secretos/reinicio. Colisión de digest rechaza conservadoramente, nunca permite concurrencia adicional. No PII, actor clínico, SQL crudo o credenciales.

Migración 0022 inicializa slots de HRA existentes. En instalación limpia con HRA creado por seed después de migrar, el bootstrap explícito con rol de migración inicializa generaciones/slots antes de Start; no upsert perezoso de API. Fuente real: 0002 crea la tabla, synthetic.seed.ts crea HRA después por upsert. Todo camino de Provision/seed/SQL TEST que cree HRA debe ejecutar y verificar ese bootstrap antes de permitir lectores; su ausencia falla cerrado. Bootstrap repetido nunca resetea generaciones ni guard ocupado; filas incompletas o discordantes bloquean inicio y exigen reparación técnica autorizada. Se elige paso explícito de bootstrap en el harness, en lugar de añadir otro trigger sobre establecimiento; singleton y prohibición de lectores previos limitan ese camino. Validar 67 generaciones y cuatro slots exactos. Ausencia/corrupción de estructura o inicialización rechaza admisión y bloquea Ready del laboratorio hasta corregirla mediante operación TEST autorizada.

**Transiciones durables y atómicas.** LIBRE → OCUPADO en transacción breve: try-lock transaccional del digest estable, comprobar sesión ya ocupada, seleccionar slot libre FOR UPDATE SKIP LOCKED, establecer todos los campos y confirmar. Restricciones únicas físicas son la defensa final; lock try fallido o sin slot devuelve admisión propia de la ruta, sin espera de dominio ni conexión mantenida. OCUPADO → LIBRE por CAS de HRA+slot+token+run+encarnación, limpiando todos los campos de propiedad juntos; solo con cierre probado. Nunca OCUPADO(A) → OCUPADO(B) por overwrite. Edad, TTL, heartbeat, COMMIT/ROLLBACK del reporte y abort/fin HTTP no liberan propiedad.

**Estado local acotado por intento.** Reservar antes de claim una entrada, máximo cuatro/API incluidas incertidumbres. ACQUIRE_PENDING → HELD → WORK (eventual RETRY, mismo token) → CLEANUP_PENDING → RELEASE_PENDING → RECONCILED. La entrada conserva token, slot si conocido, digest, owner, todos los intentos/checkouts y sus identidades backend (PID+backend_start+application_name de encarnación), prueba de cleanup, deadline original y próximo intento de reparación. No PIDs como única prueba ni eviction del tracker para admitir más. R6 define canal equitativo A,R,A,C y recuperación de los siete casos, incluida verificación por mantenimiento del cierre incierto del propio canal independiente; ninguna reparación reabre SQL de reporte. Fallos/ACK incierto conservan la entrada, deduplicada, hasta reconciliar.

Ausencia de token solo concluye una adquisición fallida si ya se sabe que su transacción iniciadora no puede confirmar después. Release tardío usa CAS y no puede liberar una propiedad posterior. En cleanup de descarte, socket local cerrado no prueba backend terminado: conservar guard mientras falte la prueba de cierre remoto. En cierre normal, COMMIT/ROLLBACK confirmado y cliente ocioso devuelto liquidan ese intento. Supervisor muerto/inaccesible no autoriza una liberación por edad.

**Migraciones y constraints como incremento.** 0001–0020 conservan bytes/checksums; 0021 generaciones; 0022 guard; 0023/siguiente libre solo si optimización medida lo necesita. Cada provisional solo TEST recreable, sin editar historial de migración. Definitiva desde limpio y upgrade poblado (0020→0021 y 0021→0022), validando datos, restricciones, privilegios y checksums antes del commit lógico; después solo aditivas. No SQL ejecutable en este documento.

## 6. Evidencia y estados de operación

El manifiesto medido de PerfilRun es inmutable antes de Run; el inventario de procesos/recursos, avances y custodia se registra aparte como eventos operacionales append-only. Datos sintéticos restringidos, sin cookies/tokens/CSRF/passwords en evidencia publicable. La tabla fija nombres canónicos para implementación posterior, no crea otra base de datos.

| Campo de PerfilRun | Tipo/restricción |
| --- | --- |
| runId | UUID exclusivo por corrida y namespace TEST; no reutilizar tras restauración |
| codeSha | SHA Git de 40 hex; revisión medida |
| configurationSha | SHA-256 de configuración no secreta canónica; 64 hex |
| topology | Una o dos APIs con UUID de encarnación y endpoints propios verificados |
| resources | Presupuestos declarados R5/R6, hardware/host generador/servicio y recursos propietarios; sin URLs con contraseña |
| phases | Secuencia predeclarada de calentamiento/progresión/medida/descenso/drenaje y semilla de pausas |
| windows | Inicio/corte UTC predeclarados, inicio inclusivo y corte exclusivo; ventana C ≥ 1800 s y muestra de ≥ 2000 activos |
| clock | Fuente/resolución y evidencia de calibración UTC frente a cronómetro supervisor; discontinuidad invalida evidencia temporal |

| Campo de Intento | Tipo/restricción |
| --- | --- |
| attemptId | Identidad única (runId, actorOpaque, ordinal positivo); collector deduplica igualdad y rechaza contenido discordante |
| operationId | Identificador estático OpenAPI y categoría frecuente/propia/mutación; no URL arbitraria ni ID de paciente |
| instanceId | UUID de encarnación del destino previsto, cotejado con inventario de arranque; no confundir con VU |
| emittedAtUtc | Timestamp capturado inmediatamente antes del despacho; EMIT durable en colector restringido |
| finishedAtUtc | Timestamp de respuesta completa/abandono, nullable mientras en vuelo; FIN no redefine cohorte |
| elapsedObservedMs | Duración completa observada ≥ 0; si falta FIN conservar cota observada y censura, sin muestra exitosa inventada |
| operationalOutcome | Nullable mientras en vuelo; al FIN/abandono un resultado observado excluyente: SUCCESS, CONFLICT, SECURITY_DENIED, ABUSE, SATURATION, TECHNICAL_FAILURE, TIMEOUT, INTERRUPTED, INCOMPLETE o UNCERTAIN |
| httpOutcome | Nullable mientras en vuelo; estado HTTP o ausencia y completitud de transporte; parcial200 no es SUCCESS |
| durableOutcome | NOT_APPLICABLE, UNRESOLVED, CONFIRMED, NOT_CONFIRMED o INTEGRITY_VIOLATION; reconciliación independiente append-only |
| acceptanceClass | Nullable mientras en vuelo; SUCCESS, LEGITIMATE_CONFLICT, T, S o OUTSIDE_C; T/S excluyentes para intentos legítimos |
| legitimacy | Evidencia de intención/credenciales/permisos y causa fixture/servicio/prueba deliberada; no inferirla del HTTP |
| correlationId | Correlación validada del intento; sin secretos |
| idempotencyDigest | Hash de intención/reintento cuando corresponda, no clave cruda secreta |
| receiptRef | Referencia TEST restringida al recibo durable cuando corresponda, sin volcar datos protegidos |

EMIT, FIN y RECONCILE son eventos separados por attemptId. Mientras esté en vuelo, operationalOutcome, decisión de completitud HTTP y acceptanceClass pueden estar pendientes/nulas; no se presume fallo solo por haber emitido. durableOutcome UNRESOLVED no equivale a UNCERTAIN observado. FIN/abandono fija la observación; si falta FIN al vencer drenaje, registrar INTERRUPTED/UNCERTAIN y T con censura. Una conciliación favorable posterior no lo rebaja. Un retry HTTP público añade ordinal; retry interno del mismo intento conserva identidad. Cohorte por emittedAtUtc en [inicio,corte); respuesta posterior queda dentro. Sin FIN tras drenaje: conservar intento/censura/T, no excluirlo. No usar timestamp final http_req_* para seleccionar cohorte, http_req_failed para calcular T/S ni SharedArray como contador mutable.

N de mezcla cuenta todos los F/P/M emitidos; L identifica intentos legítimos según evidencia predeclarada y oráculo, sin retirarlos por defectos del servicio. Seguridad deliberada va en fase separada; fixture inválido que impide actividad invalida corrida, no salva aceptación cambiando denominadores. S = rechazo inesperado de saturación; el mismo intento no integra T. T conserva los demás fallos ratificados, incluidos incorrectos401/403 y parcial200. Una conciliación favorable modifica durableOutcome, nunca borra T/S observado; una invalidez descubierta por oráculo puede añadir fallo antes desconocido. Acceso indebido/duplicación/pérdida impiden aceptar independientemente de tasa.

**Finalización y custodia.** Resultado ACCEPT, integridad y finalización son dimensiones distintas: detenido/limpio/custodia/fallo de cierre no equivalen a aprobado. Custodia mínima registra custodio, runId/identidades/ubicación, motivo, intentos pendientes, condición de disposición y vencimiento original de siete días. Stop sigue siendo ejecutable; Clean rechaza destrucción de evidencia necesaria. Escalar antes del vencimiento cualquier conflicto al propietario; reintento no renueva retención. Nunca publicar secretos ni afirmar cierre completo con custodia incompatible. Procedimiento ejecutable futuro en quickstart §7, sin ampliar retención por decisión técnica.
