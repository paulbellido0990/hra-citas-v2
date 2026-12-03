# SPEC-009 — Modelo de datos e invalidación

Diseño Phase 1; no es migración ni cambio al esquema ejecutable. [Spec](spec.md), [decisiones R1–R10](research.md) y [contratos](contracts/cache-performance.md) gobiernan nombres y límites.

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

PK (establishment_id, family, shard), 67 filas/HRA: 2 catálogos + 1 control + 64 shards. Sembrar filas en migración técnica antes de habilitar lectores; no crear filas perezosamente con upserts por solicitud. Rol API no borra filas ni resetea generaciones. Si faltan filas, bypass caché y diagnóstico seguro; una restauración TEST exige runId nuevo y namespace exclusivo. Mantener checksums de 0001–0020 y compatibilidad de datos; índices de esta PK no constituyen una optimización especulativa.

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

Validar estructura, tipos, cardinalidad del array conforme al limit original, integridad de total/cursor/zone, máximos de longitud y campos permitidos antes de deserializar/devolver. No permitir propiedades adicionales sensibles. Entrada corrupta/antigua/oversize → miss + borrado best effort acotado, nunca un 200 inventado. No compression ni serialización binaria nueva. Envelope vacío válido máximo 5 s y fronteras completas.

Al publicar, recheck vector y vigencia; si cambiaron, descartar. SET solo bajo clave del vector capturado. Publicación Lua incorpora cuota DBSIZE ≤ 4096 y tamaño, además de compare-token si se obtuvo lock de recarga. No existe alias mutable current o generación guardada solo en Redis. SET tardío desconocido no puede poblar vector vigente; quedan residuos inaccesibles hasta TTL/evicción. Límite 4096 incluye envelopes/locks; memoria máxima física 256 MiB y RSS reservado 512 MiB; allkeys-lru puede convertir cualquier resultado en miss seguro.

## 5. Estado de servicio y admisión

NORMAL → DEGRADED al primer timeout/transporte; no offline queue. DEGRADED → RECOVERING tras sonda satisfactoria; tres sondas y control de lectura/renovación coherente → NORMAL. Cualquier fallo vuelve a DEGRADED; cierre → CLOSED bloqueando admisión, drain máximo 250 ms de Redis y destroy restante. Ninguna transición cambia verdad durable ni resultados de commit.

WorkToken es permiso efímero local por clase de trabajo/lease, sin identidad de usuario en métricas. Se mantiene hasta terminar cleanup del lease, no solo hasta enviar HTTP. ReportGuard global usa locks transaccionales PostgreSQL sobre cuatro slots y guard opaco de sesión; se libera automáticamente al cerrar transacción. NotificationLease reserva par R+P antes de abrir clientes y conserva identidad xid/fence, sin reconexión automática.

Los valores únicos de recursos están en research.md R5/R6; configuración válida debe probar suma global y reservas. No hay nuevos modelos persistentes de sesión, negocio, notificación o reporte.

## 6. Evidencia y estados de operación

PerfilRun: SHA de código/configuración, runId, topología, recursos, fases y ventanas; manifiesto inmutable antes de prueba. Intento: actor sintético opaco en artefacto TEST restringido, ordinal, operación, instancia, tiempos, resultado excluyente, correlación, hash de idempotencia y referencia al recibo. No volcar cookies, tokens, CSRF o passwords.

El ledger del generador y el oráculo SQL son fuentes independientes; distinguir intención emitida, respuesta recibida y confirmación durable. Resultado incierto no se reclasifica como éxito sin conciliación. Reintentos emitidos son intentos distintos y un único resultado durable. Datos de laboratorio tienen acceso restringido, retención máxima inicial 7 días y eliminación exclusiva del run una vez conservado informe agregado; nunca subir credenciales ni artefactos sin sanitizar al repo.
