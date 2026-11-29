# Feature Specification: SPEC-003 — Médicos, turnos, agendas y disponibilidad del HRA

**Feature Branch**: `003-medical-schedules`

**Created**: 2026-11-29

**Status**: Políticas DEMO aprobadas en COM-033

**Input**: COM-032 y Documentación Maestra HRA, edición 1.1, anexo A, RF-018–RF-023.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Registrar médicos y habilitar su programación (Priority: P1)

Como persona autorizada para administrar el catálogo médico del HRA, quiero registrar
médicos sintéticos y asociarlos a especialidades y consultorios existentes para que
programación utilice relaciones válidas.

**Why this priority**: La identidad médica y sus relaciones vigentes son la base de la agenda.

**Independent Test**: Con catálogos sintéticos, registrar un médico, asociarlo a recursos
del HRA y comprobar que un recurso inactivo impide nuevas asignaciones.

**Acceptance Scenarios**:

1. **AC-001.** Dado un código sintético libre, al registrar un médico autorizado, se
   conserva una identidad estable y los datos administrativos mínimos.
2. **AC-002.** Dado un código ya usado, incluso por un médico inactivo, al intentar
   repetirlo con diferencias de mayúsculas o espacios exteriores, se rechaza el alta.
3. **AC-003.** Dada una especialidad vigente asociada al médico y un consultorio activo
   asociado a esa especialidad en SPEC-002, al configurar la relación utilizable para
   programación, se conserva la referencia a ambos catálogos.
4. **AC-004.** Dada una relación inexistente, inactiva o incompatible con la
   especialidad del consultorio, al intentar una nueva asignación, se rechaza.
5. **AC-005.** Dado un médico inactivado, sus agendas históricas siguen identificándolo
   y la consulta deja de ofrecer su capacidad futura. Una reactivación requiere
   relaciones vigentes y revisión expresa antes de volver a ofrecer cupos.

### User Story 2 - Preparar turnos, horarios y agendas compatibles (Priority: P1)

Como persona autorizada para programar, quiero asignar un médico a un consultorio, una
especialidad y un horario para organizar la oferta dentro de su disponibilidad autorizada.

**Why this priority**: Evita publicar capacidad que no se pueda atender.

**Independent Test**: Con un médico y catálogos activos, preparar dos agendas contiguas,
rechazar una solapada y comprobar los límites de tiempo y capacidad.

**Acceptance Scenarios**:

1. **AC-006.** Dada una disponibilidad autorizada, al preparar una agenda con fecha,
   turno, intervalo cubierto por dicha disponibilidad y relaciones activas, queda
   preparada y excluida de la consulta de cupos.
2. **AC-007.** Si el intervalo invade un descanso, queda fuera del horario autorizado,
   empieza en el pasado para una agenda nueva o tiene fin anterior o igual al inicio,
   la operación se rechaza sin consolidar cambios. Un tramo con cruce de medianoche
   debe presentarse como intervalos autorizados separados por fecha.
3. **AC-008.** Si dos intervalos efectivos se cruzan para un mismo médico, incluso en
   consultorios o especialidades distintos, la asignación incompatible se rechaza.
   Se aplica la misma regla cuando médicos diferentes reclaman simultáneamente el
   mismo consultorio.
4. **AC-009.** Si un intervalo comienza exactamente al finalizar otro y ambos cumplen
   sus restricciones, la contigüidad por sí sola permite la programación.
5. **AC-010.** Si la capacidad excede la permitida por la duración y el límite
   autorizados para la agenda, o es negativa o fraccionaria, el cambio se rechaza.
   Una capacidad de cero deja la agenda sin oferta.

### User Story 3 - Publicar capacidad y consultar cupos vigentes (Priority: P1)

Como persona autorizada para publicar, quiero verificar y publicar la capacidad
configurada. Como persona usuaria autenticada y autorizada, quiero consultar cupos
por fecha, médico y especialidad para conocer la oferta del HRA.

**Why this priority**: La oferta visible debe coincidir con la programación vigente.

**Independent Test**: Con agendas preparadas, publicar una y comprobar que solo sus
cupos futuros elegibles aparecen con la combinación correcta de filtros.

**Acceptance Scenarios**:

1. **AC-011.** Dada una agenda preparada y válida, al publicar se evalúa la
   elegibilidad que resultaría del cambio. Los cupos se muestran solo después de
   consolidar la publicación con su auditoría.
2. **AC-012.** Dada una agenda preparada, retirada, transcurrida o que perdió una
   condición de elegibilidad, al consultar no aparecen los cupos afectados en
   resultados ni totales. Si no hay coincidencias, se informa un resultado vacío.
3. **AC-013.** Al combinar fecha, médico y especialidad, únicamente aparecen cupos
   que cumplen todos los filtros. Se muestran fecha y hora local, denominación
   sintética, especialidad, HRA, cantidad disponible y momento de consulta.
4. **AC-014.** Consultar o publicar disponibilidad no asigna un cupo a una persona
   ni produce una confirmación de cita. La vista explica que la disponibilidad
   puede cambiar después de consultarla.
5. **AC-027.** Una sesión ausente, vencida o pendiente de MFA, o una cuenta sin
   permiso de consulta, no recibe cupos ni totales.

### User Story 4 - Gestionar ausencias, bloqueos y excepciones (Priority: P1)

Como persona autorizada para gestionar excepciones, quiero retirar la oferta afectada
por ausencias o impedimentos para que la consulta muestre capacidad utilizable.

**Why this priority**: Evita seguir ofreciendo cupos cuando cambian las condiciones.

**Independent Test**: Publicar una agenda sintética, bloquear un tramo, comprobar la
visibilidad de los cupos y levantar el bloqueo bajo condiciones vigentes.

**Acceptance Scenarios**:

1. **AC-015.** Dada una agenda publicada, al aplicar una ausencia o bloqueo con
   alcance temporal y motivo, los cupos cuyo intervalo se cruza con el bloqueo
   dejan de ofrecerse desde que el cambio se confirma.
2. **AC-016.** Un bloqueo parcial conserva los cupos elegibles no afectados. Varios
   bloqueos coincidentes retiran cada cupo una sola vez.
3. **AC-017.** Al levantar un bloqueo, los cupos transcurridos o todavía afectados
   por otra restricción permanecen fuera de oferta. La reanudación exige revisión
   expresa del alcance futuro y de las condiciones vigentes.
4. **AC-018.** Si coincide un bloqueo con una publicación o un cambio de capacidad,
   el resultado consolidado respeta todas las restricciones vigentes y conserva
   la historia de las operaciones aceptadas o rechazadas.

### User Story 5 - Controlar y auditar cambios sensibles (Priority: P2)

Como persona autorizada para revisar operaciones, quiero rastrear publicaciones,
cambios de capacidad y denegaciones para verificar quién actuó y con qué motivo.

**Why this priority**: El registro de capacidad proviene de RF-022 P2. Los controles
de acceso y auditoría exigidos por SPEC-001 aplican desde el primer incremento.

**Independent Test**: Ejecutar un cambio autorizado, un reintento, un cambio con datos
desactualizados y una denegación. Comparar el estado y la auditoría de cada caso.

**Acceptance Scenarios**:

1. **AC-019.** Al intentar una operación privilegiada sin permiso vigente, sin MFA
   verificado o sin protección válida contra solicitudes falsificadas, se deniega
   el cambio y se aplica la auditoría de seguridad de SPEC-001.
2. **AC-020.** Al cambiar capacidad, se exige motivo. El resultado exitoso conserva
   actor, recurso, valor anterior y posterior, fecha, motivo y correlación.
   Si falla el registro obligatorio, el cambio sensible tampoco se consolida.
   Si la agenda estaba publicada, la nueva capacidad solo se ofrece tras retirar la
   oferta anterior, validar el cambio y volver a publicar.
3. **AC-021.** Ante un reintento equivalente y autorizado, se devuelve el resultado
   previo sin duplicar capacidad ni evidencia de éxito. Un reintento incompatible
   con la misma clave se rechaza, igual que uno con autorización retirada.
4. **AC-022.** Ante dos cambios basados en el mismo estado inicial que no pueden
   coexistir, se conserva solo un resultado válido y se informa a la otra persona
   de que debe volver a consultar antes de intentar guardar.
5. **AC-023.** La revisión autorizada permite consultar la evidencia pertinente
   sin exponer credenciales ni motivos privados en la vista de disponibilidad.

### User Story 6 - Operar las vistas con teclado y tecnologías de asistencia (Priority: P2)

Como persona usuaria, quiero consultar y administrar según mis permisos sin depender
del ratón ni de distinguir colores.

**Why this priority**: El acceso a los recorridos principales debe cumplir WCAG 2.2 AA.

**Independent Test**: Completar un recorrido de publicación, bloqueo y consulta por
teclado en vistas móvil y escritorio, y revisar sus estados con lector de pantalla.

**Acceptance Scenarios**:

1. **AC-024.** Los campos y acciones tienen etiquetas comprensibles, foco visible y
   orden lógico. Se pueden usar los filtros y confirmar cambios solo con teclado.
2. **AC-025.** Carga, resultados vacíos, errores y confirmaciones se anuncian sin
   depender solo del color. Después de una acción, el foco permanece accesible.
3. **AC-026.** A 320 píxeles de ancho, las acciones siguen accesibles y el contenido
   esencial permanece legible. Cualquier región que requiera desplazamiento conserva
   acceso por teclado.

### Clarifications

#### Session 2026-11-29

- ¿Cuándo se hace visible una publicación nueva? La validación evalúa el estado que
  resultaría de publicar. La consulta incorpora los cupos elegibles después de que
  se confirme el cambio con su auditoría.
- ¿El bloqueo equivale a liberar una asignación? El bloqueo retira la oferta
  afectada. La ocupación se conserva hasta que una acción autorizada cambie la
  asignación y vuelva a comprobar conflictos.
- ¿Qué representa la cantidad publicada? Cuenta unidades elegibles en la consulta.
  El recorrido termina en la consulta informativa. Las reservas se tratarán en
  su propia especificación.

#### Decisiones DEMO aprobadas en COM-033

| Parámetro | Valor de arranque DEMO |
| --- | --- |
| Días de atención | Lunes a sábado. Domingo sin atención por defecto |
| Turno mañana | 08:00–12:00, máximo inicial de 12 cupos |
| Turno tarde | 14:00–17:00, máximo inicial de 9 cupos |
| Duración inicial | 20 minutos por atención |
| Horizonte de publicación | 30 días |
| Zona horaria | `America/Lima` |
| Feriados y excepciones | Configuración manual con autorización y auditoría |

Los valores son configurables, se validan antes de aplicarlos y quedan auditados.
Son parámetros de demostración y carecen de carácter institucional oficial.
Los inicios publicados deben ser futuros en la zona de la programación. La
habilitación excepcional de un día requiere configuración expresa y
disponibilidad médica autorizada.

| Rol | Acciones de SPEC-003 para la DEMO |
| --- | --- |
| PACIENTE | Consultar disponibilidad publicada |
| ADMISION_HRA | Consultar disponibilidad, administrar médicos, preparar agendas, publicar, modificar capacidad, aplicar bloqueos, retirar y reanudar |
| ADMIN_SEGURIDAD | Consultar disponibilidad, mantener parámetros y calendario autorizados, y revisar la auditoría de seguridad |

Los permisos de SPEC-001 y SPEC-002 se conservan. Toda acción administrativa
requiere un permiso explícito para el recurso y la acción, además de MFA
verificado. La misma persona puede preparar y publicar si tiene ambos permisos.
Los permisos de programación permiten la lectura administrativa mínima para
ejercer y revisar esas acciones.

Una agenda publicada se retira antes de editarla. La versión modificada se
valida y se publica mediante una acción expresa. Levantar un bloqueo o reactivar
un recurso tampoco repone automáticamente los cupos retirados.


### Edge Cases

- Hora de inicio igual a la de fin, cambio de fecha, intervalo transcurrido o
  existencia de huecos dentro de la disponibilidad.
- Recorte de capacidad con cupos ya publicados y revisión de una agenda que dejó de
  ser elegible por inactivación de un recurso.
- Agendas adyacentes que comparten un límite temporal, bloqueo de un solo tramo y
  bloqueos superpuestos.
- Cambios simultáneos de agenda, catálogo, ausencias o capacidad, incluso por
  personas autorizadas distintas.
- Permiso retirado entre la apertura del formulario y la confirmación, y repetición
  del cambio después de perder el permiso.
- Fecha sin oferta, combinación sin coincidencias y resultados que cambian entre una
  consulta y la siguiente.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001.** Registrar, consultar, editar, inactivar y reactivar médicos
  exclusivamente sintéticos del HRA. Conservar una identidad estable y un código
  administrativo único aun cuando cambien los datos descriptivos o el estado.
- **FR-002.** Referenciar las especialidades y los consultorios de
  [SPEC-002](../002-hra-catalogs/spec.md). Las nuevas asignaciones requieren médico
  activo, especialidad activa asociada al médico y consultorio activo asociado a
  dicha especialidad. Los cambios de catálogo que quitan elegibilidad retiran la
  oferta afectada y preservan la historia.
- **FR-003.** Configurar turnos y disponibilidad autorizada por fecha, con inicio y
  fin en hora local del HRA. Toda agenda debe quedar cubierta sin huecos por la
  disponibilidad aplicable. Un intervalo que cruza medianoche se expresa por fecha
  con tramos independientes, sujetos a autorización en cada fecha.
- **FR-004.** Preparar agendas para un médico, especialidad, consultorio, turno e
  intervalo del HRA. Rechazar superposiciones para el mismo médico o consultorio en
  asignaciones vigentes. Los extremos se consideran inicio incluido y fin excluido.
  Un bloqueo por sí solo no libera un consultorio para otra asignación.
- **FR-005.** Configurar capacidad en cupos enteros, con duración positiva y límite
  previamente autorizados para la programación aplicable. Cada unidad ocupa un
  intervalo completo dentro de la agenda. El total no puede exceder el límite
  aprobado ni el número de intervalos completos que caben sin superposición.
  Capacidad cero significa ausencia de oferta.
- **FR-006.** Distinguir agendas preparadas, publicadas y retiradas. Publicar solo al
  acreditar los requisitos de elegibilidad del estado resultante y confirmar el
  cambio auditado. Para modificar horarios, recursos o capacidad de una agenda ya
  publicada, retirar primero la oferta afectada y volver a validar antes de
  publicarla. Los bloqueos retiran la oferta afectada sin esperar esa revisión.
- **FR-007.** Registrar ausencias y excepciones con intervalo, alcance y motivo.
  Retirar los cupos efectivos que se crucen con el bloqueo y evaluar nuevamente al
  autorizar la reanudación. Preservar historia y demás restricciones vigentes.
- **FR-008.** Consultar solo cupos elegibles futuros por fecha, médico y
  especialidad, combinando filtros de forma acumulativa. Elegibilidad exige
  publicación vigente, recursos y relaciones válidos, capacidad acreditada y
  ausencia de un bloqueo aplicable. Los totales corresponden a la misma oferta
  filtrada y se informa el momento de consulta.
- **FR-009.** Reutilizar sesión, control por rol, recurso y acción (RBAC), MFA para
  operaciones privilegiadas, protección CSRF e idempotencia de
  [SPEC-001](../001-auth-roles/spec.md). Verificar permiso vigente al consolidar
  cada cambio o responder a un reintento. Los permisos de catálogos y de consulta
  no atribuyen por sí solos gestión de médicos, agenda, publicación o excepciones.
- **FR-010.** Resolver cambios concurrentes como operaciones completas, revalidando
  el estado de agenda, catálogos, capacidad, conflictos y bloqueos aplicables al
  confirmar. Rechazar cambios desactualizados o incompatibles con un mensaje que
  indique cómo recuperar el estado vigente.
- **FR-011.** Reutilizar la auditoría inmutable de SPEC-001. Registrar altas y cambios
  sensibles, publicación, bloqueos, reanudación y denegaciones aplicables. Exigir actor
  y motivo en modificaciones de capacidad, con valores anterior y posterior,
  recurso, instante, resultado y correlación. Preservar evidencia independiente de
  fallos o denegaciones según SPEC-001 y excluir secretos y datos personales reales.
- **FR-012.** Proveer interfaces WCAG 2.2 AA y acceso a información mínima por
  finalidad. La consulta de cupos excluye motivos internos, auditoría e identidad
  de las cuentas administrativas.

### Trazabilidad con la documentación maestra

| Origen D4, anexo A | Adaptación al HRA único | Requisitos | Verificación |
| --- | --- | --- | --- |
| RF-018 P1 | Médico sintético y agenda dentro de la disponibilidad autorizada | FR-001–FR-004 | AC-001–AC-007, SC-001–SC-002 |
| RF-019 P1 | Publicación por turno y horario. La sede se fija en HRA. Totales concordantes con cupos elegibles | FR-005, FR-006, FR-008 | AC-010–AC-014, SC-003 |
| RF-020 P1 | La ausencia o excepción retira la oferta afectada | FR-007, FR-008, FR-010 | AC-015–AC-018, SC-004 |
| RF-021 P1 | Rechazo de solapamientos de médico. Se comprueba también la ocupación incompatible del consultorio | FR-003, FR-004, FR-010 | AC-007–AC-009, AC-018, AC-022, SC-002, SC-005 |
| RF-022 P2 | Auditoría de cambio de capacidad con actor y motivo | FR-009–FR-011 | AC-019–AC-023, SC-005–SC-006 |
| RF-023 P2 | Consulta con filtros combinados de fecha, médico y especialidad. HRA es el único contexto | FR-008, FR-009, FR-012 | AC-012–AC-014, AC-023–AC-027, SC-003, SC-007 |

### Key Entities *(include if feature involves data)*

- **Médico sintético.** Identidad, código único, denominación ficticia y estado.
  Su alta no crea una cuenta de usuario ni concede permisos.
- **Especialidad y consultorio.** Recursos existentes de SPEC-002, referenciados
  con sus estados y asociación vigente.
- **Turno.** Tramo de programación identificado por fecha y horas locales.
- **Disponibilidad autorizada.** Intervalo aprobado para que un médico pueda
  programarse en una fecha. La disponibilidad por sí sola no ofrece cupos.
- **Agenda.** Asignación de médico, especialidad, consultorio y turno, con horario,
  capacidad configurada y estado de publicación. Las versiones previas se conservan
  para revisión autorizada.
- **Cupo de oferta.** Unidad de capacidad vinculada a un intervalo de agenda. Su
  elegibilidad depende de la publicación y condiciones vigentes.
- **Ausencia, bloqueo o excepción.** Restricción temporal aplicable al médico,
  consultorio o agenda, con alcance, motivo y estado.
- **Evento de auditoría.** Evidencia inmutable de una acción, correlación y
  resultado bajo las reglas de SPEC-001.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001.** El 100 % de las altas aceptadas en la muestra usa datos sintéticos HRA.
  El 100 % de las nuevas asignaciones con dependencias inválidas se rechaza.
- **SC-002.** El 100 % de los intervalos fuera de cobertura y de las superposiciones
  de médico o consultorio del conjunto de aceptación se rechaza. Los intervalos
  meramente contiguos y válidos se aceptan.
- **SC-003.** El 100 % de las combinaciones de filtros de la muestra devuelve las
  filas y totales esperados. Ninguna consulta muestra cupos no elegibles ni genera
  una reserva de cita.
- **SC-004.** El 100 % de los cupos bloqueados se excluye en la primera consulta
  posterior a consolidar el bloqueo, con cero pérdidas de cupos que siguen elegibles.
- **SC-005.** En cada carrera de aceptación queda cero solapamiento incompatible,
  cero exceso de capacidad y cero duplicados por reintentos equivalentes.
- **SC-006.** El 100 % de los cambios de capacidad aceptados tiene actor, motivo,
  valores anterior y posterior, resultado y correlación. Cero cambios sensibles
  quedan consolidados si falla su auditoría obligatoria.
- **SC-007.** Los recorridos de consulta, publicación y bloqueo se completan solo
  con teclado en las vistas de aceptación. La revisión automatizada y manual
  verifica cero incumplimientos WCAG 2.2 AA en esos recorridos.

## Assumptions

- Esta entrega describe un entorno académico del establecimiento único HRA. Se
  reutilizan los catálogos y controles existentes. Las fechas y valores de prueba
  son sintéticos y se interpretan en hora local de Ayacucho.
- **Alcance excluido.** Reserva, cancelación y reprogramación de citas, emisión de
  tickets, gestión de pacientes, referencias, integraciones externas, IA y operación
  multisede quedan fuera de SPEC-003.
- **Vigencia de parámetros.** La DEMO usa las decisiones de COM-033. Los valores
  requeridos deben encontrarse autorizados y vigentes al publicar. Ante ausencia
  o vencimiento de un parámetro requerido se impide publicar. La adopción para
  operación institucional requiere aprobación independiente.
