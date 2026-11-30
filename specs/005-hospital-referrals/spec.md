# Feature Specification: Recepción y seguimiento administrativo de referencias del HRA

**Feature Branch**: `005-hospital-referrals`

**Created**: 2026-11-29 (America/Lima)

**Status**: Borrador de Specify para revisión y Clarify

**Input**: HRA Citas V2, SPEC-005, objetivo v0.5.0. D4 RF-037–RF-045 y delimitación C01/C02 de U-COM-001. Base integrada `ede58137b915f6c694a077ee0b477dbf4b679786`.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Registrar y localizar una referencia recibida (Priority: P1)

Como personal autorizado del HRA, quiero registrar una referencia ficticia y encontrarla en la bandeja receptora para iniciar su seguimiento administrativo.

**Why this priority**: Establece la identidad del trámite y su ámbito receptor.

**Independent Test**: Registrar una solicitud sintética y recuperarla en la bandeja autorizada sin requerir una decisión, cita o usuario externo.

**Acceptance Scenarios**:

1. **AC-001.** Dado personal HRA con sesión, MFA y permiso vigentes, cuando registra una solicitud ficticia con origen descriptivo, destino HRA, paciente sintético identificado y datos mínimos válidos, se crea una referencia identificable, rotulada como simulada, con evidencia de recepción.
2. **AC-002.** Si falta origen, destino o paciente, el destino pretende ser otro establecimiento o se detecta información real o ajena a la DEMO, se rechaza el registro sin crear referencia ni copiar el contenido rechazado al error o la bitácora.
3. **AC-003.** Al listar por estado u origen descriptivo con paginación, el personal autorizado ve únicamente referencias de su ámbito HRA. Un filtro, una página adicional o un enlace directo no amplían permisos.
4. **AC-004.** Un reintento equivalente autorizado devuelve el resultado original sin duplicar la referencia ni el evento de éxito. Una solicitud con contenido distinto presentada como el mismo intento se rechaza. Un posible duplicado de negocio se distingue del reintento y se tramita según la política pendiente.

### User Story 2 - Observar, corregir y reevaluar una referencia (Priority: P1)

Como personal autorizado del HRA, quiero observar un trámite, incorporar la corrección recibida y decidir sobre la información vigente, preservando la historia.

**Why this priority**: Permite tramitar expedientes incompletos y atribuir cada acción a quien la ejecutó.

**Independent Test**: Usar una referencia sintética en evaluación y recorrer observación, corrección, reenvío y decisión con personal HRA.

**Acceptance Scenarios**:

1. **AC-005.** Una observación autorizada sobre una referencia evaluable exige motivo administrativo. Sin motivo se rechaza sin cambiar el estado. Con motivo, la historia conserva fecha, actor y transición.
2. **AC-006.** Personal HRA con permiso de corrección registra la información recibida y su procedencia administrativa sobre una referencia observada. Al reenviarla vuelve a evaluación y siguen consultables la observación y la corrección, en orden.
3. **AC-007.** Personal HRA con permiso de decisión vigente puede aceptar o rechazar una referencia evaluable. El rechazo consigna motivo administrativo. Aceptar no programa cita ni crea cupo.
4. **AC-008.** Una identidad limitada a recepción, corrección o lectura, sin permiso de decisión, no puede aprobar ni rechazar. La condición de remitente tampoco concede acceso ni permiso.
5. **AC-009.** Si compiten dos decisiones incompatibles o la versión evaluada queda obsoleta, solo se consolida una transición válida. Si se retira el permiso antes de consolidar o recuperar un resultado, se deniega la operación.
6. **AC-010.** Si falla la evidencia obligatoria de una transición, el cambio no se consolida. Un intento denegado o fallido conserva evidencia permitida conforme a SPEC-001, sin presentarse como éxito.

### User Story 3 - Consultar el estado propio (Priority: P1)

Como paciente titular, quiero saber en qué estado está mi referencia de prueba y si existe una cita asociada confirmada.

**Why this priority**: Permite seguir el trámite con una cuenta propia sin consultar expedientes internos.

**Independent Test**: Dos pacientes sintéticos vinculados consultan expedientes distintos. Se comprueba titularidad y se distingue aceptación de programación efectiva.

**Acceptance Scenarios**:

1. **AC-011.** Un titular autenticado y habilitado, con vínculo vigente al registro sintético, ve el estado de su referencia y su cita asociada cuando esté confirmada. La vista usa lenguaje administrativo y señala la naturaleza simulada.
2. **AC-012.** Un paciente ajeno, sin vínculo válido o sin sesión no obtiene datos de la referencia por búsqueda, enlace o identificador. La respuesta no revela la existencia del expediente a quien carece de acceso.
3. **AC-013.** Una referencia aceptada sin cupo o sin programación muestra que la cita aún no está confirmada. La proyección propia omite notas internas y datos de terceros.

### User Story 4 - Programar expresamente una cita asociada (Priority: P2)

Como personal HRA autorizado para programar, quiero relacionar una referencia aceptada con una cita válida sin crear capacidad ni perder las garantías del flujo de citas.

**Why this priority**: Conecta el trámite con atención programada después de validar las condiciones de SPEC-004.

**Independent Test**: Partir de una referencia aceptada y una oferta sintética HRA, ejercer programación explícita y repetir con cupo no elegible.

**Acceptance Scenarios**:

1. **AC-014.** La programación expresa con permiso vigente, titular y destino concordantes, condiciones de SPEC-004 satisfechas y cupo elegible relaciona la referencia con una cita confirmada y su ticket. Se conserva la identidad y trazabilidad de ambos trámites.
2. **AC-015.** Una referencia no aceptada, un titular incompatible o un cupo inválido, vencido o agotado impiden confirmar. La aceptación previa permanece y no aparece un vínculo ficticio.
3. **AC-016.** Bajo contienda o reintento incierto, se conserva la exclusión de cupo de SPEC-004. Se verifica el resultado previo antes de repetir. Si consta una cita confirmada pero el vínculo aún no es verificable, se conserva la cita y su ticket, se muestra la asociación como pendiente y se recupera el resultado sin volver a reservar. La recuperación no duplica cita, vínculo, ticket ni auditoría.
4. **AC-017.** Al reprogramar o cancelar una cita asociada se preserva su historial. El seguimiento distingue la situación real de la cita. El cambio no resuelve por sí mismo la referencia ni crea una contrarreferencia.

### User Story 5 - Registrar el retorno y cierre de prueba (Priority: P2)

Como personal HRA autorizado, quiero registrar una contrarreferencia de prueba para documentar el seguimiento y el cierre administrativo.

**Why this priority**: Completa el expediente sintético sin asumir un acto clínico o un envío oficial.

**Independent Test**: Con una referencia aceptada que cumple las condiciones de cierre que se ratifiquen, comprobar retorno registrado, historial y denegación sin permiso o sin precondiciones.

**Acceptance Scenarios**:

1. **AC-018.** Cuando se cumplen las condiciones de retorno y cierre, el personal con permiso registra una contrarreferencia ficticia vinculada a la referencia y deja evidencia del resultado y del cierre administrativo que corresponda.
2. **AC-019.** Una acción sin permiso, con precondiciones incumplidas o repetida de forma incompatible no cambia el seguimiento. Registrar el retorno no transmite datos fuera del HRA ni genera un documento clínico.

### User Story 6 - Reconocer y usar el recorrido simulado (Priority: P1)

Como titular o personal HRA, quiero distinguir una referencia de prueba y poder completar el recorrido con teclado y tecnologías de asistencia.

**Why this priority**: Reduce la confusión con REFCON y permite utilizar los trámites esenciales de la DEMO.

**Independent Test**: Revisar bandeja, detalle, formularios y seguimiento propio con contenido sintético. Si existe una exportación aplicable autorizada, verificar también su resultado.

**Acceptance Scenarios**:

1. **AC-020.** En las pantallas de referencia y contrarreferencia, y en cada exportación aplicable autorizada, el rótulo textual informa «Referencia simulada — no es REFCON oficial» o su equivalente inequívoco para la contrarreferencia. El rótulo se entiende sin color.
2. **AC-021.** Los recorridos esenciales funcionan por teclado en escritorio y a 360 CSS px. Los controles tienen nombre accesible, foco visible y orden útil. El lector anuncia estados, validaciones y resultados relevantes. El reflujo se comprueba a 320 CSS px conforme al criterio aplicable de WCAG 2.2 AA.
3. **AC-022.** El recorrido de prueba puede completarse con datos sintéticos y las capacidades locales integradas, sin intercambiar expedientes ni requerir servicios oficiales o proveedores reales.

### Edge Cases

- Reenvío sin corrección verificable, observación sin motivo y decisión sobre una revisión anterior.
- Origen inválido o no reconocido, datos de identidad inconsistentes y posible duplicado de negocio. Conservar trazabilidad del origen sin crear cuentas externas ni fusionar por similitud.
- Revocación o sesión vencida antes de consolidar o recuperar un resultado, paginación con filtro alterado e intento de acceso directo por un tercero.
- Aceptación sin disponibilidad, cupo que deja de ser elegible, respuesta perdida al programar y recuperación de resultado pendiente. Mostrar solo hechos confirmados.
- Cita asociada cancelada, movida, atendida o con inasistencia. El historial de la cita se conserva y ninguna de esas transiciones implica por sí sola un cierre.
- Fallo de auditoría, retorno concurrente y proyección o exportación que incluiría datos internos o perdería el rótulo.

## Requirements *(mandatory)*

### Functional Requirements

| Local | D4 | Obligación verificable | Aceptación |
| --- | --- | --- | --- |
| FR-001 | RF-037 P1 | Registrar la recepción ficticia por personal HRA autorizado. Validar origen descriptivo, destino HRA, paciente sintético identificado y datos administrativos mínimos. | AC-001–002, AC-004 |
| FR-002 | RF-038 P1 | Ofrecer bandeja receptora paginada con estado y origen como filtros, restringida por institución, permiso y objeto. | AC-003, AC-008 |
| FR-003 | RF-039 P1 | Observar una referencia evaluable con motivo administrativo obligatorio e historia atribuible. | AC-005, AC-010 |
| FR-004 | RF-040 P1 | Incorporar información corregida recibida por el HRA y reenviar la misma referencia a evaluación, conservando motivo, procedencia e historia. | AC-006, AC-009 |
| FR-005 | RF-041 P1 | Permitir decisiones administrativas válidas de aceptación o rechazo únicamente con permiso de decisión. Registrar motivo de rechazo y separar aceptación de cualquier reserva. | AC-007–010 |
| FR-006 | RF-042 P1 | Mostrar al titular habilitado el estado propio y, si existe, la cita vinculada confirmada. Aplicar autorización por objeto y proyección mínima. | AC-011–013 |
| FR-007 | RF-043 P2 | Programar expresamente una cita asociada a una referencia aceptada, con cupo real vigente y concordancia entre titular, destino y atención autorizada. Conservar las garantías y estados de SPEC-004, incluso ante resultado incierto. | AC-014–017 |
| FR-008 | RF-044 P2 | Registrar contrarreferencia de prueba y documentar el seguimiento y cierre administrativo que corresponda, con permisos, condiciones y trazabilidad. | AC-018–019 |
| FR-009 | RF-045 P1 | Distinguir de REFCON las referencias simuladas en UI y, si existe, en toda exportación aplicable autorizada. RF-045 condiciona el rotulado y no autoriza una capacidad de exportar adicional. | AC-001, AC-011, AC-020 |
| FR-010 | RN-08, RN-11; Constitución IV | Validar estado y autorización vigentes antes de modificar o devolver un resultado previamente consolidado. Conservar evidencia de actor, objeto, acción, fecha, resultado y correlación. Consolidar juntos el efecto sensible y su evidencia de éxito. | AC-004–010, AC-016, AC-019 |
| FR-011 | RN-06, RN-19–20; C01/C02 | Mantener el recorrido administrativo y sintético, con validación accesible y sin identidad operativa para el remitente ni dependencia de proveedores reales. | AC-002, AC-008, AC-020–022 |

### Estados, transiciones y permisos

Son **estados funcionales del borrador**. La forma de ingreso a evaluación y las reglas de cierre quedan sujetas a Clarify. Cita, expediente de referencia y evidencia de contrarreferencia conservan historias diferenciadas.

| Estado inicial | Acción permitida | Estado resultante | Condición de autorización |
| --- | --- | --- | --- |
| Sin expediente | Registrar recepción | Recibida | Personal HRA con permiso de registro y datos mínimos válidos. |
| Recibida | Pasar a evaluación | En evaluación | Trámite bajo responsabilidad HRA. La modalidad de ingreso a evaluación está pendiente. |
| En evaluación | Observar | Observada | Permiso de observar y motivo administrativo. |
| Observada | Incorporar corrección y reenviar | En evaluación | Permiso de corrección y reenvío, procedencia y versión vigente. |
| En evaluación | Aceptar o rechazar | Aceptada o Rechazada | Permiso de decisión, versión vigente y motivo de rechazo. |
| Aceptada | Programar cita asociada | Aceptada | Permiso de programación, acción expresa y condiciones de SPEC-004. |
| Aceptada | Registrar retorno y efectuar cierre aplicable | Cerrada al consolidar el cierre; de otro modo conserva aceptación | Permiso propio y precondiciones que se ratifiquen. |

Las transiciones se limitan a las consignadas para este borrador. Rechazada y Cerrada quedan en solo lectura dentro del alcance descrito. El paciente titular lee su proyección, el personal HRA actúa con permisos por acción y MFA vigente, y la fiscalización reutiliza los permisos de auditoría existentes. El origen descriptivo no confiere identidad operativa. Una asignación de permisos en especificaciones anteriores no concede por sí sola permisos de referencia.

### Non-functional Requirements

| Local | Fuente D4 o superior | Condición verificable |
| --- | --- | --- |
| NFR-001 | RNF-001–004; Constitución IV | Cero accesos por objeto no autorizado en casos negativos. Reusar autenticación, MFA y controles de abuso para acciones sensibles. El exceso se rechaza según la política aplicable. Conservar manejo seguro de credenciales y ausencia de secretos en código y CI. |
| NFR-002 | RNF-005, RNF-021, RNF-035; RN-09, RN-19 | Exclusivamente datos sintéticos. Revisar proyecciones, capturas, errores, trazas y exportaciones aplicables para excluir datos reales, secretos y datos ajenos. |
| NFR-003 | RNF-010, RNF-013; RN-08, RN-11; Constitución II y IV | Cero dobles transiciones, vínculos inválidos, ocupaciones duplicadas o cambios sensibles sin evidencia bajo concurrencia, reintentos y fallos. Retener el objetivo heredado de al menos 100 solicitudes elegibles sobre un cupo compartido cuando se evalúe el nuevo recorrido referido. |
| NFR-004 | RNF-012, RNF-022 | Paginación sobre 100 000 filas sintéticas para la bandeja, con orden estable para un conjunto fijo y permiso aplicado a cada página. Medir errores y latencia por operación sin datos personales. |
| NFR-005 | RNF-023–025; Constitución VI | WCAG 2.2 AA en recorridos esenciales. Evaluar manual y automáticamente teclado, foco, contraste, lectura de estados y errores asociados a campos en escritorio y a 360 CSS px. Comprobar también el reflujo a 320 CSS px. |
| NFR-006 | RNF-018–020, RNF-026, RNF-029; Constitución III y VI | Mantener modularidad, contrato verificable, comprobaciones obligatorias en CI y recorrido reproducible desde Windows. La entrega técnica conserva regresiones de SPEC-001–004. |
| NFR-007 | RNF-009, RN-20 y delimitación D4 | Preservar el objetivo de reserva p95 < 1 500 ms bajo el perfil base de D4 y medirlo por separado de contienda artificial. La DEMO debe poder completar sus recorridos de referencias sin proveedor externo real. |

Los requisitos de disponibilidad, recuperación, despliegue y publicación del producto permanecen en sus frentes rectores. La consulta de DNI real, el chat, la notificación externa y la integración clínica quedan fuera de este incremento.

### Key Entities *(include if feature involves data)*

- **Referencia simulada**. Trámite estable con origen descriptivo, destino HRA, paciente sintético identificado, datos administrativos y estado vigente.
- **Origen remitente**. Identificación mínima del establecimiento que figura en la información recibida. Sirve para procedencia y filtros de la bandeja HRA.
- **Historial administrativo**. Cadena de recepción, observaciones, correcciones, reenvíos, decisiones, retornos y cierres que preserva secuencia y atribución.
- **Relación referencia–cita**. Asociación verificable entre una referencia aceptada y una cita de SPEC-004 para su titular. Conserva historial y distingue programación de resolución administrativa.
- **Contrarreferencia de prueba**. Constancia de retorno o cierre administrativo correspondiente, vinculada al expediente ficticio.
- **Titular y personal HRA**. Sujetos y vínculos existentes en SPEC-001. Los permisos y el ámbito determinan la proyección y las operaciones autorizadas.

### Trazabilidad histórica y futura validación

D3, capítulo 1 y §3.1, conserva el hito v0.5.0 y SPEC-005. La asignación de D4 se recoge en su anexo A, bloque de referencias, y en su mapa de especificaciones. Los IDs y objetivos de validación se preservan.

| Antecedente | Adaptación bajo U-COM-001/C01–C02 |
| --- | --- |
| D3 v0.5.0, SPEC-005 y COM-060/063/064/069–070; D4 §2.3 UC-07–09, HU-006/007 y anexos E/I | La evidencia de origen tiene valor descriptivo. La recepción, corrección, reevaluación y bandeja pertenecen al HRA. La separación histórica entre origen y destino se comprueba por permiso, institución y objeto. La bandeja de origen se conserva como antecedente de COM-063; su necesidad de búsqueda se cubre con filtro descriptivo en la única bandeja HRA. |
| UT-09, motivo de observación | AC-005 y AC-010 comprueban motivo obligatorio, historia y ausencia de cambio al fallar. |
| UT-10, aceptación independiente de cita | AC-007 y AC-013 comprueban aceptación sin cita ni cupo nuevos. |
| UT-11, permiso de origen insuficiente para aprobar | AC-008–009 y AC-012 preservan la negativa con cuenta HRA limitada y accesos fuera de ámbito. La prueba no requiere crear un operador externo. |
| E2E-07, referencia visible en destino | AC-001–003 comprueban registro por personal HRA autorizado de información ficticia recibida de un origen descriptivo, y visibilidad únicamente en la bandeja receptora autorizada. |
| E2E-08, observación y corrección con historia | AC-005–006 comprueban observación HRA y corrección recibida incorporada por personal HRA autorizado, con ambas acciones en el historial. |
| E2E-09, aceptación, visibilidad y cita solo si se programa | AC-007, AC-011–016 comprueban aceptación, consulta del titular, aislamiento y programación expresa cuando hay un cupo válido. |

PRC-010–012 y VAL-PRC-022–029/043–045 son antecedentes de modelado y validación prevista. Estos equivalentes definen objetivos de prueba de SPEC-005; el borrador no acredita su ejecución ni modifica D3, D4 o los registros históricos.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001.** El 100 % de solicitudes válidas de la muestra crea una referencia con origen, destino HRA, paciente e historia. Cero altas inválidas y cero duplicados por reintento equivalente. AC-001–004.
- **SC-002.** El 100 % de observaciones válidas conserva motivo y actor. Cada corrección reenviada preserva observación y procedencia en la misma referencia. Cero transiciones incompatibles consolidadas en las pruebas concurrentes. AC-005–010.
- **SC-003.** Cero expedientes ajenos expuestos, incluso por filtro, paginación o identificador. La totalidad de titulares habilitados de la muestra puede leer su estado mínimo. La bandeja supera la prueba de 100 000 filas sintéticas. AC-003, AC-008, AC-011–013.
- **SC-004.** Cero citas o cupos creados por aceptación. Toda programación exitosa de la muestra presenta vínculo válido y ticket coherente. Cero reservas duplicadas, vínculos ficticios o pérdida de historia bajo contienda, repetición y recuperación. AC-007, AC-013–017.
- **SC-005.** Toda contrarreferencia válida de la muestra conserva referencia, actor, resultado y estado de cierre aplicable. Cero cierres sin condiciones y cero envíos externos. AC-018–019.
- **SC-006.** El 100 % de las pantallas y exportaciones aplicables de la muestra incluye el rótulo inequívoco. Cero datos reales o llamadas obligatorias a proveedores reales en los recorridos de aceptación. AC-020, AC-022.
- **SC-007.** El 100 % de los recorridos esenciales de la muestra se completa por teclado en escritorio y a 360 CSS px, con cero incumplimientos WCAG 2.2 AA detectados en evaluación automatizada y manual. AC-021.

## Assumptions

- La DEMO académica administra exclusivamente el HRA receptor. Quedan fuera el portal externo, la administración de remitentes, REFCON oficial, expedientes clínicos reales, notificaciones externas, diagnósticos y tratamientos. La exportación se evalúa únicamente donde haya una capacidad aplicable autorizada.
- SPEC-001 aporta sesión, MFA, titularidad por vínculo, mínimos de auditoría e idempotencia existentes. SPEC-002 aporta el establecimiento HRA único, especialidades y consultorios. El origen externo se trata como dato descriptivo, sin presumir un catálogo operativo de remitentes.
- SPEC-003 aporta oferta elegible y UUID estable del cupo HRA. SPEC-004 aporta reserva, ticket, autorización, concurrencia e historial de cita. Su modalidad de referencia queda condicionada a que SPEC-005 aporte una referencia aceptada válida. Este borrador no habilita la modalidad ni cambia esos artefactos.
- Se consultaron los DOCX originales de D3 y D4 en `docs/fuentes/`, el registro de decisiones U-COM-001 en `docs/contexto/registro-discrepancias.md` y los antecedentes `flujo-referencias.md`, `estados-transiciones.md`, `escenarios-validacion.md` y `matriz-trazabilidad-procesos.md` del repositorio histórico `hra-citas`. La Constitución y SPEC-001–004 integradas de HRA Citas V2 gobiernan la compatibilidad actual.

### Decisiones para Clarify

1. [NEEDS CLARIFICATION: ¿Qué perfiles HRA pueden registrar, observar, corregir, reenviar, decidir, programar y cerrar, con qué segregación, y cómo pasa Recibida a En evaluación? Definir también el nivel de detalle visible al titular y el motivo exigido al aceptar, si aplica. PEND-PRC-013.]
2. [NEEDS CLARIFICATION: ¿Qué información administrativa mínima y evidencia de procedencia se exigen al registrar o corregir, qué campos pueden rectificarse y cuál es la regla de duplicidad de negocio? PEND-PRC-014/015.]
3. [NEEDS CLARIFICATION: ¿Cuál es la cardinalidad de la asociación con citas, cómo afectan sus cambios al seguimiento y cuándo el retorno de prueba autoriza un cierre, en la misma acción o en otra? PEND-PRC-016/017.]

Mientras se decide, no se presume una concesión operativa, una regla de deduplicación ni un disparador de cierre. Las tres decisiones son condiciones de preparación para Plan.
