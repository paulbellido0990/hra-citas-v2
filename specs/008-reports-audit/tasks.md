---
description: 'Tareas de implementación y validación TDD para SPEC-008'
---

# Tasks: SPEC-008 — Reports, Audit & Authorized Observability

**Input**: Diseño vigente en `specs/008-reports-audit/` con OBS-008-05–08.

**Prerequisites**: [plan.md](plan.md) · [spec.md](spec.md) · [research.md](research.md) · [data-model.md](data-model.md) · [OpenAPI](contracts/reports-openapi.json) · [quickstart.md](quickstart.md)

**Tests**: TDD explícito. Preparar y ejecutar solo los RED del GREEN siguiente o del mismo incremento. Incorporar casos de rutas aún futuras cuando su GREEN sea el siguiente paso. Cada cierre repite las expectativas y las regresiones del incremento antes de confirmar el commit. Estas tareas quedan pendientes. Cada RED debe reproducir una ausencia de comportamiento mediante una frontera existente y un arnés válido. Una ruta aún ausente se comprueba con una solicitud válida y una expectativa funcional específica. Un import, esquema de laboratorio, fixture o sintaxis rota no constituye RED. Tras GREEN se ejecuta el caso original sin suavizar expectativas. Si una aserción ya pasa, registrar la cobertura y no fabricar un fallo. Confirmar cambios atómicos según AGENTS.md. Conservar el árbol entregable en verde y guardar evidencia del RED antes del commit del incremento correspondiente.

**Organization**: Fases por historia, con prioridades P1/P2 originales. La fase de US4 precede al cierre de US3 porque la exportación P1 necesita una proyección auténtica y revisada. US1 y US2 son verificables sin tableros. Las referencias amplían la descarga al integrar US5.

## Format: `[ID] [P?] [Story?] Clase — descripción`

- **[P]** indica archivos independientes dentro de una tanda y predecesores completados. Usar esquemas/fixtures TEST separados al ejecutar en paralelo.
- **RED / GREEN / CHECK / HUMANA** distingue pruebas primero, implementación mínima, verificaciones y validación humana. Cada tarea de historia hereda la trazabilidad FR/AC/SC/R declarada en su fase.
- Las rutas son relativas a la raíz. Un archivo futuro puede no existir todavía. Las referencias resuelven contra las definiciones de diseño vigentes.

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Comprobar los prerrequisitos del arnés TEST. La fixture reproducible se entrega en Fundamentos.

### Comprobación

- [X] T001 CHECK — Comprobar el entorno aislado descrito en `specs/008-reports-audit/quickstart.md` y el runner de `apps/web/playwright.config.ts`. Registrar versión del lockfile, aislamiento de PostgreSQL y baseline de migraciones/fixtures en evidencia del laboratorio. Confirmar que dos conexiones de prueba pueden sincronizarse mediante barreras. Trazabilidad: R1–R5. La comprobación observa un punto de partida válido y la configuración del runner, no presupone la fixture SPEC-008.

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Proveer esquema, permisos por cuenta, administración y navegación protegida. El contrato de reportes y las pruebas de lectura no necesitan sembrar permisos automáticos.

### Pruebas primero

- [X] T002 [P] RED — En `apps/api/tests/integration/report-scope-migrations.test.ts`, probar creación limpia y upgrade desde 0019 con datos sintéticos poblados, catálogo y claves/FK, conservación de historia y ausencia de concesiones automáticas. Trazabilidad: FR-001/011; AC-007/008; SC-005/007; R4. Depende de T001.

### Implementación

- [X] T003 GREEN — Añadir esquema en `apps/api/prisma/schema.prisma`, `apps/api/prisma/migrations/0020_report_scopes_and_audit_actions/migration.sql` y semilla en `apps/api/prisma/seeds/synthetic.seed.ts`. Separar en `apps/api/prisma/migrations/0021_report_audit_consumers/migration.sql` solo si un consumidor SQL necesita enum ya confirmado. Implementar [data-model.md](data-model.md) para `ReportScope.accountId`, `ReportScope.establishmentId`, `ReportScope.action`, `ReportScope.generation`, `ReportScope.updatedAt` y `ReportScope.revokedAt`. Trazabilidad: FR-001/011; AC-007/008; SC-005/007; R4. Depende de T002.

### Pruebas de evidencia

- [X] T004 RED — Extender `apps/api/tests/integration/audit-repository.integration.test.ts` con acciones SPEC-008, correlación y rechazo de metadatos fuera de lista, incluido intento de guardar sello, archivo o valor privado. Trazabilidad: FR-011/013/015; AC-005/008–011; SC-005/007; R4/R5. Depende de T003.

### Implementación · T005

- [X] T005 GREEN — Añadir metadatos mínimos y acciones a `apps/api/src/modules/audit/audit.repository.ts` y conservar proyección e inmutabilidad en `apps/api/src/modules/audit/audit-query.service.ts`. Verificar reglas de [data-model.md](data-model.md) para evidencia de ReportScope y R4. Trazabilidad: FR-011/013/015; AC-005/008–011; SC-005/007; R4/R5. Depende de T004.

### Pruebas de concesión

- [X] T006 RED — En `apps/api/tests/contract/report-scopes.contract.test.ts`, cubrir `reportScopes` y `setReportScope` por HTTP con Ajv/Supertest, 400/401/403/404/409, CSRF, proyección cerrada, CORS, no-store, correlación y replay. Trazabilidad: FR-001/011/017; AC-004/007/011/019; SC-005/007; R4. Para GET de concesiones y replay válido comprobar evento, actor, correlación, denegación y respuesta sin datos ante rollback de la evidencia. Depende de T003, T005.
- [X] T007 RED — En `apps/api/tests/integration/report-scopes.integration.test.ts`, probar las cinco acciones, MFA, rol, ámbito, estado y expiración, objetivo y autoconcesión. Coordinar cambio/revocación en ambos órdenes con PostgreSQL. Probar recibo equivalente histórico, intención diferente, recibo vencido con revisión obsoleta, pérdida y recuperación de rol, reconcesión, rollback y ausencia de restauración o doble auditoría. Trazabilidad: FR-001/011/017; AC-004/007/008/011/019; SC-005/007; R1/R4. Depende de T003, T005.

### Administración y replay

- [X] T008 GREEN — Implementar autorización individual, gestión y ciclo de vida en `apps/api/src/modules/access-control/transactional-authz.ts`, `apps/api/src/modules/access-control/account-admin.service.ts` y `apps/api/src/modules/access-control/admin-accounts.routes.ts`. En `apps/api/src/shared/http/idempotency.middleware.ts` reutilizar recibo y admisión de intención validada solo para el comando nuevo. Aplicar R4 y [data-model.md](data-model.md) `ScopeView.action`, `ScopeView.enabled`, `ScopeView.revision`, `ScopeCommand.enabled`, `ScopeCommand.revision`, `ScopeReceipt.action` y `ScopeReceipt.enabled`. Trazabilidad: FR-001/011/017; AC-004/007/008/011/019; SC-005/007; R1/R4. Usar un callback de acceso en el replay, dentro de la misma transacción y antes del recibo, sin repetir mutación. Verificar evento mínimo, fallo de auditoría y no entrega del recibo o GET conforme a [data-model.md](data-model.md) `ReportAccessEvidence.operation`, `ReportAccessEvidence.outcome`, `ReportAccessEvidence.correlationId` y `ReportAccessEvidence.actorAccountId`. Depende de T006, T007, T005.

### Capacidades propias

- [X] T009 RED — Probar `reportsCapabilities` en `apps/api/tests/contract/report-capabilities.contract.test.ts` sobre API real. Cubrir sesión/MFA, proyección cerrada, no-store y correlación. La lista vacía de una sesión válida confirma SUCCESS con actor y variante. Forzar fallo de escritura de evidencia y comprobar que se omite la proyección. Afirmar denegaciones mínimas. Depende de T008.

- [X] T010 GREEN — Exponer capacidades propias con MFA y scopes efectivos en `apps/api/src/modules/reports/report-capabilities.routes.ts` y montar en `apps/api/src/app.ts`. Aplicar [data-model.md](data-model.md) `ReportCapability.actions` y R4, sin inferencia por rol. Trazabilidad: FR-001/017; AC-004/007/019; SC-005; R4. Confirmar reporte de acceso incluso para una lista vacía según la tabla de evidencia del modelo. Sin evidencia no se entrega la proyección. Depende de T009.

### Fixture E2E, conexión real y limpieza

- [X] T011 RED — En `apps/web/tests/e2e/spec008-real-api-fixture.spec.ts`, comprobar que el arnés previsto obtiene una respuesta identificable de una instancia real y persistencia correlacionable. Partir del fixture existente y del origen API de Playwright. Comprobar fallo esperado por ausencia del ciclo de vida SPEC-008, con una aserción sobre conexión o aislamiento y sin importar un módulo ausente. Cubrir dos instancias concurrentes, MFA y destino/propietario TEST. Depende de T010.
- [X] T012 GREEN — En `apps/api/tests/integration/report-http-fixture.ts` y `apps/web/tests/e2e/report-browser-fixture.ts`, reutilizar el patrón real SPEC-005 y el guard TEST de SPEC-007 para cumplir [quickstart.md](quickstart.md). Provisionar base y datos sintéticos únicos, `createApp`, puerto loopback dinámico, redirección mediante route.continue, sesión/MFA reales y comprobación SQL independiente. Cubrir limpieza parcial, retirada de ruta, cierre HTTP, drenaje, liberación del pool y eliminación de la base propiedad del test. Depende de T011.
- [X] T013 CHECK — Verificar `apps/web/tests/e2e/spec008-real-api-fixture.spec.ts` a través de `npm run test:e2e` con runner local y job CI vigentes. Comprobar persistencia, aislamiento paralelo y ausencia de recursos residuales. Depende de T012.

- [X] T014 RED — Probar con TEST real en `apps/web/tests/e2e/spec008-report-scopes.spec.ts` la gestión de cuenta ajena, refresco GET tras PUT/replay, revocación visible y navegación basada en capacidades del servidor. Trazabilidad: FR-001/017; AC-004/007/011/019; SC-005; R4. Depende de T010, T013.

### Implementación · T015

- [X] T015 GREEN — Integrar gestión de concesiones y lectura de capacidades en `apps/web/src/features/admin-security/AccountAccessPage.tsx` y `apps/web/src/features/reports/report-capabilities.ts`. Mostrar conflicto y refrescar tras confirmación histórica. Usar `ScopeView.revision` y `ReportCapability.actions` de [data-model.md](data-model.md). Trazabilidad: FR-001/017; AC-004/007/011/019; SC-005; R4. Depende de T014.

### Comprobación · T016

- [X] T016 CHECK — Ejecutar las pruebas de migración, permisos y regresión de cuenta/roles/sesiones en `apps/api/tests/integration/report-scopes.integration.test.ts`, `apps/api/tests/integration/us4-rbac-object-authz.integration.test.ts` y la suite Playwright de concesiones. Verificar checksums 0001–0019 y cero concesiones ordinarias. Trazabilidad: FR-001/011/017; AC-004/007/008/011/019; SC-005/007; R4. Cada RED/GREEN verifica primero sus casos propios. El cierre agrega los contratos de gestión y capacidades y la prueba de fixture real. Depende de T015, T006.

## Phase 3: User Story 1 - Distinguir vida, preparación y fallos del servicio (Priority: P1)

**Goal and Independent Test**: Con PostgreSQL real, distinguir health de readiness en pérdida y recuperación, y comprobar conteos y latencia de una instancia con accesos protegidos. FR-014–017, AC-001–004, SC-005–008, R5.

### Pruebas primero · T017

- [X] T017 [P] [US1] RED — Cubrir `health` y `ready` en `apps/api/tests/contract/report-observability.contract.test.ts`. Verificar health heredado, 200/503 mínimos, respuestas cerradas y no-store. Depende de T016.
- [X] T018 [P] [US1] RED — Demostrar en `apps/api/tests/integration/report-readiness.integration.test.ts` que la sonda nueva debe distinguir pérdida, recuperación, pool saturado, checkout tardío, interrupción y timeout. Medir presupuesto con reloj monotónico, comprobar cancelación y contar liberaciones únicas, conexiones y listeners. Depende de T016.

### Implementación · T019

- [X] T019 [US1] GREEN — Implementar sonda compartida y destrucción segura del lease en `apps/api/src/shared/observability/readiness.ts`, timeout del pool en `apps/api/src/shared/db/prisma.ts` y montaje en `apps/api/src/app.ts`. Usar `Health.status`, `Health.service`, `Readiness.status` de [data-model.md](data-model.md) y los presupuestos R5. Depende de T018, T017.

### Pruebas de métricas

- [X] T020 [P] [US1] RED — Probar en `apps/api/tests/integration/report-metrics.integration.test.ts` conteo por finish, exclusión de close prematuro, 4xx vs 5xx, p50/p95 independientes, reinicio/rotación, saturación, censura, fallback y catálogo ensamblado. Verificar límite de series, memoria total y accesos denegados. Depende de T019.
- [X] T021 [P] [US1] RED — Probar `observabilityMetrics` en `apps/api/tests/contract/report-metrics.contract.test.ts` con diagnóstico autorizado y denegado. Verificar proyección cerrada, no-store, alcance, actor, resultado, correlación y evento OBSERVABILITY_QUERIED. Comprobar rechazo y ausencia de entrega si se revierte la evidencia. Depende de T019.

### Implementación de métricas

- [X] T022 [US1] GREEN — Registrar catálogo, clasificar y exponer ventana protegida en `apps/api/src/shared/observability/operation-registry.ts`, `apps/api/src/shared/observability/metrics.ts`, `apps/api/src/modules/reports/diagnostics.routes.ts` y `apps/api/src/app.ts`. Implementar [data-model.md](data-model.md) `MetricSeries.operation`, `MetricSeries.method`, `MetricSeries.completed`, `MetricSeries.success`, `MetricSeries.expected`, `MetricSeries.technicalFailures`, `MetricSeries.technicalFailureRate`, `MetricSeries.p50Ms`, `MetricSeries.p95Ms`, `MetricSeries.latencyCensored`, `MetricSeries.saturated`, `MetricsWindow.instance`, `MetricsWindow.startedAt`, `MetricsWindow.windowStart`, `MetricsWindow.windowEnd`, `MetricsWindow.cut`. Confirmar evidencia antes de responder. Depende de T020, T021.

### Pruebas de privacidad de logs

- [X] T023 [US1] RED — Extender `apps/api/tests/unit/observability.unit.test.ts` con sentinelas de destino privado, credencial y PII en rutas, errores y respuesta parcial. Acreditar que solo salen operación, duración, resultado y correlación segura. Depende de T022.

### Implementación de logs

- [X] T024 [US1] GREEN — Proyectar logs de petición con el catálogo y correlación, incluidos errores tras cabeceras, en `apps/api/src/shared/observability/logger.ts` y `apps/api/src/shared/http/errors.ts`. Aplicar lista cerrada de R5 y conservar registros internos protegidos de auditoría. Depende de T023, T022.

### Pruebas primero · T025

- [X] T025 [US1] RED — Cubrir diagnóstico actual y rechazo sin permiso en `apps/web/tests/e2e/spec008-diagnostics.spec.ts` con sesiones TEST reales. Depende de T022.

### Implementación · T026

- [X] T026 [US1] GREEN — Integrar navegación protegida y lectura de latencia, censura y ventana en `apps/web/src/features/reports/DiagnosticsPage.tsx` y `apps/web/src/app/App.tsx`. Usar `MetricsWindow.cut` y `MetricSeries.latencyCensored` de [data-model.md](data-model.md). Depende de T025.

### Comprobación · T027

- [X] T027 [US1] CHECK — Comprobar readiness bajo cinco segundos y regresar después de cada fallo. Ejecutar las suites del pool compartido según `specs/008-reports-audit/quickstart.md`, `apps/api/tests/unit/health.test.ts` y los tests SPEC-008 de señales, métricas, logs y diagnóstico. Depende de T026, T024.

## Phase 4: User Story 2 - Investigar evidencia de auditoría autorizada (Priority: P1)

**Goal and Independent Test**: Filtrar y paginar evidencia existente y seleccionar eventos de referencia y notificación con MFA. FR-011–013, AC-005–008, SC-005/007, R4.

### Pruebas primero · T028

- [X] T028 [P] [US2] RED — Probar `auditActionCatalog` en `apps/api/tests/contract/report-audit-catalog.contract.test.ts`, con denegación MFA y catálogo completo. Comprobar evento ACTION_CATALOG, actor, correlación, rechazo, variante mínima y ausencia de entrega si falla la escritura. Extender `apps/api/tests/integration/us6-audit.integration.test.ts` con acciones vigentes, correlación, rollback, proyección, escritura denegada y continuidad de filtros y cursor. Depende de T016.

### Implementación · T029

- [X] T029 [US2] GREEN — Servir el catálogo generado bajo `security_audit:read` y MFA con auditoría previa en `apps/api/src/modules/audit/audit.routes.ts` y `apps/api/src/modules/audit/audit-query.service.ts`. Respetar [data-model.md](data-model.md) `AuditActionCatalog.actions`. Mantener la ruta, filtros y proyección heredados. Depende de T028.

### Pruebas de selector

- [X] T030 [US2] RED — Añadir caso de selección de acción obtenida del servidor y recorrido de filtros en `apps/web/tests/e2e/us6-audit.spec.ts` usando evidencia sintética real. Depende de T029, T013.

### Integración del selector

- [X] T031 [US2] GREEN — Sustituir el selector fijo por consulta protegida y etiquetas tolerantes a nuevas acciones en `apps/web/src/features/admin-security/AuditLogsPage.tsx`. Aplicar [data-model.md](data-model.md) `AuditActionCatalog.actions`. Depende de T029, T030.

### Comprobación · T032

- [X] T032 [US2] CHECK — Ejecutar contrato, integración y recorrido `apps/web/tests/e2e/us6-audit.spec.ts`, incluida la bitácora inmutable de SPEC-001 y evidencia de SPEC-005/007. Depende de T031.

## Phase 5: User Story 4 - Consultar citas, cancelaciones y capacidad conciliables (Priority: P2)

**Goal and Independent Test**: Conciliar totales y tasas con registros independientes y comprobar snapshots concurrentes. Provee el primer reporte revisable para US3. FR-002–005/008, AC-008/012–015, SC-001/002/009, R1/R2.

### Pruebas primero · T033

- [X] T033 [P] [US4] RED — Cubrir `reportAppointments` y `reportFilterOptions` en `apps/api/tests/contract/report-appointments.contract.test.ts`: fechas, filtros permitidos, extensión de catálogo paginada, JSON cerrado, no-store, 400/401/403/422/429/503, catálogos de HRA y sello nullable. Incluir parámetros extra y estado que no aplica a capacidad. Comprobar para opciones de filtro y resultado de reporte evento y actor esperados, correlación, rechazo y ausencia de datos ante fallo de auditoría. Depende de T016.
- [X] T034 [P] [US4] RED — Preparar `apps/api/tests/integration/report-appointments.integration.test.ts` y oráculo SQL separado en `apps/api/tests/integration/report-appointments-oracle.ts`. Demostrar cuatro estados, modalidad, última asignación y canceladas, tasa estable ante estado, eventos por destino, replay, cupos elegibles ocupados/no ocupados, afectación abierta, fuera de D, cero, Lima a microsegundo y corte coherente. Depende de T016.
- [X] T035 [P] [US4] RED — En `apps/api/tests/integration/report-transaction-budget.integration.test.ts`, separar saturación, bloqueo, sentencia activa, desconexión, rollback bloqueado/incierto, commit incierto y checkout tardío. Verificar cierre local, finalización SQL observable, descarte o liberación única, cupo, recuperación del pool y el plazo de respuesta por separado. Observar el mismo backend PID para autorización, snapshot, agregación y auditoría; confirmar 40001/40P01 solo tras rollback con nueva autorización/corte y cero reintentos para COMMIT incierto, con correlación. Usar barreras y presupuestos de R1. Probar que un fallo no produce un cero de reporte ni artefactos de auditoría de éxito ficticios. Depende de T016.

  - OBS-008-12 RED/GREEN (FR-011, SC-007, R1) ? Con PostgreSQL disponible los rechazos 429 y 503 por bloqueo no dejaban evidencia. Ahora quedan un BLOCKED y un FAILED correlacionados. Tambi?n se verificaron la denegaci?n, el fallo SQL y de CSV, el fallo de transporte inducido, el fallo de escritura de bit?cora, el commit incierto, la desconexi?n, la saturaci?n y la indisponibilidad aislada. El plazo monot?nico incluye el prefiltro y la evidencia independiente; el due?o del lease termina o descarta el cliente. Los reintentos 40001/40P01 verifican nuevo snapshot y corte (OBS-008-11).

### Implementación · T036

- [X] T036 [US4] GREEN — Entregar primera consulta real en `apps/api/src/modules/reports/report-transaction.ts`, `apps/api/src/modules/reports/appointment-report.service.ts`, `apps/api/src/modules/reports/reports.routes.ts` y `apps/api/src/app.ts`. Compartir elegibilidad y supresión en `apps/api/src/modules/medical-schedules/availability.service.ts`. Aplicar R1/R2 y [data-model.md](data-model.md) `ReportProjection.family`, `ReportProjection.cut`, `ReportProjection.zone`, `ReportProjection.period.from`, `ReportProjection.period.to`, `ReportProjection.requestedFilters`, `ReportProjection.demo`, `IndicatorGroup.dateBasis`, `IndicatorGroup.effectiveFilters`, `IndicatorGroup.values`, `ReportFilter.specialty`, `ReportFilter.modality`, `ReportFilter.state`, `ReportFilterPage.items`, `ReportFilterPage.nextOffset`, `ReportFilterOption.code`, `ReportFilterOption.label`, `AppointmentIndicators.states`, `AppointmentIndicators.visibleTotal`, `AppointmentIndicators.openImpacted`, `CancellationIndicators.cancelled`, `CancellationIndicators.baseTotal`, `CancellationIndicators.rate`, `CapacityIndicators.eligible`, `CapacityIndicators.occupied`, `CapacityIndicators.free`, `CapacityIndicators.occupiedOutsideEligible`, `CapacityIndicators.rate`, `RescheduleIndicators.events`. El orquestador pg posee el PoolClient, ejecuta R1 y entrega un puerto ligado al lease a autorización, cargadores y auditoría. Compartir reglas/locks en `apps/api/src/modules/access-control/transactional-authz.ts` y escritura con `apps/api/src/modules/audit/audit.repository.ts`. Ejecutar todos esos pasos sobre el mismo backend PID y snapshot. Aplicar descartes y no recurrir al ORM fuera del cliente. Aplicar la tabla de evidencia a reportes y catálogos. Depende de T033, T034, T035.

  - OBS-008-11 RED/GREEN ? PostgreSQL confirma espera por lock con snapshot activo. Al cruzar el inicio del cupo, la base previa devolvi? 0 elegibles y el corte inicial devuelve 1. La sesi?n que expira durante la espera recibe 401. Citas, referencias y CSV pasaron 10 pruebas en Node 24.23.0.

### Pruebas primero · T037

- [X] T037 [US4] RED — Probar tablero, filtros efectivos, corte y estados de carga, error, vacío y no aplicable en `apps/web/tests/e2e/spec008-appointment-reports.spec.ts` con API real y referencias al oráculo del fixture. Depende de T036.

### Implementación · T038

- [X] T038 [US4] GREEN — Montar tablero de citas/capacidad en `apps/web/src/features/reports/AppointmentReportsPage.tsx` y `apps/web/src/app/App.tsx`. Mostrar definición y universo de los indicadores de [data-model.md](data-model.md) `IndicatorGroup.dateBasis` y `IndicatorGroup.effectiveFilters`. Depende de T037.

### Comprobación · T039

- [X] T039 [US4] CHECK — Verificar la muestra con SQL independiente y ejecutar `apps/api/tests/integration/report-appointments.integration.test.ts`, la prueba de presupuesto y `apps/web/tests/e2e/spec008-appointment-reports.spec.ts`. Revisar EXPLAIN inicial y conservación de SPEC-003/004. Depende de T038.

## Phase 6: User Story 3 - Exportar evidencia agregada de evaluación (Priority: P1)

**Goal and Independent Test**: Descargar un CSV igual al corte revisado tras cambios en la base. El cierre integral requiere un productor real de US4 y se amplía a referencias al completar US5. FR-001/009–011, AC-009–011/019, SC-004/005/007, R3/R4.

### Pruebas de arranque

- [X] T040 [US3] RED — En `apps/api/tests/integration/report-key-startup.integration.test.ts`, probar arranque mediante proceso `server.ts` con entorno aislado y mediante `createApp` con configuración inyectada. Cubrir clave canónica, ausente fuera de TEST, inválida, ausencia TEST heredada y falta de fugas. Asegurar que las suites existentes arrancan con su configuración TEST. Depende de T036, T013.

### Configuración e inyección

- [X] T041 [US3] GREEN — Validar y transportar REPORT_SEAL_KEY según R3 en `apps/api/src/config/env.ts`, `apps/api/src/server.ts` y `.env.example`. Generar e inyectar clave efímera en `apps/api/tests/integration/report-http-fixture.ts` y pasarla en procesos secundarios SPEC-008. Mantener arranque TEST heredado sin firma ni exportación mientras no se provea clave. Verificar comprobaciones de arranque antes del siguiente RED. Depende de T040.

  - OBS-008-09 CHECK ? Arranque TEST en Node 24.23.0, 3 pruebas aprobadas. La fixture verifica el destino creado y su propietario antes de los arranques. Los destinos ausente y centinela se rechazan antes de abrir otra conexi?n. La afectaci?n hist?rica sigue sin confirmarse.

### Pruebas de emisión

- [X] T042 [US3] RED — Probar en `apps/api/tests/integration/report-seal-issuance.integration.test.ts` la emisión sobre reporte real de citas y verificación independiente de firma canónica, familia, ámbito y vínculo opaco. Comprobar sello nulo sin permiso o clave TEST y formato cerrado. Usar el endpoint de consulta existente tras T036 para demostrar RED. Depende de T036, T041.

### Implementación · T043

- [X] T043 [US3] GREEN — Emitir sello y preparar el verificador en `apps/api/src/modules/reports/report-seal.ts` y conectarlo a la proyección revisada en `apps/api/src/modules/reports/reports.routes.ts`. Aplicar [data-model.md](data-model.md) `ReportSeal.version`, `ReportSeal.purpose`, `ReportSeal.family`, `ReportSeal.issuedAt`, `ReportSeal.expiresAt`, `ReportSeal.projection`, `ReportSeal.binding`, `ReportSeal.mac`. Depende de T042.

### Pruebas de redención y CSV

- [X] T044 [US3] RED — En `apps/api/tests/contract/report-export.contract.test.ts` y `apps/api/tests/integration/report-export.integration.test.ts`, usar un sello emitido por la API real. Cubrir proyección y corte, alteración, versión/propósito, actor, familia, sesión, generaciones, expiración, rotación, revocación, tamaño, reuso, auditoría, fallo de generación, commit incierto y digests. Depende de T043.

### Implementación de descarga

- [X] T045 [US3] GREEN — Serializar CSV y autorizar descarga por familia en `apps/api/src/modules/reports/report-csv.ts`, `apps/api/src/modules/reports/report-export.routes.ts` y `apps/api/src/app.ts`. Verificar neutralización, salida cerrada, tamaño, evidencia, CORS y [data-model.md](data-model.md) `CsvDownload.contentLength`, `CsvDownload.contentDigest`, `CsvDownload.contentDisposition`. Ejecutar la reautorización y la escritura de evidencia con el dueño del lease de R1 y respetar la tabla de evidencia. No abrir otra transacción para el camino exitoso. Depende de T044.

### Pruebas primero · T046

- [X] T046 [US3] RED — En `apps/web/tests/e2e/spec008-report-export.spec.ts`, probar descarga exacta, revocación, transferencia truncada y digest incorrecto. Alterar la transferencia de una respuesta real en el arnés, preservando autorización y generación reales. En citas, editar filtros antes de consultar, liberar dos respuestas en orden inverso, cambiar familia, navegar, fallar la consulta, expirar y revocar. Comprobar que una descarga en curso invalidada no produce archivo y que no quedan objetos URL temporales. Depende de T045.

### Implementación · T047

- [X] T047 [US3] GREEN — Agregar recepción binaria verificada al cliente en `apps/web/src/shared/api/httpClient.ts` y acción de descarga en `apps/web/src/features/reports/ReportDownload.tsx`. Verificar [data-model.md](data-model.md) `CsvDownload.contentLength`, `CsvDownload.contentDigest`, `CsvDownload.contentDisposition` y limpiar el sello cuando se reemplaza la consulta. Montar ReportDownload en `apps/web/src/features/reports/AppointmentReportsPage.tsx`, compartir el controlador de estado con `apps/web/src/features/reports/report-download-state.ts` y aplicar la secuencia vigente de R3. Depende de T046.

### Comprobación · T048

- [X] T048 [US3] CHECK — Ejecutar `apps/api/tests/integration/report-export.integration.test.ts` y `apps/web/tests/e2e/spec008-report-export.spec.ts` con cita real revisada. Completar paridad de exportación de referencias en el CHECK de US5. Depende de T047.

## Phase 7: User Story 5 - Revisar referencias sin confundir aceptación y reserva (Priority: P2)

**Goal and Independent Test**: Conciliar las seis distribuciones de referencia e intentos con historia verificable. FR-006–008/010, AC-016–019, SC-003/005/009, R1/R2.

### Pruebas primero · T049

- [X] T049 [P] [US5] RED — Cubrir `reportReferrals` y catálogo de origen en `apps/api/tests/contract/report-referrals.contract.test.ts`. En `apps/api/tests/integration/report-referrals.integration.test.ts` usar casos canónicos de SPEC-005 y SQL independiente para recepción, origen/especialidad, seis estados, intentos y vínculos, incoherencia, reemplazos, agregados pequeños y límites de volumen. Verificar que no se reconcilia ni se escribe negocio. Comprobar en los caminos de informe y catálogo auditabilidad mínima con correlación y no entrega si se revierte la bitácora. Depende de T036.
- [X] T050 [P] [US5] RED — Agregar en `apps/api/tests/integration/referral-report-evaluator-equivalence.test.ts` pruebas del resultado por lote esperado para las mismas evidencias reales de `apps/api/tests/integration/referrals-scheduling-fixture.ts`. Comparar correspondencia y diferencias de conteo esperadas con el inspector en una sola instantánea. Depende de T036.

### Implementación · T051

- [X] T051 [US5] GREEN — Extraer evaluador compartido y carga por lotes en `apps/api/src/modules/referrals/referral-scheduling.service.ts`. Exponer agregados por familia en `apps/api/src/modules/reports/referral-report.service.ts` y `apps/api/src/modules/reports/reports.routes.ts`. Aplicar [data-model.md](data-model.md) `ReportFilter.origin`, `ReportProjection.referralNotice`, `ReferralIndicators.total`, `ReferralIndicators.states`, `ReferralIndicators.historicallyScheduledReferrals`, `ReferralIndicators.historicallyCommittedAppointments`, `ReferralIndicators.activeConfirmedReferrals`, `ReferralIndicators.pendingReferrals`, `ReferralIndicators.inconsistentReferrals`, `ReferralIndicators.attempts`. Reutilizar R1 y el camino del sello R3 cuando esté listo. Mantener cargadores y evidencia en el cliente de R1. Usar la tabla de evidencia y registrar la ruta estática. Depende de T049, T050, T045.

### Pruebas primero · T052

- [X] T052 [US5] RED — En `apps/web/tests/e2e/spec008-referral-reports.spec.ts`, comprobar navegación, filtros de recepción/origen/especialidad, vacío, incertidumbre, privacidad y descarga de agregados pequeños. Repetir con la familia referencias el orden invertido, edición de filtros, cambio de familia, navegación, expiración, revocación, fallos y verificación de longitud/digest. Probar que un resultado obsoleto o truncado no ofrece archivo. Depende de T051, T047.

### Implementación · T053

- [X] T053 [US5] GREEN — Agregar `apps/web/src/features/reports/ReferralReportsPage.tsx` y ruta protegida en `apps/web/src/app/App.tsx`. Reutilizar descarga y presentar `ReportProjection.referralNotice` y `IndicatorGroup.effectiveFilters` de [data-model.md](data-model.md). Montar explícitamente ReportDownload y usar el controlador de estado compartido de R3, sin dejar un sello reutilizable para un filtro editado. Depende de T052.

### Comprobación · T054

- [X] T054 [US5] CHECK — Ejecutar equivalencia, regresiones SPEC-005, pruebas de conteos y navegación de `apps/web/tests/e2e/spec008-referral-reports.spec.ts`, además de contraste CSV/reporte de referencias en `apps/api/tests/integration/report-export.integration.test.ts`. Depende de T053.

## Phase 8: User Story 6 - Consultar y exportar con accesibilidad (Priority: P2)

**Goal and Independent Test**: Completar tableros, auditoría y descarga por teclado incluyendo estados y permisos vigentes. FR-018, AC-020, SC-010, R3–R5.

### Pruebas primero · T055

- [X] T055 [US6] RED — En `apps/web/tests/e2e/spec008-report-accessibility.spec.ts`, comprobar teclado, foco, etiquetado, errores, estados y equivalente textual, en escritorio, 360 CSS px y reflujo a 320 CSS px. Combinar axe y aserciones observables con la API TEST. Depende de T039, T054, T027, T032, T048.

### Implementación · T056

- [X] T056 [US6] GREEN — Corregir brechas observadas en `apps/web/src/features/reports/AppointmentReportsPage.tsx`, `apps/web/src/features/reports/ReferralReportsPage.tsx`, `apps/web/src/features/reports/ReportDownload.tsx` y `apps/web/src/features/admin-security/AuditLogsPage.tsx`. Preservar filtros y resultados previos solo cuando aún estén autorizados. Depende de T055.

### Comprobación · T057

- [X] T057 [US6] CHECK — Ejecutar `apps/web/tests/e2e/spec008-report-accessibility.spec.ts` y `apps/web/tests/e2e/accessibility-wcag22.spec.ts`. Registrar controles automáticos y preparar revisión manual del quickstart F. Depende de T056.

## Phase 9: Polish & Cross-Cutting Concerns

**Purpose**: Cerrar evidencia y regresiones en laboratorio aislado según la constitución.

### Comprobación · T058

- [X] T058 CHECK — Validar forma y cobertura de las 11 operaciones de `specs/008-reports-audit/contracts/reports-openapi.json` con la especificación oficial y Ajv sobre respuestas reales. Reejecutar contratos previos afectados y comprobar `git diff --check` y trazabilidad desde `specs/008-reports-audit/plan.md`. Trazabilidad: FR-001–018; AC-001–020; SC-001–010; R1–R5. Efectuar cobertura final sobre la instancia ensamblada con las rutas de todas las historias registradas. Contrastar las variantes de evidencia, incluyendo capabilities vacío y replay, con el inventario y sus pruebas reales. Depende de T057.
- [X] T059 CHECK — Ejecutar controles del `package.json` de raíz y suites afectadas en `apps/api/tests/integration/report-transaction-budget.integration.test.ts` y `apps/web/tests/e2e/spec008-report-accessibility.spec.ts` conforme a `specs/008-reports-audit/quickstart.md`. Verificar que migraciones históricas y riesgos de SPEC-001–007 conservan su alcance. Trazabilidad: FR-001–018; AC-001–020; SC-001–010; R1–R5. Depende de T058.

  - OBS-008-12 CHECK ? CI 46974886326 observ? que pg a?n retiraba el checkout vencido al recibir el 503. La regresi?n comprueba por separado el plazo HTTP, el vaciado acotado de la cola y la recuperaci?n del pool, conforme a R1.

### Validación humana

- [X] T060 HUMANA — Realizar conciliación de citas/referencias y cotejo CSV/consulta según `specs/008-reports-audit/quickstart.md` A–D. Retener evidencia sintética del corte, SQL independiente, revocación y correlación. Trazabilidad: FR-001–013; AC-005–019; SC-001–005/007/009; R1–R4. Depende de T059.
- [X] T061 HUMANA — Verificar una caída y recuperación y recorridos manuales de teclado, foco y reflujo según `specs/008-reports-audit/quickstart.md` E/F. Registrar latencias y evidencia de accesibilidad con identidades sintéticas. Trazabilidad: FR-014–018; AC-001–004/020; SC-005/006/008/010; R5. Depende de T059.
- [X] T062 HUMANA — Retirar solo recursos TEST creados para esta validación tras comprobar nombre, propietario y aislamiento. Registrar limpieza y excepciones en la evidencia de `specs/008-reports-audit/quickstart.md`. Trazabilidad: RN-19; R1–R5. Depende de T060, T061.

#### Consolidación de aceptación · 2026-12-02

- El propietario aceptó expresamente la funcionalidad de SPEC-008 y dio por terminada su intervención manual. La [CI técnica](https://github.com/paulbellido0990/hra-citas-v2/actions/runs/46977569783) aprobó tres jobs en `9d663aa2c08399beb0ea81a9689abb72c33a622e` y registró 419 pruebas aprobadas (374 de API y 45 de Chromium).
- **T060 · Conciliación humana y respaldo técnico.** El propietario validó ocho citas y 25 % de cancelación, tres confirmadas con 25 % y dos SIS con 50 %. Validó cuatro cupos elegibles, dos ocupados, dos libres, 50 % y una ocupación fuera del conjunto, con invariancia por estado y modalidad y tasa no aplicable con capacidad cero. La bitácora registra MFA confirmado para gestor, reportes y cambio-referencias. El SQL independiente corroboró la última asignación, dos reprogramaciones con distintos destinos, la capacidad y las referencias. El replay se comprobó con la fixture automatizada.
- **T060 · CSV y correlación.** El CSV de citas preservó el corte `2026-12-03T01:20:10.394349Z` tras la cancelación. La descarga quedó registrada en `19ceb3a2-946e-416e-83d1-43c7fd31fe55` y la reconsulta posterior en `f733c078-72e5-4a79-9d28-5899273d35ad`. El archivo correcto de referencias, de 4.540 bytes, conservó una Recibida y cero En evaluación al corte `2026-12-03T01:37:30.607315Z`. La transición posterior quedó auditada en `eb2b4699-d381-483d-b4f6-1de2d5f574ac` y la descarga en `8d106f5f-ac9f-4b09-871b-7c4689a021e6`. El propietario atribuyó el primer archivo equivocado a su ejecución. La bitácora confirma que correspondía a citas y no se confirmó un defecto. La comparación de cabeceras con bytes y digest, el rechazo por revocación y la separación de permisos se aceptaron mediante evidencia automatizada. Se verificó el corte humano de cada familia contra su archivo y la bitácora. No se acreditaron cabeceras HTTP humanas ni un segundo CSV de citas del corte actualizado.
- **T061 · Aceptación humana.** El 02/12/2026, hora de Lima, el propietario registró health 200 en las cuatro sondas. Readiness respondió 200 antes de la caída a las 20:55:48 (8,474 ms), 503 durante la caída a las 20:55:54 (1,879 ms), 503 al inicio del reinicio a las 20:55:58 (2,612 ms) y 200 tras recuperarse a las 20:56:22 (23,070 ms). Las cuatro sondas terminaron en menos de cinco segundos. La consulta autorizada tras la recuperación se acreditó en el ciclo automatizado previo. Para SC-010/AC-020, el propietario confirmó haber realizado la comprobación final de accesibilidad solicitada y aceptó la funcionalidad. La declaración se complementa con Playwright y axe. El propietario no aportó un registro por recorrido, versión del navegador o lector de pantalla, capturas ni mediciones de la revisión manual.
- **T062 · Retiro controlado.** Con T060 y T061 satisfechas, se verificaron la identidad del contenedor y volumen, el propietario de la base dedicada y la escucha local de los procesos. Se detuvieron API y Vite y se retiraron el contenedor `hra-spec008-human-pg-557b75a8`, el volumen `hra-spec008-human-data-557b75a8` y su base `hra_test_human_557b75a82cf84005b2e1f910bd2d1bd3`. Los puertos 4408, 5188 y 55438 quedaron libres. Se eliminaron los dos archivos locales de credenciales y se conservaron los CSV, oráculos y extractos sintéticos. Se verificaron identidad, hora de arranque e inventario del PostgreSQL compartido antes y después. Las ocho bases TEST residuales y la base personal quedaron fuera de las operaciones. OBS-008-09 mantiene su clasificación de afectación histórica no confirmada y ausencia absoluta de escrituras no certificada. Los timeouts intermitentes heredados observados bajo concurrencia local se conservan como riesgo documentado. Las repeticiones aisladas y la CI final técnica pasaron.

## Dependencies & Execution Order

| Incremento  | Dependencia                                                            | Prueba independiente                                                             |
| ----------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Fundamentos | Setup → esquema y proyección de auditoría → concesiones y capacidades. | Upgrade desde 0019 y matriz de roles/acciones.                                   |
| US1         | Fundamentos.                                                           | Caída/recuperación y ventana de métricas en PostgreSQL real.                     |
| US2         | Fundamentos.                                                           | Catálogo, evidencia y filtros sin tablero.                                       |
| US4         | Fundamentos.                                                           | Conciliación SQL de estados, capacidad y eventos, incluidos cortes concurrentes. |
| US3         | Consulta real de US4 (T036).                                           | Corte de cita revisado y CSV íntegro con control de revocación.                  |
| US5         | Transacción de US4 y descarga de US3.                                  | Cohorte y evidencias reales de referencias.                                      |
| US6         | Cierres de US1–US5.                                                    | Recorrido completo y accesibilidad con el entorno TEST.                          |
| Cierre      | US6 y regresiones acumuladas.                                          | Evidencia humana antes de limpiar el laboratorio.                                |

```text
Setup → Fundamentos → US1 ───────────────────────────────┐
                     ├→ US2 ─────────────────────────────┤
                     └→ US4 → US3 → US5 ──────────────────┴→ US6 → Cierre
```

Dentro de cada fase respetar las dependencias declaradas en las tareas. Los cambios en `apps/api/src/app.ts`, `apps/web/src/app/App.tsx` y `reports.routes.ts` se integran de forma secuencial. Los cambios posteriores que activen nuevas rutas registran su operación estática y repiten el control de cardinalidad de R5. No combinar migraciones con cambios destructivos ni desplegar cambios mientras falte evidencia de cierre.

### Parallel Opportunities

| Historia | Tanda segura                                                                                                                     |
| -------- | -------------------------------------------------------------------------------------------------------------------------------- |
| US1      | T017 y T018 tras T016. T020 y T021 tras T019, con bases o archivos aislados.                                                     |
| US2      | El backend precede a la prueba UI. La primera prueba puede avanzar en paralelo con señales.                                      |
| US4      | T033, T034 y T035 tras T016.                                                                                                     |
| US3      | Secuencia obligatoria entre sello, CSV y frontend. Puede avanzar mientras se desarrolla US2 si se reservan archivos compartidos. |
| US5      | T049 y T050 tras T036, mientras se prepara el cierre de descarga.                                                                |
| US6      | Sin [P] interno. Un recorrido real reúne historias y se valida tras sus cierres.                                                 |

### Cobertura de contratos

| Operaciones                             | RED principal |
| --------------------------------------- | ------------- |
| health, ready                           | T017          |
| observabilityMetrics                    | T021          |
| auditActionCatalog                      | T028          |
| reportScopes, setReportScope            | T006          |
| reportsCapabilities                     | T009          |
| reportAppointments, reportFilterOptions | T033          |
| reportExport                            | T044          |
| reportReferrals                         | T049          |

## Implementation Strategy

**MVP**: Setup, fundamentos y US1. Acreditar señales, métricas protegidas y regresión de health y pool. Después entregar US2 y el primer reporte real, habilitar exportación sin recalcular, integrar referencias y cerrar accesibilidad.

**Partición del trabajo**: priorizar permisos y evidencia, mantener cada incremento verificable y hacer regresión acumulada de SPEC-001–007. No incorporar Redis, servicios externos, requisitos de despliegue, datos reales, lista de espera ni correo operativo. La revisión de tareas y la ejecución pertenecen a etapas posteriores.

## Notes

El registro de cada comprobación distingue ejecución automatizada de evidencia humana. Un fallo real bloquea el incremento afectado y se documenta con correlación o evidencia sintética. Los límites y políticas de R1–R5 tienen como fuente [research.md](research.md), las restricciones de campos se interpretan en [data-model.md](data-model.md) y las proyecciones completas en [OpenAPI](contracts/reports-openapi.json).


## Phase 10: Convergence

- [X] T063 Cerrar la auditoría de rechazos de exportación que se resuelven en el parser JSON o en la protección CSRF antes del controlador. Conservar correlación, metadatos mínimos, presupuesto de la operación y respuestas contratadas. Agregar pruebas de regresión que comprueben evidencia y ausencia de entrega protegida. CV-008-01, HIGH, FR-011, SC-007, R1/R4, T035/T045 (partial).
  - RED: ambas familias devolvían 400 por JSON malformado sin evidencia persistida. GREEN: 18 pruebas de exportación, contrato y presupuesto aprobadas; los rechazos 400/413/403 verifican una fila mínima correlacionada y ausencia de CSV en PostgreSQL TEST.
- [X] T064 Gestionar errores de clientes ociosos del pool compartido desde su creación, antes de la primera conexión Prisma. Verificar que una sonda satisfactoria en frío seguida de pérdida de persistencia conserva health y permite recuperar readiness, usando el contexto real y sin añadir un listener en la prueba para suplir al producto. CV-008-02, HIGH, FR-014, AC-002, SC-006, R5, T018/T019 (partial).
  - RED: la sonda en frío dejaba un cliente ocioso sin manejador del pool. GREEN: ocho pruebas de readiness, observabilidad y arranque aprobadas; en la interrupción acotada a la base TEST, health respondió 200, readiness pasó 200 → 503 → 200 y la consulta autorizada posterior respondió 200.
- [X] T065 Asociar programáticamente los errores de validación de fechas a los controles afectados en ambos tableros. Conservar el foco del aviso y comprobar la asociación tras un rango inválido y su corrección. CV-008-03, HIGH, FR-018, AC-020, SC-010, T055/T056 (partial).
  - RED: ambos tableros enfocaban el aviso, pero los controles de fecha carecían de aria-invalid y descripción accesible. GREEN: ocho pruebas Chromium aprobadas, con teclado, fechas incompletas y rangos erróneos, corrección, avisos no asociados para 403/503, reflujo a 360/320 px, axe y regresiones de descarga y respuestas obsoletas.
- [X] T066 Ajustar la admisión y el último offset de reportFilterOptions al contrato vigente. Acreditar una respuesta documentada bajo contención y que nextOffset es utilizable y nunca supera 10000, con correlación, evidencia y una prueba de frontera. CV-008-04, MEDIUM, FR-008/011, R1, reportFilterOptions, T033/T036/T058 (contradicts).
  - RED: el catálogo devolvía 429 bajo contención y nextOffset excedía 10000 desde un offset no múltiplo de 50. GREEN: 17 pruebas API aprobadas; el catálogo devuelve 503 con auditoría BLOCKED, el agregado conserva 429 y el oráculo SQL verifica páginas consecutivas desde 9939, 9989 y 10000.
- [X] T067 Preservar el 413 contractual del PUT de concesiones cuando el parser rechaza un cuerpo sobredimensionado. Comprobar el JSON de error cerrado, no-store, correlación y ausencia de mutación. CV-008-05, MEDIUM, R4, setReportScope, T006/T008/T058 (contradicts).
  - RED: el PUT sobredimensionado devolvía 500 al escapar del parser general. GREEN: diez pruebas de concesiones, exportaciones y OpenAPI aprobadas. El 413 tiene JSON cerrado, no-store y correlación, y las comparaciones HTTP/SQL confirman que las concesiones, revisiones y registros de idempotencia no cambian.
