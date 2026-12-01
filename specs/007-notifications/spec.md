# Feature Specification: Notificaciones administrativas consentidas del HRA

**Feature Branch**: `007-notifications`

**Created**: 2026-12-01 (America/Lima)

**Status**: Specify completado — Q1:A, Q2:A y Q3:A ratificadas el 2026-12-01; listo para Plan, sin ejecutarlo

**Input**: SPEC-007: avisos administrativos de citas del HRA mediante correo sintético verificado, consentimiento explícito, privacidad, confiabilidad y trazabilidad. Base integrada auditada `2d101515df3eee79c36db44aa2cdc672d70cfe73` (merge PR #24, SPEC-006). D4 edición 1.1 según extractos del auditor: RF-056 P2 (p. 56), RF-015 P2 (p. 54), RF-031 P2 (p. 55), RN-15 (p. 13), COM-083–086 y COM-092 (p. 69).

## Clarifications

### Session 2026-12-01

- **Q1: A, ratificada.** RF-031 se difiere expresamente fuera de SPEC-007 y se conserva como requisito funcional pendiente del proyecto. No se declara satisfecho ni se elimina; su etapa futura requiere ratificación posterior. No se habilitan lista de espera ni avisos de cupo liberado.
- **Q2: A, ratificada.** Se autorizan confirmaciones, recordatorios, reprogramaciones, afectaciones y cancelaciones para el titular consentido exclusivamente. Correo genérico con tipo de novedad y acceso al portal autenticado, sin especialidad, horario ni identificadores de expediente. Personal autorizado con MFA ve solo estado operativo, tiempos, correlación y causas normalizadas; sin copia del correo ni contenido privado.
- **Q3: A, ratificada.** Un recordatorio a T−24 h, con ventana [T−24 h, T−2 h). Reservas o cambios consolidados con menos de 24 h de antelación no generan un nuevo recordatorio. Confirmaciones y novedades inmediatas expiran a las 24 h del evento o al inicio previsto, lo primero; cancelación usa el inicio de la cita cancelada. T es el inicio de la asignación vigente, con referencia America/Lima. Exactamente 24 h de antelación es elegible; exactamente T−2 h ya está fuera de ventana.

- **Transporte B, ratificado tras la investigación 58af4ec.** El usuario aprueba FR-001, US1, AC-010 y AC-020 propuestos: captura final DEMO transaccional de sobre y correo íntegro en PostgreSQL, sin SMTP/relay/importación posterior a Mailpit, sin bandeja del paciente y sin modificar autenticación. RF-056 y COM-085 conservan trazabilidad histórica con cobertura limitada a esta modalidad académica; no equivale a entrega externa, recepción o lectura ni implica aprobación del docente o del HRA. SC-001 se conserva literalmente. Una futura entrega SMTP administrativa requiere autorización y reevaluación fuera de SPEC-007.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Recibir una confirmación privada y consentida (Priority: P1)

Como paciente titular en el entorno DEMO, quiero que un aviso genérico de mi cita consolidada, dirigido exclusivamente a mi correo sintético verificado, pueda ser aceptado por el transporte transaccional de captura solo si he consentido. La validación académica comprueba ese correo íntegro en el recurso DEMO; los detalles de mi cita se consultan en el portal autenticado. Esta etapa no proporciona entrega SMTP ni buzón del paciente.

**Why this priority**: Materializa RF-056 y RF-015 sin condicionar la reserva o el acceso a la cuenta al consentimiento.

**Independent Test**: Consolidar citas de titulares sintéticos con y sin opt-in, capturar mensajes exclusivamente en el entorno DEMO y comprobar destinatario, contenido y evidencia sin ejecutar recordatorios.

**Acceptance Scenarios**:

1. **AC-001.** Dada cuenta activa, correo sintético verificado, vínculo vigente y opt-in explícito, cuando se consolida una reserva propia o asistida válida, se registra una intención lógica de confirmación para su titular. El empleado ejecutor no recibe copia. Para este y los demás avisos inmediatos, E es el instante del evento consolidado y T el inicio previsto de la asignación correspondiente: se permiten inicios de intento en [E, min(E+24 h, T)); en el límite de expiración ya no se inicia envío. Una recuperación o conciliación tardía no reinicia el plazo. Cancelación utiliza T de la cita cancelada.
2. **AC-002.** Dado consentimiento ausente, denegado o revocado, cuenta inactiva, contacto no verificado o titularidad no comprobable, no se intenta enviar; la decisión queda trazada sin alterar cita, ticket, sesión ni conformidades asistidas.
3. **AC-003.** Dada programación referida pendiente de conciliación, no se comunica confirmación hasta comprobar cita y asociación conforme a SPEC-005. La conciliación negativa no produce confirmación; la positiva habilita evaluar un aviso todavía pertinente sin repetir reserva.
4. **AC-004.** Al inspeccionar asunto, cuerpo, enlaces, errores y evidencia operativa, no aparecen diagnósticos, especialidad, horario, identificadores de cita o expediente, DNI, historia HRA, folio de referencia, notas internas, credenciales ni datos de terceros. El mensaje solo informa el tipo de novedad administrativa, se identifica como DEMO del HRA y orienta al portal autenticado mediante un acceso genérico, sin detalles de cita ni enlaces que concedan acceso por sí mismos. La evidencia protegida puede conservar las correlaciones internas mínimas de AC-015–016, sin copiarlas al correo.

### User Story 2 - Recibir recordatorios y cambios pertinentes (Priority: P2)

Como titular, quiero conocer recordatorios y cambios aplicables a mi cita actual sin actuar sobre horarios o estados obsoletos.

**Why this priority**: RF-056 respalda recordatorios, COM-086 respalda reprogramaciones y SPEC-006 contempla afectaciones. El usuario ratificó los cinco tipos de aviso y sus tiempos; la emisión de cancelaciones queda autorizada por esa decisión explícita.

**Independent Test**: Usar citas consolidadas, reloj controlado y cambios válidos; comprobar ventana [T−24 h, T−2 h), antelación mínima de 24 h y supresión de obsoletos sin crear reservas.

**Acceptance Scenarios**:

1. **AC-005.** Dada cita futura válida cuya asignación se consolidó al menos 24 h antes de T y consentimiento vigente, se evalúa un único recordatorio por asignación a T−24 h. El intento inicial o su recuperación solo puede iniciarse desde T−24 h inclusive hasta T−2 h exclusive, revalidando pertinencia. Antes de T−24 h y desde T−2 h no se inicia intento. Una reserva o asignación nueva consolidada con menos de 24 h de antelación no genera recordatorio; con exactamente 24 h sí es elegible.
2. **AC-006.** Ante reprogramación consolidada se invalidan recordatorios pendientes del horario sustituido, incluidos reintentos. Se comunica una novedad genérica de reprogramación dentro de AC-001. El nuevo horario solo genera un nuevo recordatorio si el cambio se consolidó al menos 24 h antes del nuevo T; con menos de 24 h no lo genera. Una reprogramación fallida no produce aviso de éxito ni invalida la asignación original.
3. **AC-007.** Ante cancelación consolidada o afectación incompatible con asistir a la asignación, se invalidan sus recordatorios pendientes y reintentos. Se permite la novedad genérica correspondiente dentro del plazo de AC-001, sin presentar afectación como cancelación o nuevo horario confirmado. Cancelación usa el inicio previsto cancelado. Si se consolida una reprogramación posterior, se evalúa el nuevo recordatorio con AC-005–006; un aviso o una reactivación de agenda por sí solos no adjudican horario ni restauran recordatorios obsoletos.
4. **AC-008.** Una novedad superada no se comunica como vigente. Citas atendidas, con inasistencia, canceladas o iniciadas no reciben recordatorios de asistencia futura. Toda intención vencida se suprime, incluso si estaba seleccionada para reintento.

### User Story 3 - Revocar y comprender el consentimiento (Priority: P1)

Como titular autenticado, quiero conservar el control del consentimiento del portal y comprender sus efectos sobre avisos pendientes y en curso.

**Why this priority**: Reutiliza SPEC-006 y excluye consentimiento implícito o concedido por terceros.

**Independent Test**: Con una intención pendiente, enfrentar revocación e inicio de envío en ambos órdenes de forma determinista; comprobar resultado sin depender de recepción externa.

**Acceptance Scenarios**:

1. **AC-009.** Una cuenta sin decisión inicia sin opt-in. Solo el titular autenticado puede otorgarlo o revocarlo con evidencia versionada. Admisión, administradores y conformidades asistidas no sustituyen esa decisión. Replay o respuesta tardía no restablecen una versión superada.
2. **AC-010.** En el transporte DEMO transaccional, si revocación se consolida antes del inicio efectivo de la operación de materialización del correo, el intento se suprime. El inicio efectivo ocurre en el recurso PostgreSQL que impone la exclusión y realiza esa materialización, tras revalidar cuenta, consentimiento/versionado, contacto exacto, vínculo, pertinencia y ventana vigente; no equivale a enviar una solicitud, guardar autorización, componer bytes ni marcar STARTED. Si ese inicio precede a revocación, queda acreditado el orden y la operación puede terminar aceptada o abortada. La aceptación solo se acredita al consolidar el correo íntegro y su evidencia. Una sesión terminada no puede consolidar la operación vieja: todo nuevo intento debe revalidar. No hay un envío SMTP posterior que eluda esta frontera.
3. **AC-011.** Revocar no modifica autenticación, recuperación, citas, referencias ni conformidades. Un nuevo otorgamiento no reactiva intenciones suprimidas ni genera avisos retroactivos de eventos previos. El portal distingue capacidad de notificación activa de recepción de un aviso particular.

### User Story 4 - Recuperar fallos y conocer resultados verificables (Priority: P1)

Como operador HRA autorizado, quiero conocer el estado de un aviso y recuperar fallos dentro de su vigencia sin duplicarlo ni afirmar una recepción no acreditada.

**Why this priority**: COM-083–086/092 y la constitución exigen integridad y evidencia ante concurrencia, reintentos y reinicios.

**Independent Test**: Inyectar fallos antes y después del inicio y de la aceptación por transporte, incluida respuesta perdida, y reconstruir el resultado con autorización por objeto.

**Acceptance Scenarios**:

1. **AC-012.** Ante replay del evento o 100 evaluaciones concurrentes equivalentes se conserva una intención por evento, destinatario, tipo y asignación pertinente. No hay intentos simultáneos para la misma intención ni un segundo envío tras aceptación conocida. Un evento nuevo válido no se confunde con un replay.
2. **AC-013.** Un rechazo transitorio conocido sin aceptación permite como máximo tres intentos totales: inicial y dos reintentos, no antes de 1 y 5 minutos respectivamente después del fallo previo, siempre antes de expiración y revalidando elegibilidad. Rechazo permanente no se reintenta; agotamiento deja fallo final trazable.
3. **AC-014.** Respuesta perdida o reinicio sin certeza de aceptación dejan resultado incierto, sin reenvío a ciegas. Evidencia que descarte aceptación permite otro intento dentro del límite; evidencia de aceptación cierra el envío. Sin evidencia concluyente permanece incierto hasta expirar, conservando incertidumbre histórica sin afirmar rechazo, entrega o lectura comprobados.
4. **AC-015.** Interrupción antes de inicio comprobado permite recuperar trabajo pendiente. Después del inicio aplica AC-014 salvo resultado acreditado. Cada intento conserva instante, correlación, decisión de elegibilidad, versión de consentimiento evaluada y resultado. Fallo de evidencia obligatoria impide iniciar otro envío; no se borra evidencia del envío que pudo ocurrir. Si falta una intención de un evento elegible consolidado, se recupera sin repetir la cita.
5. **AC-016.** Sin permiso específico por acción y objeto o sin MFA privilegiado no se consultan ni recuperan avisos ajenos. El operador habilitado ve solo estado mínimo, tiempos, correlaciones y causas administrativas normalizadas; no direcciones completas, contenido privado ni expedientes. Accesos y denegaciones dejan auditoría. Consultar auditoría no concede permiso de reintento.

### User Story 5 - Reconocer los límites del aviso de cupo (Priority: P2)

Como paciente, quiero comprender que un aviso administrativo no me inscribe en una lista de espera ni garantiza cupo.

**Why this priority**: Preserva RF-031 como pendiente global con diferimiento autorizado y evita confundir avisos de citas con ofertas de cupo.

**Independent Test**: Inspeccionar controles y avisos de SPEC-007; verificar que no inscriben, ofertan ni adjudican cupos y que RF-031 sigue trazado como pendiente sin etapa futura asignada.

**Acceptance Scenarios**:

1. **AC-017.** RF-031 permanece como requisito funcional pendiente del proyecto, diferido expresamente fuera de SPEC-007 por Q1:A. No se habilitan inscripción, ofertas ni avisos de cupo liberado ni se declara satisfecho RF-031. Su etapa futura deberá ratificarse posteriormente, sin asignarlo por defecto a SPEC-008 u otra especificación.
2. **AC-018.** Otorgar opt-in general, recibir un aviso o liberar un cupo no crea inscripción de espera, consentimiento específico, oferta, retención, prioridad o reserva. Toda reserva sigue la autoridad vigente de citas. El diferimiento no elimina RF-031 ni convierte sus reglas futuras aún no aprobadas en requisitos de implementación de SPEC-007.

### User Story 6 - Comprender controles y estados accesibles (Priority: P1)

Como titular u operador autorizado, quiero comprender los estados y completar controles con teclado y tecnologías de asistencia.

**Why this priority**: Garantiza acceso equivalente al consentimiento y a la información administrativa.

**Independent Test**: Recorrer consentimiento y controles operativos autorizados con teclado/lector de pantalla e inspeccionar el mensaje textual.

**Acceptance Scenarios**:

1. **AC-019.** Los recorridos se completan por teclado con etiquetas, foco visible no oculto y anuncios comprensibles sin depender del color; conservan contenido y acciones en escritorio y reflujo a 320 CSS px. Los mensajes tienen alternativa textual y enlaces descriptivos sin información esencial solo en imágenes.
2. **AC-020.** Los estados distinguen intención registrada, autorización, inicio efectivo de materialización, aceptación durable del correo por el transporte DEMO, supresión, fallo e incertidumbre. La visualización del artefacto por herramientas de validación es un hecho separado; no equivale a entrega en un buzón del titular, recepción o lectura. Ni titular ni operador ven «recibido», «leído» o «entregado al buzón» por esa aceptación. Un aviso no reemplaza la consulta autenticada ni garantiza disponibilidad futura.

### Edge Cases

- Revocación, cuenta inactiva, pérdida de verificación o cambio de vínculo concurrentes: aplicar frontera de AC-010 a toda inhabilitación, sin contactos alternativos.
- Sin consentimiento al consolidar evento: no acumular campaña retroactiva al otorgarlo después. Cambio de correo no redirige intenciones previas: se suprimen con causa trazable.
- Reprogramación, afectación o cancelación durante un intento: no retirar lo ya aceptado; preservar evidencia y suprimir posteriores intentos obsoletos. Otro aviso válido comunica solo el estado vigente autorizado.
- Conciliación referida tardía no rehabilita recordatorios vencidos. Mensajería fallida no revierte ni duplica reserva, ticket o asociación.
- Intención omitida tras cita consolidada, reinicio tras aceptación con respuesta perdida, fallo al registrar resultado y expiración durante selección: recuperar evidencia verificable y revalidar sin inventar éxitos.
- Hora America/Lima: probar inmediatamente antes, en y después de T−24 h, T−2 h y min(E+24 h,T). Cambios sucesivos invalidan recordatorios anteriores y evalúan cada nueva asignación con antelación mínima de 24 h. Un resultado tardío del transporte se conserva como evidencia; no habilita inicios fuera de ventana ni garantiza recepción dentro de ella.

## Requirements _(mandatory)_

### Functional Requirements

| ID     | Obligación verificable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Aceptación                                 |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| FR-001 | Limitar avisos al HRA, datos sintéticos y canal exclusivo VERIFIED_ACCOUNT_EMAIL. El transporte administrativo DEMO tiene como efecto final la captura transaccional durable del sobre verificado y del mensaje íntegro en PostgreSQL, con evidencia de aceptación. No utiliza SMTP, relay ni importación posterior a Mailpit para estos avisos. La inspección del artefacto corresponde al entorno de validación, sin bandeja del paciente ni exposición de contenido en la UI operativa. No se modifica el transporte de autenticación. La captura no acredita recepción o lectura del titular. | AC-001–004                                 |
| FR-002 | Reutilizar consentimiento de SPEC-006: desactivado por defecto, expreso del titular autenticado, revocable, versionado y auditable, sin autoridad paralela ni modificación por personal.                                                                                                                                                                                                                                                                                                                                                                                                          | AC-002, AC-009–011                         |
| FR-003 | Registrar intención solo de evento válido consolidado y consentido, derivar titular de relación autorizada y exigir conciliación referida comprobada. Recuperar intenciones faltantes sin rehacer citas.                                                                                                                                                                                                                                                                                                                                                                                          | AC-001–003, AC-012, AC-015                 |
| FR-004 | Antes de cada inicio, incluidos reintentos, revalidar consentimiento/versionado, cuenta activa, correo sintético verificado sin sustitución, vínculo y pertinencia. Aplicar AC-010 a cambios concurrentes y suprimir lo inválido.                                                                                                                                                                                                                                                                                                                                                                 | AC-002–003, AC-008, AC-010–015             |
| FR-005 | Minimizar asunto, cuerpo, enlaces, errores y evidencia conforme a AC-004 y RN-15; orientar al portal autenticado sin otorgar credenciales ni autorización de reserva.                                                                                                                                                                                                                                                                                                                                                                                                                             | AC-004, AC-016, AC-020                     |
| FR-006 | Mantener una intención lógica por evento, destinatario, tipo y asignación; excluir intentos simultáneos y posteriores a aceptación conocida, sin prometer recepción externa exactamente una vez.                                                                                                                                                                                                                                                                                                                                                                                                  | AC-012–015, AC-020                         |
| FR-007 | Conservar pendientes, evidencia e historia tras fallos/reinicios; recuperar omisiones sin repetir citas y distinguir resultados acreditados. Fallo de evidencia impide nuevo inicio.                                                                                                                                                                                                                                                                                                                                                                                                              | AC-013–015                                 |
| FR-008 | Reintentar solo rechazo transitorio con aceptación descartada, sujeto a límites de AC-013, revalidación y expiración.                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | AC-008, AC-013–015                         |
| FR-009 | Conservar incertidumbre sin retransmitir a ciegas, resolverla solo con evidencia y preservar historia si expira. Distinguir intención, intento y aceptación de recepción o lectura.                                                                                                                                                                                                                                                                                                                                                                                                               | AC-014–015, AC-020                         |
| FR-010 | Aplicar denegación por defecto, permiso por acción/objeto, MFA privilegiado y auditoría minimizada. Separar consulta, auditoría y recuperación; sin reenvío discrecional fuera de vigencia o límite.                                                                                                                                                                                                                                                                                                                                                                                              | AC-009, AC-016                             |
| FR-011 | Mantener citas, cupos, tickets, referencias, sesiones y conformidades independientes del resultado del aviso. Ningún aviso adjudica ni garantiza cupo ni modifica el motor de citas.                                                                                                                                                                                                                                                                                                                                                                                                              | AC-003, AC-006–008, AC-011, AC-018, AC-020 |
| FR-012 | Acreditar WCAG 2.2 AA con revisión automatizada y humana, teclado, lector y reflujo a 320 CSS px en controles y estados; mensajes con alternativa textual accesible.                                                                                                                                                                                                                                                                                                                                                                                                                              | AC-019–020                                 |
| FR-013 | Conservar RF-031 como requisito funcional global pendiente y diferido expresamente fuera de SPEC-007, sin declarar satisfacción ni eliminarlo. No habilitar inscripción, ofertas o avisos de espera; su etapa futura requiere ratificación posterior.                                                                                                                                                                                                                                                                                                                                             | AC-017–018                                 |
| FR-014 | Emitir únicamente confirmación de reserva, recordatorio, reprogramación, afectación y cancelación de eventos válidos consolidados para el titular consentido, sin copias a personal o terceros. Aplicar correo genérico y visibilidad operativa mínima de AC-004/016. COM-086 corresponde a reprogramación; COM-092 a pruebas de reintentos sin duplicación no deseada.                                                                                                                                                                                                                           | AC-001–004, AC-006–008, AC-016, AC-020     |
| FR-015 | Aplicar un recordatorio a T−24 h con ventana [T−24 h,T−2 h), solo para reservas o cambios consolidados al menos 24 h antes del nuevo T. Invalidar recordatorios obsoletos por reprogramación, cancelación o afectación incompatible. Confirmaciones y novedades inmediatas expiran en min(E+24 h,T), con E del evento consolidado y T cancelado para cancelaciones. Todos los intentos, incluidos reintentos, se sujetan a ventanas y pertinencia actual, con referencia America/Lima.                                                                                                            | AC-001, AC-005–008, AC-013–015             |

### Trazabilidad RF/RN → FR → AC → SC

Los COM son referencias históricas, no una secuencia de commits. RF-031 acredita solo la disposición de diferimiento, no satisfacción funcional. Las correcciones del auditor y decisiones ratificadas se distinguen de la consulta directa de fuentes.

| Fuente                                                                                                                         | FR                             | AC                             | SC                     |
| ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ | ------------------------------ | ---------------------- |
| RF-056 P2, p. 56: confirmación, recordatorio, opt-in y privacidad; cobertura como captura DEMO ratificada, sin entrega externa | FR-001–009, FR-014–015         | AC-001–015, AC-020             | SC-001–005, SC-008     |
| RF-015 P2, p. 54 / SPEC-006: contacto confirmado y consentido                                                                  | FR-001–004, FR-010–011         | AC-001–003, AC-009–011, AC-016 | SC-001, SC-003, SC-006 |
| RF-031 P2, p. 55: pendiente global, diferido fuera de SPEC-007; etapa futura por ratificar                                     | FR-011, FR-013                 | AC-017–018                     | SC-007                 |
| RN-15, p. 13: no revelar información médica en texto abierto                                                                   | FR-005, FR-010, FR-014         | AC-004, AC-016, AC-020         | SC-002, SC-006, SC-008 |
| COM-083–085, p. 69: eventos, destinatarios, permisos, evidencia y correo DEMO según extracto conjunto                          | FR-001, FR-003–010, FR-014–015 | AC-001–004, AC-012–016, AC-020 | SC-002–006, SC-008     |
| COM-086, p. 69: avisos de reprogramación; minimización ratificada (OBS-007-02)                                                 | FR-004–005, FR-011, FR-014–015 | AC-004, AC-006–008, AC-020     | SC-002–003, SC-008     |
| COM-092, p. 69: pruebas de reintentos sin duplicación no deseada (OBS-007-01)                                                  | FR-006–009                     | AC-012–015, AC-020             | SC-002, SC-004–005     |
| SPEC-004 AC-017–020 / SPEC-006 AC-015: afectación; cancelación autorizada por Q2:A                                             | FR-004, FR-011, FR-014–015     | AC-006–008, AC-020             | SC-003, SC-008         |
| SPEC-005 AC-014–017: consolidación, vínculo y conciliación                                                                     | FR-003–004, FR-011             | AC-003, AC-006, AC-008, AC-015 | SC-003–005             |
| Constitución I/IV/VI y SPEC-001: síntesis, seguridad, integridad y accesibilidad                                               | FR-001–012                     | AC-001–016, AC-019–020         | SC-001–006, SC-008–009 |

### Restricciones y exclusiones

- Express conserva la autoridad de negocio y PostgreSQL la fuente de verdad única conforme a la constitución; son restricciones heredadas, no selección de diseño de Specify.
- La ratificación fija PostgreSQL como recurso final del transporte DEMO. Los mecanismos de captura, workers, esquemas, endpoints y algoritmos corresponden a Plan; no se introducen aquí. Transactional Outbox sigue siendo alternativa para eventos recuperables, distinta del transporte final.
- No se modifican código, migraciones 0001–0017, contratos ejecutables, dependencias, constitución, AGENTS.md ni especificaciones cerradas.
- Fuera de alcance: reportes SPEC-008, Redis/escalabilidad SPEC-009, infraestructura SPEC-010, DNI SPEC-011 e IA SPEC-012; canales reales, operación de remitentes, datos o actos clínicos y pagos.
- No se agregan bandejas de mensajes del paciente ni suscripciones del personal. La consulta operativa mínima ratificada no habilita reportes ni exportaciones. RF-031 sigue pendiente fuera de este incremento.

### Key Entities _(include if feature involves data)_

- **Titular/cuenta/vínculo**: identidades vigentes de SPEC-001 que relacionan destinatario y trámite; no se infieren del correo o DNI.
- **Consentimiento y evidencia**: autoridad existente SPEC-006, con decisión, versión, alcance, canal y tiempos, sin duplicación.
- **Evento consolidado**: hecho verificable de cita/asignación y asociación referida conciliada cuando corresponda, con origen, instante y vigencia.
- **Intención**: propósito único de comunicar un evento a su titular, con tipo, pertinencia, expiración y estado verificable.
- **Intento/resultado**: inicio autorizado, versión de consentimiento evaluada, tiempos, correlación y evidencia de aceptación, rechazo o incertidumbre; distintos de recepción/lectura.
- **Evidencia de supresión/recuperación**: causa normalizada, actor cuando corresponda y secuencia histórica, sin contenido privado.

## Success Criteria _(mandatory)_

### Measurable Outcomes

Objetivos futuros verificables, no pruebas funcionales ejecutadas en Specify. Q1–Q3 y la modalidad de transporte B están ratificadas; SC-007 verifica la frontera del diferimiento sin acreditar satisfacción de RF-031.

- **SC-001.** En el 100 % de casos de consentimiento ausente/revocado, cuenta inactiva, correo no verificado o titular ajeno, cero intentos posteriores a la inhabilitación consolidada. Todas las carreras de revocación acreditan AC-010; cero cambios a sesiones/citas/conformidades. FR-001–004/010–011; AC-001–003/009–011/016.
- **SC-002.** Ante 100 evaluaciones concurrentes y replays por evento válido elegible y consentido, exactamente una intención y cero intentos simultáneos o posteriores a aceptación conocida. Cero datos prohibidos o destinatarios reales en toda la muestra de mensajes/evidencias. FR-001/005–006; AC-004/012–015.
- **SC-003.** Cero confirmaciones falsas por conciliación pendiente o reprogramación fallida y cero recordatorios de asignaciones sustituidas o no atendibles en todos los escenarios. Se verifican los límites antes, en y después de T−24 h, T−2 h, 24 h de antelación de reserva/cambio y min(E+24 h,T): cero inicios fuera de ventana, cero recordatorios nuevos por cambios con menos de 24 h y cero reactivaciones de recordatorios invalidados. FR-003–004/008/011/014–015; AC-003/005–008/013.
- **SC-004.** En el 100 % de interrupciones antes/después del inicio y aceptación, se recupera la intención o queda incertidumbre explícita trazable; cero eventos consolidados elegibles sin intención recuperable, reservas repetidas o retransmisiones ciegas. FR-003/006–009/011; AC-003/012–015.
- **SC-005.** Todos los intentos conservan intención, instante, correlación, versión del consentimiento y resultado; cero envíos iniciados sin evidencia obligatoria ni incertidumbres rotuladas como recepción/lectura. Todos los rechazos transitorios respetan tres intentos máximos y esperas mínimas de 1 y 5 minutos. FR-004/006–009; AC-010/012–015/020.
- **SC-006.** Cero accesos ajenos o privilegiados sin MFA/permiso; todos los accesos, recuperaciones y denegaciones de la muestra conservan auditoría minimizada. FR-002/005/010; AC-009/016.
- **SC-007.** Cero capacidades de inscripción, ofertas, avisos de espera o adjudicaciones por aviso habilitadas en SPEC-007. RF-031 aparece explícitamente como requisito funcional global pendiente, con diferimiento autorizado y etapa futura aún por ratificar; cero afirmaciones de satisfacción. FR-011/013; AC-017–018.
- **SC-008.** Todos los avisos distinguen su evento autorizado y orientan al portal sin prometer cupo. En evaluación con cinco participantes usando identidades sintéticas, al menos cuatro identifican correctamente que captura DEMO, aceptación y visualización técnica no prueban entrega SMTP, recepción ni lectura y que un aviso no reserva. FR-005/009/011/014–015; AC-004–008/020.
- **SC-009.** Todos los recorridos autorizados de consentimiento y consulta/recuperación operativa se completan por teclado y lector; cero incumplimientos WCAG 2.2 AA detectados mediante revisión automatizada y humana, incluido reflujo 320 CSS px y alternativa textual del mensaje. FR-012; AC-019–020.

## Assumptions

- **Consulta directa**: AGENTS.md; constitución v1.0.0; skill Specify; opciones/versionado/resolvedor nativo; especificaciones SPEC-001/004/005/006; secciones pertinentes de plan SPEC-005 y plan/tasks SPEC-006; `apps/api/src/modules/patient-portal/notification-consent.service.ts`; `.github/workflows/ci.yml`. El estado textual histórico de SPEC-006 no sustituye la evidencia del merge auditado.
- **Limitación de fuentes**: no se localizaron D4 original ni DOCX/PDF D1–D5 en el árbol de trabajo. Las citas y páginas D4 proceden del extracto del auditor adjunto y de trazabilidad integrada. No se afirma consulta directa de originales ni de repositorios históricos citados por SPEC-005. La precisión posterior del auditor ratificada por el usuario corrige la atribución: COM-086 es reprogramación y COM-092 son pruebas de reintentos sin duplicación no deseada. No se afirma lectura directa de su propuesta histórica de contenido ni se inventan sus campos.
- **Dependencias**: SPEC-001 aporta cuenta, contacto, MFA, permisos y auditoría; SPEC-004 autoridad de citas/cupos; SPEC-005 conciliación; SPEC-006 consentimiento y control del titular. El servicio actual usa opt-in desactivado, `optin-v1`, versión de actualización y `VERIFIED_ACCOUNT_EMAIL`; hoy informa entrega inactiva. SPEC-007 debe reflejar capacidad real sin modificar especificaciones cerradas.
- **Recuperación acotada**: tres intentos totales con esperas mínimas de 1 y 5 minutos son límites de aceptación de este incremento sintético, no política oficial HRA. Nunca sustituyen la expiración/pertinencia ratificada ni autorizan repetir un resultado incierto.
- **Verificación posterior**: resultados observables deben permitir reloj/fallos controlados, RED → GREEN determinista, integración PostgreSQL real, concurrencia, contratos y E2E. Specify no selecciona mecanismos ni ejecuta esas pruebas.
- **Decisiones ratificadas**: transporte B tras 58af4ec y Q1:A, Q2:A y Q3:A resueltas por el usuario junto con OBS-007-01–04 el 2026-12-01. No quedan aclaraciones materiales pendientes para SPEC-007. La definición funcional de RF-031 requiere una futura etapa expresamente ratificada; no bloquea este cierre autorizado.

### Resolución de observaciones del auditor

| Observación | Resolución documental ratificada                                                                                                                                                                                                                                                                                                                     | Trazabilidad                                                  |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| OBS-007-01  | Corregida atribución: COM-086 es avisos de reprogramación; COM-092 es pruebas de reintentos sin duplicación no deseada.                                                                                                                                                                                                                              | FR-006–009/014; AC-006/012–015; SC-002–005; matriz de fuentes |
| OBS-007-02  | Frente a la propuesta histórica de COM-086 prevalece la minimización ratificada: correo genérico con tipo de novedad y acceso al portal autenticado, sin horario, especialidad o identificadores de expediente. Detalles de cita solo dentro del portal con autorización vigente. No se presume conocer campos del original histórico no disponible. | FR-005/014; AC-004/016/020; SC-002/006/008                    |
| OBS-007-03  | RF-031 preservado como requisito funcional pendiente global; diferimiento autorizado fuera de SPEC-007, sin declarar cumplimiento ni fijar etapa futura.                                                                                                                                                                                             | FR-013; AC-017–018; SC-007                                    |
| OBS-007-04  | Recordatorios obsoletos y reintentos invalidados por reprogramación, cancelación o afectación incompatible; nuevo horario evaluado con antelación mínima de 24 h y ventana [T−24 h,T−2 h).                                                                                                                                                           | FR-004/015; AC-005–008; SC-003                                |
