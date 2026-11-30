# Feature Specification: Reserva segura y ciclo de vida de citas del HRA

**Feature Branch**: `004-appointment-booking`

**Created**: 2026-11-29

**Status**: Políticas DEMO ratificadas — COM-047

**Input**: COM-046, D4 edición 1.1 (§2.4, §4.4–4.5, §5.3 y anexo A) y las
especificaciones integradas SPEC-001–003 de HRA Citas V2.

## Clarifications

### Session 2026-11-29

- Q: ¿Qué modalidades pueden confirmar citas antes de integrar referencias? → A:
  SIS y particular sintéticos. Referido queda bloqueado hasta SPEC-005.
- Q: ¿Hasta cuándo puede el titular cancelar o reprogramar? → A: Antes del inicio
  de la cita. Desde el inicio se rechazan ambas operaciones ordinarias.
- Q: ¿Qué límite se aplica a las citas activas de un paciente? → A: Una por
  especialidad y fecha, sin solapamientos y sin máximo global.
- Q: ¿Quién registra atención y no asistencia, y cuándo? → A: Admisión con
  permiso distinto y MFA. Atención desde el inicio y no asistencia desde el fin,
  en ambos casos mediante una acción explícita.
- Q: ¿Qué cambios sobre citas de terceros puede tramitar Admisión? → A: Reserva
  asistida y reprogramación por afectación de agenda, con permiso separado y
  conformidad del titular para la reprogramación asistida.

Las decisiones de esta sesión se aplican exclusivamente a la demostración
académica. Cada atribución administrativa exige permiso vigente sobre la acción
y el objeto del trámite.

### Matriz DEMO ratificada en COM-047

| Rol | Capacidades del incremento |
| --- | --- |
| PACIENTE | Disponibilidad, reserva propia, historial y ticket propios, cancelación y reprogramación propias. Puede autorizar y retirar un trámite asistido propio. |
| ADMISION_HRA | Disponibilidad, reserva asistida para un trámite acreditado, reprogramación por afectación con conformidad expresa y registro autorizado de resultados administrativos. Puede resolver una afectación conservando el cupo original conforme a H02. Las escrituras tienen permisos separados y exigen MFA. |
| ADMIN_SEGURIDAD | Disponibilidad y auditoría autorizada con proyección mínima. Carece de acceso administrativo a citas de terceros por defecto. |

Los permisos integrados de SPEC-001–003 se conservan. La autoridad
administrativa sobre citas exige el permiso de acción y su alcance de objeto.

### Controles de revisión para la DEMO

- **P01 — Trámite asistido.** El titular con sesión y vínculo vigentes autoriza
  expresamente desde su cuenta una acción concreta a un empleado autorizado del
  HRA. Admisión debe acreditar que es el destinatario de esa autorización y que
  está vigente para el titular, modalidad y cupo del trámite. El UUID o DNI
  por sí solo jamás permite descubrir datos ni actuar.
- **P02 — Conformidad de reprogramación.** El titular confirma el destino que
  se le muestra. La evidencia relaciona titular, empleado, cita, asignación de
  origen, destino, modalidad e instante de confirmación. Caduca, se puede
  retirar antes de consumirse y solo se consume junto con el cambio consolidado.
  Una conformidad consumida solo puede sustentar el replay autorizado del mismo
  resultado. Una afirmación del empleado no sustituye esta evidencia.
- **P03 — Vencimiento.** En el primer instante fuera del intervalo de vigencia
  se excluye la oferta afectada. Aunque no haya una escritura administrativa,
  el sistema registra de forma verificable las citas confirmadas afectadas
  que estaban por atender en ese instante. Conservar el instante efectivo
  y el de detección, atribuir la causa a la política y preservar el historial
  aunque se restablezca la vigencia antes de detectar la incidencia.
- **P04 — Elegibilidad sintética.** Usar datos precargados de DEMO vinculados al
  registro y a la modalidad con resultado y vigencia verificables. La selección,
  el DNI y cualquier declaración del usuario son insuficientes. Paciente y
  Admisión pueden consultar el resultado mínimo del trámite autorizado y
  carecen de capacidad para conceder la condición. Una condición ausente,
  vencida o desfavorable impide confirmar.
- **P05 — Concurrencia.** Acreditar SC-002 por HTTP y k6 contra PostgreSQL real
  aislado, con 100 pacientes sintéticos distintos, vinculados, elegibles,
  sesiones válidas y claves independientes. Exigir un éxito, 99 conflictos
  del mismo cupo, cero errores inesperados, cero duplicados y cero exposición
  de datos ajenos. Contrastar las respuestas con la persistencia final.


### Precisiones autorizadas H01–H04

- **H01.** Distinguir disponibilidad futura de condición atendible. Una cita
  confirmada no deja de ser atendible por alcanzar el inicio. Atención exige
  reloj igual o posterior al inicio y no asistencia igual o posterior al fin,
  con la condición de atención y sin afectación sin resolver.
- **H02.** Antes del inicio, Admisión con MFA y permiso independiente de
  reprogramación puede resolver expresamente afectaciones de una cita
  confirmada conservando el cupo. La conformidad del titular se vincula al
  empleado, cita, versión, asignación original y conjunto de afectaciones.
  Verificar dentro de la operación que el cupo es atendible, que la propia
  ocupación no cuenta como impedimento y que no quedan causas activas.
  Preservar cita, asignación, ocupación y ticket, consumir una sola vez la
  conformidad y consolidar la auditoría. La recuperación de elegibilidad no
  resuelve incidencias automáticamente.
- **H03.** El empleado con MFA y permiso vigente dispone de una vista mínima
  de sus agendas y citas asignadas para actuaciones expresamente autorizadas.
  Selecciona desde la vista la cita o el trámite otorgado por el titular.
  Un UUID ingresado fuera del trámite no concede acceso.
- **H04.** Conservar la autorización al confirmar o devolver un replay y
  acreditar ambos órdenes de llegada, revocación durante esperas y rollback
  frente a escrituras de agenda y catálogo.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Reservar un cupo propio y obtener un ticket (Priority: P1)

Como paciente autenticado y habilitado, quiero escoger un cupo del HRA y obtener
una confirmación que indique dónde y cuándo debo acudir.

**Why this priority** — La certeza de la reserva evita viajes o esperas para
averiguar si la cita existe.

**Independent Test** — Con un paciente sintético vinculado y una agenda
publicada, reservar un cupo y consultar el ticket y la oferta posterior.

**Acceptance Scenarios**:

1. **AC-001.** Con cuenta activa, contacto verificado, permiso propio, vínculo
   hospitalario explícito vigente, modalidad elegible y cupo libre, el titular
   confirma una cita propia y recibe un ticket único del HRA.
2. **AC-002.** Con cuenta inhabilitada, sesión ausente, vencida o pendiente de
   MFA, vínculo ausente o discrepante, o un objeto ajeno, se deniega la operación
   sin revelar datos de terceros ni modificar oferta o citas.
3. **AC-003.** Tras confirmar, el cupo reservado desaparece de las filas y
   totales de la siguiente consulta. El ticket coincide con cita, HRA,
   especialidad, fecha y hora de Lima.
4. **AC-004.** Si 100 solicitudes válidas, independientes y simultáneas compiten
   por el único cupo libre, se confirma exactamente una cita. Las demás reciben
   el conflicto de cupo agotado, sin ticket ni datos de la persona ganadora.
5. **AC-005.** Si entre la consulta y la confirmación cambia la publicación,
   capacidad, vigencia, bloqueo, recurso, permiso o elegibilidad, se reevalúa
   el estado vigente. Un recurso o cupo que perdió elegibilidad se rechaza y
   el mensaje permite buscar otro horario, fecha, médico o especialidad.
6. **AC-006.** Una repetición equivalente con el mismo identificador de operación
   y autorización vigente devuelve el resultado original sin nuevos efectos.
   Una repetición incompatible se rechaza. Retirar la autorización impide el
   replay, incluso si la primera operación tuvo éxito.
7. **AC-007.** SIS y particular requieren una condición DEMO favorable para su
   modalidad, vinculada al paciente y vigente al confirmar. El DNI, el correo,
   la selección de una opción y la posesión del ticket son insuficientes. La
   condición ausente, desfavorable o vencida se rechaza. La modalidad referida
   queda inhabilitada mientras su dependencia esté pendiente.
8. **AC-008.** Una segunda cita activa del mismo paciente en la misma
   especialidad y fecha se rechaza, aun con otro horario. También se rechazan
   intervalos activos solapados entre especialidades. Se permiten citas de
   distintas especialidades que cumplan esas restricciones, sin máximo global.

### User Story 2 - Reservar un cupo con ayuda de Admisión (Priority: P1)

Como personal de Admisión del HRA, quiero reservar para un paciente en un
trámite autorizado y dejar constancia de quién realizó la operación.

**Why this priority** — Permite atención asistida con la misma integridad y
elegibilidad que la reserva propia.

**Independent Test** — Un empleado autorizado con MFA selecciona un registro
sintético ya vinculado en el trámite y confirma un cupo elegible.

**Acceptance Scenarios**:

1. **AC-009.** Admisión con MFA y permiso específico confirma de forma expresa
   una reserva para el paciente vinculado del trámite. La cita identifica al
   paciente y la auditoría atribuye al empleado con su finalidad y resultado.
2. **AC-010.** La sola pertenencia a Admisión, un DNI o un identificador ajeno al
   trámite resultan insuficientes. Una solicitud sin MFA vigente, permiso
   específico o vínculo válido se rechaza con la misma protección de datos.
3. **AC-011.** Una reserva propia y una asistida que disputan el mismo cupo o
   incumplen el límite por paciente se resuelven con las mismas invariantes.
   La asistencia conserva la posibilidad de buscar alternativas y el ticket
   queda accesible al titular.

### User Story 3 - Consultar, cancelar o reprogramar una cita propia (Priority: P1)

Como paciente, quiero revisar mi historia y cambiar una cita cuando todavía
estoy a tiempo.

**Why this priority** — Facilita corregir planes sin perder la cita ante un
cambio fallido ni exponer historias ajenas.

**Independent Test** — Con citas sintéticas de dos titulares, consultar las
propias y probar cancelación y reprogramación antes, al inicio y después.

**Acceptance Scenarios**:

1. **AC-012.** El titular consulta lista, estado, detalle, ticket vigente e
   historial de cambios de sus citas. Una consulta por identificador ajeno,
   incluso con un código de ticket válido, no revela datos ni existencia.
2. **AC-013.** Antes de la hora de inicio, el titular con permiso y confirmación
   explícita cancela su cita activa. Queda cancelada en la historia, el ticket
   pierde vigencia y el cupo solo reaparece si aún cumple SPEC-003 y está libre.
3. **AC-014.** Antes de la hora de inicio, la reprogramación confirmada con
   motivo y un cupo destino elegible conserva la identidad de la cita y añade
   un registro origen–destino. El ticket vigente refleja el nuevo cupo. El
   antiguo queda histórico y el origen solo vuelve a oferta si sigue elegible.
4. **AC-015.** Si el destino se agota o la operación falla antes de confirmarse,
   se conserva íntegra la cita de origen, su ticket y su situación de oferta.
   Las carreras entre cambios incompatibles dejan solo un resultado válido.
5. **AC-016.** En el instante de inicio y después se rechazan la cancelación y
   la reprogramación ordinarias. Se rechazan también cambios sin permiso,
   motivo cuando corresponde, confirmación o con datos desactualizados. Un
   reintento equivalente autorizado conserva el resultado anterior.

### User Story 4 - Gestionar una afectación de agenda (Priority: P1)

Como personal autorizado, quiero detectar y tramitar cambios de agenda que
impiden atender una cita, conservando la evidencia y el control del titular.

**Why this priority** — La pérdida de elegibilidad de una agenda puede afectar
una cita válida sin que el paciente haya solicitado cambiarla.

**Independent Test** — Con una cita confirmada, bloquear su tramo, comprobar
la afectación y tramitar una reprogramación expresa a un cupo distinto.

**Acceptance Scenarios**:

1. **AC-017.** Si una retirada, bloqueo, cambio de capacidad o pérdida de
   vigencia vuelve inelegible un cupo con cita activa, se retira la oferta de
   inmediato, se conserva la cita confirmada y se registra la afectación
   pendiente, su motivo y el cambio causante. El titular ve la incidencia y el
   siguiente paso sin recibir una confirmación ficticia de otro horario.
2. **AC-018.** Si el titular acepta una nueva fecha y cupo antes del inicio
   original, el titular o Admisión con permiso separado y MFA pueden
   consolidar el cambio en el trámite, con conformidad específica del titular
   y motivo. Sin cupo, conformidad o autorización, la cita y su afectación
   siguen trazables y no se crea una segunda cita.
3. **AC-019.** Un desbloqueo o una reactivación no mueve, cancela ni duplica la
   cita. La afectación se revisa de forma expresa. Si el cambio de agenda gana
   la carrera frente a la reserva, el cupo se rechaza. Si gana la reserva,
   la cita queda protegida y se registra la afectación correspondiente.
4. **AC-020.** Al llegar al inicio sin solución se conserva la afectación y el
   historial. Un bloqueo atribuible al servicio no genera automáticamente
   ausencia, excepción de horario, penalización ni reprogramación. Cualquier
   procedimiento extraordinario requiere autorización separada.

### User Story 5 - Registrar atención o no asistencia (Priority: P1)

Como personal autorizado de Admisión, quiero cerrar el resultado administrativo
de una cita con la atribución debida y sin registrar contenido clínico.

**Why this priority** — El historial distingue una cita programada del
resultado efectivamente constatado.

**Independent Test** — Con citas confirmadas y reloj controlado, registrar
cada resultado autorizado en su límite temporal y probar transiciones inválidas.

**Acceptance Scenarios**:

1. **AC-021.** Con MFA y permiso específico de resultado, Admisión registra
   atención constatada desde el inicio, o no asistencia constatada desde el
   fin, en una acción expresa sobre una cita confirmada y atendible. Quedan
   actor, instante, resultado y motivo administrativo.
2. **AC-022.** Se deniega un resultado anticipado, sobre una cita cancelada,
   terminal o con afectación sin resolver, o solicitado por un actor ajeno o
   sin permiso. El paso del tiempo no cambia el estado ni crea no asistencia.
3. **AC-023.** Dos resultados incompatibles concurrentes dejan un solo estado
   final. Un replay autorizado devuelve el resultado original. Un fallo en
   la auditoría obligatoria impide consolidar el resultado.

### User Story 6 - Completar el trámite sin barreras de interacción (Priority: P2)

Como persona usuaria, quiero buscar, reservar y gestionar una cita mediante
formularios accesibles, incluido el acceso al resultado y al ticket.

**Why this priority** — El trámite debe estar disponible para personas que
navegan por teclado o usan tecnologías de asistencia.

**Independent Test** — Ejecutar búsqueda, confirmación, agotamiento, consulta
de ticket y un cambio de cita en escritorio y a 320 CSS px.

**Acceptance Scenarios**:

1. **AC-024.** Campos, filtros y acciones tienen etiquetas comprensibles, orden
   lógico y foco visible y accesible. Los recorridos de reserva propia y
   asistida, consulta, cancelación y reprogramación se completan por teclado.
2. **AC-025.** El lector de pantalla anuncia carga, búsqueda vacía, conflicto,
   validación, confirmación y cambio de estado. El foco queda en un punto útil
   tras cada acción. El resultado y las alternativas se entienden sin color.
3. **AC-026.** A 320 CSS px y en escritorio, el contenido esencial y las
   acciones conservan legibilidad, contraste y acceso por teclado. El
   ticket se puede leer sin depender de una imagen o de un código visual.

### Edge Cases

- Una búsqueda vacía es una consulta válida. El conflicto al intentar usar un
  cupo agotado se identifica como la pérdida de la opción seleccionada.
- Para el límite diario se usa la fecha civil en America/Lima. Intervalos
  `[inicio, fin)` que solo comparten un extremo son contiguos. Reprogramar no
  se cuenta contra sí misma, pero sí contra las otras citas activas.
- El límite de cambios se determina al resolver la operación. Una solicitud
  que espera hasta el inicio original no puede cancelarlo ni moverlo por la
  vía ordinaria. El cupo destino debe ser futuro.
- Una cita confirmada con afectación sigue activa hasta una transición
  autorizada. Una revisión nueva de agenda no sustituye su cupo histórico.
- Si se pide reprogramar al mismo cupo se indica que la asignación no cambió.
  Se conserva el resultado previo para el replay válido de una operación ya
  consolidada.
- Si no se puede acreditar el resultado de un intento de reserva, la interfaz
  no anuncia éxito ni invita a duplicarlo. Una nueva consulta o un replay
  autorizado de la misma operación recupera el estado verificable.
- La falta de dependencia de identidad externa, notificación o IA no impide
  los recorridos que usan un registro y un vínculo sintéticos vigentes.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001.** Permitir la reserva propia a una cuenta activa con contacto
  verificado, sesión vigente y permiso correspondiente. Derivar el titular
  del vínculo hospitalario explícito de SPEC-001 y comprobar que sigue
  vigente. Ningún dato aportado por el cliente sustituye ese vínculo.
- **FR-002.** Permitir reserva asistida con MFA, permiso específico y un
  registro sintético vinculado dentro de un trámite autorizado. Conservar por
  separado la persona titular y el empleado que ejecuta la operación.
- **FR-003.** Reutilizar la agenda y el UUID estable del cupo de SPEC-003 como
  identidad de la unidad. Revalidar al confirmar que el cupo es futuro,
  corresponde a la revisión vigente y sigue publicado, libre y elegible
  bajo la capacidad, vigencia, relaciones y bloqueos aplicables. La consulta
  es informativa hasta que se consolida la reserva.
- **FR-004.** Consolidar como un solo resultado la cita confirmada, la
  ocupación del cupo, su ticket y la evidencia obligatoria. Mantener un
  máximo de una cita confirmada por cupo ante concurrencia, con independencia
  del canal. Excluir los cupos ocupados de las filas y del total de oferta
  sin revelar identidad o detalles de citas ajenas.
- **FR-005.** Aplicar el límite por registro hospitalario de una cita activa por
  especialidad y fecha local, y excluir solapamientos entre especialidades.
  Una cita activa es una cita confirmada, incluso afectada, hasta que tenga
  un resultado terminal. Al reprogramar se valida el conjunto resultante.
- **FR-006.** Validar la modalidad conforme a condiciones DEMO específicas.
  SIS exige una indicación sintética de elegibilidad SIS vigente. Particular
  exige habilitación sintética para la modalidad y comprensión expresa de
  sus condiciones de demostración. Una modalidad no acredita la otra. Los
  casos de aceptación usan registros sintéticos elegibles, no elegibles,
  ausentes y vencidos. Identificar SIS como «simulado» o «no verificado» según
  corresponda. Mantener «referido» deshabilitado con explicación hasta que
  SPEC-005 aporte una referencia aceptada de prueba, del titular, con destino
  HRA y asociación autorizada conforme a RF-043. Incluso entonces, la
  referencia por sí sola no reserva ni genera capacidad.
- **FR-007.** Emitir un comprobante administrativo único a partir de la cita
  consolidada, con identificador del ticket, establecimiento HRA, especialidad,
  fecha, hora local y estado de la cita. Mostrar datos mínimos al titular o al
  personal autorizado. Mantener la confirmación de cita independiente del
  estado de pago. Particular puede mostrar el carácter simulado del trámite,
  sin exigir cobro, registrar pago ni emitir constancia de pago.
- **FR-008.** Proporcionar un historial propio con estados, fecha, especialidad
  y acceso al ticket vigente o histórico diferenciado. Conservarlo cuando un
  recurso se retira. El historial restringido de terceros y la búsqueda de
  pacientes quedan sujetos a permisos y dependencias propias.
- **FR-009.** Permitir al titular la cancelación expresamente confirmada
  antes del inicio de la cita activa. Consolidar nuevo estado, invalidez del
  ticket para presentarse, liberación de ocupación y evidencia. Hacer visible
  el cupo liberado solo si conserva todas las condiciones de oferta.
- **FR-010.** Permitir reprogramación ordinaria del titular antes del inicio
  mediante confirmación expresa y motivo. En una operación indivisible,
  reclamar el destino elegible, conservar el identificador de cita, registrar
  origen y destino, actualizar ticket y ocupaciones y auditar. Un fallo
  conserva íntegro el origen. Revisar el cupo anterior antes de reofertarlo.
- **FR-011.** Registrar la afectación de una cita activa cuando un cambio de
  agenda, recursos o política quite elegibilidad a su cupo. Mostrar al titular
  la incidencia y la vía de resolución desde su consulta propia. El ticket no
  debe presentar el horario afectado como atendible. La reprogramación
  asistida por afectación exige permiso distinto, MFA, alcance de trámite,
  motivo y conformidad expresa del titular con el destino. Un cambio de
  agenda, una reactivación o un aviso no altera por sí solo la cita.
- **FR-012.** Validar las transiciones en el momento en que se confirman.
  Desde **Confirmada** se admite **Cancelada**, **Atendida** o **No asistió**
  cuando sus condiciones se satisfacen. La reprogramación conserva
  **Confirmada** y registra el evento y sus asignaciones. La afectación
  describe la posibilidad de atención y conserva el estado de cita. Los
  estados terminales no admiten una nueva transición ordinaria. Admisión
  registra resultados administrativos con MFA y permiso específico conforme
  a AC-021, sin historia clínica ni inferencia automática.
- **FR-013.** Exigir un identificador de idempotencia en cada confirmación
  sensible. Vincularlo al actor, operación, objeto e intención equivalente.
  Antes de devolver un replay, comprobar autorización actual. Un cambio
  del contenido con la misma clave produce conflicto. La inmutabilidad del
  resultado histórico no convierte un ticket histórico en uno vigente.
- **FR-014.** Aplicar denegación por defecto, autorización por rol, acción,
  objeto y finalidad, MFA privilegiado y protección de solicitudes
  cruzadas de SPEC-001. Admisión recibe solo el contexto mínimo del trámite
  autorizado. Los permisos de reserva, programación, cambio por afectación y
  cierre de resultado son distintos. Administrar cuentas, consultar auditoría
  o programar agendas no concede por sí solo acceso a citas de terceros.
- **FR-015.** Reutilizar la bitácora inmutable. Registrar actor, objeto,
  instante, operación, resultado, correlación, motivo cuando corresponda y
  el cambio anterior y posterior necesario. Los éxitos se consolidan con la
  operación y se registran los fallos y denegaciones por la vía independiente
  de SPEC-001. Excluir DNI, credenciales y datos clínicos de eventos y mensajes.
- **FR-016.** Diferenciar ausencia de resultados y conflicto por cupo agotado
  (D4 §4.5, 409 de negocio). Explicar el conflicto y permitir retomar la búsqueda
  usando únicamente disponibilidad elegible. No mostrar quién reservó el cupo.
- **FR-017.** Acreditar WCAG 2.2 AA en los recorridos de aceptación con revisión
  automatizada y manual. Mantener acceso por formularios, teclado y lector de
  pantalla en escritorio y 320 CSS px. Ningún recorrido depende de IA.
- **FR-018.** Operar exclusivamente sobre HRA y datos sintéticos. Conservar las
  fronteras de identidad, referencia y notificación de la matriz siguiente.
  En SPEC-004 no se habilitan lista de espera, retenciones temporales,
  prioridades o cupos preferentes, acciones de terceros sin autorización,
  ni canales de pago o acreditación institucional.

### Trazabilidad con la documentación maestra

D4 edición 1.1, §4.5 y anexo A definen los resultados de origen. La etiqueta
COM-046 de esta rama sigue la secuencia v2 indicada por el usuario. El anexo I
de D4 usa ese identificador para una unidad histórica de consulta de
disponibilidad.

| Origen | Disposición en SPEC-004 | Trazabilidad local |
| --- | --- | --- |
| RF-024 P1 | Reserva confirmada desde un cupo elegible | FR-001–FR-004, AC-001–AC-005, SC-001–SC-003 |
| RF-025 P1 | Exclusión de doble reserva, incluidos 100 competidores válidos | FR-003–FR-005, AC-003–AC-005, AC-008, AC-011, SC-002 |
| RF-026 P1 | SIS y particular sintéticos. Referido condicionado a SPEC-005 y su RF-043 | FR-006, AC-007, SC-003 |
| RF-027 P1 | Ticket coherente del establecimiento único HRA | FR-004, FR-007, AC-003, AC-014, SC-001 |
| RF-028 P1 | Cancelación propia anterior al inicio y liberación condicionada | FR-009, FR-012, AC-013, AC-016, SC-004 |
| RF-029 P1 | Reprogramación atómica con identidad, historial y motivo. Vía separada por afectación | FR-010–FR-012, AC-014–AC-020, SC-004–SC-005 |
| RF-030 P1 | Idempotencia con autorización vigente y preservación de evidencia | FR-013–FR-015, AC-006, AC-023, SC-006 |
| RF-031 P2 | Diferido. La lista de espera requiere consentimiento revocable, reglas de orden y oferta y aviso controlado. Se conserva como ampliación futura de citas coordinada con SPEC-007. Liberar cupos no inscribe, avisa ni asigna por sí solo | FR-009, FR-018, RN-13–RN-15 |
| RF-032 P1 | Incorporado. Resultado administrativo explícito por Admisión con permiso específico y MFA. Inicio y fin delimitan las transiciones | FR-012, FR-014–FR-015, AC-021–AC-023, SC-005–SC-006 |
| RF-033 P1 | Incorporado. Reserva asistida con paciente vinculado, finalidades acotadas y atribución al empleado. Alta y búsqueda ampliada de pacientes quedan en el flujo posterior de identidad | FR-002, FR-014–FR-015, AC-009–AC-011, SC-006 |
| RF-034 P2 | Incorporado. Historia propia de citas. El portal ampliado y sus demás datos se mantienen en SPEC-006 | FR-008, FR-014, AC-012, SC-006 |
| RF-035 P2 | Incorporado en su alcance de separación. Confirmar una cita particular no afirma cobro. Tarifas institucionales, registro de pagos y cualquier integración de cobro quedan fuera de esta entrega | FR-006–FR-007, AC-007, SC-003 |
| RF-036 P1 | Conflicto de cupo agotado y alternativas sin filtración. La búsqueda sin coincidencias muestra un estado vacío | FR-016–FR-017, AC-004–AC-005, AC-025, SC-002, SC-007 |

#### Reglas de negocio D4 §2.4

| Regla | Aplicación y verificación |
| --- | --- |
| RN-01 | Un cupo existente equivale a una unidad con agenda e intervalo, FR-003, AC-003. |
| RN-02 | Máximo una cita confirmada por plaza, FR-004, SC-002. |
| RN-03 | Confirma la autoridad del sistema al consolidar cita, ocupación, ticket y evidencia, FR-004 y SC-001. |
| RN-04 | Conserva los topes de SPEC-003, FR-003, AC-005. |
| RN-05 | Exige validación sintética por modalidad sin inferirla del DNI, FR-006, AC-007. |
| RN-06 | La eventual referencia de prueba se distingue de REFCON, SPEC-005, FR-006. |
| RN-07 | Una referencia aceptada exige programación expresa en cupo real, SPEC-005/RF-043, FR-006. |
| RN-08 | Solo permite transiciones válidas, FR-012, AC-016, AC-022–AC-023. |
| RN-09 | Aplica propiedad y permiso por objeto en ambos canales, FR-001–FR-002, FR-008, FR-014. |
| RN-10 | IA fuera de alcance. SPEC-012 conserva la prohibición de prioridad clínica y cancelación sin confirmación. |
| RN-11 | Registra actor, instante, operación, resultado y correlación, FR-015, SC-006. |
| RN-12 | La misma intención autorizada no crea duplicados, FR-013, AC-006. |
| RN-13 | Diferida. Si se aprueba retención temporal, caduca y devuelve capacidad solo cuando corresponda. SPEC-004 confirma o rechaza sin retención intermedia. |
| RN-14 | Diferida. Los cupos preferentes requieren autorización y política configurable, auditable y no discriminatoria antes de habilitarse. |
| RN-15 | SPEC-007 conserva opt-in y minimización para confirmaciones y recordatorios. En SPEC-004 el ticket y la incidencia se consultan dentro del trámite autenticado. |
| RN-16 | SPEC-006/011 conservan el registro manual y la degradación de API Perú. La reserva reutiliza el vínculo sintético existente. |
| RN-17 | SPEC-011 conserva la frontera de identidad externa. SPEC-004 no otorga acreditación oficial. |
| RN-18 | Abre una afectación y una vía de reprogramación controlada, FR-011, AC-017–AC-020. |
| RN-19 | Solo HRA y datos sintéticos identificados, FR-018, SC-008. |
| RN-20 | Permite completar por formularios sin IA, FR-017, AC-024–AC-026. |

### Key Entities *(include if feature involves data)*

- **Cuenta, registro hospitalario y vínculo.** Identidades existentes que
  distinguen acceso digital, titular administrativo y asociación expresa.
- **Agenda y cupo.** Recursos existentes de SPEC-003. El UUID del cupo vincula
  la ocupación con su asignación e intervalo originales.
- **Cita.** Identidad persistente, titular, modalidad, cupo actual,
  estado, canal propio/asistido y trazabilidad de confirmación.
- **Condición de elegibilidad DEMO.** Resultado por titular y modalidad,
  procedencia sintética y vigencia. La referencia aceptada corresponde a
  la autoridad de SPEC-005 cuando exista.
- **Ticket.** Comprobante administrativo de la cita y su asignación vigente
  o histórica. No es credencial de acceso ni constancia de pago.
- **Historial de cita y afectación.** Cambios auditables con origen y destino
  cuando corresponda. La afectación enlaza el cambio de agenda con la cita y
  su resolución explícita.
- **Resultado administrativo y evidencia idempotente.** Atención o no
  asistencia constatada, y constancia del resultado de intentos equivalentes
  que evita repetir las mutaciones.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001.** El 100 % de las reservas exitosas de la muestra emite un solo
  ticket vigente y coherente con la cita. Cero tickets por intentos fallidos
  o cambios que no llegaron a consolidarse.
- **SC-002.** En una prueba de 100 solicitudes concurrentes elegibles por un
  único cupo libre, se consolida exactamente una confirmación y las restantes
  reciben el conflicto sin datos ajenos. La primera consulta posterior
  excluye ese cupo de filas y total. Cero duplicados y solapamientos por
  paciente en las carreras de aceptación.
- **SC-003.** Se acepta el 100 % de los casos sintéticos elegibles de SIS y
  particular de la muestra con cupo válido. Se rechaza el 100 % de los casos
  inhabilitados, vencidos, referidos pendientes o no elegibles. Cero
  confirmaciones falsas de cobertura o cobro.
- **SC-004.** En todas las reprogramaciones fallidas de la muestra, cita,
  ocupación y ticket originales permanecen íntegros. El 100 % de las reprogramaciones
  aceptadas deja motivo e historial. Toda cancelación o reprogramación
  aceptada actualiza la oferta conforme a la vigencia del cupo.
- **SC-005.** El 100 % de cambios de agenda de la muestra que afectan una cita
  activa deja una afectación trazable. Cero cancelaciones silenciosas,
  resultados automáticos de asistencia o transiciones terminales indebidas.
- **SC-006.** Cero divulgaciones de citas ajenas, duplicados por replay
  equivalente o éxitos sin auditoría obligatoria en la matriz de pruebas.
  El 100 % de reservas asistidas exitosas distingue al titular del empleado.
- **SC-007.** El 100 % de los recorridos de aceptación de AC-024–AC-026 se
  completa por teclado en escritorio y a 320 CSS px. Cero incumplimientos
  WCAG 2.2 AA detectados en esos recorridos mediante revisión automatizada
  y manual con lector de pantalla.
- **SC-008.** El 100 % de los registros y evidencias de aceptación utiliza
  datos sintéticos del HRA. Cero llamadas obligatorias a proveedores de
  identidad, mensajería, cobro o IA para completar los recorridos definidos.

## Assumptions

- **Dependencias integradas.** [SPEC-001](../001-auth-roles/spec.md) aporta
  cuenta, sesión, roles, vínculo, MFA y auditoría. [SPEC-002](../002-hra-catalogs/spec.md)
  aporta HRA, especialidades y consultorios. [SPEC-003](../003-medical-schedules/spec.md)
  aporta la oferta elegible, políticas, agenda y cupos. La cita reutiliza estas
  fuentes y no redefine la identidad del cupo ni la capacidad.
- **Identidad y referencias.** El flujo usa registros ya vinculados. Alta,
  corrección, representación y búsqueda ampliada de pacientes quedan fuera de
  SPEC-004, con trazabilidad a SPEC-006 y a SPEC-011 para el adaptador de
  identidad (D4 RF-009–RF-014). SPEC-005 conserva el expediente,
  autorización y estado de referencias recibidas y la asociación posterior
  de cita (RF-037–RF-045). Operar el establecimiento remitente queda fuera
  del alcance HRA.
- **Notificaciones.** La consulta propia muestra ticket y afectación en el
  trámite autenticado. Confirmaciones externas, recordatorios y avisos de
  lista de espera requieren SPEC-007, consentimiento, contenido mínimo y
  reglas de entrega (RF-031, RF-056, RN-15). Su ausencia no impide reservar.
- **Decisiones humanas pendientes de habilitación posterior.** Ratificar el
  origen, mantenimiento y vigencia de las condiciones por modalidad fuera de
  fixtures DEMO, incluyendo la validación de la referencia aceptada. Aprobar
  los supuestos extraordinarios de cancelación o reprogramación desde el inicio
  y el tratamiento de afectaciones sin solución. Cualquier excepción al límite
  por paciente, resultado administrativo disputado, rectificación de atención
  o no asistencia y delegación adicional de permisos requiere una decisión
  explícita. La aprobación de actores y controles de lista de espera, avisos,
  preferencias, representación y cualquier función financiera queda en sus
  incrementos. Las opciones pendientes permanecen inhabilitadas.
