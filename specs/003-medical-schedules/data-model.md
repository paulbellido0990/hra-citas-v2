# Data Model — SPEC-003

[Especificación](spec.md) · [Decisiones](research.md) · [Contrato](contracts/schedules-openapi.yaml)

## Entidades, campos y restricciones

Los nombres siguientes son referencias del plan. UUID para identidades, `date`
para fecha local y `timestamptz` para instantes. Las relaciones operan bajo el
singleton HRA, con FK y ausencia de borrado en cascada. Los nombres y códigos
del médico son ficticios y se validan con límites y control de caracteres.

| Entidad | Campos normativos y restricciones |
| --- | --- |
| `PolicyRevision` | `id` UUID inmutable. `establishmentId` FK HRA. `version` positiva y única en el HRA. `zone` America/Lima en DEMO. `effectiveFrom` instante de activación monotónico. `effectiveUntil` es fin exclusivo opcional y posterior al inicio. `horizonDays` y `slotMinutes` enteros positivos. `weekdays` conjunto de días ISO sin duplicados, 1–7. |
| `ShiftWindow` | `id` UUID. `policyId` FK de revisión. `code` único por revisión. `startLocal` y `endLocal` horas ordenadas dentro de una fecha. Los turnos de una revisión no se solapan. `maxCapacity` entero no negativo, acotado por la duración y los minutos del turno. |
| `CalendarOverride` | `id` UUID. `policyId` FK. `localDate` única por revisión. `mode` CLOSED u OPEN. `shiftCodes` vacío para CLOSED y no vacío para OPEN, referenciado a ventanas de esa revisión. Conservar excepciones no modificadas al activar una nueva revisión. |
| `Physician` | `id` UUID inmutable. `establishmentId` FK. `codeNormalized` único por HRA incluso inactivo. `displayName` nombre sintético. `isActive` estado lógico. `version` contador positivo de cambios a perfil, especialidades o disponibilidad. |
| `PhysicianSpecialty` | `physicianId` y `specialtyId` FK y clave compuesta. `isActive` relación vigente, con cambios auditados. La especialidad activa debe existir en SPEC-002 para habilitar nueva programación. |
| `PhysicianAvailability` | `id` UUID. `physicianId` FK. `localDate`, `startsAt`, `endsAt` como intervalo `[inicio, fin)` positivo en la fecha local. `isActive` permite retirar tramos conservando su historia. |
| `Schedule` | `id` UUID inmutable. `establishmentId` FK HRA. `version` contador positivo para conflictos. `currentRevisionId` FK a revisión de la misma agenda. `state` PREPARED, PUBLISHED o WITHDRAWN. |
| `ScheduleRevision` | `id` UUID inmutable. `scheduleId` FK. `revision` positiva y única por agenda. `policyId`, `shiftId`, `physicianId`, `specialtyId`, `roomId` FK y consistencia de propietario. `localDate`, `startsAt`, `endsAt` intervalo positivo, cubierto por días y tramos autorizados. `capacity` entero ≥ 0, acotado en transacción y materializado exactamente en unidades. |
| `ScheduleOccupancy` | `scheduleId` PK/FK de agenda. `physicianId`, `roomId` FK. `startsAt`, `endsAt` instantes de la revisión vigente, ordenados. Una fila por agenda que ocupa turno. Dos exclusiones, por médico y por consultorio, sobre el intervalo `[inicio, fin)`. |
| `AvailabilitySlot` | `id` UUID estable. `scheduleId`, `physicianId`, `specialtyId`, `roomId` FK. `startsAt`, `endsAt` intervalo positivo, inmutable. Identidad única por agenda, asignación e intervalo exacto. |
| `ScheduleRevisionSlot` | `revisionId`, `slotId` FK y clave compuesta, pertenecen a la misma agenda. `ordinal` entero no negativo y único por revisión. Su orden no identifica al cupo. |
| `SlotSuppression` | `slotId` PK/FK. `suppressedAt` instante obligatorio. `reasonCode` motivo tipado. Marca pendiente de reanudación, independiente de la causa activa. Motivos anteriores quedan en auditoría. |
| `ScheduleException` | `id` UUID. `establishmentId` FK HRA. Exactamente uno de `scheduleId`, `physicianId`, `roomId` es FK no nula. `startsAt`, `endsAt` intervalo positivo, sin cruce de fecha. `reasonCode` obligatorio en catálogo permitido. `endedAt` instante opcional de levantamiento. |
| `SecurityAuditLog` heredado | `actorAccountId`, `action`, `targetResource`, `targetId`, `occurredAt`, `outcome`, `reasonCode`, `correlationId` y `metadata`. Tipar `capacityBefore` y `capacityAfter` como enteros no negativos dentro de metadata para cambios de capacidad. |

Expresar PK, FK, unicidad y CHECK de una fila en migraciones aditivas. Validar
reglas entre filas con el protocolo de abajo. Indexar las FK usadas para localizar
afectados y la consulta por fecha/instante, médico y especialidad. No usar CHECK
contra un reloj cambiante o contra tablas ajenas. Restricciones de exclusión
inmediatas, no diferidas. Mantener las migraciones históricas intactas.

Las reglas P01–P04 de [plan.md](plan.md#precisiones-de-implementación-aprobadas) complementan este modelo.

## Transiciones y publicación

- **Preparar.** Validar la configuración vigente, asignación, capacidad y ausencia
  de conflicto. Crear revisión, unidades y ocupación en una sola transacción.
- **Publicar.** Desde PREPARED o WITHDRAWN, verificar el resultado futuro con la
  política vigente, reloj posterior a espera, conjunto de unidades, relaciones,
  ocupación y excepciones. Crear o confirmar ocupación y consolidar PUBLISHED con
  auditoría. Al publicar, las unidades suprimidas conservan su marca.
- **Retirar.** Desde PUBLISHED o PREPARED, pasar a WITHDRAWN y quitar ocupación.
  Conservar revisión, cupos y evidencia. El retiro explícito permite reasignar
  el intervalo. La supresión por bloqueos conserva ocupación.
- **Editar.** Solo desde PREPARED o WITHDRAWN. Crear una revisión sucesora,
  conservar UUID de cupos idénticos y validar el intervalo contra las otras
  ocupaciones. En PREPARED, actualizar la ocupación en la misma transacción.
  En WITHDRAWN, reclamar ocupación al publicar. Cuando se indique capacidad
  en la orden de edición, exigir su permiso explícito antes de cualquier replay.
  Si cambia el valor, registrar capacidad anterior y posterior y motivo.
- **Bloquear.** Conservar estado de agenda y ocupación. Dentro de la misma
  transacción, marcar los cupos afectados de las revisiones vigentes. La consulta
  comprueba también bloqueos activos, aunque la agenda se preparara después del
  bloqueo. La desactivación o cambio incompatible de médico, relación,
  especialidad, consultorio, disponibilidad o política usa la misma supresión.
- **Levantar y reanudar.** Levantar cierra la causa. Reanudar es una acción distinta
  sobre una agenda publicada. Solo quita marcas de los cupos futuros elegibles
  que ya no tienen causas activas, previa comprobación de versión y ocupación.
  Un bloqueo activo siempre prevalece. Al publicar mientras hay bloqueos,
  persistir las marcas aplicables para evitar restauración cuando se levanten.
  Los cupos idénticos conservan marcas al cambiar de revisión. Si una corrección
  sustituye una unidad suprimida, la nueva unidad solapada hereda la supresión
  hasta reanudación expresa.

## Permisos y evidencia

Añadir `availability:read` a los tres roles. Admisión recibe `physician:manage`,
`schedule:prepare`, `schedule:publish`, `schedule:change_capacity`,
`schedule:withdraw`, `schedule:resume` y `exception:manage`. Seguridad recibe
`policy:manage` y usa su permiso heredado `security_audit:read` para el detalle
de un evento de programación. Toda operación administrativa requiere MFA.
El código de motivo se limita a valores permitidos. Un cambio de política registra
el ID anterior y posterior de revisión. Usar una proyección de auditoría limitada
con esos IDs y capacidades anterior y posterior, accesible únicamente por el
recurso de auditoría. El contrato define su acceso y campos.

Los cambios de catálogos conservan su autorización propia y la supresión derivada
es parte de esa misma transacción. La consulta sigue comprobando las referencias
activas y el calendario vigente aunque ya se hayan guardado marcas de supresión.
La conciliación jamás elimina marcas por reactivación automática.

## Orden transaccional y consulta

1. En una mutación, usar la frontera existente de idempotencia. Tomar primero su
   bloqueo por operación/actor/clave si existe y revalidar cuenta, sesión, MFA
   y permiso. Un replay autorizado devuelve el resultado previo sin repetir
   escritura ni auditoría. Un payload diferente con la misma clave devuelve
   conflicto. La autorización precede ambas respuestas.
2. En ejecución nueva, tomar `FOR UPDATE` sobre el HRA singleton. Compartir esta
   frontera con cambios de SPEC-002 que puedan afectar relaciones o estado,
   antes de cualquier bloqueo de recurso. Mantener el orden de especialidad
   antes de consultorio. Dentro del tramo de dominio tomar, si aplican, política,
   especialidades, consultorios, médicos, agendas y filas dependientes. Ordenar
   cada conjunto por UUID. Ninguna ruta toma una fila de auditoría/negocio y
   después intenta adquirir el singleton. Leer datos que determinan la mutación
   después de tomar el singleton. Revalidar sesión vigente después de la espera
   antes de escribir, sin adquirir nuevos bloqueos de autorización en orden inverso.
3. Resolver versión y conflictos, tomar una hora efectiva con `clock_timestamp()`
   posterior al bloqueo, comprobar relaciones/capacidad y persistir cambios,
   supresiones, auditoría exitosa y registro del replay en la misma transacción.
   Ante fallo, revertir y emitir evidencia independiente según SPEC-001.
4. La consulta usa una única instantánea para filas y total, con reloj de sentencia,
   estado PUBLISHED, revisión vigente, cupos futuros, relación válida y exclusión
   de marcas y causas activas. Devolver orden por instante y UUID, con cursor
   ligado a filtros y a la última pareja de ordenación. Un cursor inválido
   devuelve 400. Cada página refleja el estado consultado en ese momento, con
   total de todos los elegibles para esos filtros y `asOf` explícito.
