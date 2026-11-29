# Data Model — SPEC-004

## Fuentes integradas

Reutilizar cuentas, roles, sesiones, registros, vínculo uno a uno, bitácora
e idempotencia de SPEC-001; establecimiento, especialidad y consultorio
de SPEC-002; política, agenda, revisión, supresión y cupo de SPEC-003.
La convivencia migratoria preserva `0001_init_auth_roles`, `0002_hra_catalogs`,
`0003_medical_schedules` y `0004_scheduling_audit_actions` íntegramente.
No reinterpretar la ocupación del médico/consultorio como ocupación de cita.

## Entidades y campos canónicos

Los instantes se conservan como `timestamptz`. Los UUID de dominio se
referencian a sus fuentes con integridad referencial y sin cascadas
destructivas sobre historia. Los registros sintéticos siguen protegidos.

| Campo | Restricción |
| --- | --- |
| `Appointment.id` | UUID estable PK. |
| `Appointment.patientId` | UUID FK al registro hospitalario, inmutable. |
| `Appointment.state` | CONFIRMED, CANCELLED, ATTENDED o NO_SHOW. |
| `Appointment.version` | entero positivo; aumenta al consolidar cambios de cita. |
| `Appointment.modality` | SIS o PARTICULAR; referido fuera del dominio persistido. |
| `Appointment.channel` | OWN o ASSISTED; canal inicial inmutable. |
| `Appointment.createdAt` | instante de confirmación, inmutable. |
| `Appointment.demoTermsAccepted` | booleano verdadero si la confirmación inicial fue particular; nulo para SIS. |
| `Assignment.id` | UUID PK, inmutable. |
| `Assignment.appointmentId` | UUID FK de la cita. |
| `Assignment.slotId` | UUID FK del cupo estable. |
| `Assignment.ordinal` | entero positivo único por cita. |
| `Assignment.specialtyId` | UUID de especialidad según el cupo. |
| `Assignment.localDate` | fecha civil de inicio en America/Lima. |
| `Assignment.startsAt` | instante de inicio idéntico al cupo. |
| `Assignment.endsAt` | instante del cupo posterior al inicio. |
| `Assignment.recordedAt` | instante confirmado, inmutable. |
| `Occupancy.appointmentId` | UUID PK y FK de cita confirmada. |
| `Occupancy.assignmentId` | UUID único, FK compuesta a la asignación de la misma cita. |
| `Occupancy.slotId` | UUID único y FK al cupo de la asignación. |
| `Occupancy.patientId` | UUID del titular de la cita. |
| `Occupancy.specialtyId` | UUID de especialidad de la asignación. |
| `Occupancy.localDate` | fecha local de la asignación. |
| `Occupancy.startsAt` | inicio de asignación. |
| `Occupancy.endsAt` | fin exclusivo de asignación y posterior al inicio. |
| `Ticket.id` | UUID PK, código administrativo sin poder de acceso. |
| `Ticket.assignmentId` | UUID FK único de asignación. |
| `Ticket.establishmentName` | texto administrativo del HRA al expedir. |
| `Ticket.specialtyName` | texto administrativo al expedir. |
| `Ticket.issuedAt` | instante inmutable de emisión. |
| `AppointmentEvent.id` | UUID PK. |
| `AppointmentEvent.appointmentId` | UUID FK de cita. |
| `AppointmentEvent.kind` | CONFIRMED, CANCELLED, RESCHEDULED, ATTENDED, NO_SHOW, IMPACT_OPENED o IMPACT_RESOLVED. |
| `AppointmentEvent.fromAssignmentId` | UUID FK de origen de la misma cita cuando existe; nulo solo en confirmación. |
| `AppointmentEvent.toAssignmentId` | UUID FK de destino de la misma cita solo en confirmación o reprogramación. |
| `AppointmentEvent.actorAccountId` | UUID de cuenta o nulo solo para detección del sistema. |
| `AppointmentEvent.reasonCode` | código administrativo acotado y requerido para reprogramación, resultado y afectación. |
| `AppointmentEvent.recordedAt` | instante de registro. |
| `AppointmentEvent.correlationId` | UUID v4 de correlación. |
| `AssistanceGrant.id` | UUID PK opaco, sin poder de acceso autónomo. |
| `AssistanceGrant.patientId` | UUID FK, derivado del vínculo del titular. |
| `AssistanceGrant.holderAccountId` | UUID FK de cuenta titular. |
| `AssistanceGrant.employeeAccountId` | UUID FK del destinatario Admisión, distinto del titular. |
| `AssistanceGrant.purpose` | BOOK, IMPACT_RESCHEDULE o IMPACT_RESOLVE. |
| `AssistanceGrant.appointmentId` | UUID FK de cita propia, requerido para IMPACT_RESCHEDULE e IMPACT_RESOLVE. |
| `AssistanceGrant.sourceAssignmentId` | UUID FK de asignación de la cita, requerido para IMPACT_RESCHEDULE e IMPACT_RESOLVE. |
| `AssistanceGrant.expectedVersion` | entero positivo, requerido para IMPACT_RESCHEDULE e IMPACT_RESOLVE. |
| `AssistanceGrant.targetSlotId` | UUID FK del cupo exacto. |
| `AssistanceGrant.modality` | SIS o PARTICULAR, fijada en la autorización. |
| `AssistanceGrant.confirmedAt` | instante explícito del titular. |
| `AssistanceGrant.expiresAt` | instante posterior a confirmación; 15 min inicialmente. |
| `AssistanceGrant.revokedAt` | instante nullable; solo antes de consumo y dentro de vigencia. |
| `AssistanceGrant.consumedAt` | instante nullable; solo una vez dentro de vigencia y sin revocación. |
| `AssistanceGrant.resultAppointmentId` | UUID FK nullable; solo junto al consumo y del mismo titular. |
| `AssistanceGrant.impactId` | UUID FK de afectación de misma cita y origen, requerido solo para IMPACT_RESCHEDULE. |
| `AssistanceGrant.demoTermsAccepted` | booleano de comprensión expresa, obligatorio y verdadero en BOOK particular; nulo fuera de ese caso. |
| `DemoEligibility.id` | UUID PK. |
| `DemoEligibility.patientId` | UUID FK al registro hospitalario sintético. |
| `DemoEligibility.modality` | SIS o PARTICULAR. |
| `DemoEligibility.decision` | ELIGIBLE o INELIGIBLE. |
| `DemoEligibility.validFrom` | instante incluido. |
| `DemoEligibility.validUntil` | instante excluido, posterior a inicio o nulo si abierto. |
| `DemoEligibility.fixtureRef` | referencia técnica a lote sintético, texto acotado interno. |
| `AppointmentImpact.id` | UUID PK. |
| `AppointmentImpact.appointmentId` | UUID FK de cita. |
| `AppointmentImpact.assignmentId` | UUID FK a asignación histórica de esa cita. |
| `AppointmentImpact.causeKind` | AGENDA, CATALOGO, CAPACIDAD, POLITICA o VENCIMIENTO. |
| `AppointmentImpact.causeKey` | identidad determinista, sin datos sensibles ni texto libre. |
| `AppointmentImpact.effectiveAt` | instante del cambio o primer instante fuera de vigencia. |
| `AppointmentImpact.detectedAt` | instante de detección, no anterior al efectivo. |
| `AppointmentImpact.resolvedAt` | instante nullable; requiere resolución expresa y auditable. |
| `ImpactCheckpoint.scope` | clave única de barrido HRA. |
| `ImpactCheckpoint.scannedThrough` | instante durable hasta el cual el barrido completó todos los límites. |
| `ImpactCheckpoint.boundaryRevisionId` | UUID de revisión del límite en curso; nulo si no hay continuación. |
| `ImpactCheckpoint.afterAppointmentId` | UUID de última cita conciliada en un límite parcial; nulo si no hay continuación. |
| `OutcomeScope.employeeAccountId` | UUID FK de empleado asignado, parte de la clave compuesta. |
| `OutcomeScope.scheduleId` | UUID FK de agenda HRA, parte de la clave compuesta. |
| `OutcomeScope.fixtureRef` | referencia acotada al lote TEST que asignó ese ámbito. |
| `BookingReceipt.actorAccountId` | UUID FK de la cuenta actuante, parte de la clave. |
| `BookingReceipt.operation` | identificador de operación de citas, parte de la clave. |
| `BookingReceipt.keyDigest` | digest SHA-256 en hex lowercase de la clave opaca, parte de la clave. |
| `BookingReceipt.intentDigest` | digest SHA-256 en hex lowercase de intención normalizada. |
| `BookingReceipt.resultStatus` | entero 200, 201 o 204. |
| `BookingReceipt.resultProjection` | proyección JSON mínima conforme al contrato; nula solo para 204. |
| `BookingReceipt.recordedAt` | instante de éxito, inmutable. |

## Invariantes físicas y proyecciones

- **GrantImpact.** Relación de una autorización IMPACT_RESOLVE con cada
  afectación específica de la asignación original. Clave compuesta
  `GrantImpact.grantId` y `GrantImpact.impactId`, ambos UUID y FK.
  Conservar conjunto no vacío e inmutable. Su coincidencia exacta se comprueba
  al confirmar. H02 cierra incidencias con justificación auditable sin
  crear asignación, ocupación o ticket de sustitución.

- `Occupancy` solo existe para el estado confirmado. Índice único de cupo y
  de paciente/especialidad/fecha local. Exclusión `btree_gist` por paciente
  e intervalo `[startsAt,endsAt)`. Un conflicto físico se convierte en el
  código de negocio correspondiente sin exponer una fila ganadora.
- FKs compuestas ligan `Appointment` y titular, `Assignment` y cita, cupo y
  metadatos inmutables del recurso y fecha. Verificar fecha civil con la
  asignación y hora Lima. Registrar unicidades auxiliares necesarias de
  forma aditiva. Comprobar al consolidar mediante restricción diferible
  que toda cita confirmada tiene una ocupación y ticket de su asignación
  actual, y que ninguna cita terminal tiene ocupación activa.
- `Assignment`, `Ticket` y `AppointmentEvent` son de solo inserción. Una
  cita reprogramada usa otra asignación y ticket. El comprobante vigente se
  deriva de la ocupación y el estado de afectación. Visualizar historia sin
  convertir un comprobante previo en autorización ni en información actual.
- Proteger `AssistanceGrant` con FKs al mismo titular, origen y destino,
  CHECK de campos condicionales y exclusiva revocación o consumo. Actualizar
  solo bajo bloqueo y con el efecto y auditoría en la misma transacción.
  BookingReceipt conserva una proyección mínima, sin credenciales ni payload
  bruto. Es inmutable y sobrevive al TTL del recibo genérico.
- `DemoEligibility` tiene exclusión de periodos por paciente/modalidad para
  evitar ambigüedad. Un registro vigente favorable es necesario. La carga
  de lote es de entorno aislado, fuera de las atribuciones web.
- `AppointmentImpact` deduplica por cita, asignación y causa efectiva.
  Una resolución solo cierra la incidencia explícitamente con su evento
  y conserva fechas originales. El barrido consulta el historial de vigencia
  y de asignaciones para contar citas activas al instante efectivo, incluso
  si después fueron movidas o canceladas. Cuando esa transición ya resolvió
  el efecto se conserva el registro histórico conciliado, sin reabrir la cita.
  Guarda un lote de incidencias y su avance de `ImpactCheckpoint` en la misma
  transacción. El evento del sistema usa correlación y atribución explícita.
- Para resultados administrativos, `OutcomeScope` asigna agendas explícitas
  a cuentas de Admisión en el mismo aprovisionamiento sintético que prepara
  el laboratorio. No hay gestión por HTTP de este ámbito. Revalidar al
  confirmar que la asignación actual pertenece a la agenda otorgada, que
  el empleado tiene el permiso y que la cita está en el trámite. Sin fila
  válida se deniega. La asignación de institución real queda fuera.
- Extender el enum `AuditAction` y la lista blanca tipada de SPEC-001 para
  reserva, cancelación, reprogramación, resultado, autorización, revocación y
  afectación. Mantener motivo/correlación y proyecciones de cambio mínimas.
  Se excluyen identidad personal, datos clínicos, factores y secretos.

Los campos de las fuentes integradas conservan sus definiciones. La forma
física exacta de triggers y FKs se valida con migraciones sobre una base
limpia y otra con datos sintéticos de SPEC-001–003.
