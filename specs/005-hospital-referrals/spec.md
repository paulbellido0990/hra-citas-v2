# Feature Specification: Recepción y seguimiento administrativo de referencias del HRA

**Feature Branch**: `005-hospital-referrals`

**Created**: 2026-11-29 (America/Lima)

**Status**: Clarify completado para auditoría documental previa a Plan

**Input**: HRA Citas V2, SPEC-005, objetivo v0.5.0. D4 RF-037–RF-045 y delimitación C01/C02 de U-COM-001. Base integrada `ede58137b915f6c694a077ee0b477dbf4b679786`.

## Clarifications

### Session 2026-11-29

- Q: Para la DEMO, ¿qué separación debe existir entre el personal del HRA que registra o corrige una referencia y quien la acepta o rechaza? → A: `ADMISION_HRA` con permisos separados. Otra persona del HRA, con el permiso correspondiente y MFA vigente, inicia la evaluación, observa o decide sobre la versión registrada o corregida. Quien registró o corrigió la versión evaluada no puede aceptarla ni rechazarla.
- Q: Para la DEMO, ¿qué combinación debe identificar una referencia duplicada al registrarla? → A: Identidad descriptiva del remitente y folio sintético. Un remitente no reutiliza folios en la DEMO. Distintos remitentes pueden usar el mismo folio.
- Q: ¿Qué datos puede corregir el personal del HRA en una referencia observada? → A: Fecha de emisión, servicio solicitado y demás datos administrativos permitidos. Paciente, remitente, folio y destino quedan fijos. Si se detecta un error en esos datos, se conserva el expediente y se impide reenviarlo como corregido.
- Q: ¿Puede el HRA programar otra cita para la misma referencia aceptada después de cancelar la cita asociada? → A: Una sola cita activa por referencia y una sola referencia por cita. Tras una cancelación confirmada, se puede programar expresamente otra cita válida conservando el historial. Reprogramar conserva la identidad de la misma cita.
- Q: ¿En qué condiciones debe el HRA registrar la contrarreferencia de prueba y cerrar administrativamente la referencia? → A: Dos acciones con permisos independientes. Con una cita asociada Atendida o No asistió, `ADMISION_HRA` puede registrar el retorno de prueba y, en una acción posterior, cerrar con motivo. Ante inasistencia, el retorno deja constancia de ese resultado.

**Precisión ratificada durante Implement para la DEMO.** Se autoriza el catálogo mínimo
de motivos por acción. Observación admite información administrativa incompleta y error
de identidad. Corrección admite información administrativa rectificada. Aceptación
consigna requisitos administrativos cumplidos, rechazo consigna requisitos administrativos
incumplidos y cierre consigna seguimiento administrativo completado. El error de
identidad conserva el bloqueo de reenvío ya aprobado. Las opciones son sintéticas y no
representan causales oficiales del HRA.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Registrar y localizar una referencia recibida (Priority: P1)

Como personal autorizado del HRA, quiero registrar una referencia ficticia y encontrarla en la bandeja receptora para iniciar su seguimiento administrativo.

**Why this priority**: Establece la identidad del trámite y su ámbito receptor.

**Independent Test**: Registrar una solicitud sintética y recuperarla en la bandeja autorizada sin requerir una decisión, cita o usuario externo.

**Acceptance Scenarios**:

1. **AC-001.** Dado personal HRA con sesión, MFA y permiso vigentes, cuando registra una solicitud ficticia con origen descriptivo, folio sintético, destino HRA, paciente sintético identificado, fecha de emisión, servicio solicitado y procedencia administrativa, se crea una referencia identificable, rotulada como simulada, con evidencia de recepción.
2. **AC-002.** Si faltan datos mínimos, el destino pretende ser otro establecimiento, el paciente o el remitente no se reconocen en la DEMO o la procedencia sintética no se puede comprobar, se rechaza el registro sin crear referencia ni copiar el contenido rechazado al error o la bitácora.
3. **AC-003.** Al listar por estado u origen descriptivo con paginación, el personal autorizado ve únicamente referencias de su ámbito HRA. Un filtro, una página adicional o un enlace directo no amplían permisos.
4. **AC-004.** Un reintento equivalente autorizado devuelve el resultado original sin duplicar la referencia ni el evento de éxito. Una solicitud con contenido distinto presentada como el mismo intento se rechaza. Con un intento nuevo, el mismo remitente y folio se rechazan como duplicado aunque difieran fecha, paciente o estado del expediente previo. Distintos remitentes pueden usar el mismo folio. Si compiten dos altas de la misma combinación, se consolida una sola.

### User Story 2 - Observar, corregir y reevaluar una referencia (Priority: P1)

Como personal autorizado del HRA, quiero observar un trámite, incorporar la corrección recibida y decidir sobre la información vigente, preservando la historia.

**Why this priority**: Permite tramitar expedientes incompletos y atribuir cada acción a quien la ejecutó.

**Independent Test**: Usar una referencia sintética en evaluación y recorrer observación, corrección, reenvío y decisión con personal HRA.

**Acceptance Scenarios**:

1. **AC-005.** Una referencia Recibida pasa a En evaluación por acción expresa de una persona autorizada distinta de quien registró la versión. Una observación sobre esa versión requiere permiso propio, una persona distinta de quien la preparó y motivo administrativo. Sin motivo se rechaza sin cambiar el estado. Con motivo, la historia conserva fecha, actor y transición.
2. **AC-006.** Personal HRA con permiso de corrección registra la información recibida sobre una referencia observada y consigna el motivo y la procedencia administrativa sintética. Puede rectificar la fecha de emisión, el servicio solicitado y otros datos administrativos permitidos. La corrección conserva la identidad y la versión previa. Si el error afecta al paciente, remitente, folio o destino, se conserva el expediente y se impide reenviarlo como corregido. Para una corrección válida, el reenvío devuelve la referencia a evaluación y siguen consultables la observación y la corrección, en orden.
3. **AC-007.** Una persona de `ADMISION_HRA` con permiso de decisión y MFA vigentes puede aceptar o rechazar una referencia En evaluación solo si es distinta de quien registró o corrigió la versión evaluada. Ambas decisiones consignan motivo administrativo. Aceptar no programa cita ni crea cupo.
4. **AC-008.** La lectura, recepción o corrección no conceden permiso de decisión. Aunque tenga ese permiso, quien registró o corrigió la versión evaluada no puede aceptarla ni rechazarla. La condición de remitente tampoco concede acceso ni permiso.
5. **AC-009.** Si compiten dos decisiones incompatibles o la versión evaluada queda obsoleta, solo se consolida una transición válida. Si se retira el permiso antes de consolidar o recuperar un resultado, se deniega la operación.
6. **AC-010.** Si falla la evidencia obligatoria de una transición, el cambio no se consolida. Un intento denegado o fallido conserva evidencia permitida conforme a SPEC-001, sin presentarse como éxito.

### User Story 3 - Consultar el estado propio (Priority: P1)

Como paciente titular, quiero saber en qué estado está mi referencia de prueba y si existe una cita asociada confirmada.

**Why this priority**: Permite seguir el trámite con una cuenta propia sin consultar expedientes internos.

**Independent Test**: Dos pacientes sintéticos vinculados consultan expedientes distintos. Se comprueba titularidad y se distingue aceptación de programación efectiva.

**Acceptance Scenarios**:

1. **AC-011.** Un titular autenticado y habilitado, con vínculo vigente al registro sintético, ve la identificación de su trámite, el estado administrativo y si tiene una cita asociada confirmada. Cuando existe, puede consultar su propio resumen y ticket conforme a SPEC-004. La vista señala la naturaleza simulada.
2. **AC-012.** Un paciente ajeno, sin vínculo válido o sin sesión no obtiene datos de la referencia por búsqueda, enlace o identificador. La respuesta no revela la existencia del expediente a quien carece de acceso.
3. **AC-013.** Una referencia aceptada sin programación confirmada muestra ese resultado. Si el resultado de programar está pendiente de comprobar, la vista lo distingue de una cita confirmada y de un rechazo. La proyección propia omite notas y motivos internos, datos de terceros e identidad del personal.

### User Story 4 - Programar expresamente una cita asociada (Priority: P2)

Como personal HRA autorizado para programar, quiero relacionar una referencia aceptada con una cita válida sin crear capacidad ni perder las garantías del flujo de citas.

**Why this priority**: Conecta el trámite con atención programada después de validar las condiciones de SPEC-004.

**Independent Test**: Partir de una referencia aceptada y una oferta sintética HRA, ejercer programación explícita y repetir con cupo no elegible.

**Acceptance Scenarios**:

1. **AC-014.** Una referencia Aceptada de la DEMO, del mismo titular y con destino HRA, habilita evaluar la modalidad referida. La confirmación exige una acción expresa de `ADMISION_HRA` con permiso específico de programación referida y MFA vigentes, ámbito comprobado, requisitos aplicables de SPEC-004 y un cupo elegible. Solo se comunica éxito cuando constan la cita confirmada, el vínculo válido y su ticket.
2. **AC-015.** Una referencia que no esté Aceptada o que ya tenga cita activa, un titular incompatible o un cupo inválido, vencido o agotado impiden confirmar una nueva cita. La aceptación previa permanece y no aparece un vínculo ficticio.
3. **AC-016.** La contienda respeta una cita activa por referencia, una referencia por cita y la exclusión de cupo de SPEC-004. Ante un resultado incierto, se conserva una operación pendiente rastreable y se bloquea otra reserva. El HRA debe poder conciliarla con autorización vigente hasta confirmar la cita junto con su vínculo válido o acreditar que la reserva no se consolidó. Una cita ya confirmada y su ticket se conservan, y el vínculo se recupera sin repetir la reserva. Una incidencia sin resolver permanece visible para seguimiento autorizado y bloquea la programación adicional y el cierre. No se duplican cita, asociación, ticket ni auditoría.
4. **AC-017.** Reprogramar conserva la identidad de la cita y del vínculo, sujeta a las reglas de SPEC-004. La cancelación confirmada conserva el vínculo histórico y permite programar expresamente un reemplazo válido mientras la referencia siga Aceptada. Una cita confirmada afectada sigue ocupando la única asociación activa. Atención e inasistencia se reflejan como resultados administrativos de la cita. Ninguno de esos cambios cierra por sí solo la referencia ni crea una contrarreferencia.

### User Story 5 - Registrar el retorno y cierre de prueba (Priority: P2)

Como personal HRA autorizado, quiero registrar una contrarreferencia de prueba para documentar el seguimiento y el cierre administrativo.

**Why this priority**: Completa el expediente sintético sin asumir un acto clínico o un envío oficial.

**Independent Test**: Con una referencia Aceptada y una cita vinculada Atendida o No asistió, comprobar el retorno sin cambio de estado y luego el cierre expreso con motivo. Verificar las negativas de cada acción cuando falte su permiso o una precondición.

**Acceptance Scenarios**:

1. **AC-018.** Dada una referencia Aceptada con asociación verificada y una cita vinculada Atendida o No asistió, `ADMISION_HRA` con MFA y permiso de retorno registra una contrarreferencia de prueba. El registro conserva cita, actor y resultado administrativo, incluida la inasistencia cuando corresponda. La referencia sigue Aceptada. Una acción posterior, con MFA y permiso independiente de cierre, verifica el retorno, el resultado y que no haya una programación o asociación pendiente, exige motivo administrativo y pasa la referencia a Cerrada.
2. **AC-019.** Se deniega el retorno o cierre sin permiso vigente para la acción, sin un resultado Atendida o No asistió verificable o con programación o asociación pendiente. Un cierre sin retorno previo o sin motivo, un intento incompatible o un fallo de evidencia dejan intacto el expediente. Un reintento autorizado y equivalente recupera el resultado sin duplicarlo. Registrar el retorno no transmite datos fuera del HRA ni genera un documento clínico.

### User Story 6 - Reconocer y usar el recorrido simulado (Priority: P1)

Como titular o personal HRA, quiero distinguir una referencia de prueba y poder completar el recorrido con teclado y tecnologías de asistencia.

**Why this priority**: Reduce la confusión con REFCON y permite utilizar los trámites esenciales de la DEMO.

**Independent Test**: Revisar bandeja, detalle, formularios y seguimiento propio con contenido sintético. Si existe una exportación aplicable autorizada, verificar también su resultado.

**Acceptance Scenarios**:

1. **AC-020.** En las pantallas de referencia y contrarreferencia, y en cada exportación aplicable autorizada, el rótulo textual informa «Referencia simulada — no es REFCON oficial» o su equivalente inequívoco para la contrarreferencia. El rótulo se entiende sin color.
2. **AC-021.** Los recorridos esenciales se completan por teclado y son usables en escritorio y a 360 CSS px. Los controles tienen nombre accesible, foco visible y orden útil. El lector anuncia estados, validaciones y resultados relevantes. A 320 CSS px se comprueba específicamente que las vistas aplicables conservan contenido y funcionalidad con el reflujo exigido por WCAG 2.2 AA.
3. **AC-022.** El recorrido de prueba puede completarse con datos sintéticos y las capacidades locales integradas, sin intercambiar expedientes ni requerir servicios oficiales o proveedores reales.

### Edge Cases

- Reenvío sin corrección verificable, observación sin motivo y decisión sobre una revisión anterior.
- Origen inválido o no reconocido, datos de identidad inconsistentes y duplicidad de negocio. Si se detecta un error en el paciente, remitente, folio o destino de una referencia observada, se mantiene su historia y se bloquea el reenvío como corregida. Aplicar la unicidad por remitente y folio sintético, sin fusionar por similitud.
- Revocación o sesión vencida antes de consolidar o recuperar un resultado, paginación con filtro alterado e intento de acceso directo por un tercero.
- Aceptación sin disponibilidad, cupo que deja de ser elegible, respuesta perdida al programar y recuperación de resultado pendiente. Mostrar solo hechos confirmados.
- Cita asociada cancelada, movida, atendida o con inasistencia. El historial de la cita se conserva y ninguna de esas transiciones implica por sí sola un cierre.
- Fallo de auditoría, retorno concurrente y proyección o exportación que incluiría datos internos o perdería el rótulo.

## Requirements *(mandatory)*

### Functional Requirements

| Local | D4 | Obligación verificable | Aceptación |
| --- | --- | --- | --- |
| FR-001 | RF-037 P1 | Registrar la recepción ficticia por personal HRA autorizado. Exigir remitente descriptivo identificado, folio sintético, destino HRA, paciente de la DEMO, fecha de emisión, servicio solicitado y procedencia administrativa de prueba. Rechazar otra alta con el mismo remitente y folio, incluso si cambia el intento. | AC-001–002, AC-004 |
| FR-002 | RF-038 P1 | Ofrecer bandeja receptora paginada con estado y origen como filtros, restringida por institución, permiso y objeto. | AC-003, AC-008 |
| FR-003 | RF-039 P1 | Iniciar la evaluación mediante una acción autorizada y observar la referencia En evaluación mediante un permiso distinto. Ambas acciones respetan la separación respecto de quien preparó la versión. La observación exige motivo administrativo e historia atribuible. | AC-005, AC-010 |
| FR-004 | RF-040 P1 | Incorporar información corregida recibida por el HRA sobre la fecha de emisión, el servicio solicitado y otros datos administrativos permitidos. Mantener fijos paciente, remitente, folio y destino. Bloquear el reenvío como corregido si se detecta un error en esos datos. Conservar identidad, revisión anterior, campos afectados, motivo, fuente sintética, fecha de recepción de la corrección y actor HRA. | AC-006, AC-009 |
| FR-005 | RF-041 P1 | Permitir aceptación o rechazo administrativo con permiso de decisión y MFA vigentes por una persona distinta de quien registró o corrigió la versión evaluada. Registrar el motivo administrativo de cada decisión y separar aceptación de cualquier reserva. | AC-007–010 |
| FR-006 | RF-042 P1 | Mostrar al titular habilitado la identificación, estado administrativo y situación de programación de su trámite. Si consta una cita vinculada confirmada, permitir su consulta propia según SPEC-004. Excluir motivos y notas internas, identidad laboral y datos ajenos. | AC-011–013 |
| FR-007 | RF-043 P2 | Programar expresamente con permiso propio de `ADMISION_HRA` y MFA una cita referida en cupo válido para una referencia Aceptada, el mismo titular y destino HRA. Mantener una cita activa por referencia y una referencia por cita. Admitir reemplazo solo tras cancelación confirmada. Reconciliar resultados pendientes antes de otro intento y conservar garantías de SPEC-004. | AC-014–017 |
| FR-008 | RF-044 P2 | Registrar el retorno administrativo de una referencia Aceptada con cita vinculada Atendida o No asistió. Cerrar después por acción expresa, con retorno previo, motivo y sin programación o conciliación pendiente. Cada acción exige MFA, permiso propio de `ADMISION_HRA`, integridad y trazabilidad. | AC-018–019 |
| FR-009 | RF-045 P1 | Distinguir de REFCON las referencias simuladas en UI y, si existe, en toda exportación aplicable autorizada. RF-045 condiciona el rotulado y no autoriza una capacidad de exportar adicional. | AC-001, AC-011, AC-020 |
| FR-010 | RN-08, RN-11; Constitución IV | Validar estado y autorización vigentes antes de modificar o devolver un resultado previamente consolidado. Conservar evidencia de actor, objeto, acción, fecha, resultado y correlación. Consolidar juntos el efecto sensible y su evidencia de éxito. | AC-004–010, AC-016, AC-019 |
| FR-011 | RN-06, RN-19–20; C01/C02 | Mantener el recorrido administrativo y sintético, con validación accesible y sin identidad operativa para el remitente ni dependencia de proveedores reales. | AC-002, AC-008, AC-020–022 |

### Estados, transiciones y permisos

Cita, referencia y contrarreferencia conservan historias diferenciadas. El retorno de prueba es un registro del trámite y la acción posterior de cierre cambia el estado de la referencia.

| Estado inicial | Acción permitida | Estado resultante | Condición de autorización |
| --- | --- | --- | --- |
| Sin expediente | Registrar recepción | Recibida | Personal HRA con permiso de registro y datos mínimos válidos. |
| Recibida | Iniciar evaluación expresamente | En evaluación | Permiso de iniciar evaluación y persona distinta de quien preparó la versión. |
| En evaluación | Observar | Observada | Permiso de observar, persona distinta de quien preparó la versión y motivo administrativo. |
| Observada | Incorporar corrección y reenviar | En evaluación | Permisos de corrección y de reenvío, procedencia y versión vigente. El reenvío exige una corrección válida y datos de identidad sin errores detectados. Volver a la bandeja de evaluación no otorga permiso para observar ni decidir sobre la propia corrección. |
| En evaluación | Aceptar o rechazar | Aceptada o Rechazada | Permiso de decisión, persona distinta de quien preparó la versión, versión vigente y motivo administrativo. |
| Aceptada | Programar cita referida asociada | Aceptada | Permiso específico de programación referida de `ADMISION_HRA`, MFA, acción expresa, una sola cita activa y condiciones de SPEC-004. |
| Aceptada | Registrar retorno de prueba | Aceptada | Permiso de retorno y MFA. Asociación válida, cita vinculada Atendida o No asistió y ninguna programación o asociación pendiente. |
| Aceptada | Cerrar expresamente | Cerrada | Permiso independiente de cierre y MFA. Retorno previo, motivo administrativo y ninguna programación o asociación pendiente. |

Las transiciones se limitan a las consignadas en la tabla. Rechazada y Cerrada quedan en solo lectura. `PACIENTE` consulta únicamente su proyección propia con vínculo vigente. `ADMIN_SEGURIDAD` conserva la fiscalización por los permisos de auditoría existentes. `ADMISION_HRA` requiere permiso explícito para cada acción, incluida la lectura laboral, el registro, el inicio de evaluación, la observación, la corrección, el reenvío, la decisión, la programación referida, el retorno y el cierre. Se comprueban el alcance del objeto y el MFA vigente, y la versión cuando corresponda. Dos personas distintas preparan y evalúan la versión, incluso si ambas tienen los permisos de preparación y evaluación. Retorno y cierre exigen acciones y permisos independientes. El origen descriptivo no confiere identidad operativa. Los permisos de especificaciones anteriores no conceden por sí solos permisos de referencia.

Son obligatorios el motivo de observación, de corrección, de aceptación o rechazo y de cierre, además de las justificaciones de cita ya exigidas por SPEC-004. El expediente laboral conserva los motivos con autorización de lectura. El paciente recibe el estado y el resultado administrativo mínimo de la programación.

### Non-functional Requirements

| Local | Fuente D4 o superior | Condición verificable |
| --- | --- | --- |
| NFR-001 | RNF-001–004; Constitución IV | Cero accesos por objeto no autorizado en casos negativos. Reusar autenticación, MFA y controles de abuso para acciones sensibles. El exceso se rechaza según la política aplicable. Conservar manejo seguro de credenciales y ausencia de secretos en código y CI. |
| NFR-002 | RNF-005, RNF-021, RNF-035; RN-09, RN-19 | Limitar el flujo a registros, orígenes y fuentes de prueba controlados. Validar la pertenencia de valores identificativos a la DEMO, limitar entradas a datos administrativos e impedir adjuntos de expedientes. Rechazar entradas sin procedencia verificable y revisar proyecciones, capturas, errores, trazas y exportaciones aplicables. Estos controles comprueban pertenencia y procedencia dentro del conjunto de prueba. |
| NFR-003 | RNF-010, RNF-013; RN-08, RN-11; Constitución II y IV | Cero dobles transiciones, vínculos inválidos, ocupaciones duplicadas o cambios sensibles sin evidencia bajo concurrencia, reintentos y fallos. Retener el objetivo heredado de al menos 100 solicitudes elegibles sobre un cupo compartido cuando se evalúe el nuevo recorrido referido. |
| NFR-004 | RNF-012, RNF-022 | Paginación sobre 100 000 filas sintéticas para la bandeja, con orden estable para un conjunto fijo y permiso aplicado a cada página. Medir errores y latencia por operación sin datos personales. |
| NFR-005 | RNF-023–025; Constitución VI | WCAG 2.2 AA en recorridos esenciales mediante comprobaciones automatizadas y revisión humana de teclado, foco, contraste, lectura de estados y errores asociados a campos en escritorio y a 360 CSS px. A 320 CSS px se verifica el reflujo de las vistas aplicables, como comprobación específica del criterio 1.4.10. |
| NFR-006 | RNF-018–020, RNF-026, RNF-029; Constitución III y VI | Mantener modularidad, contrato verificable, comprobaciones obligatorias en CI y recorrido reproducible desde Windows. La entrega técnica conserva regresiones de SPEC-001–004. |
| NFR-007 | RNF-009, RN-20 y delimitación D4 | Preservar el objetivo de reserva p95 < 1 500 ms bajo el perfil base de D4 y medirlo por separado de contienda artificial. La DEMO debe poder completar sus recorridos de referencias sin proveedor externo real. |

Los requisitos de disponibilidad, recuperación, despliegue y publicación del producto permanecen en sus frentes rectores. La consulta de DNI real, el chat, la notificación externa y la integración clínica quedan fuera de este incremento.

### Key Entities *(include if feature involves data)*

- **Referencia simulada**. Trámite con identidad interna estable, origen descriptivo, folio sintético, destino HRA, paciente de la DEMO, fecha de emisión, servicio y estado vigente. Remitente y folio identifican la duplicidad de negocio.
- **Origen remitente**. Identificador estable y denominación descriptiva en el conjunto controlado de orígenes de la DEMO. Sirve para procedencia y filtros de la bandeja HRA. La denominación histórica se conserva aunque cambie la etiqueta descriptiva.
- **Historial administrativo**. Cadena de recepción, observaciones, correcciones, reenvíos, decisiones, retornos y cierres que preserva secuencia, versiones, procedencia y atribución.
- **Relación referencia–cita**. Asociación verificable entre una referencia aceptada y una cita de SPEC-004 para su titular. Una cita pertenece a una sola referencia y una referencia puede conservar citas históricas con un máximo de una activa. Un resultado pendiente impide volver a reservar hasta su conciliación.
- **Contrarreferencia de prueba**. Constancia administrativa del retorno vinculada al expediente ficticio y a la cita Atendida o No asistió. La acción de cierre posterior tiene su propia atribución y motivo.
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

- **SC-001.** El 100 % de solicitudes válidas y distintas de la muestra crea una referencia con origen, destino HRA, paciente e historia. Cero altas inválidas, cero duplicados por reintento equivalente y cero segundas altas por remitente y folio, incluso bajo concurrencia. AC-001–004.
- **SC-002.** El 100 % de observaciones válidas conserva motivo y actor. Cada corrección reenviada preserva observación y procedencia en la misma referencia. Cero transiciones incompatibles consolidadas en las pruebas concurrentes. AC-005–010.
- **SC-003.** Cero expedientes ajenos expuestos, incluso por filtro, paginación o identificador. La totalidad de titulares habilitados de la muestra puede leer su estado mínimo. La bandeja supera la prueba de 100 000 filas sintéticas. AC-003, AC-008, AC-011–013.
- **SC-004.** Cero citas o cupos creados por aceptación. Toda programación exitosa de la muestra presenta vínculo válido y ticket coherente. Cero expedientes con más de una cita activa, citas vinculadas a más de una referencia, reservas repetidas por incertidumbre ni asociaciones inconsistentes dadas por resueltas. El reemplazo tras cancelación conserva la cita anterior. AC-007, AC-013–017.
- **SC-005.** El 100 % de los retornos válidos conserva referencia, cita, actor y resultado administrativo registrado. El 100 % de los cierres válidos tiene retorno previo, motivo y evidencia de la acción posterior. Cero cierres automáticos, cierres con conciliación pendiente y envíos externos. AC-018–019.
- **SC-006.** El 100 % de las pantallas y exportaciones aplicables de la muestra incluye el rótulo inequívoco. Cero datos reales o llamadas obligatorias a proveedores reales en los recorridos de aceptación. AC-020, AC-022.
- **SC-007.** El 100 % de los recorridos esenciales de la muestra se completa por teclado en escritorio y a 360 CSS px. El 100 % de las vistas aplicables de la muestra satisface la comprobación de reflujo a 320 CSS px. Cero incumplimientos WCAG 2.2 AA detectados mediante la evaluación automatizada y la revisión humana definidas en NFR-005. AC-021.

## Assumptions

- La DEMO académica administra exclusivamente el HRA receptor. Quedan fuera el portal externo, la administración de remitentes, REFCON oficial, expedientes clínicos reales, notificaciones externas, diagnósticos y tratamientos. La exportación se evalúa únicamente donde haya una capacidad aplicable autorizada.
- SPEC-001 aporta sesión, MFA, titularidad por vínculo, mínimos de auditoría e idempotencia existentes. SPEC-002 aporta el establecimiento HRA único, especialidades y consultorios. El origen externo se trata como dato descriptivo, sin presumir un catálogo operativo de remitentes.
- SPEC-003 aporta oferta elegible y UUID estable del cupo HRA. SPEC-004 aporta reserva, ticket, autorización, concurrencia e historial de cita. Su modalidad de referencia queda condicionada a que SPEC-005 aporte una referencia aceptada válida. Este borrador no habilita la modalidad ni cambia esos artefactos.
- Se consultaron los DOCX originales de D3 y D4 en `docs/fuentes/`, el registro de decisiones U-COM-001 en `docs/contexto/registro-discrepancias.md` y los antecedentes `flujo-referencias.md`, `estados-transiciones.md`, `escenarios-validacion.md` y `matriz-trazabilidad-procesos.md` del repositorio histórico `hra-citas`. La Constitución y SPEC-001–004 integradas de HRA Citas V2 gobiernan la compatibilidad actual.

Las aclaraciones resuelven PEND-PRC-013–017 para la DEMO de SPEC-005. La conciliación de AC-016 aplica la parte pertinente de PEND-PRC-019. El diseño técnico de la conciliación se define en Plan.
