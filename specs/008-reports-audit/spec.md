# Feature Specification: Reports, Audit & Authorized Observability del HRA

**Feature Branch**: `008-reports-audit`

**Created**: 2026-12-02 (America/Lima)

**Status**: Draft. Clarify completado. Listo para revisión y Plan.

**Input**: SPEC-008, RF-057–061 de D4 edición 1.1 (23/11/2026). Base integrada `71b8c473838c633b3502056caf944907b682876c`, merge PR #25, SPEC-001–007. Se autoriza exclusivamente Specify, sin código, migraciones, Plan, Tasks ni PR.

## Clarifications

### Session 2026-12-02

- Q: ¿Qué período y filtros corresponden a cada indicador? → A: OBS-008-01. Citas por última asignación, capacidad por cupo futuro y reprogramaciones por evento consolidado. La tasa general ignora el filtro de estado. La capacidad ignora estado y modalidad. La especialidad de reprogramación proviene del destino registrado.

- Q: ¿Pueden mostrarse o exportarse agregados sintéticos de una unidad? → A: OBS-008-02. Sí, con MFA, permiso vigente para cada acción y dimensiones administrativas controladas. Se excluyen búsquedas personales, identificadores y navegación a expedientes. Esta decisión es exclusiva de la DEMO sintética.

- Q: ¿Qué debe garantizar Plan para exportar el reporte revisado? → A: OBS-008-03. Reproducir las cifras, filtros y corte efectivamente revisados con autorización vigente. Verificar las cifras bajo la autoridad del sistema, impedir sustitución silenciosa del corte y evitar presentar archivos parciales como completos. La solución técnica queda para Plan.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Distinguir vida, preparación y fallos del servicio (Priority: P1)

Como responsable autorizado de soporte HRA, quiero distinguir si el servicio responde de si puede atender operaciones que dependen de la persistencia, y examinar errores y tiempos por operación sin acceder a datos de pacientes.

**Why this priority**: RF-059 P1 y RNF-014 requieren señales independientes; RNF-021–022 fundamentan registros seguros y mediciones. La configuración de infraestructura queda para SPEC-010.

**Independent Test**: Introducir fallos controlados, comprobar ambas señales y contrastar mediciones de éxitos, conflictos y fallos técnicos, sin depender de reportes administrativos.

**Acceptance Scenarios**:

1. **AC-001.** **Given** servicio iniciado y persistencia accesible, **When** se consultan health y readiness, **Then** ambos indican éxito mediante señales independientes; health no depende de consultas de negocio ni de la disponibilidad de persistencia.
2. **AC-002.** **Given** servicio vivo y pérdida controlada de acceso a la persistencia requerida, **When** se consultan las señales, **Then** health conserva su significado de vida y readiness indica no disponible; al restablecer el acceso readiness recupera disponibilidad. Una comprobación automática distingue los tres momentos sin inspeccionar datos privados.
3. **AC-003.** **Given** éxitos, conflictos de cupo, denegaciones y fallos técnicos de una operación, **When** soporte con permiso expreso consulta las mediciones del intervalo, **Then** obtiene volumen, errores técnicos y latencia por operación; conflictos y denegaciones esperados no se clasifican como fallos técnicos.
4. **AC-004.** **Given** persona sin permiso técnico, **When** consulta señales mínimas o intenta diagnóstico detallado, **Then** solo obtiene el estado mínimo de las señales, sin métricas protegidas, trazas, topología, rutas privadas, secretos ni datos identificables. Solicitudes y errores conservan correlación segura.

---

### User Story 2 - Investigar evidencia de auditoría autorizada (Priority: P1)

Como fiscalizador HRA con permiso de auditoría y MFA, quiero localizar eventos de seguridad y cambios sensibles mediante los filtros existentes y su correlación, conservando proyección mínima e inmutabilidad.

**Why this priority**: RF-061 P1 y RN-11 exigen evidencia consultable. SPEC-001 ya proporciona la bitácora; se reutiliza y se cubren brechas verificadas.

**Independent Test**: Ejecutar cambios sintéticos de cita y referencia; localizar eventos con la consulta existente y verificar filtros, autorización, paginación e inmutabilidad sin depender del tablero.

**Acceptance Scenarios**:

1. **AC-005.** **Given** eventos persistidos de citas, referencias y seguridad, **When** un fiscalizador con `security_audit:read` y MFA filtra por fechas, actor, acción, resultado o correlación, **Then** recibe solo la proyección autorizada, puede seleccionar las acciones vigentes incluidas referencias y notificaciones, y la consulta queda auditada.
2. **AC-006.** **Given** páginas con instantes iguales o nuevas inserciones, **When** se recorre un cursor válido, **Then** se conserva orden por instante y desempate sin duplicar entradas; nuevos eventos se consultan desde el inicio. Cursor ajeno a filtros o rango inválido produce rechazo comprensible.
3. **AC-007.** **Given** Admisión sin permiso de auditoría, sesión sin MFA, permiso revocado o intento de editar/borrar evidencia, **When** se solicita acceso, **Then** se deniega y audita; la bitácora permanece inmutable. Fiscalización no habilita operaciones de citas o referencias.
4. **AC-008.** **Given** una actualización sensible exitosa y otra revertida, **When** se consulta evidencia, **Then** cada éxito consolidado conserva actor, objeto, operación, instante, resultado y correlación; una reversión no aparece como éxito. Replay idempotente no multiplica el cambio de negocio ni sus cifras.

---

### User Story 3 - Exportar evidencia agregada de evaluación (Priority: P1)

Como personal HRA expresamente autorizado, quiero exportar un reporte sintético agregado con los filtros y cifras revisados para sustentar evaluación académica sin identificar pacientes ni personal.

**Why this priority**: RF-060 P1 exige un archivo seguro; puede verificarse con una muestra agregada conocida sin implementar todos los indicadores simultáneamente.

**Independent Test**: Consultar un reporte conocido, exportarlo y conciliar agregados; revisar contenido y repetir tras cambios o revocación de permiso.

**Acceptance Scenarios**:

1. **AC-009.** **Given** reporte autorizado con filtros y corte conocidos, **When** se exporta, **Then** se obtiene CSV con rótulo DEMO, indicadores, dimensiones permitidas, valores, unidades, filtros, corte y zona; las cifras coinciden exactamente con la consulta correspondiente y se audita el acceso.
2. **AC-010.** **Given** archivo de citas o referencias, **When** se revisan celdas y nombre, **Then** no contiene PII, identificadores privados, correlaciones internas, secretos, contenido clínico, folios ni registros individuales; los textos controlados no se interpretan como fórmulas ejecutables al abrirlo.
3. **AC-011.** **Given** permiso ausente/revocado, ámbito distinto, cambios desde la consulta o fallo de generación, **When** se solicita exportar, **Then** no se entrega evidencia no autorizada, incoherente o parcial como completa. Si no puede reproducirse el corte revisado, se exige actualizar y revisar la consulta antes de exportar.

---

### User Story 4 - Consultar citas, cancelaciones y capacidad conciliables (Priority: P2)

Como personal HRA con autorización de reportes agregados, quiero conocer estados de citas y ocupación de capacidad futura con definiciones visibles para revisar la operación administrativa.

**Why this priority**: RF-057 P2 y COM-087–088 respaldan cifras fiables sin nuevas operaciones de reserva.

**Independent Test**: Preparar cupos y citas sintéticos en cada estado, cancelar y reprogramar algunos, aplicar filtros y contrastar con registros persistidos del mismo corte.

**Acceptance Scenarios**:

1. **AC-012.** **Given** citas en los cuatro estados vigentes, **When** se consulta por fecha de cita y especialidad, **Then** cada cita cuenta una vez según su última asignación consolidada y su estado al corte. La modalidad recalcula la cohorte base. Cambiar solo el estado modifica la distribución y el total visibles, mientras se mantienen numerador, denominador y tasa general de cancelaciones. Se muestran período, filtros efectivos y corte.
2. **AC-013.** **Given** una reprogramación consolidada, su replay y un cambio posterior de especialidad, **When** se consulta citas y reprogramaciones, **Then** la cita cuenta una vez en su última asignación. Cada cambio consolidado cuenta una vez por instante efectivo y especialidad del destino registrado. Cambiar solo estado o modalidad conserva el conteo de eventos.
3. **AC-014.** **Given** cupos futuros libres, ocupados, suprimidos o afectados, **When** se consulta capacidad y se cambian solo estado o modalidad de citas, **Then** los cupos elegibles, ocupados y libres conservan sus cifras al mismo corte. Las ocupaciones en cupos futuros fuera de D se muestran aparte para el mismo período y especialidad de cupo. La consulta no resuelve afectaciones.
4. **AC-015.** **Given** capacidad cero, ausencia de citas, rango inválido o filtro fuera de ámbito, **When** se consulta, **Then** se distingue cero resultados, porcentaje no aplicable y error de validación/autorización; no se presenta un fallo técnico como cero.

---

### User Story 5 - Revisar referencias sin confundir aceptación y reserva (Priority: P2)

Como personal HRA autorizado para reportes de referencias, quiero conocer estados agregados y programación consolidada para evaluar trámites recibidos sin acceder a expedientes individuales.

**Why this priority**: RF-058 P2 exige agregación sin PII y SPEC-005 separa referencia, intento, reserva y retorno.

**Independent Test**: Preparar referencias en todos los estados, con intentos pendientes, negativos, positivos y reemplazos tras cancelación; conciliar sin exponer expedientes.

**Acceptance Scenarios**:

1. **AC-016.** **Given** referencias recibidas en un período y origen descriptivo, **When** se consulta distribución, **Then** cada referencia integra una vez su estado vigente: Recibida, En evaluación, Observada, Aceptada, Rechazada o Cerrada. Programación y retorno no crean estados adicionales.
2. **AC-017.** **Given** aceptadas sin reserva, intentos pendientes/no consolidados y reservas consolidadas, **When** se consulta programación, **Then** se separan referencias con programación histórica, referencias con cita confirmada activa e intentos por resultado. Incertidumbre o asociación inconsistente no se cuenta como éxito.
3. **AC-018.** **Given** referencia con cita cancelada y otra de reemplazo consolidada, **When** se consulta, **Then** se cuenta una referencia históricamente programada, dos citas consolidadas históricas y como máximo una confirmada activa. Cada indicador identifica su unidad sin mezclar intentos con citas o referencias.
4. **AC-019.** **Given** un agregado sintético de una unidad, **When** se consulta o exporta, **Then** una persona con MFA, permiso vigente para esa acción y ámbito autorizado obtiene el conteo sin supresión por tamaño. Si falta MFA, permiso o ámbito, se deniega el acceso. El resultado carece de identificadores y accesos a expedientes. Los filtros no permiten buscar por paciente, folio, DNI o cuenta.

---

### User Story 6 - Consultar y exportar con accesibilidad (Priority: P2)

Como usuario autorizado, quiero comprender filtros, resultados y errores usando teclado y ayudas de lectura en escritorio y pantalla estrecha.

**Why this priority**: Constitución VI y RNF-023–025 exigen accesibilidad del recorrido administrativo.

**Independent Test**: Consultar, filtrar, paginar auditoría y exportar una muestra con teclado y revisión de accesibilidad.

**Acceptance Scenarios**:

1. **AC-020.** **Given** vistas autorizadas de reportes y auditoría, **When** se recorren en escritorio y a 360 CSS px, **Then** filtros, navegación y exportación funcionan por teclado con foco visible, etiquetas, errores asociados y estados anunciables; gráficos tienen cifras equivalentes legibles. Vistas aplicables verifican reflujo a 320 CSS px conforme a WCAG 2.2 AA.

### Edge Cases

- El primer día local se incluye y el inicio del día posterior a la fecha final se excluye; una operación en ese límite pertenece al período siguiente. Auditoría conserva sus límites inclusivos de instante ya contratados.
- Cambios concurrentes no producen subtotales de cortes diferentes. La siguiente consulta puede tener otro corte, indicado explícitamente.
- Cancelar libera ocupación según el dominio, pero no garantiza elegibilidad del cupo; no se calcula oferta restando cancelaciones.
- Una cita reprogramada fuera del período deja de integrar ese reporte por fecha de cita; el evento permanece en su período de evento. No se reconstruyen estados históricos a una fecha pasada.
- Varias afectaciones abiertas cuentan una cita afectada. Ocupación pendiente en cupo retirado no es oferta libre.
- Capacidad futura excluye el cupo exactamente desde el inicio sin alterar su condición atendible ni las reglas de registrar atención/no asistencia.
- Referencias cerradas conservan relaciones históricas; cierre no equivale a nueva reserva. Pendientes/inconsistencias se informan sin conciliación automática.
- Revocación entre consulta, siguiente página y exportación exige reevaluar permisos en cada acceso. Identificador o cursor no concede autorización.
- No hay consultas ilimitadas ni detalle individual; una exportación interrumpida no se anuncia completa.
- Caída de persistencia, ausencia de resultados y acceso denegado se distinguen sin causas privadas en señales públicas.
- ACCEPTED de SPEC-007 significa captura DEMO, no correo entregado, recibido o leído. No se agregan indicadores de entrega real.

## Requirements *(mandatory)*

### Functional Requirements

**Nuevo**, **Reutilizado** y **Brecha** distinguen el cambio frente a la base inspeccionada; no acreditan implementación de SPEC-008.

| ID | Tipo | Obligación verificable | Aceptación |
| --- | --- | --- | --- |
| FR-001 | Nuevo | Exigir sesión y MFA vigentes, permisos explícitos distintos para consulta de citas/capacidad, consulta de referencias y exportación de cada familia; comprobar ámbito HRA antes de agregar y entregar resultados. ADMISION_HRA es actor candidato sujeto a asignación expresa, sin herencia de permisos operativos. PACIENTE no obtiene reportes laborales. ADMIN_SEGURIDAD no adquiere reportes operativos por su rol. | AC-007, AC-011, AC-019 |
| FR-002 | Nuevo | Presentar agregados con unidad, definición, universo, filtros efectivos, corte común y zona America/Lima. Usar registros persistidos consolidados con lectura coherente, sin modificar negocio, conciliaciones o reservas. Notificaciones, respuestas inciertas o copias auxiliares no son fuente de verdad. | AC-008, AC-012–018 |
| FR-003 | Nuevo | La cohorte base aplica fechas locales y especialidad de la última asignación consolidada y modalidad si se selecciona. Incluye la última asignación de las canceladas. Cada cita cuenta una vez según su estado al corte: CONFIRMED, CANCELLED, ATTENDED o NO_SHOW. El filtro opcional de estado limita la distribución y el total visibles. El total visible suma los estados mostrados y el total de la cohorte base suma todos los estados. Reprogramación y afectación no crean estados. | AC-012–013, AC-015 |
| FR-004 | Nuevo | La tasa general usa como numerador las citas CANCELLED y como denominador todas las citas de la cohorte base FR-003 antes del filtro de estado. Es no aplicable con denominador cero. Contar por separado eventos distintos de reprogramación por instante efectivo registrado al consolidarse. Aplicar solo período del evento y especialidad opcional de su asignación de destino registrada. Excluir replays y prescindir de estado, modalidad y asignaciones posteriores de la cita. Contar citas confirmadas con afectación abierta una vez por cita dentro de la selección visible de FR-003. | AC-008, AC-012–015 |
| FR-005 | Nuevo | Capacidad futura al corte usa solo las fechas locales de inicio de cupo y la especialidad del cupo. D = cupos distintos publicados, vigentes, elegibles según SPEC-003, aún no iniciados y no suprimidos, evaluados sin excluir por ocupación. O = cupos de D ocupados por cita CONFIRMED consolidada. Libres = D−O. Ocupación = 100×O/D con dos decimales y no aplicable si D=0. Mostrar aparte citas confirmadas que ocupan cupos futuros fuera de D dentro del mismo período y especialidad. Estado y modalidad de citas no afectan D, O, libres ni el conteo separado. | AC-013–015 |
| FR-006 | Nuevo | Cohorte de referencias por fecha de recepción registrada por HRA, no emisión ni última transición; filtros de origen descriptivo, servicio solicitado y estado vigente. Mostrar total y distribución de los seis estados de SPEC-005 al corte. No ejecutar transiciones desde reportes. | AC-016, AC-019 |
| FR-007 | Nuevo | En la cohorte FR-006 separar referencias distintas con programación histórica consolidada/coherente, referencias con cita CONFIRMED activa coherente, citas distintas históricamente consolidadas asociadas e intentos PENDING, COMMITTED y NOT_COMMITTED. Consolidación exige evidencia y vínculo concordantes de SPEC-005. Incertidumbre/inconsistencia se muestra separada sin contar éxito. Cancelación/reemplazo conserva historia y unidades. | AC-017–018 |
| FR-008 | Nuevo | Exigir rango válido y mostrar por indicador el universo, período, campo de fecha y filtros efectivos de FR-003–006. El período en America/Lima incluye el inicio del primer día y excluye el inicio del día siguiente al último. La selección inicial es el día local actual con todos los valores permitidos al actor. Identificar los filtros seleccionados que no aplican a un indicador. El contexto es HRA. Solo se admiten dimensiones administrativas controladas. Excluir filtros por identidad personal, agrupaciones por paciente, empleado o expediente y navegación derivada hacia registros identificables. | AC-012–019 | por identidad personal y agrupaciones por paciente, empleado o expediente. | AC-012–019 |
| FR-009 | Nuevo | Exportar solo CSV de agregados autorizados de citas/capacidad o referencias, con definiciones, filtros y corte revisados, rótulo «DEMO — datos sintéticos HRA» y distinción de referencias simuladas frente a REFCON. Si no se garantiza igualdad con el corte revisado, impedir exportación y pedir nueva consulta. No incluir detalle individual ni exportar bitácora. | AC-009–011 |
| FR-010 | Nuevo | Limitar reportes y archivos a cantidades, porcentajes, fechas agregadas y etiquetas administrativas controladas. En la DEMO sintética, admitir conteos pequeños, incluso de una unidad, con los permisos y MFA de FR-001 y sin umbrales de supresión estadística. Excluir DNI, historia, folio, nombres personales incluso sintéticos, correos, cuentas, tickets, identificadores privados, correlaciones internas, motivos libres, datos clínicos y secretos. Impedir detalle y navegación hacia registros identificables. Proteger celdas de interpretaciones ejecutables y evitar retención compartida de respuestas privadas. Esta regla no acredita anonimización suficiente para datos reales. | AC-010, AC-019 |
| FR-011 | Reutilizado + brecha nueva | Auditar consultas/exportaciones y rechazos en la bitácora existente, con actor o contexto no autenticado, instante, operación, resultado y correlación; metadatos mínimos de familia de reporte, nombres de filtros y cantidades, sin volcar criterios privados o archivos. No entregar resultado protegido si no se consolida evidencia de acceso. | AC-007–011, AC-019 |
| FR-012 | Reutilizado | Conservar consulta de auditoría con security_audit:read, MFA, autorización vigente y proyección mínima. Preservar filtros de fechas de instante inclusivas, actor, acción, resultado y correlación; cursor estable, 50 entradas por defecto, máximo 100. No exponer IP/metadatos internos ni habilitar mutación. ADMISION_HRA no recibe auditoría global. | AC-005–008 |
| FR-013 | Brecha | Completar selector de acciones de auditoría con eventos vigentes, incluidos referencias/notificaciones. Reutilizar captura de cambios de cita/referencia; cubrir solo ausencias demostradas de RN-11 y nuevos accesos FR-011. No crear segunda bitácora ni ampliar proyecciones para resolver filtros. | AC-005, AC-008 |
| FR-014 | Reutilizado + brecha | Mantener health como señal mínima de proceso vivo e incorporar readiness independiente que compruebe acceso a persistencia requerida para operar. Señales distinguibles automáticamente; readiness falla de forma acotada y recupera al restablecer acceso. No depender de correo, Redis, IA o proveedores externos ni ejecutar transacciones de negocio de prueba. | AC-001–002, AC-004 |
| FR-015 | Reutilizado + brecha | Reutilizar registros estructurados/correlación y completar minimización para que trazas de reportes, errores y mediciones no revelen PII, cuerpos, consultas, parámetros privados, credenciales o rutas privadas. Aceptar/generar correlación válida conforme al mecanismo existente. No devolver detalles internos en señales públicas o errores. | AC-003–005, AC-010 |
| FR-016 | Brecha | Medir volumen, cantidad/proporción de fallos técnicos y latencia p50/p95 por operación del servicio e intervalo observado; duración desde recepción hasta finalización de la solicitud. Identificar operación por método/ruta normalizada sin identificadores ni parámetros privados. Una medición por solicitud completada; distinguir éxito, rechazo/conflicto esperado y fallo técnico. Tasa de fallo = fallos técnicos/solicitudes completadas, no aplicable sin solicitudes; latencia no aplicable sin observaciones. Declarar inicio, corte y reinicios; sin prometer histórico duradero ni consolidación entre réplicas. | AC-003–004 |
| FR-017 | Nuevo | Reservar mediciones/diagnóstico a soporte o fiscalización con MFA y autorización técnica expresa separada de reportes y security_audit:read, sin conceder operaciones de citas/referencias. Señales mínimas health/readiness pueden consultarse sin sesión, sin diagnóstico. Auditar accesos protegidos y denegaciones. | AC-003–004, AC-007 |
| FR-018 | Nuevo sobre controles existentes | Aplicar WCAG 2.2 AA a filtros, tablas, mensajes, paginación y exportación: equivalentes textuales, teclado, foco visible, errores asociados y lectura de estados. Verificar escritorio, 360 CSS px y reflujo aplicable a 320 CSS px con comprobaciones automatizadas y revisión humana. | AC-015, AC-020 |

### Key Entities *(include if feature involves data)*

- **Reporte agregado**: familia, ámbito, dimensiones, filtros, definiciones, unidades y corte común; no es expediente ni fuente transaccional nueva.
- **Cohorte**: citas o referencias distintas seleccionadas por fecha de negocio y ámbito permitido, con estado vigente al corte.
- **Capacidad futura elegible**: cupos válidos al corte, ocupación confirmada y disponibilidad derivada; ocupaciones fuera del conjunto se explican aparte.
- **Programación referida**: relación coherente referencia–intento–cita, preservando incertidumbre y reemplazos de SPEC-005.
- **Archivo de evaluación**: representación CSV sintética agregada y autorizada del reporte revisado, sin identidad personal.
- **Evento de auditoría**: evidencia existente inmutable con actor protegido, objeto, acción, resultado, instante y correlación, con permisos propios.
- **Señal y medición técnica**: estado mínimo de vida/preparación y observación protegida de volumen, fallos y duración por operación/ventana.

### Restricciones y dependencias

- Constitución v1.0.0 íntegra: HRA, datos sintéticos, asistencia administrativa, monolito modular, Express como autoridad única de negocio/autorización y PostgreSQL como verdad transaccional. Son restricciones heredadas, no decisiones nuevas de implementación.
- SPEC-001 rige sesiones/MFA/autorización/auditoría; SPEC-002 catálogo único HRA; SPEC-003 elegibilidad/capacidad; SPEC-004 estados/asignaciones/afectaciones/integridad/idempotencia; SPEC-005 referencias/ámbitos/intentos/consolidación; SPEC-006 privacidad/proyecciones; SPEC-007 evidencia/transporte exclusivamente DEMO. Se preservan decisiones ratificadas y garantías de las siete especificaciones.
- Migraciones 0001–0019 inmutables. Specify no modifica código, contratos ejecutables, migraciones o base de datos. Las pruebas descritas son obligaciones futuras, no resultados ejecutados.
- RF-057 se contrastará mediante consultas SQL de control sobre la misma muestra y corte en PostgreSQL, sin calcular el esperado a partir del propio tablero.
- Se reutilizan `apps/api/src/modules/audit/`, `GET /api/v1/admin/audit-logs`, `security_audit:read`, repositorio transaccional e interfaz `apps/web/src/features/admin-security/AuditLogsPage.tsx`. La interfaz tiene lista de acciones incompleta respecto del dominio integrado. COM-089–090 no implica captura ausente: ya existen cambios de cita/referencia auditados.
- Se reutilizan `/health`, `apps/api/src/shared/observability/logger.ts` y `correlation.ts`: hay saneamiento, correlación y registro HTTP con duración; faltan readiness independiente y métricas agregadas por operación. Los serializadores pueden conservar direcciones, segmentos de rutas o detalles internos: el saneamiento genérico no acredita minimización de las nuevas superficies.
- Plan debe demostrar que la exportación reproduce las cifras, filtros y corte efectivamente revisados bajo autorización vigente para la acción. Las cifras aportadas por el cliente no constituyen evidencia válida del resultado revisado. Si el corte original no se puede reproducir, se aplica AC-011. Se debe comprobar que un archivo parcial no se presenta como completo. FR-009, AC-009–011 y SC-004 rigen esta obligación. Plan definirá cómo cumplirla.
- CSV único basta para comparación tabular académica; sin PDF, macros, exportación masiva, tareas en segundo plano o nuevos proveedores. Filtros derivan del dominio y no habilitan búsqueda personal.

### Exclusiones y frontera con etapas posteriores

Quedan fuera RF-031/lista de espera global, activación operativa de notificaciones, correo real, Redis/escalabilidad SPEC-009, balanceo/despliegue SPEC-010, DNI SPEC-011, IA SPEC-012, operación de remitentes, historia clínica, diagnósticos, decisiones clínicas, exportación identificable, observabilidad externa, refactorizaciones oportunistas y resolución automática de deuda heredada.

RF-059 se cubre aquí como capacidad funcional verificable de health/readiness y observabilidad segura de una instancia. SPEC-010 conserva sondas de despliegue, monitoreo de infraestructura, alertas, topología y demostración de fallos de infraestructura; no se declara completada. SPEC-009 conserva escalado/consolidación entre instancias. COM-100 es antecedente de señales, no autorización para balanceadores o una segunda instancia.

### Fuentes y trazabilidad

Se consultaron AGENTS.md, Constitución v1.0.0, especificaciones vigentes SPEC-001–007, apartados pertinentes del plan SPEC-001, código citado, esquema de dominio, elegibilidad, permisos semilla y pruebas existentes de health/auditoría como evidencia de capacidades, sin ejecutar esas suites.

Se localizaron y leyeron directamente originales en `C:/Users/USUARIO/Desktop/Hospital/hra-citas/docs/fuentes/`: D3 `Plan_Versionado_Commits_GitHub_SpecKit_Hospital_Ayacucho_2026_Ampliado.docx` y D4 `Documentacion_Maestra_HRA_Citas_Referencias_IA_Ayacucho_2026_Edicion_1_1.docx`. Se extrajeron en memoria tablas de SPEC-008, RF/RNF y COM sin alterar/copiar originales. Se consultó el inventario histórico `docs/contexto/fuentes-documentales.md`. Las páginas 56/58 proceden de la instrucción recibida; extraer contenido DOCX no acredita renderizar esas páginas. D3 está disponible. Sus propuestas multihospital o de infraestructura no prevalecen sobre Constitución ni autorizan alcance adicional.

| Fuente | Aplicación local | Evidencia futura |
| --- | --- | --- |
| RF-057 P2; COM-087 ocupación, COM-088 citas/cancelaciones | FR-002–005/008; contexto fijo HRA | AC-012–015; SC-001–002 |
| RF-058 P2 | FR-002/006–008/010 | AC-016–019; SC-003/005 |
| RF-059 P1; RNF-014; COM-100 | FR-014/017; frontera SPEC-010 | AC-001–004; SC-006 |
| RF-060 P1 | FR-001/009–011 | AC-009–011; SC-004–005 |
| RF-061 P1; COM-089 cambios de citas, COM-090 cambios de referencia | FR-011–013/015; captura existente y brechas | AC-005–008; SC-007 |
| RN-01–04 capacidad/consistencia; RN-08 transiciones; RN-12 idempotencia | FR-002–007; lectura sin efectos ni duplicación | AC-008/012–018; SC-001–003/009 |
| RN-09 autorización; RN-11 evidencia; RN-19 prueba | FR-001/009–013/017 | AC-004–011/019; SC-004–007 |
| RNF-001 autorización por recurso; RNF-005 DEMO; RNF-035 privacidad desde diseño | FR-001/010–012/015/017 | AC-004/007/010–011/019; SC-005 |
| RNF-018 módulos; RNF-019 contrato vigente; RNF-020 pruebas/revisión | Restricciones heredadas; futuras interfaces preservan contratos/límites, sin diseñarlos en Specify | Revisión de conformidad y controles de etapa técnica; SC-009 |
| RNF-021 logs sin PII; RNF-022 errores/latencia por operación | FR-015–017; sin monitoreo externo | AC-003–004; SC-005/008 |
| RNF-023 teclado; RNF-024 360 px/escritorio; RNF-025 validación accesible | FR-018 | AC-020; SC-010 |
| COM-083 eventos/destinatarios/permisos; COM-091 cálculos/filtros/permisos | Actores, alcance y aceptación | AC-001–020; SC-001–010 |

Los COM son antecedentes de intención/evidencia sin imponer cantidad, secuencia o mensajes de commits. Definir criterios no acredita satisfacción global de RNF ni ejecución de pruebas.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001.** El 100 % de estados, totales y cancelaciones de la muestra coincide con el control al mismo corte. Los cambios aislados de filtro de estado conservan numerador, denominador y tasa general. Cero duplicaciones por replay y cero reclasificaciones de eventos previos por cambios posteriores de especialidad. FR-002–004/008, AC-008/012–013/015.
- **SC-002.** En todos los casos libre/ocupado/retirado/afectado/cero/límite de inicio, D=O+libres, 0≤O≤D y el porcentaje coincide con su definición. D=0 muestra no aplicable. El 100 % de ocupaciones en cupos futuros fuera de D se distingue sin tratarlas como oferta. Variar solo estado o modalidad conserva D, O, libres, porcentaje y conteo separado al mismo corte. FR-005/008, AC-014–015.
- **SC-003.** El 100 % de la cohorte se distribuye en los seis estados sin duplicación; cero intentos inciertos o vínculos incoherentes contados como programación exitosa. Todos los reemplazos preservan unidades referencia/cita/intento. FR-006–008; AC-016–018.
- **SC-004.** El 100 % de archivos aceptados reproduce cifras/filtros/corte revisados y rótulo sintético; cero archivos parciales o de corte diferente anunciados completos. FR-009–011; AC-009–011.
- **SC-005.** Cero accesos fuera de permiso, ámbito o MFA en la matriz negativa, incluidas revocación, paginación y exportación. El 100 % de agregados sintéticos de una unidad de la muestra se entrega cuando la acción está autorizada, sin identificadores ni navegación a expedientes. Cero PII, secretos, identificadores privados o datos clínicos en reportes, archivos y mediciones. Cero campos fuera de la proyección autorizada de auditoría. FR-001/008/010–012/015/017, AC-004/007/010–011/019.
- **SC-006.** En el 100 % de ciclos disponible → persistencia no disponible → recuperada, la comprobación distingue vida y preparación; readiness refleja cada cambio en la siguiente comprobación, que termina en máximo 5 segundos. Health no falla solo por perder persistencia. Es un criterio de aceptación ratificado pendiente de verificación. FR-014; AC-001–002.
- **SC-007.** El 100 % de cambios sensibles consolidados de la muestra y accesos protegidos nuevos tiene evidencia RN-11 con correlación válida. Cero éxitos ficticios por rollback, todas las acciones vigentes de referencias/notificaciones seleccionables y cero mutaciones de auditoría aceptadas. FR-011–013/017; AC-005–008/011.
- **SC-008.** Para secuencia controlada de éxitos/conflictos/denegaciones/fallos, volumen, fallos técnicos y distribución de tiempos coinciden con observación independiente por operación/ventana; cero conflictos de negocio clasificados como fallo técnico. Ventanas vacías/reinicios se identifican. FR-015–017; AC-003–004.
- **SC-009.** Todas las consultas/exportaciones conservan estados, vínculos, cupos y resultados de negocio; cero reservas, conciliaciones, envíos reales o transiciones provocados por reportes. Solo se añade evidencia de acceso requerida. FR-002/006–007/011/014; AC-008/012–018.
- **SC-010.** El 100 % de recorridos de consulta/filtros/paginación/exportación se completa por teclado en escritorio y 360 CSS px, con cifras legibles sin gráficos; cero incumplimientos WCAG 2.2 AA detectados por comprobación automatizada y revisión humana, incluido reflujo aplicable a 320 CSS px. FR-018; AC-020.

## Assumptions

- La evaluación utiliza datos sintéticos controlados. Los nuevos permisos se asignan expresamente; reportes agregados no conceden lectura de expedientes ni se infieren de una conformidad asistida personal.
- Se ratifica consultar el estado al corte de la consulta sobre el período de negocio seleccionado, sin reconstrucción histórica de estados o capacidad. Para reproducir el reporte revisado se aplican FR-009 y AC-011.
- Se ratifican el día local actual como selección inicial y CSV como único formato.
- Se ratifica un máximo de cinco segundos para la comprobación de readiness como criterio de aceptación pendiente de verificación.
- Se ratifican las mediciones acotadas a la instancia y ventana observadas y el permiso independiente para soporte. El alcance excluye nuevos roles operativos e infraestructura externa.
- No quedan aclaraciones materiales imprescindibles: fuentes vigentes resuelven estados, privacidad, transporte DEMO y fronteras; contratos y diseño quedan para etapa técnica autorizada posterior.
