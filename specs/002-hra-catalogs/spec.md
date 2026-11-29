# Feature Specification: SPEC-002 — Establecimiento hospitalario y catálogos del HRA

**Feature Branch**: `002-hra-catalogs`

**Created**: 2026-11-29

**Status**: Draft

**Input**: User description: "COM-021 — SPEC-002: Establecimiento hospitalario y catálogos del HRA. Identificación y configuración del establecimiento HRA, administración de especialidades y consultorios basada en RF-016 y RF-017 adaptados al alcance institucional único del proyecto, consulta de catálogos activos, validación de datos, unicidad y desactivación lógica, reutilización de autenticación, RBAC, MFA y auditoría de SPEC-001, protección de operaciones administrativas, datos exclusivamente sintéticos, accesibilidad y criterios de aceptación verificables. Excluye operación multisede, gestión de pacientes, médicos, agendas, cupos, citas, referencias, integraciones externas e IA."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Identificación y configuración del establecimiento único HRA (Priority: P1)

El sistema mantiene una única ficha institucional de identificación y configuración
administrativa del Hospital Regional de Ayacucho (HRA), con datos exclusivamente
sintéticos (código institucional, nombre del establecimiento, dirección administrativa,
canal de contacto administrativo, horario general referencial de atención y estado
operativo). Las personas usuarias autenticadas pueden consultar esta identificación para
confirmar que operan dentro del HRA, mientras que únicamente el personal administrativo
autorizado con verificación multifactor (MFA) vigente puede actualizar los datos
configurables del establecimiento, sin posibilidad de crear sedes adicionales ni
administrar hospitales remitentes externos.

**Why this priority**: Establece la identidad institucional única del sistema y fija la
frontera del HRA para todos los catálogos y futuros flujos administrativos, evitando
operación multisede o ambigüedad institucional desde la base.

**Independent Test**: Puede verificarse de forma independiente consultando la ficha
institucional sintética inicial del HRA con una cuenta autenticada, actualizando sus
datos configurables con una cuenta administrativa privilegiada con MFA verificado,
comprobando que el cambio queda auditado y verificando que cualquier intento de crear un
segundo establecimiento o de editar sin autorización es rechazado.

**Acceptance Scenarios**:

1. **Given** el establecimiento único HRA configurado inicialmente con datos sintéticos,
   **When** una persona usuaria con sesión autenticada activa consulta la identificación
   del establecimiento, **Then** el sistema muestra la información vigente del HRA
   (código institucional, nombre, ubicación administrativa, canal de contacto, horario
   referencial y estado operativo) en solo lectura.
2. **Given** personal administrativo autorizado con sesión privilegiada y MFA verificado,
   **When** actualiza datos válidos de configuración del establecimiento HRA (como
   dirección administrativa sintética, teléfono o correo administrativo sintético, o
   horario general referencial), **Then** el sistema guarda los cambios sobre la única
   ficha institucional, actualiza su marca de modificación y registra el evento en la
   auditoría inmutable.
3. **Given** personal administrativo autorizado que intenta guardar la configuración del
   establecimiento con campos obligatorios vacíos, formato inválido o fuera de los
   límites permitidos, **When** envía la actualización, **Then** el sistema rechaza la
   operación sin alterar la configuración vigente e informa de forma clara y accesible
   los errores de validación.
4. **Given** cualquier intento de registrar un segundo establecimiento, dar de alta una
   sede adicional, gestionar un hospital remitente externo o eliminar el establecimiento
   único HRA, **When** se solicita dicha operación, **Then** el sistema la rechaza para
   preservar la unicidad institucional del HRA y registra el rechazo cuando corresponda.

---

### User Story 2 - Administración de especialidades del HRA (Priority: P1)

El personal administrativo autorizado con verificación MFA vigente gestiona el catálogo
de especialidades del HRA: puede registrar nuevas especialidades, consultar el listado
completo (incluyendo activas e inactivas), actualizar sus datos descriptivos, desactivar
lógicamente especialidades que dejen de ofrecerse y reactivar especialidades previamente
desactivadas. Cada especialidad posee un código único y un nombre único dentro del HRA,
sin eliminación física destructiva para preservar la integridad y trazabilidad histórica.

**Why this priority**: Las especialidades constituyen el catálogo maestro indispensable
para clasificar los consultorios y habilitar posteriormente los módulos administrativos
de oferta de atención del HRA.

**Independent Test**: Puede verificarse creando especialidades sintéticas, comprobando el
rechazo de códigos o nombres duplicados (incluyendo variaciones de mayúsculas o espacios),
editando una especialidad existente, desactivándola lógicamente, confirmando que se
conserva en el catálogo administrativo como inactiva y reactivándola nuevamente con
trazabilidad completa en auditoría.

**Acceptance Scenarios**:

1. **Given** personal administrativo autorizado con sesión privilegiada y MFA verificado,
   **When** registra una nueva especialidad del HRA con código único, nombre único y
   descripción opcional válidos, **Then** el sistema crea la especialidad en estado
   activo asociada al establecimiento HRA y registra el alta en auditoría.
2. **Given** una especialidad ya registrada en el HRA (activa o inactiva), **When** se
   intenta crear otra especialidad o editar una existente utilizando el mismo código o el
   mismo nombre normalizado (ignorando diferencias de mayúsculas, minúsculas y espacios
   sobrantes), **Then** el sistema rechaza la operación por duplicidad sin modificar el
   catálogo y muestra un mensaje comprensible.
3. **Given** una especialidad activa del HRA que no tiene consultorios activos asociados,
   **When** personal administrativo autorizado solicita su desactivación, **Then** el
   sistema la marca como inactiva mediante desactivación lógica (sin eliminar el
   registro), la excluye de los catálogos activos y registra el cambio de estado en
   auditoría.
4. **Given** una especialidad activa del HRA que tiene al menos un consultorio activo
   asociado, **When** personal administrativo autorizado intenta desactivarla sin haber
   desactivado o reasignado antes sus consultorios activos, **Then** el sistema rechaza
   la desactivación para evitar consultorios activos huérfanos e informa claramente el
   impedimento.
5. **Given** una especialidad previamente desactivada, **When** personal administrativo
   autorizado solicita su reactivación, **Then** el sistema la vuelve a habilitar en
   estado activo, la hace visible nuevamente en los catálogos activos y audita la
   reactivación.

---

### User Story 3 - Administración de consultorios del HRA (Priority: P1)

El personal administrativo autorizado con verificación MFA vigente gestiona los
consultorios físicos del HRA vinculados al catálogo de especialidades: puede registrar
nuevos consultorios asignados a una especialidad activa, consultar todos los consultorios
(activos e inactivos) filtrables por especialidad o estado, editar sus datos (nombre,
ubicación física interna sintética o especialidad activa asociada), desactivarlos
lógicamente y reactivarlos.

**Why this priority**: Los consultorios concretan la capacidad física organizativa de
cada especialidad dentro del establecimiento HRA y completan el catálogo base requerido
por RF-017.

**Independent Test**: Puede verificarse creando consultorios sintéticos vinculados a una
especialidad activa, comprobando el rechazo ante especialidad inexistente o inactiva,
verificando unicidad de código y nombre, editando ubicación o especialidad activa,
desactivando lógicamente un consultorio y verificando que su reactivación solo se permite
mientras su especialidad asociada permanezca activa.

**Acceptance Scenarios**:

1. **Given** una especialidad activa del HRA y personal administrativo autorizado con MFA
   verificado, **When** registra un nuevo consultorio con código único, nombre único,
   ubicación interna sintética y dicha especialidad asociada, **Then** el sistema crea el
   consultorio en estado activo dentro del establecimiento HRA y audita la operación.
2. **Given** un intento de crear un consultorio o de cambiar la especialidad asociada de
   un consultorio existente hacia una especialidad inexistente o inactiva, **When** se
   envía la solicitud, **Then** el sistema rechaza la operación sin guardar cambios e
   informa que la especialidad seleccionada no está disponible.
3. **Given** un consultorio ya registrado en el HRA (activo o inactivo), **When** se
   intenta crear otro consultorio o actualizar uno existente con un código o nombre
   normalizado duplicado dentro del establecimiento, **Then** el sistema rechaza la
   operación por unicidad sin alterar el catálogo existente.
4. **Given** un consultorio activo del HRA, **When** personal administrativo autorizado
   solicita su desactivación lógica, **Then** el sistema lo marca como inactivo sin
   eliminarlo físicamente, lo retira de inmediato de las consultas de catálogos activos y
   registra el cambio en auditoría.
5. **Given** un consultorio inactivo cuya especialidad asociada también está inactiva,
   **When** personal administrativo autorizado intenta reactivar el consultorio, **Then**
   el sistema rechaza la reactivación hasta que la especialidad asociada esté activa (o
   se reasigne el consultorio a una especialidad activa).

---

### User Story 4 - Consulta de catálogos activos del HRA (Priority: P1)

Una persona usuaria autenticada del HRA con sesión vigente (tanto persona usuaria con rol
estándar como personal operativo del HRA) consulta la identificación del establecimiento y
el catálogo de especialidades y consultorios actualmente activos, pudiendo filtrar los
consultorios activos por especialidad activa. Los elementos desactivados permanecen
ocultos en estas vistas de consulta operativa para evitar confusiones y mostrar siempre
información vigente.

**Why this priority**: Permite verificar el valor operativo inmediato de los catálogos
para los distintos perfiles del HRA y prepara la lectura consistente que consumirán los
módulos posteriores.

**Independent Test**: Puede verificarse autenticándose con una cuenta estándar sintética
que posea sesión vigente, consultando la identificación del HRA, listando especialidades
y consultorios activos, filtrando consultorios por especialidad y comprobando que ningún
elemento inactivo aparece en los resultados ni se habilita ninguna acción de modificación.

**Acceptance Scenarios**:

1. **Given** especialidades y consultorios activos e inactivos registrados en el HRA,
   **When** una persona usuaria autenticada con sesión vigente consulta el catálogo de
   especialidades activas, **Then** el sistema muestra únicamente las especialidades en
   estado activo en orden consistente y comprensible.
2. **Given** una persona usuaria autenticada que selecciona una especialidad activa para
   consultar sus consultorios disponibles, **When** solicita el listado de consultorios
   activos filtrado por esa especialidad, **Then** el sistema devuelve únicamente los
   consultorios activos asociados a dicha especialidad, excluyendo consultorios inactivos.
3. **Given** una especialidad o consultorio que acaba de ser desactivado lógicamente por
   administración, **When** una persona usuaria consulta los catálogos activos en la
   petición inmediata siguiente, **Then** el elemento desactivado ya no aparece en los
   resultados activos.
4. **Given** una consulta de catálogos activos donde no existen especialidades o
   consultorios activos para el filtro seleccionado, **When** el sistema responde,
   **Then** presenta un estado vacío claro, accesible y sin errores inesperados.

---

### User Story 5 - Protección de operaciones administrativas, control de acceso y auditoría (Priority: P1)

Todas las operaciones sobre la identificación del establecimiento y los catálogos del HRA
reutilizan la autenticación, las sesiones revocables, el control de acceso basado en roles
(RBAC) por recurso y acción, la obligatoriedad de MFA para operaciones privilegiadas y la
auditoría inmutable definidos en SPEC-001. Toda acción no permitida explícitamente se
deniega por defecto y se audita; toda mutación administrativa protege la integridad ante
reintentos repetidos y registra evidencia auditable con identificador de correlación.

**Why this priority**: Garantiza coherencia normativa con SPEC-001 y con el Principio IV
de la constitución, evitando que los nuevos módulos de negocio abran brechas de acceso,
omisión de MFA o falta de trazabilidad.

**Independent Test**: Puede verificarse ejecutando una matriz de control de acceso con
cuentas sintéticas no autenticadas, cuentas estándar, cuentas privilegiadas sin MFA
completado y cuentas privilegiadas con MFA verificado, comprobando denegaciones por
defecto, ausencia de efectos duplicados ante reintentos administrativos y registro
completo en la auditoría inmutable.

**Acceptance Scenarios**:

1. **Given** una persona sin sesión autenticada o con sesión expirada o revocada, **When**
   intenta consultar o modificar el establecimiento HRA, las especialidades o los
   consultorios, **Then** el sistema rechaza la solicitud exigiendo autenticación válida
   y registra la denegación en auditoría.
2. **Given** una cuenta autenticada con rol estándar (sin permiso administrativo sobre
   catálogos) o con pre-sesión pendiente de completar MFA, **When** intenta actualizar el
   establecimiento HRA o crear, editar, desactivar o reactivar una especialidad o
   consultorio, **Then** el sistema deniega la operación por defecto sin modificar datos
   y registra la denegación en auditoría.
3. **Given** personal administrativo autorizado con sesión privilegiada y MFA verificado
   que ejecuta una operación de escritura sobre el establecimiento, una especialidad o un
   consultorio, **When** la operación se completa exitosamente, **Then** el cambio y su
   registro de auditoría inmutable quedan consolidados de forma indivisible con actor,
   acción, recurso, identificador del elemento, resultado e identificador de correlación.
4. **Given** una solicitud administrativa repetida por reintento con la misma clave de
   idempotencia y el mismo contenido, **When** llega nuevamente al sistema, **Then** el
   sistema evita duplicar registros o efectos secundarios y devuelve el mismo resultado;
   si se reutiliza la misma clave con datos distintos, rechaza el conflicto sin alterar
   el estado vigente.

---

### Edge Cases

- **Duplicidad con variaciones tipográficas**: Códigos o nombres que difieren únicamente
  en mayúsculas/minúsculas o espacios iniciales, finales o intermedios repetidos (por
  ejemplo, `"Cardiología"` frente a `"  cardiología  "`) deben considerarse equivalentes
  para las reglas de unicidad y rechazarse como duplicados.
- **Unicidad preservada frente a registros inactivos**: Desactivar lógicamente una
  especialidad o consultorio no libera su código ni su nombre para crear un duplicado
  paralelo; si vuelve a necesitarse, debe reactivarse el registro existente para mantener
  integridad histórica.
- **Desactivación de especialidad con consultorios activos**: Intentar desactivar una
  especialidad mientras conserva al menos un consultorio activo debe rechazarse de forma
  determinista hasta desactivar o reasignar dichos consultorios.
- **Reactivación de consultorio con especialidad inactiva**: Intentar reactivar un
  consultorio cuya especialidad asociada fue desactivada debe rechazarse hasta que la
  especialidad esté activa o se asigne una especialidad activa.
- **Ediciones o altas concurrentes**: Dos administradores que intenten crear al mismo
  tiempo una especialidad o consultorio con el mismo código o nombre normalizado solo
  deben lograr un alta exitosa; la operación concurrente conflictiva debe rechazarse de
  forma segura sin corromper datos y registrando el rechazo.
- **Desactivación o reactivación repetida sobre el mismo estado**: Solicitar desactivar un
  registro ya inactivo o reactivar uno ya activo debe comportarse de manera predecible y
  segura sin alterar inconsistencias ni generar estados inválidos.
- **Eliminación física solicitada**: Cualquier intento de borrar físicamente el
  establecimiento HRA, una especialidad o un consultorio debe estar deshabilitado y
  rechazado; solo existe desactivación lógica sobre especialidades y consultorios, y el
  establecimiento único HRA nunca puede eliminarse.
- **Datos no sintéticos o entradas fuera de límites**: Textos vacíos, solo espacios,
  longitudes excesivas, caracteres de control inválidos o intentos de registrar sedes
  externas de hospitales remitentes deben rechazarse en la frontera de validación.
- **Filtrado de consultorios activos por especialidad inactiva o inexistente**: Si una
  persona usuaria consulta consultorios activos filtrando por una especialidad
  desactivada o inexistente, el sistema no debe exponer consultorios inactivos ni fallos
  internos; debe devolver un resultado vacío claro o indicar que el filtro no corresponde
  a una especialidad activa.
- **Pérdida de privilegios o cierre de sesión en curso**: Si los permisos administrativos
  o la sesión de un usuario son revocados mientras navega la gestión de catálogos, la
  siguiente operación debe denegarse de inmediato conforme a SPEC-001.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001** *(Origen: RF-016)*: El sistema DEBE mantener una única entidad de
  identificación y configuración del establecimiento Hospital Regional de Ayacucho (HRA),
  con atributos institucionales sintéticos (código institucional único, nombre del
  establecimiento, dirección administrativa, canal de contacto administrativo, horario
  general referencial de atención y estado operativo informativo que no bloquea la
  administración), prohibiendo la creación de establecimientos adicionales, sedes
  alternas o la eliminación de la ficha institucional.
- **FR-002** *(Origen: RF-016)*: El sistema DEBE permitir a las personas usuarias
  autenticadas con sesión activa consultar la identificación vigente del establecimiento
  HRA en modo de solo lectura.
- **FR-003** *(Origen: RF-016)*: El sistema DEBE permitir únicamente al personal
  administrativo autorizado (con permiso explícito y MFA verificado) actualizar los
  atributos configurables del establecimiento HRA (nombre sintético, dirección
  administrativa, canal de contacto administrativo, horario general referencial y estado
  operativo informativo), preservando su unicidad institucional y validando
  obligatoriedad, formato y límites de longitud antes de persistir cambios.
- **FR-004** *(Origen: RF-017)*: El sistema DEBE permitir al personal administrativo
  autorizado crear, consultar (activas e inactivas), editar, desactivar lógicamente y
  reactivar especialidades pertenecientes exclusivamente al establecimiento HRA.
- **FR-005** *(Origen: RF-017)*: Cada especialidad del HRA DEBE contar con un código
  identificador único normalizado, un nombre único normalizado (sin distinción de
  mayúsculas, minúsculas ni espacios redundantes), una descripción breve opcional y un
  estado lógico (activa o inactiva), rechazando duplicidades frente a especialidades
  activas e inactivas y prohibiendo la eliminación física destructiva.
- **FR-006** *(Origen: RF-017)*: El sistema DEBE impedir la desactivación lógica de una
  especialidad mientras existan consultorios activos asociados a ella, informando de forma
  clara el motivo del rechazo.
- **FR-007** *(Origen: RF-017)*: El sistema DEBE permitir al personal administrativo
  autorizado crear, consultar (activos e inactivos), editar, desactivar lógicamente y
  reactivar consultorios pertenecientes exclusivamente al establecimiento HRA, asociados
  obligatoriamente a una especialidad existente del HRA.
- **FR-008** *(Origen: RF-017)*: Cada consultorio del HRA DEBE contar con un código
  identificador único normalizado, un nombre único normalizado dentro del establecimiento,
  una ubicación física interna sintética obligatoria (referencia de piso, pabellón o
  ambiente), una especialidad asociada y un estado lógico (activo o inactivo), rechazando
  duplicidades frente a consultorios activos e inactivos y prohibiendo la eliminación
  física destructiva.
- **FR-009** *(Origen: RF-017)*: El sistema DEBE exigir que la especialidad asociada se
  encuentre activa al crear un consultorio, al cambiar la especialidad de un consultorio
  existente o al reactivar un consultorio previamente desactivado.
- **FR-010** *(Origen: RF-016, RF-017)*: El sistema DEBE proveer consultas de catálogos
  activos accesibles para toda cuenta digital autenticada con sesión vigente (excluyendo
  pre-sesiones pendientes de MFA), mostrando exclusivamente especialidades activas y
  consultorios activos (con filtrado por especialidad activa) y ocultando todo elemento
  inactivo.
- **FR-011** *(Reutilización de SPEC-001)*: Todas las operaciones de SPEC-002 DEBEN
  reutilizar la autenticación, sesiones revocables, autorización RBAC por rol, recurso y
  acción (con denegación por defecto) y obligatoriedad de MFA verificado para operaciones
  administrativas privilegiadas definidos en SPEC-001.
- **FR-012** *(Protección administrativa e integridad)*: Toda operación administrativa de
  creación, edición, desactivación o reactivación sobre el establecimiento HRA,
  especialidades o consultorios DEBE validar protección contra solicitudes cruzadas no
  autorizadas, garantizar consistencia atómica ante concurrencia y soportar idempotencia
  para evitar duplicidades ante reintentos.
- **FR-013** *(Auditoría inmutable — reutilización de SPEC-001)*: Toda actualización del
  establecimiento HRA, alta, edición, desactivación o reactivación de especialidades y
  consultorios, así como toda denegación de autorización sobre estos recursos, DEBE
  registrarse en la auditoría inmutable existente con actor, tipo de acción, recurso
  objetivo, identificador del registro afectado, fecha/hora, resultado e identificador de
  correlación, sin exponer secretos ni datos personales reales.
- **FR-014** *(Datos sintéticos y alcance HRA — Constitución I y VI)*: Todos los datos del
  establecimiento HRA, especialidades, consultorios y escenarios de prueba de esta
  especificación DEBEN ser exclusivamente sintéticos y permanecer estrictamente dentro
  del alcance operativo del HRA, excluyendo multisede, hospitales remitentes, pacientes,
  médicos, agendas, cupos, citas, referencias, integraciones externas e IA.
- **FR-015** *(Accesibilidad — Constitución VI)*: Las pantallas de consulta y
  administración del establecimiento HRA, especialidades y consultorios DEBEN cumplir con
  accesibilidad web alineada con WCAG 2.2 nivel AA, incluyendo navegación completa por
  teclado, foco visible, etiquetas semánticas, mensajes de error y confirmación accesibles
  y estructura adaptable.

### Trazabilidad con Requisitos de Origen D4

| RF de origen (D4) | Adaptación al alcance único del HRA | Requisitos funcionales cubiertos | Historias de usuario |
| --- | --- | --- | --- |
| RF-016 | Identificación y configuración administrativa única del establecimiento HRA (sin operación multisede) | FR-001, FR-002, FR-003, FR-010, FR-011, FR-012, FR-013, FR-014, FR-015 | US1, US4, US5 |
| RF-017 | Administración de especialidades y consultorios del HRA con validación, unicidad, desactivación lógica y consulta de catálogos activos | FR-004, FR-005, FR-006, FR-007, FR-008, FR-009, FR-010, FR-011, FR-012, FR-013, FR-014, FR-015 | US2, US3, US4, US5 |

### Key Entities *(include if feature involves data)*

- **Establecimiento HRA**: Registro institucional único que identifica y configura al
  Hospital Regional de Ayacucho dentro de la plataforma. Contiene código institucional
  sintético, nombre del establecimiento, dirección administrativa sintética, canal de
  contacto administrativo sintético, horario general referencial, estado operativo y
  marcas temporales de creación y actualización. No admite instancias múltiples ni
  eliminación.
- **Especialidad del HRA**: Unidad organizativa de atención del HRA (por ejemplo,
  especialidades sintéticas de consulta externa administrativa). Pertenece al
  establecimiento único HRA y posee código único normalizado, nombre único normalizado,
  descripción opcional, estado lógico (activa o inactiva) y marcas temporales de ciclo de
  vida (creación, actualización y desactivación cuando corresponda).
- **Consultorio del HRA**: Espacio físico administrativo asignado a una especialidad del
  establecimiento HRA. Posee código único normalizado, nombre único normalizado,
  ubicación interna sintética (pabellón, piso o ambiente), relación obligatoria con una
  especialidad del HRA, estado lógico (activo o inactivo) y marcas temporales de ciclo de
  vida.
- **Permiso y Registro de Auditoría de Catálogos (reutilizados de SPEC-001)**: Permisos
  explícitos por recurso y acción dentro del catálogo RBAC del HRA (consulta de catálogos
  activos y administración del establecimiento/catálogos con MFA obligatorio) y entradas
  inmutables de auditoría que documentan cambios y denegaciones sobre estas entidades.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: El 100 % de las consultas y actualizaciones de configuración operan sobre
  un único establecimiento HRA; el 100 % de los intentos de crear establecimientos
  adicionales, sedes externas o eliminar el establecimiento único son rechazados.
- **SC-002**: El 100 % de los intentos de registrar o editar especialidades y consultorios
  con códigos o nombres normalizados duplicados (ya sea frente a registros activos o
  inactivos), campos obligatorios inválidos o referencias a especialidades inexistentes o
  inactivas son rechazados sin corromper los catálogos.
- **SC-003**: El 100 % de las desactivaciones lógicas de especialidades y consultorios
  preservan el registro histórico sin borrado físico y retiran el elemento de las
  consultas de catálogos activos desde la consulta inmediata posterior; el 100 % de los
  intentos de desactivar una especialidad con consultorios activos o reactivar un
  consultorio cuya especialidad está inactiva son bloqueados.
- **SC-004**: El 100 % de las operaciones administrativas de escritura sobre el
  establecimiento, especialidades y consultorios rechazan solicitudes no autenticadas,
  cuentas sin permiso explícito o sesiones privilegiadas sin MFA verificado, manteniendo
  el 0 % de modificaciones no autorizadas.
- **SC-005**: El 100 % de las operaciones administrativas exitosas y denegaciones de
  autorización sobre el establecimiento y los catálogos quedan registradas en la
  auditoría inmutable con actor, acción, recurso, resultado e identificador de
  correlación, y el 100 % de los reintentos idempotentes con la misma clave y carga
  evitan duplicar registros.
- **SC-006**: El 100 % de los registros iniciales, escenarios de prueba y demostraciones
  del establecimiento, especialidades y consultorios utilizan exclusivamente datos
  sintéticos, con 0 datos personales o clínicos reales y 0 funcionalidades fuera del
  alcance del HRA.
- **SC-007**: El personal administrativo autorizado completa el alta o actualización de
  una especialidad o consultorio en menos de 1 minuto y cualquier persona usuaria
  autenticada consulta especialidades y consultorios activos en menos de 15 segundos,
  mediante interfaces verificadas con 0 violaciones de accesibilidad WCAG 2.2 nivel AA y
  navegables íntegramente por teclado.

## Assumptions

- **Reutilización directa de SPEC-001**: SPEC-002 se apoya integralmente en las cuentas
  digitales, sesiones revocables, roles y permisos RBAC, verificación MFA obligatoria,
  protección administrativa e infraestructura de auditoría inmutable ya entregadas y
  aprobadas en SPEC-001.
- **Asignación de permisos sobre catálogos**: Se asume que la administración de la ficha
  del establecimiento HRA y de los catálogos de especialidades y consultorios corresponde
  exclusivamente a roles privilegiados del HRA con permisos explícitos asignados y MFA
  verificado, mientras que las personas usuarias con rol estándar y personal operativo
  autenticado disponen únicamente de consulta sobre el establecimiento y los catálogos
  activos.
- **Datos sintéticos de línea base**: La ficha inicial del establecimiento HRA y un
  conjunto mínimo de especialidades y consultorios sintéticos se proveerán como datos de
  prueba controlados y reproducibles, sin incorporar códigos oficiales reales sensibles ni
  información personal real.
- **Reglas de desactivación conservadoras**: Mientras no existan módulos posteriores de
  agendas o citas en esta etapa, la única restricción de integridad para desactivar una
  especialidad es la ausencia de consultorios activos asociados; las restricciones frente
  a agendas o citas activas se incorporarán cuando dichas especificaciones entren en
  alcance.
- **Límites explícitos de alcance (fuera de SPEC-002)**: Quedan estrictamente excluidos
  la operación multisede, la gestión de hospitales remitentes externos, la gestión de
  pacientes o historias clínicas, el catálogo de médicos o profesionales de salud,
  agendas, horarios detallados por médico, cupos, reserva/reprogramación/cancelación de
  citas, flujo de referencias recibidas, integraciones con servicios externos (padrones,
  registros nacionales de establecimientos u otros sistemas) y cualquier funcionalidad de
  inteligencia artificial. Asimismo, esta especificación no define arquitectura técnica,
  diseño de base de datos ni contratos HTTP detallados (correspondientes a la fase de
  planificación).
