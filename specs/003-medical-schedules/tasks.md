# Tasks — SPEC-003: Médicos, turnos, agendas y disponibilidad del HRA

**Input**: [spec.md](spec.md), [plan.md](plan.md), [research.md](research.md),
[data-model.md](data-model.md), [OpenAPI](contracts/schedules-openapi.yaml)
y [quickstart.md](quickstart.md).

Las rutas de código identifican los componentes y pruebas previstos para cada tarea.
Para cada bloque funcional, ejecutar primero la prueba que falta y registrar
el fallo esperado. Ejecutar en verde después de aplicar el cambio y antes
de cerrar el incremento. Las pruebas de concurrencia usan conexiones
independientes, barreras y observación de `pg_blocking_pids`. Los casos de
referencia usan fecha local y valores exclusivamente sintéticos.

Aplicar P01–P04 de [plan.md](plan.md#precisiones-de-implementación-aprobadas). T014 cubre P01 y P03, T013/T015 cubren P02, T017/T019/T020 comprueban P03 y T027–T030 conservan la separación P04.

## Phase 1: Setup — Infraestructura de pruebas

**Prueba independiente.** Base aislada y ejecutor contractual reutilizables.

- [X] T001 [P] Preparar una base TEST por suite con migraciones históricas, datos sintéticos y dos conexiones independientes. Proveer una barrera de espera verificada con pg_blocking_pids y un reloj controlado que conserve la semántica posterior a la espera en `apps/api/tests/integration/scheduling-fixture.ts`. Sin dependencias.
- [X] T002 [P] Preparar el ejecutor sobre Ajv 2020 y Supertest para validar las 17 operaciones, schemas, referencias, estados, cookie, CSRF, correlación e idempotencia. Registrar el rojo de cada operación antes de habilitar su ruta en `apps/api/tests/contract/schedules-openapi.contract.test.ts`. Sin dependencias.

## Phase 2: Foundational — Restricciones y protecciones

**Prueba independiente.** Migración y autorización mínimas antes de habilitar rutas.

- [X] T003 Escribir en rojo pruebas de migración desde SPEC-002 poblada y de instalación nueva. Probar FKs, CHECK, rechazo SQL 23P01 por médico y consultorio y aceptación de intervalos contiguos en `apps/api/tests/integration/scheduling-persistence.test.ts` (AC-004, AC-008, AC-009). Depende de T001.
- [X] T004 Acreditar que el PostgreSQL local y CI permiten instalar btree_gist en la base TEST. Crear migración aditiva y sincronizar apps/api/prisma/schema.prisma. Ejecutar los casos físicos en verde en `apps/api/prisma/migrations/0003_medical_schedules/migration.sql`. Depende de T003. Campos de [data-model.md](data-model.md): `PolicyRevision.id`, `PolicyRevision.establishmentId`, `PolicyRevision.version`, `PolicyRevision.zone`, `PolicyRevision.effectiveFrom`, `PolicyRevision.effectiveUntil`, `PolicyRevision.horizonDays`, `PolicyRevision.slotMinutes`, `PolicyRevision.weekdays`, `ShiftWindow.id`, `ShiftWindow.policyId`, `ShiftWindow.code`, `ShiftWindow.startLocal`, `ShiftWindow.endLocal`, `ShiftWindow.maxCapacity`, `CalendarOverride.id`, `CalendarOverride.policyId`, `CalendarOverride.localDate`, `CalendarOverride.mode`, `CalendarOverride.shiftCodes`, `Physician.id`, `Physician.establishmentId`, `Physician.codeNormalized`, `Physician.displayName`, `Physician.isActive`, `Physician.version`, `PhysicianSpecialty.physicianId`, `PhysicianSpecialty.specialtyId`, `PhysicianSpecialty.isActive`, `PhysicianAvailability.id`, `PhysicianAvailability.physicianId`, `PhysicianAvailability.localDate`, `PhysicianAvailability.startsAt`, `PhysicianAvailability.endsAt`, `PhysicianAvailability.isActive`, `Schedule.id`, `Schedule.establishmentId`, `Schedule.version`, `Schedule.currentRevisionId`, `Schedule.state`, `ScheduleRevision.id`, `ScheduleRevision.scheduleId`, `ScheduleRevision.revision`, `ScheduleRevision.policyId`, `ScheduleRevision.shiftId`, `ScheduleRevision.physicianId`, `ScheduleRevision.specialtyId`, `ScheduleRevision.roomId`, `ScheduleRevision.localDate`, `ScheduleRevision.startsAt`, `ScheduleRevision.endsAt`, `ScheduleRevision.capacity`, `ScheduleOccupancy.scheduleId`, `ScheduleOccupancy.physicianId`, `ScheduleOccupancy.roomId`, `ScheduleOccupancy.startsAt`, `ScheduleOccupancy.endsAt`, `AvailabilitySlot.id`, `AvailabilitySlot.scheduleId`, `AvailabilitySlot.physicianId`, `AvailabilitySlot.specialtyId`, `AvailabilitySlot.roomId`, `AvailabilitySlot.startsAt`, `AvailabilitySlot.endsAt`, `ScheduleRevisionSlot.revisionId`, `ScheduleRevisionSlot.slotId`, `ScheduleRevisionSlot.ordinal`, `SlotSuppression.slotId`, `SlotSuppression.suppressedAt`, `SlotSuppression.reasonCode`, `ScheduleException.id`, `ScheduleException.establishmentId`, `ScheduleException.scheduleId`, `ScheduleException.physicianId`, `ScheduleException.roomId`, `ScheduleException.startsAt`, `ScheduleException.endsAt`, `ScheduleException.reasonCode`, `ScheduleException.endedAt`.
- [X] T005 [P] Probar en rojo la matriz DEMO por acción, MFA pendiente, CSRF, denegación por defecto y conservación de permisos previos en `apps/api/tests/integration/scheduling-security.test.ts` (AC-019, AC-027). Depende de T001.
- [X] T006 Definir permisos explícitos según el modelo. Integrar middleware transaccional existente, actualizar catálogo RBAC y semilla aditivamente, y comprobar que el rol de seguridad no recibe escritura de agendas por herencia en `apps/api/src/modules/medical-schedules/scheduling-authz.ts` (AC-019, AC-027). Depende de T004, T005.
- [X] T007 Aplicar y verificar el orden idempotencia → autorización → singleton → filas de dominio, captura del reloj tras la espera y abortar ante estado no verificable. Preparar la frontera de supresión compartida con catálogos antes de habilitar publicación en `apps/api/src/modules/medical-schedules/scheduling-transaction.ts` (AC-018, AC-021, AC-022). Depende de T004, T006.
- [X] T008 Escribir primero pruebas negativas y positivas de metadatos en apps/api/tests/integration/scheduling-audit.test.ts. Ampliar de forma compatible el registro físico, el esquema de acciones y el selector de auditoría existente. Mantener esquemas previos y proyectar únicamente campos autorizados en `apps/api/src/modules/audit/audit.repository.ts` (AC-020, AC-023). Depende de T002, T004, T006. Campos de [data-model.md](data-model.md): `SecurityAuditLog.actorAccountId`, `SecurityAuditLog.action`, `SecurityAuditLog.targetResource`, `SecurityAuditLog.targetId`, `SecurityAuditLog.occurredAt`, `SecurityAuditLog.outcome`, `SecurityAuditLog.reasonCode`, `SecurityAuditLog.correlationId`, `SecurityAuditLog.metadata`, `SecurityAuditLog.capacityBefore`, `SecurityAuditLog.capacityAfter`.

## Phase 3: US1 — Médicos sintéticos (P1)

**Prueba independiente.** Registrar un médico, comprobar unicidad y rechazar relaciones incompatibles.

- [X] T009 [US1] Probar en rojo las tres operaciones de médicos con PostgreSQL real, validación sintética, identidad estable, relaciones, baja y reactivación sin reoferta en `apps/api/tests/integration/scheduling-physicians.test.ts` (AC-001–AC-005, SC-001). Depende de T001, T002, T007, T008.
- [X] T010 [US1] Implementar y publicar en el router las operaciones listPhysicians, createPhysician y updatePhysician. Revalidar catálogos y versión al confirmar. Ejecutar la suite y comprobar los cambios que generen supresión en `apps/api/src/modules/medical-schedules/physicians.service.ts` (AC-001–AC-005). Depende de T009.
- [X] T011 [US1] Integrar pantalla de alta, edición, inactivación y reactivación sobre el cliente existente. Verificar mensajes de relación inválida, roles, foco y conservación de identidad en `apps/web/src/features/medical-schedules/PhysiciansPage.tsx` (AC-001–AC-005). Depende de T010.

## Phase 4: US2 — Preparación de agendas (P1)

**Prueba independiente.** Preparar una agenda válida y demostrar rechazo de exceso y solapamientos.

- [X] T012 [P] [US2] Escribir en rojo casos de fecha Lima, apertura/cierre manual, domingo, ventanas, capacidad cero y límites por turno e inicio/fin. Incluir conversión inválida y límite del horizonte en `apps/api/tests/unit/scheduling-time.unit.test.ts` (AC-006, AC-007, AC-009, AC-010, SC-002). Depende de T001, T002, T007, T008, T010.
- [X] T013 [P] [US2] Probar en rojo sustitución de disponibilidad, preparación y edición, conflictos esperados y persistencia de historial. Probar ambas intercalaciones cuando dos sesiones disputen al médico o consultorio en `apps/api/tests/integration/scheduling-preparation.test.ts` (AC-006–AC-010, AC-022, SC-005). Depende de T002, T007, T008, T010.
- [X] T014 [US2] Implementar getSchedulingPolicy y updateSchedulingPolicy, validación temporal y activación auditada con defaults DEMO en apps/api/prisma/seeds/synthetic.seed.ts. Usar configuración vigente y no restaurar oferta al ampliar parámetros en `apps/api/src/modules/medical-schedules/scheduling-policy.service.ts` (AC-006, AC-007, AC-010, AC-019). Depende de T012.
- [X] T015 [US2] Implementar setPhysicianAvailability, listSchedules, createSchedule y editSchedule. Coordinar versión, referencias, revisiones y ocupación. Materializar cupos con identidad estable y conservar supresiones al editar en `apps/api/src/modules/medical-schedules/schedule-preparation.service.ts` (AC-006–AC-010, AC-020, AC-022). Depende de T013, T014.
- [X] T016 [US2] Integrar formularios de disponibilidad, política DEMO y preparación con validaciones y controles por acción. Verificar accesibilidad de errores y conflictos en `apps/web/src/features/medical-schedules/SchedulePreparationPage.tsx` (AC-006–AC-010, AC-024–AC-026). Depende de T014, T015.

## Phase 5: US3 — Publicación y consulta (P1)

**Prueba independiente.** Preparar, publicar, consultar, retirar y verificar identidad de cupos en republicación.

- [X] T017 [US3] Probar en rojo preparación invisible, publicación auditada, retiro/edición/republicación, supresiones persistentes y filtros con filas, total, asOf y cursor consistentes. Probar ausencia de sesión, expiración y pre-sesión en `apps/api/tests/integration/scheduling-publication.test.ts` (AC-011–AC-014, AC-027, SC-003). Depende de T001, T002, T015.
- [X] T018 [US3] Coordinar todas las mutaciones elegibles de catálogos con el singleton y la supresión. Mantener orden padre-hija y permisos existentes. En la suite scheduling-publication.test.ts acreditar bloqueo real al competir catálogo y programación, reactivación sin reoferta y rollback conjunto en `apps/api/src/modules/catalogs/catalogs.routes.ts` (AC-005, AC-012, AC-018, AC-022). Depende de T015, T017.
- [X] T019 [US3] Implementar publishSchedule y withdrawSchedule con elegibilidad del resultado y ocupación. Garantizar que una consulta concurrente solo observa el resultado consolidado. Verificar reutilización de UUID con asignación e intervalo idénticos en `apps/api/src/modules/medical-schedules/schedule-publication.service.ts` (AC-011–AC-014, AC-020). Depende de T017, T018.
- [X] T020 [US3] Implementar listAvailability con estado y dependencias vigentes, filtros combinables, orden y cursor de contrato, filas y total en una sentencia. Verificar que respuesta carece de motivos internos y datos privados en `apps/api/src/modules/medical-schedules/availability.service.ts` (AC-012–AC-014, AC-023, AC-027). Depende de T019.
- [X] T021 [US3] Integrar publicación, retiro y consulta en el frontend. Mantener mensajes y filtros de oferta informativa y preservar navegación de SPEC-001/002 en `apps/web/src/features/medical-schedules/AvailabilityPage.tsx` (AC-011–AC-014, AC-024). Depende de T020.

## Phase 6: US4 — Bloqueos y reanudación (P1)

**Prueba independiente.** Bloquear un tramo, levantar la causa y recuperar solo cupos reanudados expresamente.

- [X] T022 [US4] Probar en rojo bloqueo parcial y doble, levantamiento sin reoferta, reanudación válida y no elegible. Usar PostgreSQL y barreras para bloqueo contra publicación, cambio de capacidad y reactivación en `apps/api/tests/integration/scheduling-exceptions.test.ts` (AC-015–AC-018, SC-004, SC-005). Depende de T001, T002, T020.
- [X] T023 [US4] Implementar listScheduleExceptions, createScheduleException, endScheduleException y resumeSchedule. Integrar la supresión sin liberar ocupación, reloj efectivo, revalidación y reanudación explícita en `apps/api/src/modules/medical-schedules/schedule-exceptions.service.ts` (AC-015–AC-018). Depende de T022.
- [X] T024 [US4] Implementar vista de bloqueos, cierre y reanudación expresa con mensajes claros. Integrar foco y estados anunciados sin exponer motivos en oferta en `apps/web/src/features/medical-schedules/ScheduleExceptionsPage.tsx` (AC-015–AC-017, AC-025). Depende de T023.

## Phase 7: US5 — Auditoría y concurrencia (P2)

**Prueba independiente.** Comprobar lectura de evidencia, rollback y revocación previa a replay.

- [X] T025 [US5] Completar cobertura física de capacidad anterior/posterior, actor, motivo, correlación y evidencia tras rollback. Probar el paso rojo antes de completar getSchedulingAuditDetail, y retirar permisos antes del replay con clave o antes de escritura sin clave en `apps/api/tests/integration/scheduling-audit.test.ts` (AC-019–AC-023, SC-005, SC-006). Depende de T002, T008, T019, T023.
- [X] T026 [US5] Completar getSchedulingAuditDetail con MFA y security_audit:read. Conectar desde la bitácora existente en apps/web/src/features/admin-security/AuditLogsPage.tsx. Probar redacción y compatibilidad de consumidores anteriores en `apps/api/src/modules/medical-schedules/scheduling-audit.routes.ts` (AC-019–AC-023). Depende de T025.

## Phase 8: US6 — Accesibilidad (P2)

**Prueba independiente.** Completar consulta, publicación y bloqueo por teclado y probar lector de pantalla.

- [X] T027 [US6] Crear prueba E2E de los recorridos clave con datos sintéticos. Capturar teclado, foco, contraste, estados anunciados, error/vacío y reflujo 320 px. Obtener evidencia roja por aserción antes de corregir un defecto en `apps/web/tests/e2e/spec003-scheduling.spec.ts` (AC-024–AC-026, SC-007). Depende de T011, T016, T021, T024, T026.
- [ ] T028 [US6] Ajustar solo fallos de accesibilidad reproducidos en vistas de SPEC-003. Reejecutar E2E y dejar evidencia manual con lector de pantalla, teclado, contraste y reflujo según el escenario F en `apps/web/src/features/medical-schedules/` (AC-024–AC-026, SC-007). Depende de T027.

## Phase 9: Polish — Cierre transversal

**Prueba independiente.** Acreditar los criterios y la conservación de SPEC-001/002.

- [ ] T029 Verificar las 17 operaciones con HTTP real. Comparar todos los esquemas y headers, denegaciones 400/401/403/409 según contrato y correspondencia por operación. Ejecutar A–F del quickstart con evidencia de SC-001–SC-007 en `apps/api/tests/contract/schedules-openapi.contract.test.ts` (SC-001–SC-007). Depende de T010, T015, T020, T023, T026, T028.
- [ ] T030 Ejecutar el verificador existente, la suite SPEC-002 con escenarios A–E y la suite SPEC-003. Acreditar formato, lint, tipos, compilación y diff limpio. Revisar migración limpia y sobre base poblada, auditoría y resultados de PostgreSQL reales. Registrar hallazgos y limitaciones de accesibilidad en `scripts/dev/verify-spec001.ps1` (SC-001–SC-007). Depende de T029.

## Dependencias y ejecución paralela

- La línea base comienza con T001 y T002 en paralelo. T003 y T005 pueden
  prepararse en paralelo una vez disponible el arnés correspondiente.
- Por historia, la secuencia de cierre es US1 → US2 → US3 → US4 → US5 → US6.
  Las bases de autorización y auditoría preceden a todas las escrituras.
  El orden conserva el camino de mínima entrega y evita habilitar la publicación
  antes de proteger la integración con catálogos.
- US1 permite preparar fixtures de interfaz al estabilizar el contrato mientras
  se comprueban denegaciones de catálogo. US2 puede desarrollar por separado
  el conjunto de tiempo/capacidad T012 y las carreras de preparación T013.
  US3 puede preparar los casos de filtros independientemente de los de
  publicación dentro de T017. US4 puede diseñar barreras y recorridos de UI
  sin compartir archivos antes de integrar. US5 puede preparar sus pruebas
  de auditoría física y la revisión de contrato en ramas de trabajo separadas.
  US6 puede preparar matrices de teclado y lector de pantalla en paralelo
  antes de ejecutar la vista terminada. Solo las tareas marcadas [P] se ejecutan
  en paralelo sin coordinación de escritura adicional.

## Estrategia de entrega

Empezar con un incremento verificable de médicos sintéticos. Después entregar
preparación, publicación y consulta, y finalmente excepciones, evidencia y
accesibilidad. Cada corte debe compilar y probar sus entradas normales, incluir
los cambios de compatibilidad que requiere y conservar los permisos previos.
Agrupar los cambios lógicamente por cohesión y dependencias, con TDD acreditado
en cada cierre. La secuencia de tareas no fija un número de commits.
