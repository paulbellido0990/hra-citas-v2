# Feature Specification: Adaptador de Consulta Autorizada de DNI mediante FastAPI y API Perú

**Feature Branch**: `011-dni-adapter`  
**Created**: 2026-12-09  
**Status**: Draft  
**Input**: Especificación de `SPEC-011` para incorporar una consulta puntual y autorizada de datos básicos por DNI a través de un servicio auxiliar interno (FastAPI) hacia API Perú, bajo autoridad exclusiva de Express, con procedencia trazable, protección contra abuso coordinada entre réplicas, auditoría minimizada, continuidad operativa manual y operación estrictamente sintética en desarrollo, pruebas, CI y demostración.

---

## Trazabilidad Documental y Fronteras Vigentes

- **Documento D4 (edición 1.1 del 23/11/2026, confirmación provista por el arquitecto; el documento fuente no se encuentra versionado localmente en este repositorio)**:
  - `RF-010` (P2): Consulta autorizada a API Perú mediante servicio auxiliar interno FastAPI para usuarios autorizados, sin exponer credenciales ni tokens de proveedor.
  - `RF-011` (P1): Registro explícito del origen y momento de los datos consultados o incorporados.
  - `RF-012` (P1): Prevención de búsquedas masivas no autorizadas mediante permisos específicos, límites de tasa/cuota y auditoría.
  - Secciones `3.5`, `4.4` y `17`: Comunicación interna autenticada, finalidad administrativa justificada, consentimiento o base legítima cuando corresponda, normalización mínima de datos y continuidad del registro manual ante fallos.
  - Anexo `I.7` (`COM-121`–`COM-126`): Referencias orientativas reservadas para la fase de planificación, sin introducir detalles de implementación en esta especificación.
- **Preservación de especificaciones integradas y fronteras**:
  - Se preservan intactos `RF-007` (`SPEC-001`), `RF-009`, `RF-011`, `RF-012`, `RF-013` y `RF-014` junto con todas las fronteras ratificadas en `SPEC-006` (registro manual sintético, corrección controlada con motivo e historial, estado SIS simulado y separación de consentimientos).
  - Se preserva la Constitución de HRA Citas V2 v1.0.0 (Principios I–VII), en especial el alcance exclusivo del HRA, datos sintéticos, autoridad única de Express sobre reglas de negocio/autorización/transacciones y prohibición de acceso directo de FastAPI a PostgreSQL.
  - `SPEC-009` permanece formalmente abierta (`103/119`, `16` tareas diferidas, `SPEC-009/SC-005 NO ACREDITADO`) y no se interviene. `SPEC-010` permanece cerrada (`34/34`, integrada en `main` `4389deff`).

---

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Consultar datos básicos de un DNI sintético de forma puntual y autorizada (Priority: P1)

Como personal autorizado de `ADMISION_HRA` con sesión vigente, MFA verificado y permiso explícito, quiero realizar una consulta puntual por DNI sintético indicando una finalidad administrativa justificada para recibir datos básicos normalizados junto con su procedencia, fecha/hora, frescura y naturaleza (simulada o externa), sin que ninguna credencial del proveedor se exponga al cliente ni se eluda el control de Express.

**Why this priority**: Constituye el valor central de `RF-010` y `RF-011` bajo los principios constitucionales II y IV: habilita apoyo administrativo puntual al registro hospitalario preservando a Express como autoridad única y al servicio auxiliar como adaptador interno aislado.

**Independent Test**: Autenticar una cuenta `ADMISION_HRA` con MFA vigente y permiso explícito en un entorno con datos sintéticos y adaptador en modo simulado (`stub`), ejecutar una consulta puntual con finalidad administrativa válida y verificar que Express autoriza la operación, consulta internamente al servicio auxiliar autenticado y devuelve datos básicos normalizados con procedencia, marca temporal, indicador de frescura y rotulado inequívoco de modo simulado, sin exponer tokens ni datos crudos del proveedor.

**Acceptance Scenarios**:

1. **AC-001.** **Given** personal `ADMISION_HRA` con sesión vigente, MFA verificado y permiso explícito de consulta de DNI, **When** solicita una consulta puntual para un DNI sintético válido consignando una finalidad administrativa justificada y la base legítima o consentimiento aplicable, **Then** el sistema autoriza la operación en Express, obtiene una respuesta normalizada mínima desde el servicio auxiliar interno autenticado y muestra los datos acompañados de origen, fecha/hora de consulta, frescura y naturaleza explícita (simulada o externa).
2. **AC-002.** **Given** una consulta autorizada exitosa, **When** se inspeccionan la respuesta hacia la interfaz, los registros del cliente y los logs del sistema, **Then** no se expone ningún token o credencial del proveedor, ni la respuesta cruda del proveedor externo, ni el servicio auxiliar resulta accesible directamente desde fuera de la red interna.
3. **AC-003.** **Given** una cuenta `PACIENTE`, cualquier otro rol sin permiso explícito, o una cuenta `ADMISION_HRA` sin MFA verificado o con sesión expirada/revocada, **When** intenta ejecutar una consulta de DNI, **Then** Express deniega la solicitud antes de invocar al servicio auxiliar, no revela si el DNI existe o coincide y registra el evento de denegación en la auditoría.
4. **AC-004.** **Given** una solicitud de consulta que omite la finalidad administrativa justificada, presenta un formato de DNI inválido o utiliza un patrón ajeno al conjunto sintético permitido en entornos de prueba, **When** se envía al sistema, **Then** Express rechaza la solicitud en validación de entrada sin invocar al servicio auxiliar.

---

### User Story 2 - Proteger contra enumeración, búsquedas masivas, abuso y agotamiento de cuotas (Priority: P1)

Como responsable de seguridad y operación del HRA, quiero que toda consulta de DNI esté sujeta a permisos estrictos, prohibición de consultas por lotes o prefijos, límites de tasa y cuota coordinados entre ambas réplicas de Express, y auditoría minimizada, para impedir extracción masiva de identidades y consumo descontrolado de cuotas externas.

**Why this priority**: Responde directamente a `RF-012` (P1) y al Principio IV de la Constitución; sin protección coordinada entre réplicas y auditoría minimizada, el adaptador abriría un vector de enumeración masiva y exposición de datos personales.

**Independent Test**: Con dos réplicas de Express operando detrás del balanceador, ejecutar solicitudes repetitivas de `ADMISION_HRA` alternando entre ambas réplicas hasta superar el umbral configurado y verificar que el bloqueo temporal se aplica de manera consistente sin evadirse por cambio de réplica, que las solicitudes por lote o comodín son rechazadas y que la auditoría registra cada intento y bloqueo sin almacenar DNI completos, nombres, tokens ni respuestas crudas.

**Acceptance Scenarios**:

1. **AC-005.** **Given** dos réplicas de Express atendiendo tráfico balanceado, **When** una misma cuenta `ADMISION_HRA` supera el límite de consultas puntuales por ventana o el entorno alcanza la cuota permitida, **Then** el límite se aplica de manera coordinada entre ambas réplicas, las solicitudes excedentes son bloqueadas con una respuesta controlada sin divulgar datos ni invocar al servicio auxiliar y se registra un evento de auditoría de bloqueo.
2. **AC-006.** **Given** un intento de consulta masiva (múltiples DNI en una sola petición, prefijos, rangos o comodines), **When** llega al sistema, **Then** el sistema rechaza la operación de forma estricta y audita el intento sin ejecutar ninguna consulta auxiliar.
3. **AC-007.** **Given** cualquier consulta exitosa, sin coincidencia, fallida, bloqueada o denegada, **When** se inspeccionan la auditoría inmutable y los registros operativos, **Then** existe trazabilidad de actor, finalidad, resultado, procedencia/modo y correlación, sin registrar en texto claro DNI completos, nombres completos, credenciales, tokens ni cargas crudas del proveedor.

---

### User Story 3 - Garantizar continuidad manual, manejo seguro de fallos y reautorización previa a la exposición (Priority: P1)

Como personal de `ADMISION_HRA`, quiero que ante ausencia de coincidencia, demoras, indisponibilidad del servicio auxiliar o del proveedor, cuota agotada o respuestas inválidas el sistema informe el estado con claridad y me permita continuar inmediatamente con el registro manual (`RF-009`) o la corrección controlada (`RF-013`), y que nunca exponga resultados si mis permisos o sesión fueron revocados mientras la consulta externa estaba en curso.

**Why this priority**: Asegura resiliencia operativa del hospital (Sección 17 de D4), evita bloqueos del pool transaccional durante I/O externo y protege la seguridad ante revocaciones concurrentes de privilegios.

**Independent Test**: Simular sucesivamente en modo sintético: (a) ausencia de coincidencia, (b) timeout/indisponibilidad del servicio auxiliar, (c) cuota agotada, (d) respuesta inválida del adaptador y (e) revocación concurrente de sesión/MFA/permiso de `ADMISION_HRA` mientras la consulta auxiliar está en vuelo; comprobar manejo seguro en cada caso, ausencia de transacciones SQL abiertas durante la espera externa, denegación en reautorización final en (e) y continuidad completa del registro manual `RF-009`.

**Acceptance Scenarios**:

1. **AC-008.** **Given** una consulta autorizada cuyo servicio auxiliar o proveedor no encuentra coincidencia, supera el tiempo de espera, está indisponible, reporta cuota agotada o devuelve una respuesta inválida/incompleta, **When** Express procesa la respuesta, **Then** devuelve un mensaje claro, seguro y libre de detalles internos, no persiste datos corruptos y habilita de inmediato la continuación mediante el flujo manual (`RF-009`/`RF-013`) sin dependencia obligatoria del proveedor.
2. **AC-009.** **Given** una consulta autorizada en ejecución contra el servicio auxiliar interno, **When** la sesión, el estado MFA o el permiso explícito del actor `ADMISION_HRA` son revocados antes de devolver el resultado al cliente, **Then** Express revalida la autorización vigente antes de exponer cualquier dato externo, deniega la respuesta sin entregar datos consultados y registra la denegación en auditoría.
3. **AC-010.** **Given** una llamada externa en curso hacia el servicio auxiliar, **When** el sistema espera su respuesta o experimenta latencia/timeout, **Then** Express no mantiene ninguna transacción SQL ni bloqueo de base de datos abierto durante la comunicación externa, preservando la disponibilidad del resto de operaciones del HRA.

---

### User Story 4 - Preservar independencia de consentimientos, inmutabilidad de identificadores y control humano explícito (Priority: P1)

Como personal de `ADMISION_HRA` y como titular de datos, quiero que la consulta de DNI cuente con base legítima o consentimiento independiente de otros consentimientos del portal y que los resultados consultados nunca creen, vinculen ni modifiquen automáticamente registros hospitalarios ni alteren identificadores inmutables.

**Why this priority**: Preserva las garantías de privacidad, control humano y fronteras de `SPEC-001` y `SPEC-006` (`RF-007`, `RF-009`, `RF-013`, `RF-014`).

**Independent Test**: Ejecutar una consulta puntual de DNI exitosa para un paciente inexistente y para uno ya registrado en el HRA; comprobar que no se crea ningún registro hospitalario, no se vincula ninguna cuenta digital, no se modifica ningún campo ni identificador inmutable (`DNI`, código de historia HRA) y que registrar o revocar el consentimiento/base legítima de consulta no altera el opt-in de notificaciones (`RF-015`) ni las conformidades asistidas (`SPEC-004`/`SPEC-005`).

**Acceptance Scenarios**:

1. **AC-011.** **Given** una consulta puntual de DNI completada con coincidencia, **When** Express entrega el resultado normalizado a `ADMISION_HRA`, **Then** el sistema no crea automáticamente un registro de paciente, no vincula cuentas digitales y no sobrescribe un expediente existente; toda incorporación o actualización posterior requiere acción humana explícita mediante los flujos autorizados de alta manual (`RF-009`) o corrección controlada (`RF-013`) con registro de procedencia (`RF-011`).
2. **AC-012.** **Given** un registro hospitalario sintético existente con DNI y código de historia HRA consolidados, **When** `ADMISION_HRA` realiza una consulta auxiliar y decide aplicar una corrección controlada (`RF-013`), **Then** los identificadores hospitalarios permanecen inmutables y no pueden ser alterados mediante datos provenientes de la consulta externa.
3. **AC-013.** **Given** un paciente o proceso de atención que cuenta con consentimiento opt-in de notificaciones (`RF-015`) o conformidades individuales de asistencia (`SPEC-004`/`SPEC-005`), **When** se registra, utiliza o revoca el consentimiento o base legítima para la consulta puntual de DNI, **Then** dicho estado se gestiona de manera completamente independiente sin modificar ni sustituir los demás consentimientos o conformidades.

---

### User Story 5 - Diferenciar explícitamente modos de operación y evitar falsas equivalencias institucionales (Priority: P2)

Como evaluador, operador o personal de `ADMISION_HRA`, quiero que el sistema distinga de manera inequívoca entre entorno simulado (`stub` sintético), `sandbox` autorizado y proveedor real, operando exclusivamente con datos sintéticos en desarrollo, pruebas, CI y demostración, y dejando claro que API Perú es una fuente administrativa auxiliar y no una validación oficial RENIEC, autenticación del titular ni verificación SIS.

**Why this priority**: Garantiza cumplimiento estricto de la Constitución I (datos sintéticos y veracidad del alcance), evitando consumos accidentales de créditos reales y errores de interpretación clínica o legal.

**Independent Test**: Verificar en entornos de desarrollo, pruebas, CI y demostración que el adaptador opera exclusivamente en modo sintético sin realizar llamadas externas ni aceptar DNI reales, que cada resultado muestra su modo de origen explícito y que la interfaz y contratos comunican sin ambigüedad que la consulta no equivale a RENIEC, autenticación del titular ni verificación oficial SIS.

**Acceptance Scenarios**:

1. **AC-014.** **Given** la ejecución en desarrollo, pruebas automatizadas, CI o demostración académica, **When** se activa la consulta puntual de DNI, **Then** el adaptador opera exclusivamente en modo sintético (`stub` local determinista), no efectúa llamadas a servicios externos reales, no consume créditos y rechaza configuraciones o solicitudes que intenten activar proveedor real en entorno sintético.
2. **AC-015.** **Given** cualquier resultado o pantalla que muestre datos obtenidos mediante el adaptador, **When** `ADMISION_HRA` los revisa, **Then** se indica de manera visible y comprensible sin depender del color el modo de origen (`simulado`, `sandbox` autorizado o `externo`) y un aviso explícito de que el resultado es apoyo administrativo que no sustituye validación oficial RENIEC, autenticación del titular ni verificación oficial SIS (`RF-014`).

---

### User Story 6 - Operar la consulta asistida y el respaldo manual con accesibilidad WCAG 2.2 AA (Priority: P2)

Como personal de `ADMISION_HRA` que utiliza teclado o tecnologías de asistencia en escritorio o pantallas estrechas, quiero poder solicitar la consulta puntual de DNI, interpretar sus avisos de procedencia, frescura, modo simulado y errores, y pasar al registro o corrección manual sin barreras de accesibilidad.

**Why this priority**: Asegura cumplimiento verificable de la Constitución VI (`WCAG 2.2 AA`) en toda nueva superficie interactiva del sistema.

**Independent Test**: Completar el flujo completo de consulta puntual de DNI (éxito, ausencia de coincidencia, error/indisponibilidad con transición a registro manual y bloqueo por límite) usando únicamente teclado y validando etiquetas accesibles, anuncios de estado, contraste y reflujo en escritorio, 360 CSS px y 320 CSS px con cero violaciones WCAG 2.2 AA.

**Acceptance Scenarios**:

1. **AC-016.** **Given** la vista administrativa de consulta puntual de DNI, **When** se navega exclusivamente con teclado en escritorio y a 360 CSS px (y se evalúa reflujo a 320 CSS px), **Then** todos los controles (DNI sintético, finalidad administrativa, base legítima/consentimiento, acción de consulta y paso a flujo manual) son alcanzables con foco visible, etiquetas asociadas y sin desplazamiento horizontal innecesario.
2. **AC-017.** **Given** un resultado consultado, un error recuperable o una alerta de modo simulado/no equivalencia institucional, **When** cambia el estado de la consulta, **Then** el sistema anuncia el estado de forma accesible para tecnologías de asistencia y transmite toda información crítica mediante texto claro sin depender únicamente del color.
3. **AC-018.** **Given** una evaluación automatizada de accesibilidad sobre la interfaz de consulta de DNI y su transición al flujo manual con datos sintéticos, **When** se ejecuta bajo criterios WCAG 2.2 nivel AA, **Then** se registran cero infracciones críticas o serias.

---

### Edge Cases

- **Ausencia de coincidencia externa**: El servicio auxiliar responde sin coincidencia para un DNI sintético válido; Express comunica la ausencia de resultado de forma clara, audita el evento sin datos sensibles y permite continuar inmediatamente con registro manual (`RF-009`).
- **Timeout o indisponibilidad del servicio auxiliar o proveedor**: Si el servicio auxiliar no responde dentro del tiempo acotado o está fuera de servicio, Express aborta sin bloquear transacciones SQL, informa indisponibilidad temporal sin detalles internos y mantiene plenamente operativo el registro manual y el resto del portal.
- **Cuota externa agotada**: Si el proveedor o entorno autorizado reporta agotamiento de cuota, Express bloquea temporalmente nuevas invocaciones externas, distingue claramente este estado respecto de un error de formato o ausencia de coincidencia, registra evidencia auditable y dirige al flujo manual.
- **Respuesta inválida, incompleta o malformada del servicio auxiliar**: Si el adaptador recibe o devuelve campos inesperados, vacíos o fuera del esquema mínimo normalizado, Express descarta el resultado, no prellena datos corruptos, registra el incidente sanitizado y permite continuar manualmente.
- **Revocación concurrente de sesión, MFA o permiso**: Si los privilegios de `ADMISION_HRA` se revocan mientras Express espera la respuesta del servicio auxiliar, la reautorización previa a la entrega deniega la operación (`401`/`403`) y descarta los datos obtenidos sin exponerlos.
- **Fallo en la auditoría obligatoria**: Si falla el registro de auditoría de una consulta autorizada, Express no entrega los datos externos al cliente (fallo cerrado) y preserva la integridad del registro de seguridad.
- **Llamada directa no autorizada al servicio auxiliar**: Cualquier intento desde el exterior o sin autenticación interna válida de acceder directamente al servicio FastAPI es rechazado por aislamiento de red y autenticación interna obligatoria.
- **Concurrencia y evasión entre réplicas Express**: Solicitudes simultáneas de una misma cuenta `ADMISION_HRA` distribuidas entre `api-1` y `api-2` comparten el mismo contador/límite anti-abuso y cuota, evitando duplicar el cupo efectivo por réplica.
- **Datos con apariencia real o fuera del conjunto sintético**: En desarrollo, pruebas, CI y demostración se rechazan DNI ajenos al rango sintético permitido y se impide configurar o invocar endpoints reales del proveedor.
- **Intento de usar la consulta como autenticación o alta automática**: El resultado de consulta nunca autentica a una persona, no sustituye la vinculación explícita cuenta ↔ registro (`SPEC-001`) ni crea/modifica expedientes sin confirmación explícita en `RF-009`/`RF-013`.

---

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001** *(Origen: `RF-010`, Constitución II)*: El sistema DEBE habilitar una operación de consulta puntual por DNI orquestada exclusivamente por Express como única autoridad de autorización, negocio y transacciones, delegando la comunicación con el proveedor únicamente a un servicio auxiliar interno (FastAPI).
- **FR-002** *(Origen: `RF-010`, D4 §3.5, Constitución II y IV)*: El servicio auxiliar FastAPI DEBE operar exclusivamente en red interna sin exposición pública directa, exigir autenticación interna para toda solicitud proveniente de Express, carecer de acceso directo a PostgreSQL y encapsular las credenciales del proveedor sin exponer tokens en respuestas, logs ni frontend.
- **FR-003** *(Origen: `RF-010`, `RF-012`, `SPEC-001`, `SPEC-006`)*: Express DEBE restringir la consulta puntual de DNI exclusivamente a cuentas `ADMISION_HRA` con sesión vigente, MFA verificado, permiso explícito específico y finalidad administrativa justificada obligatoria, denegando cualquier otro rol o cuenta sin revelar existencia de registros.
- **FR-004** *(Origen: `RF-010`, D4 §4.4)*: El sistema DEBE aceptar únicamente consultas puntuales de un solo DNI válido por solicitud y prohibir consultas masivas, listas de DNI, búsquedas por prefijo, rangos o comodines.
- **FR-005** *(Origen: `RF-010`, D4 §4.4)*: El adaptador DEBE devolver únicamente una normalización mínima de datos básicos de identificación necesarios para apoyo administrativo en el HRA, descartando campos excedentes y sin exponer respuestas crudas del proveedor.
- **FR-006** *(Origen: `RF-011`, `SPEC-006`)*: Cada resultado de consulta DEBE incluir metadatos explícitos de procedencia (origen del dato), marca temporal de consulta, indicador de frescura y naturaleza del modo operativo (`stub` sintético, `sandbox` autorizado o proveedor real).
- **FR-007** *(Origen: `RF-012`, `SPEC-009`, `SPEC-010`)*: El sistema DEBE aplicar controles anti-enumeración, límites de tasa por actor `ADMISION_HRA` y control de cuota coordinados de forma compartida entre ambas réplicas de Express, bloqueando temporalmente accesos abusivos antes de invocar al servicio auxiliar.
- **FR-008** *(Origen: `RF-012`, Constitución IV)*: Toda consulta autorizada, ausencia de coincidencia, fallo técnico, bloqueo por abuso/cuota y denegación de autorización DEBE registrarse en la auditoría inmutable de forma minimizada (actor, finalidad, resultado, procedencia/modo, marca temporal e identificador de correlación), prohibiendo registrar DNI completos, nombres completos, tokens, credenciales o respuestas crudas.
- **FR-009** *(Origen: D4 §17, Constitución IV)*: El sistema DEBE manejar de forma segura y diferenciada la ausencia de coincidencia, el agotamiento de tiempo de espera, la indisponibilidad del servicio auxiliar o proveedor, el agotamiento de cuota y las respuestas inválidas o incompletas, devolviendo mensajes comprensibles sin filtrar detalles internos.
- **FR-010** *(Origen: Constitución IV, `SPEC-009`)*: Express DEBE ejecutar una reautorización vigente (sesión, MFA y permiso explícito) antes de exponer cualquier resultado obtenido del servicio auxiliar al cliente, descartando el resultado y auditando la denegación si los privilegios fueron revocados durante la consulta.
- **FR-011** *(Origen: `RF-009`, `RF-013`, D4 §17, `SPEC-006`)*: El sistema DEBE garantizar la continuidad completa del registro manual sintético (`RF-009`) y la corrección controlada (`RF-013`) sin dependencia obligatoria del servicio auxiliar ni del proveedor externo ante cualquier fallo, bloqueo de cuota o indisponibilidad.
- **FR-012** *(Origen: D4 §4.4, `SPEC-006`)*: Cuando corresponda conforme a la finalidad administrativa, el sistema DEBE exigir y registrar constancia de consentimiento o base legítima para la consulta puntual de DNI de forma estrictamente independiente del consentimiento opt-in de notificaciones (`RF-015`) y de las conformidades individuales de asistencia (`SPEC-004`/`SPEC-005`).
- **FR-013** *(Origen: `RF-007`, `RF-009`, `RF-013`, `SPEC-006`)*: El resultado de una consulta de DNI NO DEBE crear, vincular ni modificar automáticamente ningún registro hospitalario ni cuenta digital, y NO DEBE alterar identificadores hospitalarios inmutables (DNI consolidado ni código administrativo de historia HRA); cualquier uso posterior de los datos consultados DEBE ocurrir mediante acción humana explícita en los flujos autorizados existentes, preservando la trazabilidad de origen (`RF-011`).
- **FR-014** *(Origen: Constitución II y IV, `SPEC-009`)*: Express NO DEBE mantener transacciones SQL ni bloqueos de base de datos abiertos mientras espera respuestas del servicio auxiliar interno o del proveedor externo.
- **FR-015** *(Origen: Constitución I, `RF-014`)*: El sistema DEBE diferenciar de forma explícita y configurable los modos `stub` sintético, `sandbox` autorizado y proveedor real, operar obligatoriamente en modo sintético sin llamadas externas ni consumo de créditos en desarrollo, pruebas, CI y demostración, y declarar expresamente que API Perú no constituye validación RENIEC, autenticación del titular ni verificación oficial SIS.
- **FR-016** *(Origen: Constitución VI)*: La interfaz administrativa de consulta puntual de DNI y su transición al flujo manual DEBE cumplir accesibilidad WCAG 2.2 nivel AA, operar íntegramente con teclado en escritorio y 360 CSS px, soportar reflujo a 320 CSS px y comunicar procedencia, modo simulado, advertencias y errores sin depender del color.

### Non-Functional Requirements

- **NFR-001 (Seguridad y cero exposición de secretos)**: Ningún token, clave compartida ni credencial del proveedor DEBE versionarse en el repositorio ni aparecer en respuestas HTTP, código del navegador, mensajes de error o registros de auditoría/aplicación.
- **NFR-002 (Aislamiento de red y autoridad única)**: El servicio auxiliar FastAPI DEBE ser inaccesible desde el exterior (sin publicación de puertos en host ni enrutamiento público en NGINX) y NO DEBE poseer credenciales ni conexión directa a PostgreSQL.
- **NFR-003 (Latencia acotada y protección del pool transaccional)**: La comunicación interna Express ↔ servicio auxiliar DEBE aplicar tiempos de espera estrictos y acotados, ejecutándose completamente fuera de transacciones SQL para evitar saturación del pool de PostgreSQL bajo degradación externa.
- **NFR-004 (Resiliencia y degradación controlada)**: Una caída, reinicio o lentitud del servicio auxiliar o del proveedor externo NO DEBE degradar la disponibilidad del registro manual (`RF-009`), la corrección controlada (`RF-013`), la reserva de citas ni el portal del paciente.
- **NFR-005 (Privacidad y minimización de auditoría)**: Los registros de auditoría y observabilidad DEBEN aplicar minimización estricta de datos personales (sin DNI completos, nombres, tokens ni respuestas crudas), garantizando fallo cerrado si la auditoría obligatoria falla.
- **NFR-006 (Consistencia multi-réplica)**: Los límites de abuso, tasa y cuota de consultas de DNI DEBEN comportarse de forma coherente cuando el tráfico de `ADMISION_HRA` se distribuye entre las dos réplicas de Express (`SPEC-010`).
- **NFR-007 (Accesibilidad WCAG 2.2 AA)**: Toda pantalla o componente interactivo introducido para la consulta de DNI y su respaldo manual DEBE cumplir WCAG 2.2 AA con cero infracciones automatizadas verificables en escritorio, 360 CSS px y reflujo a 320 CSS px.
- **NFR-008 (Reproducibilidad sintética y costo cero en pruebas/CI)**: Todas las pruebas automatizadas, validaciones locales, ejecuciones de CI y demostraciones académicas DEBEN ser 100% deterministas sobre datos sintéticos, sin efectuar llamadas externas reales, sin usar DNI reales y con `$0` de consumo de créditos de proveedores externos.

### Key Entities *(conceptual, technology-agnostic)*

- **Solicitud de Consulta Autorizada de DNI**: Petición puntual emitida por una cuenta `ADMISION_HRA` autenticada con MFA, compuesta por el DNI sintético objetivo, la finalidad administrativa justificada, la referencia a la base legítima o consentimiento aplicable y el identificador de correlación de la solicitud.
- **Resultado Normalizado de Consulta de DNI**: Conjunto mínimo de datos básicos administrativos retornados tras la normalización del adaptador, acompañado de estado del resultado (coincidencia, sin coincidencia, no disponible, cuota agotada o inválido) y desprovisto de campos crudos excedentes.
- **Metadatos de Procedencia y Frescura (`RF-011`)**: Información inseparable del resultado que identifica el origen del dato, el modo operativo (`stub` sintético, `sandbox` autorizado o externo), la marca temporal exacta de obtención y el indicador de frescura o vigencia informativa.
- **Registro de Base Legítima o Consentimiento de Consulta**: Constancia auditable de la base legítima administrativa o consentimiento del titular que respalda la consulta puntual de DNI, independiente del consentimiento opt-in de notificaciones (`RF-015`) y de las conformidades asistidas (`SPEC-004`/`SPEC-005`).
- **Evento de Auditoría Minimizado de Consulta de DNI (`RF-012`)**: Registro inmutable de seguridad que captura actor `ADMISION_HRA`, acción/resultado (permitida, sin coincidencia, fallida, bloqueada por abuso/cuota o denegada), finalidad, modo de procedencia, marca temporal y correlación, excluyendo DNI completos, nombres, tokens y respuestas crudas.

---

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: El 100% de las consultas puntuales válidas realizadas por `ADMISION_HRA` con MFA vigente, permiso explícito y finalidad justificada sobre datos sintéticos en modo simulado devuelven datos normalizados con procedencia, marca temporal, frescura y naturaleza explícita, y el 100% de intentos no autorizados (otros roles, sin MFA, sin permiso o sin finalidad) son denegados antes de invocar al servicio auxiliar.
- **SC-002**: El 100% de los intentos de búsqueda masiva o superación de límites de tasa/cuota distribuidos entre las dos réplicas de Express resultan bloqueados de manera coordinada sin invocar al servicio auxiliar ni revelar existencia de registros, con 100% de eventos registrados en la auditoría inmutable.
- **SC-003**: El 100% de los eventos de auditoría, logs y respuestas HTTP evaluados en pruebas automatizadas presentan `0` exposiciones de DNI completos, nombres completos en logs de seguridad, tokens/credenciales del proveedor o respuestas crudas externas.
- **SC-004**: El 100% de los escenarios de fallo simulado (ausencia de coincidencia, timeout, indisponibilidad, cuota agotada, respuesta inválida y revocación concurrente de permisos) se resuelven de forma segura: `0` exposiciones tras revocación concurrente, `0` transacciones SQL abiertas durante la llamada externa y 100% de continuidad operativa del registro manual (`RF-009`) y corrección controlada (`RF-013`).
- **SC-005**: El 100% de las consultas exitosas de DNI producen `0` altas automáticas, `0` vinculaciones automáticas y `0` modificaciones automáticas de registros o identificadores hospitalarios inmutables, manteniendo `0` interferencias cruzadas entre consentimiento/base legítima de consulta, notificaciones opt-in (`RF-015`) y conformidades asistidas (`SPEC-004`/`SPEC-005`).
- **SC-006**: El 100% de los servicios internos auxiliares verificados en la topología integrada presentan `0` puertos publicados al exterior, `0` accesos no autenticados aceptados y `0` conexiones directas a PostgreSQL.
- **SC-007**: El 100% de las pantallas administrativas nuevas o modificadas para la consulta puntual de DNI y su transición al flujo manual aprueban pruebas automatizadas de accesibilidad WCAG 2.2 AA (`0` infracciones críticas o serias) y recorridos completos por teclado en escritorio, 360 CSS px y reflujo a 320 CSS px.
- **SC-008**: El 100% de las suites de desarrollo, pruebas, CI y demostración ejecutan la capacidad completa de `SPEC-011` exclusivamente sobre datos sintéticos con `0` llamadas externas reales, `0` DNI reales y `$0` de consumo de créditos externos.

---

## Assumptions, Dependencies & Exclusions

### Assumptions & Dependencies

- **Línea base integrada**: Parte de `main` en `4389deff5c89bfe829b31f555d62290d458364c1` (`SPEC-001`–`SPEC-008` y `SPEC-010` cerradas; `SPEC-009` abierta en `103/119` con `SC-005 NO ACREDITADO`).
- **Infraestructura existente reutilizada**: Reutiliza el sistema de autenticación, MFA, RBAC y auditoría de `SPEC-001`, el registro manual y corrección controlada de `SPEC-006`, el bus compartido de coordinación (Redis) de `SPEC-009` y la topología balanceada con NGINX y dos réplicas Express de `SPEC-010`.
- **Fuente documental externa (D4)**: Las referencias a `RF-010`, `RF-011`, `RF-012`, secciones `3.5`, `4.4`, `17` y Anexo `I.7` (`COM-121`–`COM-126`) corresponden a la confirmación provista por el arquitecto sobre D4 edición 1.1 (23/11/2026); el documento D4 no reside localmente en este repositorio y no se asumen requisitos adicionales no confirmados.
- **Proveedor externo (API Perú)**: No se asumen ni inventan endpoints comerciales, nombres de campos propietarios, tarifas, cuotas comerciales ni términos de servicio de API Perú; dichos contratos se aislarán detrás de una interfaz conceptual de adaptador que en desarrollo, pruebas, CI y demostración opera exclusivamente en modo `stub` sintético.

### Exclusions (Fuera de Alcance de SPEC-011)

- Asistente administrativo con IA o chatbot (`SPEC-012`).
- Lista de espera, integración con REFCON oficial o módulos clínicos ajenos al dominio administrativo del HRA.
- Consultas reales a API Perú, uso de DNI reales de personas, contratación de planes comerciales o consumo de créditos en desarrollo, pruebas, CI o demostración.
- Presentación del servicio como validación oficial RENIEC, mecanismo de autenticación del titular o verificación oficial SIS.
- Modificaciones o remediaciones sobre `SPEC-009` (`16` tareas diferidas de laboratorio dedicado) o sobre especificaciones cerradas fuera de los puntos de integración estrictamente necesarios para `SPEC-011`.

---

## Ambigüedades Materiales para Clarify

Los siguientes puntos presentan decisiones de alcance, privacidad u operación con impacto material que deben resolverse en `/speckit-clarify` antes de pasar a `/speckit-plan`:

1. **Reglas de exigibilidad de consentimiento frente a base legítima administrativa (`FR-012`)**: Definir explícitamente en qué escenarios de `ADMISION_HRA` basta una base legítima administrativa documentada (p. ej., atención presencial en ventanilla sin cuenta digital previa) y en cuáles se exige consentimiento expreso registrado del titular, así como si dicha constancia tiene vigencia puntual por consulta o temporal.
2. **Retención y frescura del resultado consultado (`FR-006`, `FR-013`)**: Confirmar si el resultado normalizado de la consulta puntual de DNI debe ser estrictamente transitorio (mostrado únicamente durante la sesión activa de Admisión hasta confirmación manual en `RF-009`/`RF-013`, sin almacenamiento persistente intermedio) o si se permite un almacenamiento temporal compartido de corta duración con umbral explícito de frescura.
3. **Umbrales normativos de límite de tasa y cuota (`FR-007`)**: Definir los umbrales y ventanas esperados para el bloqueo temporal por abuso por cuenta `ADMISION_HRA` y la cuota máxima de entorno (diferenciando el comportamiento y mensaje entre bloqueo por abuso del actor y agotamiento de cuota operativa).
