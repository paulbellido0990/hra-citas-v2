# Feature Specification: SPEC-001 — Acceso seguro y roles

**Feature Branch**: `001-auth-roles`

**Created**: 2026-11-28

**Status**: Draft

**Input**: User description: "COM-004 — SPEC-001: Acceso seguro y roles. Requisitos de origen D4: RF-001 Registro con verificación de contacto, RF-002 Autenticación segura, RF-003 Cierre y expiración de sesiones, RF-004 Autorización por rol, recurso y acción dentro del HRA, RF-005 Auditoría de acciones sensibles, RF-006 Recuperación segura sin revelar existencia de cuentas, RF-007 DNI insuficiente como credencial, RF-008 MFA obligatorio para roles privilegiados. Protección contra intentos abusivos, mínimo privilegio, datos sintéticos, criterios de aceptación verificables y distinción entre cuenta digital y registro hospitalario."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Registro de cuenta digital con verificación de contacto e identidad diferenciada (Priority: P1)

Una persona usuaria del HRA crea una **cuenta digital** proporcionando un canal de
contacto único y una credencial secreta válida. Antes de quedar habilitada para acceder
a funcionalidades protegidas, debe confirmar la titularidad de su canal de contacto
mediante una verificación temporal de un solo uso. El registro de una cuenta digital no
crea automáticamente un **registro hospitalario** ni permite consultar o apropiarse de
un registro hospitalario existente presentando únicamente el DNI.

**Why this priority**: Es la puerta de entrada controlada al sistema; sin verificación
de contacto y separación explícita entre cuenta digital y registro hospitalario se
habilitarían suplantaciones de identidad y accesos indebidos.

**Independent Test**: Puede verificarse de forma independiente ejecutando un registro
con datos sintéticos, confirmando que el acceso permanece bloqueado antes de verificar
el contacto, activando la cuenta tras la verificación válida y comprobando que el DNI
por sí solo nunca otorga acceso ni vinculación automática a un registro hospitalario.

**Acceptance Scenarios**:

1. **Given** una persona sin cuenta digital registrada que ingresa un canal de contacto
   sintético válido y una credencial que cumple las reglas de seguridad, **When** envía
   su solicitud de registro, **Then** el sistema crea la cuenta digital en estado
   pendiente de verificación, emite una confirmación de un solo uso con vigencia
   limitada hacia ese contacto y mantiene bloqueado el acceso autenticado hasta
   completar la verificación.
2. **Given** una cuenta digital en estado pendiente con una confirmación de verificación
   vigente, **When** la persona completa la verificación dentro del plazo permitido,
   **Then** el sistema marca el contacto como verificado, activa la cuenta digital con
   el rol estándar de mínimo privilegio y mantiene dicha cuenta diferenciada de
   cualquier registro hospitalario no vinculado.
3. **Given** una confirmación de verificación expirada, alterada o ya utilizada,
   **When** se intenta completar la verificación de contacto, **Then** el sistema
   rechaza la operación sin activar una cuenta pendiente y sin modificar una cuenta
   previamente activada, mostrando un mensaje comprensible que no expone detalles
   internos ni información de otras cuentas.
4. **Given** una persona que conoce únicamente un DNI sintético asociado a un registro
   hospitalario del HRA, **When** intenta registrarse, autenticarse o reclamar acceso al
   registro hospitalario usando solo el DNI, **Then** el sistema rechaza la operación y
   exige el flujo completo de cuenta digital verificada y autorización correspondiente.
5. **Given** intentos fallidos o repetitivos de registro o verificación de contacto,
   **When** dichos intentos alcanzan el umbral definido contra intentos abusivos,
   **Then** el sistema activa una restricción temporal sobre los intentos subsecuentes y
   registra el evento en la auditoría de seguridad.

---

### User Story 2 - Autenticación segura, cierre y expiración de sesiones (Priority: P1)

Una persona usuaria con cuenta digital activa y contacto verificado inicia sesión
mediante su identificador de cuenta y su credencial secreta, nunca solo con su DNI.
Mientras su sesión esté vigente puede operar dentro del alcance autorizado; puede cerrar
su sesión explícitamente en cualquier momento y el sistema expira automáticamente toda
sesión inactiva o vencida para impedir su reutilización.

**Why this priority**: Garantiza que únicamente titulares autenticados accedan al
sistema y que las sesiones abandonadas o cerradas no representen un vector de acceso no
autorizado.

**Independent Test**: Puede verificarse probando inicios de sesión exitosos y fallidos
con cuentas sintéticas, comprobando la protección contra intentos abusivos, ejecutando
un cierre explícito de sesión y validando el rechazo de acciones posteriores al cierre o
al vencimiento de la sesión.

**Acceptance Scenarios**:

1. **Given** una cuenta digital verificada con rol estándar (no privilegiado), **When**
   la persona proporciona su identificador de cuenta y credencial válidos, **Then** el
   sistema inicia una sesión autenticada con el alcance mínimo de su rol y registra el
   acceso en auditoría.
2. **Given** un intento de inicio de sesión con credencial incorrecta, cuenta no
   verificada, cuenta inexistente o únicamente con DNI, **When** se envía la solicitud,
   **Then** el sistema deniega el acceso con un mensaje genérico que no revela si la
   cuenta existe ni qué dato falló, y audita el intento fallido.
3. **Given** intentos consecutivos fallidos de autenticación sobre una cuenta o un
   origen, **When** los fallos alcanzan el umbral definido contra intentos abusivos,
   **Then** el sistema activa una restricción temporal sobre los intentos subsecuentes
   dentro de la ventana de protección y registra el bloqueo en auditoría.
4. **Given** una persona con sesión autenticada activa, **When** solicita cerrar sesión,
   **Then** el sistema invalida esa sesión de inmediato, registra el cierre y rechaza
   cualquier intento posterior de reutilizarla para operaciones protegidas.
5. **Given** una sesión autenticada que supera el tiempo permitido de inactividad o su
   duración máxima absoluta, **When** se intenta realizar una operación protegida,
   **Then** el sistema invalida la sesión expirada y exige una nueva autenticación antes
   de continuar.

---

### User Story 3 - MFA obligatorio para roles privilegiados (Priority: P1)

Todo integrante del personal con rol privilegiado dentro del HRA (como administración de
seguridad/roles o personal con permisos elevados sobre registros de terceros) debe
completar obligatoriamente una verificación de segundo factor (MFA) para establecer una
sesión privilegiada. Ninguna operación privilegiada puede ejecutarse sin MFA configurado
y verificado.

**Why this priority**: Protege las cuentas de mayor impacto operativo y de privacidad
dentro del HRA, evitando que el compromiso de una sola credencial otorgue control
administrativo.

**Independent Test**: Puede verificarse intentando acceder con una cuenta privilegiada
sintética en tres escenarios: sin MFA configurado, con credencial primaria válida pero
sin completar el desafío MFA, y completando satisfactoriamente el desafío MFA.

**Acceptance Scenarios**:

1. **Given** una cuenta con rol privilegiado y MFA habilitado, **When** la persona
   ingresa sus credenciales primarias válidas, **Then** el sistema exige completar el
   segundo factor antes de otorgar la sesión y bloquea cualquier acceso a recursos
   protegidos mientras el desafío siga pendiente.
2. **Given** un desafío MFA vigente para una cuenta privilegiada, **When** la persona
   proporciona una verificación de segundo factor válida dentro del plazo, **Then** el
   sistema establece la sesión privilegiada y registra el evento MFA exitoso en
   auditoría.
3. **Given** un desafío MFA vigente para una cuenta privilegiada, **When** se envía
   cualquier verificación de segundo factor inválida o expirada, **Then** el sistema
   deniega el acceso de inmediato y registra el fallo en auditoría; si los intentos
   fallidos alcanzan el umbral definido contra intentos abusivos, aplica además la
   restricción temporal correspondiente y audita el bloqueo.
4. **Given** una cuenta asignada a un rol privilegiado que aún no tiene MFA configurado,
   **When** intenta acceder a operaciones privilegiadas, **Then** el sistema deniega el
   acceso a dichas operaciones y exige completar la configuración y verificación de MFA
   antes de habilitar la sesión privilegiada.

---

### User Story 4 - Autorización por rol, recurso y acción bajo mínimo privilegio en el HRA (Priority: P1)

Cada operación sobre un recurso protegido de HRA Citas V2 se evalúa de manera explícita
según el rol vigente de la cuenta autenticada, el recurso solicitado y la acción
pretendida dentro del ámbito exclusivo del HRA. Toda acción no permitida explícitamente
se deniega por defecto, impidiendo accesos cruzados a cuentas digitales o registros
hospitalarios ajenos y excluyendo cualquier operación de hospitales remitentes.

**Why this priority**: Materializa el principio de mínimo privilegio y la frontera del
HRA, evitando que una cuenta autenticada acceda a información o acciones fuera de su
competencia.

**Independent Test**: Puede verificarse ejecutando una matriz de pruebas con cuentas
sintéticas de distintos roles intentando acciones permitidas y prohibidas sobre recursos
propios, recursos de terceros, recursos administrativos y recursos fuera del alcance del
HRA.

**Acceptance Scenarios**:

1. **Given** una cuenta autenticada con un rol autorizado para realizar una acción
   específica sobre un recurso determinado del HRA, **When** solicita dicha acción,
   **Then** el sistema autoriza la operación dentro de ese alcance exacto.
2. **Given** una cuenta autenticada con rol estándar, **When** intenta consultar o
   modificar la cuenta digital o el registro hospitalario de otra persona, o ejecutar
   una acción administrativa, **Then** el sistema deniega la operación por defecto y
   registra la denegación en auditoría.
3. **Given** una cuenta digital verificada que no está vinculada ni autorizada sobre un
   registro hospitalario del HRA, **When** intenta acceder a dicho registro indicando su
   DNI, **Then** el sistema deniega el acceso respetando la separación entre cuenta
   digital y registro hospitalario.
4. **Given** cualquier cuenta del sistema, **When** intenta ejecutar una operación
   correspondiente a la gestión u operación de hospitales remitentes externos, **Then**
   el sistema rechaza la operación por estar fuera del alcance exclusivo del HRA.
5. **Given** una persona con sesión activa cuyos permisos o rol privilegiado son
   revocados o modificados por un administrador autorizado, **When** intenta ejecutar
   una acción que ya no corresponde a su rol vigente, **Then** el sistema deniega la
   operación de inmediato y audita el cambio de rol y el rechazo.

---

### User Story 5 - Recuperación segura de acceso sin revelar existencia de cuentas (Priority: P2)

Una persona usuaria que olvida o pierde su credencial puede solicitar la recuperación de
acceso mediante su canal de contacto. El sistema responde de manera observablemente
idéntica exista o no la cuenta, exige una confirmación temporal de un solo uso para
definir la nueva credencial, invalida cualquier sesión previa activa y rechaza intentos
de recuperación basados únicamente en el DNI.

**Why this priority**: Permite restablecer el acceso legítimo sin abrir brechas de
enumeración de cuentas ni de apropiación indebida.

**Independent Test**: Puede verificarse comparando la respuesta ante contactos
registrados y no registrados (ambos sintéticos), completando un restablecimiento válido,
verificando el cierre de sesiones previas y comprobando el rechazo de confirmaciones
reutilizadas o expiradas.

**Acceptance Scenarios**:

1. **Given** un formulario de recuperación de acceso, **When** se envía un canal de
   contacto registrado y en otra solicitud se envía un canal de contacto inexistente,
   **Then** el sistema presenta exactamente el mismo mensaje genérico y comportamiento
   observable en ambos casos sin revelar si existe una cuenta asociada.
2. **Given** una solicitud válida de recuperación sobre una cuenta digital verificada,
   **When** la persona utiliza la confirmación de un solo uso dentro de su ventana de
   vigencia y establece una nueva credencial válida, **Then** el sistema actualiza la
   credencial, invalida la confirmación para impedir su reutilización, cierra todas las
   sesiones activas previas de esa cuenta y registra el evento en auditoría.
3. **Given** una confirmación de recuperación expirada, alterada o ya utilizada,
   **When** se intenta completar el restablecimiento, **Then** el sistema rechaza el
   cambio sin alterar la credencial vigente ni revelar datos de la cuenta.
4. **Given** un solicitante que intenta recuperar acceso ingresando únicamente un DNI
   sin pasar por la verificación del canal de contacto, **When** envía la solicitud,
   **Then** el sistema rechaza la operación.
5. **Given** solicitudes repetitivas de recuperación de acceso, **When** dichas
   solicitudes alcanzan el umbral definido contra intentos abusivos, **Then** el sistema
   activa la restricción temporal correspondiente manteniendo respuestas que no revelen
   la existencia de cuentas y registra el evento en auditoría.

---

### User Story 6 - Auditoría inmutable de acciones sensibles (Priority: P2)

Todas las acciones sensibles relacionadas con registro, verificación, autenticación,
intentos abusivos, MFA, sesiones, recuperación, denegaciones de autorización y cambios
de roles o estado de cuenta se registran en una bitácora de auditoría inmutable. Los
registros permiten trazabilidad sin exponer secretos y solo pueden ser consultados por
roles del HRA expresamente autorizados.

**Why this priority**: Garantiza trazabilidad forense, rendición de cuentas y evidencia
verificable para el control de seguridad y el cumplimiento académico del proyecto.

**Independent Test**: Puede verificarse ejecutando eventos sensibles exitosos y fallidos
con cuentas sintéticas, comprobando la existencia e integridad de los registros
resultantes, validando que no contengan secretos y confirmando que roles no autorizados
no pueden consultarlos ni alterarlos.

**Acceptance Scenarios**:

1. **Given** la ejecución de cualquier acción sensible (verificación de contacto, inicio
   o cierre de sesión, intento fallido, restricción por abuso, desafío o cambio de MFA,
   recuperación de acceso, denegación de autorización o cambio de rol/estado de cuenta),
   **When** el evento concluye con éxito o rechazo, **Then** el sistema genera un
   registro de auditoría inmutable con actor (o contexto no autenticado), acción,
   recurso objetivo, fecha/hora, resultado e identificador de correlación, sin incluir
   contraseñas, códigos de verificación ni secretos MFA.
2. **Given** una cuenta con rol autorizado para auditoría y sesión verificada con MFA,
   **When** consulta los registros filtrando por rango de fechas, actor, tipo de acción,
   resultado o identificador de correlación, **Then** el sistema muestra los registros
   correspondientes dentro del alcance del HRA y audita dicha consulta.
3. **Given** una cuenta sin permisos de auditoría o cualquier cuenta que intente
   modificar o eliminar entradas de auditoría, **When** ejecuta la solicitud, **Then**
   el sistema deniega la operación y registra el intento no autorizado.

---

### Edge Cases

- **Registro con canal de contacto ya existente**: Si se intenta registrar una cuenta
  digital con un canal de contacto ya asociado a otra cuenta, el sistema impide crear
  duplicados y evita revelar información sensible de la cuenta preexistente.
- **Cuenta pendiente de verificación intentando autenticarse o recuperar acceso**: El
  sistema impide iniciar sesión y mantiene respuestas que no revelan el estado interno
  ni la existencia de la cuenta, permitiendo reenviar verificación dentro de límites
  antiabuso.
- **Cuenta suspendida, desactivada o con revocación de rol durante sesión activa**: Toda
  sesión activa afectada queda invalidada de inmediato o bloqueada en la siguiente
  operación protegida, sin permitir acciones residuales con permisos anteriores.
- **Múltiples sesiones concurrentes**: Al completar una recuperación de acceso, cambiar
  credenciales o revocar privilegios, todas las sesiones previas de esa cuenta deben
  quedar invalidadas.
- **Reutilización o expiración de confirmaciones**: Cualquier confirmación de
  verificación de contacto o de recuperación usada más de una vez o fuera de vigencia
  debe ser rechazada de forma determinista.
- **Separación cuenta digital vs. registro hospitalario**:
  - Una persona con registro hospitalario previo en el HRA pero sin cuenta digital no
    puede autenticarse ni consultar su información con el DNI hasta contar con una
    cuenta digital verificada y vinculación autorizada.
  - Una cuenta digital recién creada y verificada no obtiene acceso automático a ningún
    registro hospitalario hasta que exista autorización o vinculación validada bajo las
    reglas del HRA.
- **Pérdida o indisponibilidad del segundo factor (MFA) en rol privilegiado**: No debe
  existir omisión automática de MFA ni recuperación mediante DNI; el restablecimiento de
  MFA exige un procedimiento administrativo controlado, autorizado por un rol competente
  y completamente auditado, manteniendo el acceso privilegiado bloqueado mientras tanto.
- **Intentos abusivos repetitivos o distribuidos**: Las restricciones temporales deben
  contener ataques de fuerza bruta, enumeración o saturación de verificaciones sin
  exponer si una cuenta existe y sin generar denegación permanente irreversible para
  cuentas legítimas.
- **Datos sintéticos en evaluación**: Cualquier escenario de prueba, demostración o
  verificación debe operar exclusivamente con identidades, DNI, contactos y registros
  hospitalarios sintéticos.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001** *(Origen: RF-001)*: El sistema DEBE permitir el registro de una nueva
  cuenta digital exigiendo un canal de contacto único y una credencial secreta válida,
  manteniendo la cuenta inactiva para acceso protegido hasta completar la verificación
  del contacto.
- **FR-002** *(Origen: RF-001)*: El sistema DEBE emitir una confirmación de verificación
  de contacto de un solo uso y vigencia limitada, y DEBE activar la cuenta digital
  únicamente cuando la confirmación se valide dentro del plazo establecido.
- **FR-003** *(Origen: RF-001, RF-007)*: El sistema DEBE distinguir de forma explícita
  entre **cuenta digital** (identidad de acceso autenticado) y **registro hospitalario**
  (expediente administrativo de una persona en el HRA); la creación o existencia de uno
  NO DEBE crear, activar ni conceder acceso automático al otro.
- **FR-004** *(Origen: RF-007)*: El sistema NO DEBE aceptar el DNI por sí solo como
  credencial suficiente para registrarse, iniciar sesión, recuperar acceso, vincular una
  cuenta digital ni consultar o modificar un registro hospitalario.
- **FR-005** *(Origen: RF-002)*: El sistema DEBE autenticar a las personas usuarias
  mediante identificador de cuenta digital verificado y credencial secreta válida,
  devolviendo mensajes de error genéricos ante fallos que impidan inferir la existencia
  de cuentas o el campo erróneo.
- **FR-006** *(Origen: RF-002, RF-006, RF-008)*: El sistema DEBE aplicar protección
  contra intentos abusivos (restricciones temporales progresivas) en registro y
  verificación de contacto, inicio de sesión, verificación MFA y solicitudes de
  recuperación al alcanzar el umbral definido de intentos fallidos o repetitivos.
- **FR-007** *(Origen: RF-003)*: El sistema DEBE permitir el cierre explícito de sesión
  por parte de la persona autenticada, invalidando la sesión de forma inmediata e
  impidiendo su reutilización posterior.
- **FR-008** *(Origen: RF-003)*: El sistema DEBE expirar automáticamente las sesiones por
  inactividad y por duración máxima absoluta, y DEBE invalidar las sesiones activas
  previas cuando se complete una recuperación de acceso, cambie la credencial, se
  desactive la cuenta o se revoquen privilegios.
- **FR-009** *(Origen: RF-008)*: El sistema DEBE exigir autenticación multifactor (MFA)
  obligatoria para toda cuenta con rol privilegiado del HRA antes de habilitar la sesión
  y antes de permitir cualquier operación privilegiada.
- **FR-010** *(Origen: RF-008)*: El sistema DEBE bloquear el acceso a operaciones
  privilegiadas para cuentas privilegiadas sin MFA configurado, prohibir la omisión de
  MFA mediante recuperación simple o DNI y exigir un procedimiento administrativo
  autorizado y auditado ante pérdida del segundo factor.
- **FR-011** *(Origen: RF-004)*: El sistema DEBE evaluar y hacer cumplir la autorización
  por combinación de **rol, recurso y acción** en toda operación protegida dentro del
  HRA, aplicando denegación por defecto, principio de mínimo privilegio y prohibición
  de autoescalación de privilegios.
- **FR-012** *(Origen: RF-004)*: Las reglas de autorización DEBEN impedir el acceso no
  autorizado a cuentas digitales o registros hospitalarios de terceros y DEBEN excluir
  cualquier operación destinada a hospitales remitentes, manteniendo el alcance
  exclusivo del HRA.
- **FR-013** *(Origen: RF-006)*: El sistema DEBE proveer un flujo de recuperación segura
  de acceso mediante canal de contacto que emita respuestas observablemente idénticas
  exista o no la cuenta, exija una confirmación temporal de un solo uso y cierre todas
  las sesiones activas previas tras completar el restablecimiento.
- **FR-014** *(Origen: RF-005)*: El sistema DEBE registrar en auditoría toda acción
  sensible de acceso y seguridad: registro y verificación de contacto, inicio de sesión
  (exitoso y fallido), restricciones por intentos abusivos, desafíos y cambios de MFA,
  cierre o invalidación de sesión, solicitudes y cierres de recuperación, denegaciones
  de autorización, cambios de rol o estado de cuenta y consultas de auditoría.
- **FR-015** *(Origen: RF-005)*: Cada registro de auditoría DEBE consignar actor (o
  contexto no autenticado), tipo de acción, recurso objetivo, fecha/hora, resultado e
  identificador de correlación, DEBE ser inmutable frente a modificación o eliminación
  desde la aplicación, NO DEBE almacenar contraseñas, códigos de verificación ni
  secretos MFA, y solo DEBE ser consultable por roles autorizados bajo mínimo
  privilegio.
- **FR-016** *(Origen: Constitución I y VI)*: Todas las cuentas digitales, canales de
  contacto, DNI, registros hospitalarios y escenarios de verificación de esta
  especificación DEBEN utilizar exclusivamente datos sintéticos, prohibiendo datos
  personales o clínicos reales.

### Trazabilidad con Requisitos de Origen D4

| RF de origen (D4) | Descripción de origen | Requisitos funcionales cubiertos | Historias de usuario |
| --- | --- | --- | --- |
| RF-001 | Registro con verificación de contacto | FR-001, FR-002, FR-003, FR-016 | US1 |
| RF-002 | Autenticación segura | FR-005, FR-006, FR-016 | US2, US3 |
| RF-003 | Cierre y expiración de sesiones | FR-007, FR-008 | US2, US5 |
| RF-004 | Autorización por rol, recurso y acción dentro del HRA | FR-011, FR-012 | US4 |
| RF-005 | Auditoría de acciones sensibles | FR-014, FR-015 | US1, US2, US3, US4, US5, US6 |
| RF-006 | Recuperación segura sin revelar existencia de cuentas | FR-006, FR-008, FR-013 | US5 |
| RF-007 | DNI insuficiente como credencial | FR-003, FR-004 | US1, US2, US4, US5 |
| RF-008 | MFA obligatorio para roles privilegiados | FR-006, FR-009, FR-010 | US3, US6 |

### Key Entities *(include if feature involves data)*

- **Cuenta Digital**: Identidad de acceso al sistema HRA Citas V2 caracterizada por un
  canal de contacto único, estado de verificación de contacto, credencial secreta,
  estado de ciclo de vida (pendiente, activa, restringida temporalmente, suspendida o
  desactivada) y roles asignados. Es conceptualmente independiente del registro
  hospitalario.
- **Registro Hospitalario**: Expediente administrativo de una persona atendida o
  registrada en el HRA (por ejemplo, identificado mediante un DNI sintético o código
  administrativo del HRA). Su existencia no otorga cuenta digital ni acceso automático.
- **Confirmación de Verificación de Contacto**: Evidencia temporal de un solo uso
  asociada a una cuenta digital pendiente para comprobar la titularidad del canal de
  contacto antes de habilitar el acceso.
- **Rol y Permiso del HRA**: Agrupación de permisos mínimos definidos por combinación de
  recurso y acción exclusivamente dentro del HRA, clasificada en roles estándar (sin
  privilegios elevados) y roles privilegiados (sujetos a MFA obligatorio).
- **Sesión de Acceso**: Estado autenticado temporal asociado a una cuenta digital
  verificada, con instante de inicio, última actividad, vencimiento por inactividad y
  duración máxima, indicador de verificación MFA cuando corresponda y estado (activa,
  cerrada, expirada o revocada).
- **Desafío de Segundo Factor (MFA)**: Mecanismo de verificación adicional obligatorio
  para cuentas con roles privilegiados, con estado de configuración, validez temporal y
  control de intentos fallidos.
- **Solicitud de Recuperación de Acceso**: Proceso temporal de un solo uso para
  restablecer la credencial de una cuenta digital verificada sin revelar la existencia
  de la cuenta.
- **Registro de Auditoría de Seguridad**: Entrada inmutable que documenta un evento
  sensible de acceso o autorización con actor, acción, recurso objetivo, fecha/hora,
  resultado, identificador de correlación y motivo resumido, libre de credenciales o
  secretos.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: El 100 % de las cuentas digitales recién registradas permanecen bloqueadas
  para operaciones protegidas hasta completar la verificación de contacto dentro de su
  plazo de vigencia.
- **SC-002**: El 100 % de los intentos de registro, autenticación, recuperación de
  acceso o consulta de registros hospitalarios presentados únicamente con DNI son
  rechazados en las pruebas de aceptación.
- **SC-003**: El 100 % de las cuentas con roles privilegiados deben completar MFA antes
  de obtener sesión privilegiada; el 0 % de las operaciones privilegiadas se ejecutan
  sin verificación MFA vigente.
- **SC-004**: El 100 % de los escenarios de prueba de autorización por rol, recurso y
  acción aplican denegación por defecto frente a permisos insuficientes, acceso a
  recursos de terceros o intentos de operación de hospitales remitentes.
- **SC-005**: El 100 % de las sesiones cerradas explícitamente, expiradas por
  inactividad o duración máxima, o invalidadas tras recuperación o revocación de
  privilegios bloquean cualquier acción protegida en el primer intento posterior.
- **SC-006**: El 100 % de las solicitudes de recuperación sobre contactos registrados y
  no registrados producen respuestas observables idénticas para el solicitante (0 casos
  de enumeración de cuentas).
- **SC-007**: El 100 % de las secuencias simuladas de intentos abusivos en registro o
  verificación, autenticación, MFA y recuperación activan restricción temporal al
  alcanzar el umbral definido y generan su registro de auditoría.
- **SC-008**: El 100 % de las acciones sensibles definidas en FR-014 quedan consignadas
  en registros de auditoría completos e inmutables conforme a FR-015 (incluido el
  identificador de correlación), con 0 exposiciones de contraseñas, códigos de
  verificación ni secretos MFA.
- **SC-009**: Las personas usuarias con datos sintéticos válidos completan el registro
  con verificación de contacto en menos de 3 minutos y el inicio de sesión habitual en
  menos de 30 segundos, mediante flujos y mensajes accesibles alineados con WCAG 2.2
  nivel AA.

## Assumptions

- **Roles base del HRA**: Se asume una clasificación inicial entre roles estándar (por
  ejemplo, persona usuaria del HRA con acceso restringido a su cuenta digital y
  operaciones propias autorizadas) y roles privilegiados del HRA (personal operativo con
  acceso administrativo a registros de terceros y administración de roles/auditoría),
  todos sujetos a mínimo privilegio y MFA obligatorio cuando sean privilegiados.
- **Vinculación posterior con registro hospitalario**: La asociación formal entre una
  cuenta digital verificada y un registro hospitalario del HRA requiere validación o
  autorización institucional explícita y no ocurre de forma automática por coincidencia
  de DNI.
- **Parámetros temporales y umbrales antiabuso**: Se asumen plazos acotados según buenas
  prácticas de seguridad para vigencia de confirmaciones de verificación y recuperación,
  expiración por inactividad, duración máxima de sesión y umbrales de restricción ante
  intentos abusivos; sus valores numéricos exactos se determinarán en la fase de diseño
  sin alterar los criterios de aceptación funcionales.
- **Entorno sintético y canales controlados**: Todas las cuentas, contactos, DNI y
  registros hospitalarios utilizados durante el desarrollo, pruebas y evaluación
  académica son sintéticos, sin integración con padrones reales ni exposición de datos
  personales o clínicos reales.
- **Límites de alcance (fuera de SPEC-001)**: Quedan fuera de esta especificación la
  reserva, reprogramación y cancelación de citas, la gestión de agendas o cupos, el
  flujo funcional de referencias recibidas, la operación de hospitales remitentes, la
  asistencia administrativa automatizada y cualquier decisión clínica. Asimismo, esta
  especificación no anticipa decisiones tecnológicas, arquitectura detallada ni diseño
  de implementación.
