# Feature Specification: Portal integral del paciente del HRA y acceso asistido

**Feature Branch**: `006-patient-portal`

**Created**: 2026-11-30 (America/Lima)

**Status**: Especificación, Plan y Tasks remediados tras Analyze — Pendiente autorización de Implement (sin código implementado)

**Input**: HRA Citas V2 — SPEC-006 — `patient-portal` — objetivo `v0.6.0`. Requisitos de origen D4 `RF-009`–`RF-015` y `RF-034`, trazabilidad `E2E-01`–`E2E-03`, Constitución 1.0.0, delimitación exclusiva del Hospital Regional de Ayacucho (HRA) y datos sintéticos sobre la línea base integrada `4f0b9f4a22f794febaed38ce5c5c0d2242878b39` (`SPEC-001`–`SPEC-005`).

## Clarifications

### Session 2026-11-30

- Q: Cuando una cuenta digital verificada aún no tiene vínculo hospitalario, ¿cómo debe operar el portal y el flujo de vinculación? (`FR-003`) → A: Opción A — El portal se limita a orientar claramente al titular para coordinar la vinculación presencial o administrativa con Admisión HRA, conservando intacto el flujo exclusivo de vinculación explícita con MFA de `SPEC-001` (sin autovinculación, sin envío de solicitudes de vinculación desde el portal y manteniendo separados el alta manual y la vinculación).
- Q: Tras el alta manual de un paciente sintético (`RF-013`), ¿qué campos del registro hospitalario son corregibles por Admisión HRA? (`FR-007`) → A: Opción A — Solo son corregibles los atributos descriptivos (nombre completo sintético) y el estado de cobertura administrativa simulada (`RF-014`); el DNI sintético y el código administrativo de historia HRA permanecen inmutables tras el alta manual.
- Q: Para el consentimiento opt-in de notificaciones administrativas (`RF-015`), ¿qué canal de contacto debe aplicarse en `SPEC-006`? (`FR-009`) → A: Opción A — Se utiliza exclusivamente el correo sintético ya verificado de la cuenta digital (`SPEC-001`), sin registrar canales alternativos adicionales ni procesos paralelos de verificación en `SPEC-006`.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Acceder al portal propio y consultar el perfil administrativo autorizado (Priority: P1)

Como paciente titular con cuenta digital verificada, quiero ingresar a un portal propio unificado donde vea el resumen de mi situación administrativa en el Hospital Regional de Ayacucho, mi registro hospitalario vinculado, mi estado de cobertura administrativa simulada (SIS simulado o no verificado), el origen y momento de mis datos y accesos directos claros a mis trámites, sin memorizar identificadores técnicos ni ver información de terceros.

**Why this priority**: Unifica la experiencia fragmentada actual del titular, resuelve el acceso comprensible al propio expediente administrativo y materializa la visibilidad transparente del origen de datos y del estado SIS simulado/no verificado (`RF-011`, `RF-014`).

**Independent Test**: Autenticarse con una cuenta sintética `PACIENTE` vinculada y con otra cuenta sintética `PACIENTE` aún no vinculada; comprobar en la primera la visualización completa de su resumen propio y en la segunda la guía comprensible de ausencia de vínculo, verificando además que ninguna cuenta puede consultar expedientes ajenos.

**Acceptance Scenarios**:

1. **AC-001.** Dada una persona titular con cuenta digital activa, contacto verificado, sesión vigente y vínculo hospitalario activo en el HRA, cuando ingresa a su portal del paciente, ve una vista unificada rotulada inequívocamente como entorno sintético del HRA con: identificación de su cuenta verificada, resumen de su registro hospitalario vinculado (nombre sintético, código administrativo de historia HRA y referencia de documento sintético enmascarada o controlada según proyección propia), origen y fecha/hora de registro o actualización de esos datos (`RF-011`), su estado de cobertura administrativa simulada (`RF-014`) y accesos directos a sus trámites propios.
2. **AC-002.** El estado de cobertura administrativa (`RF-014`) se deriva directamente de la única autoridad de elegibilidad simulada vigente en el sistema (`SPEC-004`), sin crear una fuente paralela: decisión SIS elegible vigente se muestra como «SIS simulado elegible», ausencia de evidencia SIS vigente como «Estado SIS no verificado» y decisión SIS negativa vigente como «No elegible en entorno sintético». Siempre se rotula explícitamente como condición administrativa de prueba que no constituye acreditación oficial del SIS ni habilita por sí misma beneficios reales.
3. **AC-003.** Dada una persona titular con cuenta digital verificada pero sin vínculo hospitalario vigente, cuando ingresa al portal, el sistema muestra claramente su estado de cuenta, le permite consultar la información general del establecimiento HRA y los catálogos activos (`SPEC-002`), le informa que aún no cuenta con registro hospitalario vinculado, bloquea los trámites propios que requieren vínculo y presenta las instrucciones claras para regularizar la vinculación con Admisión HRA, sin sugerir ni habilitar autovinculación mediante DNI.
4. **AC-004.** Si la sesión vence, es revocada o una persona no autenticada intenta ingresar al portal o a cualquiera de sus secciones, el sistema impide mostrar datos personales sintéticos, informa el motivo con lenguaje comprensible y ofrece retomar el inicio de sesión o la recuperación de acceso existente (`SPEC-001`).

---

### User Story 2 - Gestionar trámites propios integrados desde el portal del paciente (Priority: P1)

Como paciente titular, quiero acceder de forma coherente desde mi portal a las especialidades activas, disponibilidad de cupos, reserva propia, historial y tickets de citas, cancelación, reprogramación y seguimiento de mis referencias recibidas, comprendiendo en lenguaje claro el estado de cada trámite y sin duplicar reglas ni registros existentes.

**Why this priority**: Integra en una sola experiencia comprensible el valor operativo entregado en `SPEC-002`–`SPEC-005` y completa la dimensión de portal de la historia propia de citas (`RF-034`).

**Independent Test**: Recorrer con un paciente sintético vinculado el portal y acceder consecutivamente a especialidades activas, disponibilidad, reserva/cancelación/reprogramación, historial propio de citas con tickets y seguimiento de referencias propias, comprobando continuidad de sesión, claridad de estados y aislamiento total frente a otro titular.

**Acceptance Scenarios**:

1. **AC-005.** Desde el portal del paciente, el titular vinculado visualiza un resumen comprensible de su actividad propia —citas próximas confirmadas, avisos de afectación de agenda pendientes si existen, acceso a su historial completo de citas (`RF-034`) y estado de sus referencias recibidas (`SPEC-005`)— junto con accesos directos claramente rotulados hacia consulta de especialidades y consultorios activos (`SPEC-002`), disponibilidad de cupos (`SPEC-003`), nueva reserva (`SPEC-004`), gestión de citas y tickets (`SPEC-004`) y seguimiento de referencias (`SPEC-005`).
2. **AC-006.** Cada estado administrativo de citas (confirmada, afectada, cancelada, atendida, no asistió) y de referencias (recibida, en evaluación, observada, aceptada sin cita, aceptada con programación pendiente de comprobación, aceptada con cita confirmada, rechazada, cerrada) se presenta en lenguaje comprensible para el paciente, diferenciando explícitamente una referencia aceptada de una cita confirmada y mostrando el rótulo de simulación en trámites referidos.
3. **AC-007.** Todas las operaciones de lectura y escritura de catálogos, disponibilidad, citas, tickets y referencias invocadas desde el portal reutilizan exactamente las reglas de autorización, exclusión de doble reserva, idempotencia y auditoría de `SPEC-002`–`SPEC-005`, sin duplicar registros ni abrir rutas paralelas de negocio.
4. **AC-008.** Si el titular no tiene citas previas, no tiene referencias registradas o no encuentra disponibilidad para una especialidad seleccionada, el portal presenta estados vacíos claros, comprensibles y orientados a la siguiente acción permitida, sin exponer errores técnicos ni información de otros pacientes.

---

### User Story 3 - Registrar manualmente un paciente sintético y corregir sus datos de forma controlada (Priority: P1)

Como personal autorizado de Admisión del HRA con MFA vigente, quiero registrar manualmente un paciente ficticio del HRA y corregir de forma controlada sus datos administrativos cuando corresponda, conservando el origen y momento de cada registro, trazabilidad completa y protección estricta contra búsquedas masivas de DNI.

**Why this priority**: Cubre las brechas centrales de identidad administrativa manual (`RF-009`, `RF-011`, `RF-012`, `RF-013`, `RF-014`) respetando la separación entre cuenta digital y registro hospitalario y sin adelantar el adaptador externo de `SPEC-011`.

**Independent Test**: Como `ADMISION_HRA` con MFA y permisos específicos, registrar un paciente sintético nuevo, comprobar unicidad y origen `manual HRA`, consultar el registro de forma puntual sin listado abierto, aplicar una corrección administrativa con motivo y verificar el historial y la auditoría; comprobar denegación para `PACIENTE`, sesiones sin MFA e intentos repetitivos de búsqueda de DNI.

**Acceptance Scenarios**:

1. **AC-009.** Dado personal autorizado de `ADMISION_HRA` con sesión, MFA y permiso específico de alta manual de pacientes sintéticos, cuando registra manualmente un paciente ficticio del HRA con DNI sintético válido, código administrativo de historia HRA sintético, nombre completo sintético y estado de cobertura administrativa simulada (por defecto «No verificado» si no se acredita elegibilidad sintética), se crea el registro hospitalario rotulado como sintético con procedencia explícita de registro manual HRA y marca temporal de creación (`RF-009`, `RF-011`, `RF-014`).
2. **AC-010.** El alta manual rechaza datos faltantes, formatos ajenos al conjunto sintético controlado o duplicidad de DNI sintético o código de historia HRA (incluso bajo solicitudes concurrentes), sin crear cuentas digitales, sin otorgar acceso al portal y sin exponer datos de registros preexistentes en el mensaje de error. Un reintento equivalente con la misma clave de idempotencia devuelve el resultado consolidado sin duplicar el registro ni la auditoría.
3. **AC-011.** El registro hospitalario creado o actualizado deja constancia auditable y consultable (según permiso) de su procedencia administrativa (`manual HRA`, `semilla DEMO` o `heredado previo a SPEC-006`, según evidencia disponible) y del momento de registro y última modificación, señalando explícitamente que en esta etapa no se realiza consulta ni validación ante registros externos oficiales (`RF-010`, `RF-011`).
4. **AC-012.** Personal autorizado de `ADMISION_HRA` con MFA y permiso de corrección puede actualizar únicamente el nombre completo sintético y el estado de cobertura administrativa simulada SIS (`RF-014`, operando sobre la única autoridad de elegibilidad simulada de `SPEC-004` sin modificar elegibilidad `PARTICULAR` ni `REFERRED`) del registro hospitalario sintético consignando un motivo administrativo obligatorio y preservando trazabilidad de la corrección (actor, instante, campos afectados, motivo y procedencia). El DNI sintético y el código administrativo de historia HRA permanecen inmutables tras el alta manual y todo intento de alterarlos es rechazado, manteniendo intactos los vínculos de cuenta y sin alterar retrospectivamente citas, tickets ni referencias ya consolidadas (`RF-013`).
5. **AC-013.** El sistema prohíbe listados masivos, directorios abiertos o búsquedas por prefijo/comodín sobre pacientes o DNI. Toda consulta puntual por DNI sintético o código de historia HRA está restringida a personal autorizado con MFA y permiso explícito, sujeta a límites estrictos de tasa/abuso por actor y auditoría obligatoria de cada consulta y cada bloqueo (`RF-012`). Ningún titular ni tercero puede usar un DNI como credencial, consulta o medio de vinculación.

---

### User Story 4 - Administrar contacto y consentimiento opt-in para notificaciones futuras (Priority: P1)

Como paciente titular autenticado, quiero revisar mi contacto administrativo y otorgar o revocar de forma expresa mi consentimiento opt-in para recibir avisos administrativos futuros, sabiendo exactamente qué implica ese consentimiento y distinguiéndolo de las conformidades para trámites asistidos.

**Why this priority**: Atiende `RF-015` de manera coordinada con `SPEC-001` y `SPEC-007`, garantizando consentimiento explícito, revocable y auditable sin adelantar el motor de entrega de notificaciones.

**Independent Test**: Como `PACIENTE` autenticado, verificar que el consentimiento de notificaciones inicia desactivado (opt-in estricto), activarlo expresamente registrando fecha/hora y auditoría, revocarlo luego comprobando que la revocación no afecta sesiones, citas, referencias ni conformidades de asistencia vigentes, y comprobar que el portal informa que el envío de avisos se habilitará en una etapa posterior.

**Acceptance Scenarios**:

1. **AC-014.** En la sección de contacto y preferencias del portal, el titular visualiza su canal de contacto verificado de la cuenta digital (`SPEC-001`) y el estado actual de su consentimiento de notificaciones administrativas, que inicia por defecto en estado no otorgado (opt-in obligatorio, nunca preseleccionado).
2. **AC-015.** El titular puede otorgar o revocar libremente su consentimiento opt-in para futuras notificaciones administrativas del HRA (confirmaciones, recordatorios y avisos de afectación) exclusivamente sobre el correo sintético verificado de su cuenta digital (`SPEC-001`), sin registrar canales alternativos adicionales, quedando registrada de forma indivisible y auditable la decisión (estado vigente, fecha/hora de otorgamiento o revocación y versión/alcance del aviso informado), con explicación clara de que el envío automático de notificaciones aún no se encuentra activo en esta versión (`SPEC-007`).
3. **AC-016.** El portal separa visual y funcionalmente: (a) el contacto verificado de acceso y recuperación de la cuenta (`SPEC-001`), (b) el consentimiento opt-in para notificaciones administrativas futuras (`RF-015`), y (c) las conformidades puntuales y temporales que el titular emite para que un integrante de `ADMISION_HRA` ejecute una reserva, resolución de afectación o programación referida asistida (`SPEC-004`/`SPEC-005`). Otorgar o revocar el consentimiento de notificaciones no otorga ni revoca conformidades de programación asistida, ni viceversa.

---

### User Story 5 - Operar acceso asistido autorizado con límites claros y trazabilidad (Priority: P2)

Como personal autorizado de Admisión del HRA con MFA vigente y como paciente titular que requiere apoyo administrativo, quiero disponer de un flujo de acceso asistido claro, acotado y trazable donde cada acción administrativa quede atribuida al personal actuante y sujeta a permisos explícitos y conformidades vigentes.

**Why this priority**: Consolida en el dominio del portal el alcance permitido del acceso asistido sin debilitar las garantías de autorización por objeto ni los controles de conformidad individual de `SPEC-004` y `SPEC-005`.

**Independent Test**: Verificar con `ADMISION_HRA` (MFA verificado) y un `PACIENTE` vinculado que Admisión solo puede registrar/corregir/vincular expedientes sintéticos con sus permisos específicos y ejecutar trámites asistidos de citas o referencias únicamente con conformidad individual vigente del titular, mientras cualquier intento sin conformidad, con conformidad revocada/expirada o fuera de ámbito es denegado y auditado.

**Acceptance Scenarios**:

1. **AC-017.** El acceso asistido de `ADMISION_HRA` se circunscribe estrictamente a: (a) registro manual sintético, consulta puntual protegida y corrección controlada de registros hospitalarios (`RF-009`, `RF-012`, `RF-013`), (b) vinculación explícita cuenta verificada ↔ registro hospitalario (`SPEC-001`), y (c) trámites asistidos de citas (`SPEC-004`) y programación referida (`SPEC-005`) únicamente cuando exista una conformidad individual vigente emitida por el titular y los permisos específicos del personal.
2. **AC-018.** La condición de personal `ADMISION_HRA` no permite suplantar al titular, modificar el consentimiento opt-in de notificaciones del paciente (`RF-015`), consultar listados masivos de pacientes ni ejecutar reservas asistidas sin conformidad vigente; toda acción asistida deja evidencia auditable diferenciando al titular beneficiario del personal ejecutor.
3. **AC-019.** Desde el portal propio, el titular puede acceder de manera comprensible a los controles existentes para emitir o revocar conformidades individuales de asistencia (`SPEC-004`) y de programación referida (`SPEC-005`), visualizando con claridad que se trata de autorizaciones puntuales con vigencia temporal limitada, distintas de su consentimiento de notificaciones.

---

### User Story 6 - Usar el portal del paciente con accesibilidad WCAG 2.2 AA y lenguaje comprensible (Priority: P1)

Como paciente titular o personal autorizado del HRA, quiero navegar por el portal del paciente y las vistas de gestión de registro sintético mediante teclado y tecnologías de asistencia, en escritorio y dispositivos móviles, con lenguaje claro, estética sobria y rotulado inequívoco del entorno de prueba.

**Why this priority**: Asegura cumplimiento verificable de la Constitución VI y de los criterios de usabilidad y accesibilidad para personas usuarias finales del portal.

**Independent Test**: Completar los recorridos esenciales del portal del paciente y del registro/corrección manual por teclado y lector de pantalla en escritorio y 360 CSS px, comprobar el reflujo a 320 CSS px y validar ausencia de violaciones WCAG 2.2 AA.

**Acceptance Scenarios**:

1. **AC-020.** Todas las vistas nuevas e integradas del portal del paciente y de gestión de registro hospitalario sintético presentan lenguaje comprensible, jerarquía de encabezados semántica, estética institucional sobria coherente con la plataforma actual (sin rediseñar globalmente el sistema ni afirmar que representa la interfaz oficial del HRA) y rotulado textual claro del entorno sintético comprensible sin depender del color.
2. **AC-021.** Los recorridos esenciales del portal del paciente (acceso al resumen propio, navegación a trámites, control de contacto y consentimiento opt-in, estados vacíos y manejo de errores) y de Admisión (alta manual y corrección controlada) se completan íntegramente por teclado con foco visible, nombres accesibles, anuncios de estado y errores asociados a sus campos en escritorio y a 360 CSS px; a 320 CSS px se verifica específicamente el reflujo sin pérdida de contenido ni desplazamiento horizontal innecesario conforme a WCAG 2.2 AA.

---

### Edge Cases

- **Cuenta verificada sin vínculo hospitalario**: El titular accede al portal en modo limitado (perfil de cuenta, establecimiento HRA, catálogos activos y guía de vinculación), pero no puede ver datos de registro inexistente ni reservar/consultar citas o referencias propias hasta que exista vínculo autorizado.
- **Intento de vinculación o consulta usando solo DNI**: Cualquier persona no autorizada o cuenta `PACIENTE` que intente buscar o reclamar un registro hospitalario proporcionando únicamente un DNI sintético recibe rechazo sin revelar si dicho DNI existe en el HRA.
- **Búsqueda repetitiva de DNI por personal autorizado (`RF-012`)**: Si una cuenta `ADMISION_HRA` excede el umbral de consultas puntuales por DNI en la ventana controlada, el sistema bloquea temporalmente nuevas búsquedas para esa cuenta, devuelve un mensaje claro sin divulgar registros y registra un evento de abuso en la auditoría inmutable.
- **Duplicidad y concurrencia en alta o corrección manual**: Dos intentos simultáneos de registrar el mismo DNI sintético o el mismo código de historia HRA consolidan exactamente un registro; el segundo recibe conflicto sin divulgar datos del titular existente. Un reintento idempotente equivalente del mismo actor recupera el resultado original sin duplicar filas ni eventos de éxito.
- **Corrección controlada sobre un paciente con citas o referencias activas**: La corrección administrativa aplica únicamente sobre el nombre completo sintético y el estado de cobertura administrativa simulada, conserva inmutables el DNI sintético, el código administrativo de historia HRA y la identidad interna del registro hospitalario, rechaza cualquier intento de modificar esos identificadores y preserva vínculos vigentes, historial de citas/tickets y referencias sin crear expedientes paralelos ni alterar resultados históricos ya consolidados.
- **Estado SIS no verificado o no elegible en DEMO**: Si un paciente sintético tiene estado SIS «No verificado» o «No elegible en entorno sintético», el portal lo comunica claramente y las reglas de `SPEC-004` continúan impidiendo confirmar citas bajo modalidad SIS hasta que exista condición elegible sintética vigente.
- **Revocación cruzada de consentimientos**: Revocar el consentimiento opt-in de notificaciones (`RF-015`) no cancela citas, no revoca sesiones ni invalida conformidades de asistencia (`SPEC-004`/`SPEC-005`); a la inversa, revocar una conformidad de asistencia no modifica la preferencia ni el consentimiento de notificaciones.
- **Sesión expirada o revocada durante una operación**: Si la sesión vence o se revocan permisos mientras el titular o `ADMISION_HRA` intenta guardar preferencias, registrar o corregir datos, la operación se deniega antes de consolidar o repetir resultados, se resguarda la integridad de datos y se orienta al usuario a autenticarse nuevamente.
- **Fallo de auditoría obligatoria**: Si falla el registro de evidencia de auditoría en un alta manual, corrección controlada o cambio de consentimiento opt-in, la modificación de negocio no se consolida y el intento fallido queda registrado según la política de auditoría de `SPEC-001`.
- **Datos con apariencia real o fuera del conjunto sintético**: Se rechaza cualquier alta o corrección con patrones ajenos a los identificadores sintéticos permitidos o con contenido clínico (diagnósticos, tratamientos o historia clínica).
- **Pantallas estrechas (360 CSS px y reflujo a 320 CSS px)**: Tarjetas de resumen, tablas/listas de citas y referencias, controles de consentimiento y formularios administrativos adaptan su distribución sin truncar acciones ni perder visibilidad de avisos de estado o simulación.

## Requirements *(mandatory)*

### Clasificación de capacidades existentes frente a brechas de SPEC-006

Antes de introducir nuevas capacidades, `SPEC-006` audita y reutiliza la línea base integrada (`SPEC-001`–`SPEC-005`, 85 operaciones existentes) y delimita exactamente lo ya cubierto, lo nuevo y lo diferido:

| Capacidad / Origen | Estado en `SPEC-001`–`005` | Disposición en `SPEC-006` |
| --- | --- | --- |
| Registro de cuenta, verificación de contacto, login, sesiones, MFA y recuperación (`SPEC-001`) | **Existente** | Reutilización íntegra sin duplicar flujos ni credenciales |
| Vínculo explícito cuenta ↔ registro hospitalario (`SPEC-001`) | **Existente** | Reutilización íntegra; se integra orientación en el portal ante ausencia de vínculo |
| Catálogos HRA y ficha del establecimiento único (`SPEC-002`) | **Existente** | Reutilización íntegra desde accesos directos del portal |
| Disponibilidad de cupos elegibles (`SPEC-003`) | **Existente** | Reutilización íntegra desde accesos directos del portal |
| Reserva propia y asistida, cancelación, reprogramación, tickets y conformidades (`SPEC-004`) | **Existente** | Reutilización íntegra sin duplicar motores ni rutas de negocio |
| Seguimiento propio de referencias y conformidades referidas (`SPEC-005`) | **Existente** | Reutilización íntegra con resumen y explicación comprensible de estados en el portal |
| Autorización RBAC/por objeto, anti-abuso, idempotencia y auditoría (`SPEC-001`–`005`) | **Existente** | Reutilización íntegra y extensión aditiva de permisos y acciones de auditoría nuevas |
| `RF-009` Registro manual de paciente ficticio | **Pendiente** | **Nuevo en SPEC-006**: alta manual sintética por `ADMISION_HRA` con MFA |
| `RF-010` Consulta autorizada mediante API Perú y FastAPI | **Diferido** | **Diferido a SPEC-011**: no se implementa FastAPI ni API Perú; `SPEC-006` deja explícita la frontera manual sintética |
| `RF-011` Origen y momento de los datos | **Pendiente** | **Nuevo en SPEC-006**: metadatos de procedencia administrativa (`manual HRA` / `semilla DEMO`) y marcas temporales; procedencia externa diferida a `SPEC-011` |
| `RF-012` Protección frente a búsquedas masivas de DNI | **Parcialmente cubierto** | **Completado para ámbito local en SPEC-006**: prohibición de directorios abiertos, consulta puntual autorizada con MFA, limitación de tasa/abuso y auditoría; cuota externa diferida a `SPEC-011` |
| `RF-013` Corrección controlada de datos | **Pendiente** | **Nuevo en SPEC-006**: corrección controlada por `ADMISION_HRA` con MFA, motivo obligatorio e historial trazable |
| `RF-014` Estado SIS simulado o no verificado | **Parcialmente cubierto** | **Completado en SPEC-006**: visualización clara en perfil propio y gestión/consulta administrativa rotulada como simulada, coherente con la elegibilidad DEMO de `SPEC-004` |
| `RF-015` Contacto para notificaciones opt-in | **Parcialmente cubierto** | **Completado en capa de consentimiento/preferencias en SPEC-006**: control opt-in expreso, revocable y auditable; la entrega efectiva de avisos permanece diferida a `SPEC-007` |
| `RF-034` Historia propia de citas | **Existente (núcleo en `SPEC-004`), parcial en experiencia unificada** | **Integrado en SPEC-006**: acceso unificado en el portal del paciente con resumen, estados comprensibles, historial y tickets reutilizando `SPEC-004` |

### Functional Requirements

- **FR-001** *(Origen: Portal del paciente, `RF-034`, `SPEC-001`–`005`)*: El sistema DEBE ofrecer un portal unificado del paciente autenticado que centralice el acceso a su perfil administrativo propio, su resumen de citas próximas e historial (`RF-034`), sus tickets, sus referencias recibidas, los catálogos activos del HRA, la disponibilidad de cupos y los controles de contacto y consentimiento, reutilizando las capacidades y reglas vigentes de `SPEC-001`–`SPEC-005` sin duplicar motores de negocio.
- **FR-002** *(Origen: `RF-011`, `RF-014`, `SPEC-001`)*: Cuando el titular autenticado posee un vínculo hospitalario vigente, el portal DEBE mostrar automáticamente su resumen administrativo propio autorizado —sin exigir que el paciente introduzca manualmente identificadores técnicos internos— incluyendo nombre sintético, código administrativo de historia HRA, origen y momento de los datos (`RF-011`) y estado de cobertura administrativa simulada (`RF-014`), rotulado explícitamente como entorno sintético.
- **FR-003** *(Origen: `SPEC-001`, Experiencia del paciente)*: Cuando una cuenta digital verificada no posee vínculo hospitalario vigente, el portal DEBE presentar un estado claro y comprensible explicando las funciones disponibles en modo limitado, impidiendo el acceso a trámites que requieren titularidad hospitalaria y orientando al titular para coordinar la vinculación presencial o administrativa con Admisión HRA, conservando intacto el flujo exclusivo de vinculación explícita con MFA de `SPEC-001` (sin autovinculación, sin envío de solicitudes de vinculación desde el portal y manteniendo separados el alta manual y la vinculación).
- **FR-004** *(Origen: `RF-009`, `RF-011`, `RF-014`)*: El sistema DEBE permitir a personal autorizado de `ADMISION_HRA`, con sesión vigente, MFA verificado y permiso explícito, registrar manualmente un paciente ficticio del HRA consignando DNI sintético único, código de historia HRA sintético único, nombre completo sintético, estado de cobertura administrativa simulada (por defecto «No verificado») y procedencia administrativa (`manual HRA`) con marca temporal, manteniendo separación estricta respecto de la creación de cuentas digitales y aplicando protección de idempotencia ante reintentos.
- **FR-005** *(Origen: `RF-010`, `RF-011`, Constitución I y II)*: El sistema NO DEBE adelantar ni invocar servicios externos reales ni simulados de consulta de identidad (API Perú ni microservicio auxiliar de `SPEC-011`) en esta entrega; toda captura y actualización en `SPEC-006` DEBE operar de forma manual sobre datos sintéticos del HRA, registrando origen y momento de los datos de manera extensible para la futura integración controlada en `SPEC-011`.
- **FR-006** *(Origen: `RF-012`, `RF-007` de `SPEC-001`)*: El sistema DEBE prohibir directorios abiertos, listados masivos y búsquedas por prefijo o comodín sobre pacientes o DNI. Toda consulta puntual de un registro hospitalario sintético por DNI sintético o código HRA DEBE restringirse a personal HRA autorizado con MFA y permiso explícito, someterse a límites estrictos de abuso/tasa por actor, evitar la enumeración frente a cuentas no autorizadas y auditar cada consulta y cada bloqueo. El DNI nunca constituirá credencial suficiente ni autorización para consultar o vincular expedientes.
- **FR-007** *(Origen: `RF-013`, `RF-011`)*: El sistema DEBE permitir a personal autorizado de `ADMISION_HRA`, con MFA verificado y permiso explícito, realizar correcciones controladas exclusivamente sobre el nombre completo sintético y el estado de cobertura administrativa simulada (`RF-014`) de un registro hospitalario sintético, exigiendo motivo administrativo obligatorio, manteniendo inmutables el DNI sintético y el código administrativo de historia HRA (rechazando todo intento de alterarlos), actualizando la marca temporal y la procedencia de la corrección, preservando un historial auditable e inmutable de cambios (actor, fecha/hora, motivo y campos modificados) y manteniendo intactas las relaciones con cuentas vinculadas, citas y referencias.
- **FR-008** *(Origen: `RF-014`, `SPEC-004`)*: El sistema DEBE derivar el estado de cobertura administrativa simulada mostrado al titular y a Admisión exclusivamente desde la única autoridad de elegibilidad simulada de `SPEC-004` (decisión SIS elegible vigente → «SIS simulado elegible»; ausencia de evidencia SIS vigente → «Estado SIS no verificado»; decisión SIS negativa vigente → «No elegible en entorno sintético»), sin crear una segunda fuente de verdad independiente, con advertencia textual inequívoca de que se trata de un estado sintético de prueba y no de una verificación oficial SIS. Toda actualización autorizada de cobertura SIS DEBE respetar la vigencia, procedencia y reglas de reserva existentes, NO DEBE modificar elegibilidad `PARTICULAR` ni `REFERRED` como efecto secundario y NO DEBE alterar retrospectivamente citas, tickets ni referencias ya consolidadas.
- **FR-009** *(Origen: `RF-015`, coordinación `SPEC-001`/`SPEC-007`)*: El sistema DEBE permitir exclusivamente al titular autenticado revisar el correo sintético ya verificado de su cuenta digital (`SPEC-001`) y otorgar o revocar de forma expresa su consentimiento opt-in para notificaciones administrativas futuras (`SPEC-007`) exclusivamente sobre dicho correo verificado —sin registrar canales alternativos adicionales en `SPEC-006`—, iniciando siempre en estado no otorgado, registrando fecha/hora de otorgamiento o revocación y evidencia de auditoría, e informando explícitamente que el envío automático de avisos aún no se encuentra activo.
- **FR-010** *(Origen: `RF-015`, `SPEC-004`, `SPEC-005`)*: El sistema DEBE mantener separados en datos, reglas de autorización e interfaz de usuario: (a) el contacto verificado de acceso y recuperación de la cuenta (`SPEC-001`), (b) el consentimiento opt-in revocable para futuras notificaciones (`RF-015`), y (c) las conformidades individuales temporales para asistencia en citas (`SPEC-004`) y programación referida (`SPEC-005`), garantizando que modificar uno no altera ni sustituye a los demás.
- **FR-011** *(Origen: Acceso asistido, `SPEC-001`, `SPEC-004`, `SPEC-005`)*: El sistema DEBE limitar el acceso asistido de `ADMISION_HRA` a las operaciones explícitamente autorizadas por permiso y MFA vigente (alta manual, consulta puntual protegida, corrección controlada, vinculación cuenta-registro y trámites asistidos respaldados por conformidad individual vigente del titular), impidiendo la suplantación del titular o la alteración por terceros de su consentimiento de notificaciones, y preservando atribución diferenciada de titular y personal en cada registro y evento de auditoría.
- **FR-012** *(Origen: `RF-034`, `SPEC-002`–`005`, Experiencia del paciente)*: El portal del paciente DEBE presentar los estados de citas, afectaciones, tickets y referencias en lenguaje claro y comprensible, distinguiendo inequívocamente una referencia aceptada de una cita confirmada, ofreciendo estados vacíos claros, mensajes de error comprensibles sin detalles internos y recuperación ordenada ante pérdida de sesión o restricciones de acceso.
- **FR-013** *(Origen: Constitución IV, `SPEC-001`)*: Toda operación sensible introducida o integrada en `SPEC-006` —alta manual de paciente sintético, consulta puntual por DNI/código HRA, bloqueo por límite de abuso, corrección controlada de registro hospitalario, cambios en estado de cobertura simulada, otorgamiento o revocación de consentimiento opt-in y denegaciones de autorización— DEBE validar autorización por objeto y permisos vigentes antes de consolidar o repetir resultados, garantizar consolidación indivisible entre efecto de negocio y evidencia de auditoría de éxito, y registrar fallos o denegaciones sin exponer datos sensibles ni credenciales.
- **FR-014** *(Origen: Constitución I y VI)*: Todas las pantallas, registros, ejemplos y pruebas de `SPEC-006` DEBEN operar exclusivamente con datos sintéticos del HRA, mostrar un rotulado inequívoco de entorno de prueba comprensible sin color, abstenerse de afirmar que la interfaz representa el portal oficial del HRA y rechazar contenido clínico (diagnósticos, tratamientos o historia clínica).

### Alcance autorizado de acceso asistido, actores y separación de consentimientos

| Actor | Alcance autorizado en `SPEC-006` | Restricciones explícitas |
| --- | --- | --- |
| `PACIENTE` (sesión vigente con contacto verificado) | Acceder a su portal propio; consultar su perfil administrativo vinculado, estado SIS simulado/no verificado, origen/momento de datos, citas próximas, historial, tickets, referencias propias, catálogos y disponibilidad; gestionar su consentimiento opt-in de notificaciones (`RF-015`) y emitir/revocar conformidades puntuales de asistencia (`SPEC-004`/`SPEC-005`). | Solo accede a sus propios recursos vinculados; no puede buscar ni consultar otros pacientes; no puede usar DNI para autovincularse ni acceder a módulos laborales; si no tiene vínculo hospitalario opera en modo limitado informativo. |
| `ADMISION_HRA` (sesión privilegiada con MFA vigente y permisos específicos) | Registrar manualmente pacientes sintéticos (`RF-009`), realizar consultas puntuales protegidas contra abuso (`RF-012`), ejecutar correcciones controladas con motivo e historial (`RF-013`), gestionar la vinculación cuenta-registro (`SPEC-001`) y atender trámites asistidos de citas/referencias únicamente con conformidad individual vigente del titular (`SPEC-004`/`SPEC-005`). | Sin listados masivos ni directorios abiertos de pacientes; no puede suplantar al titular ni modificar el consentimiento opt-in de notificaciones (`RF-015`); toda acción requiere permiso específico, MFA vigente y deja evidencia diferenciando actor y titular. |
| `ADMIN_SEGURIDAD` (sesión privilegiada con MFA vigente) | Conservar la fiscalización mediante la bitácora de auditoría inmutable (incluyendo los nuevos eventos de `SPEC-006`) y las capacidades de gobierno de cuentas/roles/MFA/catálogos existentes. | No asume tareas operativas de admisión de pacientes ni altera consentimientos de notificaciones del titular; rige el mínimo privilegio. |

**Separación normativa de tres conceptos distintos**:

1. **Contacto verificado de la cuenta digital (`SPEC-001`)**: canal sintético verificado que habilita autenticación y recuperación segura de acceso. No equivale a autorización para enviar avisos ni recordatorios.
2. **Consentimiento opt-in para notificaciones administrativas (`RF-015` → consumo futuro en `SPEC-007`)**: autorización expresa, revocable y auditable del titular para recibir avisos futuros de citas o afectaciones. Inicia desactivado y su entrega real permanece diferida a `SPEC-007`.
3. **Conformidad individual de programación o gestión asistida (`SPEC-004`/`SPEC-005`)**: autorización puntual, de vigencia temporal corta y dirigida a un trámite específico y personal asignado de `ADMISION_HRA`. No implica ni modifica el consentimiento de notificaciones.

### Non-functional Requirements

- **NFR-001 (Seguridad, mínimo privilegio y anti-abuso)**: Cero accesos a perfiles, historiales, citas o referencias ajenas en escenarios negativos; reutilización estricta de sesiones seguras, MFA obligatorio para personal privilegiado, autorización por objeto, protección contra abuso en consultas puntuales de DNI y ausencia de enumeración o fuga de datos sensibles en errores y registros de auditoría.
- **NFR-002 (Integridad transaccional e idempotencia)**: Cero registros hospitalarios duplicados por DNI sintético o código HRA bajo concurrencia o reintentos equivalentes; cero modificaciones sensibles (alta manual, corrección controlada o cambio de consentimiento) consolidadas sin su evidencia de auditoría obligatoria.
- **NFR-003 (Datos sintéticos y frontera HRA)**: El 100 % de los registros, consultas, vistas y evidencias se limita al Hospital Regional de Ayacucho y a datos sintéticos verificables, con rotulado inequívoco y sin dependencia de servicios externos reales ni módulos clínicos.
- **NFR-004 (Accesibilidad WCAG 2.2 AA y diseño responsivo)**: Cumplimiento verificable de WCAG 2.2 nivel AA en todos los recorridos esenciales del portal del paciente y gestión de registro sintético, con navegación íntegra por teclado, foco visible, contraste adecuado, nombres accesibles y anuncios de estado/error en escritorio y a 360 CSS px, más comprobación específica de reflujo a 320 CSS px (criterio 1.4.10).
- **NFR-005 (Coherencia visual sin rediseño global)**: Mantener la estética institucional sobria, moderna y consistente con la interfaz vigente de HRA Citas V2, mejorando la cohesión y claridad del portal del paciente sin rehacer el resto de módulos administrativos ni afirmar representación oficial del HRA.
- **NFR-006 (Reutilización y no regresión)**: Cero duplicación de motores de negocio de `SPEC-001`–`SPEC-005` y preservación íntegra del comportamiento y las pruebas de regresión de todas las capacidades previamente integradas.

### Alcance excluido

Quedan estrictamente fuera de `SPEC-006`:

- Motor de envío, plantillas, colas, reintentos y bitácora de entregas de notificaciones (`SPEC-007`).
- Reportes operativos o analíticos (`SPEC-008`).
- Caché compartida con Redis y escalabilidad horizontal/réplicas (`SPEC-009`).
- Despliegue público e infraestructura productiva (`SPEC-010`).
- Servicio auxiliar FastAPI, integración con API Perú y consultas reales o simuladas de identidad externa (`SPEC-011`).
- Asistente conversacional o chatbot (`SPEC-012`).
- Integración con REFCON oficial o SIS oficial.
- Historia clínica, diagnósticos, recetas, tratamientos, resultados médicos o datos personales reales.
- Rediseño estético global del sistema completo o introducción de nuevas reglas de negocio hospitalario no ratificadas.

### Key Entities *(include if feature involves data)*

- **Portal del Titular (vista unificada)**: Espacio autenticado que consolida la lectura autorizada del perfil administrativo vinculado, resúmenes de citas próximas, historial, tickets, referencias, preferencias de contacto/consentimiento y accesos directos a trámites propios.
- **Registro Hospitalario Sintético del HRA**: Expediente administrativo ficticio perteneciente únicamente al HRA, identificado por su identidad interna estable, DNI sintético único, código administrativo de historia HRA único, nombre completo sintético, marca de naturaleza sintética, origen y momento de los datos (`RF-011`) y estado de cobertura administrativa simulada (`RF-014`). Independiente de la cuenta digital hasta que exista vínculo autorizado (`SPEC-001`).
- **Procedencia y Momento de Datos**: Atributos que indican cómo y cuándo se capturó o actualizó el registro administrativo sintético (por ejemplo, registro manual por Admisión HRA, línea base sintética sembrada o registro sintético previo a `SPEC-006`, clasificado según evidencia disponible sin presuponer alta manual en filas históricas), preparados para distinguir en el futuro datos provenientes del adaptador diferido de `SPEC-011`.
- **Historial de Correcciones Administrativas**: Cadena inmutable y auditable de correcciones controladas practicadas sobre un registro hospitalario sintético, conservando fecha/hora, personal autorizado actuante, motivo administrativo obligatorio, procedencia y resumen de campos modificados sin exponer secretos.
- **Estado de Cobertura Administrativa Simulada (SIS DEMO)**: Proyección derivada directamente de la única autoridad de elegibilidad simulada de `SPEC-004` para la modalidad SIS («SIS simulado elegible» ante decisión elegible vigente, «Estado SIS no verificado» ante ausencia de evidencia SIS vigente y «No elegible en entorno sintético» ante decisión negativa vigente), explícitamente rotulada como no oficial y sin fuente de verdad paralela ni efectos secundarios sobre `PARTICULAR`, `REFERRED` o trámites históricos consolidados.
- **Preferencia de Contacto y Consentimiento Opt-in de Notificaciones**: Configuración propia del titular autenticado que registra su consentimiento expreso (otorgado o no otorgado/revocado), fecha/hora del último cambio y alcance informativo aceptado, asociado exclusivamente al correo sintético verificado de la cuenta digital (`SPEC-001`) para futuras notificaciones de `SPEC-007`.
- **Conformidad Individual de Asistencia *(reutilizada de SPEC-004 y SPEC-005)***: Autorización puntual y temporal que el titular emite o revoca para que un integrante autorizado de `ADMISION_HRA` realice un trámite asistido concreto, conceptualmente independiente del consentimiento de notificaciones.

### Trazabilidad de requisitos de origen y objetivos E2E

#### Trazabilidad D4 (`RF-009`–`RF-015`, `RF-034`) y superposición con `SPEC-011` / `SPEC-007`

| Origen D4 | Clasificación | Requisitos locales (`SPEC-006`) | Criterios de aceptación y éxito | Frontera diferida |
| --- | --- | --- | --- | --- |
| `RF-009` Registro manual de paciente ficticio | Pendiente → Cubierto en `SPEC-006` | `FR-004`, `FR-011`, `FR-013`, `FR-014` | `AC-009`, `AC-010`, `AC-017`, `SC-003` | Ninguna (respaldo manual permanente) |
| `RF-010` Consulta autorizada mediante API Perú y FastAPI | Diferido | `FR-005` (frontera explícita) | `AC-011`, `SC-006` | `SPEC-011` (FastAPI, adaptador API Perú, degradación externa) |
| `RF-011` Origen y momento de los datos | Pendiente → Cubierto en ámbito local en `SPEC-006` | `FR-002`, `FR-004`, `FR-005`, `FR-007` | `AC-001`, `AC-009`, `AC-011`, `AC-012`, `SC-003` | `SPEC-011` (metadatos de consulta externa y frescura) |
| `RF-012` Protección frente a búsquedas masivas de DNI | Parcial → Completado en ámbito local en `SPEC-006` | `FR-006`, `FR-011`, `FR-013`, `NFR-001` | `AC-013`, `AC-017`, `SC-004` | `SPEC-011` (cuota/protección contra abuso en consultas externas) |
| `RF-013` Corrección controlada de datos | Pendiente → Cubierto en `SPEC-006` | `FR-007`, `FR-011`, `FR-013`, `NFR-002` | `AC-012`, `AC-017`, `SC-003` | `SPEC-011` (conciliación con proveedor externo) |
| `RF-014` Estado SIS simulado o no verificado | Parcial → Completado en `SPEC-006` | `FR-002`, `FR-004`, `FR-008`, `FR-014` | `AC-001`, `AC-002`, `AC-009`, `SC-003`, `SC-006` | Integración SIS oficial fuera del alcance DEMO |
| `RF-015` Contacto para notificaciones opt-in | Parcial → Capa de preferencias/consentimiento en `SPEC-006` | `FR-009`, `FR-010`, `FR-013` | `AC-014`, `AC-015`, `AC-016`, `AC-018`, `SC-005` | `SPEC-007` (envío efectivo de avisos, recordatorios y reintentos) |
| `RF-034` Historia propia de citas | Existente en `SPEC-004` → Integrado en portal en `SPEC-006` | `FR-001`, `FR-012`, `NFR-006` | `AC-005`, `AC-006`, `AC-007`, `AC-008`, `SC-001`, `SC-002` | Avisos automáticos de cambios en `SPEC-007` |

#### Trazabilidad de escenarios E2E originales de D4 (`E2E-01`–`E2E-03`)

Se preservan íntegramente los identificadores y objetivos originales de D4 (pág. 25, tabla de escenarios E2E, líneas 1294–1300, ratificados en auditoría externa) dentro de los recorridos integrados del portal del paciente, conservando las pruebas acumuladas de `SPEC-001`–`SPEC-005`:

| Escenario D4 | Objetivo original (D4, pág. 25) | Evidencia esperada | Trazabilidad en `SPEC-006` |
| --- | --- | --- | --- |
| `E2E-01` | Paciente inicia sesión y consulta especialidades. | Listado pertinente de especialidades activas y navegación accesible desde el portal. | `US1`, `US2`, `US6`; `AC-001`, `AC-005`, `AC-020`–`021`; `SC-001`, `SC-002`, `SC-007` |
| `E2E-02` | Paciente SIS ficticio reserva un cupo habilitado. | Ticket vigente y estado confirmado coherente con la autoridad de elegibilidad SIS simulada (`SPEC-004`). | `US1`, `US2`, `US6`; `AC-002`, `AC-005`–`007`; `SC-002`, `SC-006`, `SC-007` |
| `E2E-03` | Paciente particular registra modalidad y reserva. | Tarifa/condición de prueba marcada (sin afirmar cobro) y estado confirmado coherente (`SPEC-004`). | `US2`, `US6`; `AC-005`–`007`, `AC-020`; `SC-002`, `SC-006`, `SC-007` |

#### Escenarios E2E locales propios de `SPEC-006` (`E2E-006-01`–`E2E-006-04`)

Los recorridos nuevos de perfil, consentimiento, alta manual, corrección controlada y acceso asistido utilizan identificadores locales independientes para no sustituir los objetivos originales `E2E-01`–`E2E-03` de D4:

| Escenario local | Alcance verificado en `SPEC-006` | Historias, AC y SC |
| --- | --- | --- |
| `E2E-006-01` | Acceso al portal propio (cuenta vinculada y cuenta verificada sin vínculo), consulta de perfil administrativo, procedencia/momento (`RF-011`), derivación de cobertura SIS simulada/no verificada (`RF-014`) y aislamiento frente a terceros. | `US1`, `US6`; `AC-001`–`004`, `AC-020`–`021`; `SC-001`, `SC-004`, `SC-007` |
| `E2E-006-02` | Gestión del consentimiento opt-in de notificaciones (`RF-015`) exclusivamente sobre el correo verificado (`SPEC-001`), revocación, auditoría e independencia frente a sesiones y conformidades asistidas. | `US4`, `US6`; `AC-014`–`016`, `AC-020`–`021`; `SC-005`, `SC-007` |
| `E2E-006-03` | Registro manual sintético (`RF-009`), consulta puntual anti-abuso compartida entre DNI y código HRA (`RF-012`), corrección controlada limitada a nombre y cobertura SIS con DNI/historia inmutables (`RF-013`, `RF-014`) y preservación de citas/referencias. | `US3`, `US6`; `AC-009`–`013`, `AC-020`–`021`; `SC-003`, `SC-004`, `SC-006`, `SC-007` |
| `E2E-006-04` | Acceso asistido acotado por `ADMISION_HRA` con MFA y conformidad vigente del titular (`SPEC-004`/`SPEC-005`), sin directorio abierto ni modificación del consentimiento opt-in por terceros. | `US5`, `US6`; `AC-017`–`021`; `SC-004`, `SC-005`, `SC-007` |

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001 (Acceso y claridad del portal del titular)**: El 100 % de las personas titulares vinculadas de la muestra accede a su portal propio y visualiza su perfil administrativo, estado SIS simulado/no verificado, origen/momento de datos y resumen de trámites en menos de 15 segundos sin ingresar identificadores internos; el 100 % de las cuentas verificadas sin vínculo recibe orientación clara y permanece impedido de acceder a trámites reservados a titulares vinculados. (`AC-001`–`004`)
- **SC-002 (Integración sin duplicación de trámites propios)**: El 100 % de los recorridos propios de la muestra desde el portal hacia especialidades, disponibilidad, citas, historial (`RF-034`), tickets y referencias opera sobre las reglas vigentes de `SPEC-002`–`SPEC-005` con 0 motores duplicados, 0 inconsistencias de estado y comprensión verificable de la diferencia entre referencia aceptada y cita confirmada. (`AC-005`–`008`)
- **SC-003 (Integridad del registro manual y corrección controlada)**: El 100 % de las altas manuales válidas de la muestra crea exactamente un registro sintético con origen `manual HRA`, marca temporal y estado de cobertura simulada; el 100 % de las correcciones válidas conserva motivo obligatorio, historial atribuible e integridad de vínculos, citas y referencias existentes; se registra 0 % de duplicados bajo reintentos o concurrencia. (`AC-009`–`012`)
- **SC-004 (Aislamiento, anti-abuso de DNI y acceso asistido acotado)**: El 0 % de los intentos negativos (sin sesión, sin vínculo, titular ajeno, DNI sin credencial, personal sin MFA/permiso o trámite asistido sin conformidad vigente) logra leer o modificar datos; el 100 % de los intentos que exceden el umbral de búsqueda puntual por DNI es bloqueado y auditado, con 0 listados masivos o directorios abiertos expuestos. (`AC-004`, `AC-013`, `AC-017`–`018`)
- **SC-005 (Consentimiento opt-in independiente y auditable)**: El 100 % de las cuentas nuevas inicia sin consentimiento de notificaciones otorgado; el 100 % de los otorgamientos y revocaciones del titular registra estado, fecha/hora y auditoría; el 0 % de los cambios de consentimiento opt-in altera sesiones, citas, referencias o conformidades de asistencia, y el 0 % de los intentos de terceros por modificar dicho consentimiento prospera. (`AC-014`–`016`, `AC-018`–`019`)
- **SC-006 (Frontera sintética, HRA único y exclusiones respetadas)**: El 100 % de las vistas y registros de la muestra utiliza datos sintéticos del HRA con rotulado inequívoco (incluyendo cobertura simulada y aviso de notificaciones aún no activas), con 0 datos clínicos o reales, 0 llamadas a proveedores externos de identidad o mensajería y 0 regresiones sobre la línea base integrada `SPEC-001`–`SPEC-005`. (`AC-002`, `AC-011`, `AC-020`)
- **SC-007 (Accesibilidad WCAG 2.2 AA y reflujo)**: El 100 % de los recorridos esenciales del portal del paciente y de gestión manual de registros se completa íntegramente por teclado en escritorio y a 360 CSS px, el 100 % de las vistas aplicables cumple la comprobación específica de reflujo a 320 CSS px y se registran 0 violaciones WCAG 2.2 AA en la verificación automatizada y revisión manual de accesibilidad. (`AC-020`–`021`)

## Assumptions

- **Fuentes consultadas en este repositorio (`OBS-006-03`)**: Se consultaron directamente `AGENTS.md`, `.specify/memory/constitution.md` (v1.0.0), las especificaciones, planes, análisis de investigación, modelos de datos y contratos vigentes de `SPEC-001`–`SPEC-005` en `specs/001-auth-roles/` hasta `specs/005-hospital-referrals/`, así como la implementación integrada en `apps/api/` y `apps/web/` sobre `main` (`4f0b9f4a22f794febaed38ce5c5c0d2242878b39`). Los archivos históricos originales en formato DOCX de D1–D5 y el registro histórico de discrepancias (`U-COM-001`) no se encuentran disponibles localmente en este repositorio y no se afirma su consulta directa; sus disposiciones aplicables se tomaron de la trazabilidad ratificada en `SPEC-001`–`SPEC-005` y de las citas verificadas en la auditoría externa (incluyendo `E2E-01`–`E2E-03` de D4, pág. 25, líneas 1294–1300).
- **Reutilización de la línea base `SPEC-001`–`SPEC-005`**: Se asume que cuentas digitales, verificación de contacto, sesiones, MFA, recuperación de acceso, vínculo cuenta-registro, catálogos HRA, disponibilidad, reserva propia y asistida, tickets, conformidades y referencias recibidas se reutilizan integralmente sin rediseñar sus reglas de negocio ya aprobadas.
- **Estado SIS por defecto**: Salvo asignación administrativa sintética explícita, todo paciente sintético registrado manualmente inicia con estado «Estado SIS no verificado» (valor prudente por defecto que evita falsas acreditaciones).
- **Consentimiento de notificaciones por defecto**: Todo titular inicia con consentimiento opt-in en estado no otorgado y solo el propio titular puede otorgarlo o revocarlo.
- **Aclaraciones ratificadas en Clarify (`2026-11-30`)**: Las 3 ambigüedades materiales registradas al cierre de Specify (`FR-003`, `FR-007` y `FR-009`) quedaron resueltas mediante la selección `A, A, A` (guía informativa sin autovinculación conservando el flujo MFA de `SPEC-001`; corrección restringida a nombre completo sintético y estado SIS simulado manteniendo inmutables DNI sintético y código de historia HRA; opt-in exclusivo sobre el correo sintético verificado de la cuenta digital). No quedan marcadores de aclaración pendientes.
