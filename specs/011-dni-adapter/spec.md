# Feature Specification: Adaptador de Consulta Autorizada de DNI mediante FastAPI y API Perú

**Feature Branch**: `011-dni-adapter`  
**Created**: 2026-12-09  
**Status**: Clarified  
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

## Clarifications

### Session 2026-12-09

- **Q1 (Consentimiento puntual y base legítima)** → **A**: Toda consulta puntual de DNI exige constancia explícita sintética, puntual por consulta, ligada al actor (`ADMISION_HRA`), finalidad administrativa controlada y objeto autorizado. Es estrictamente independiente del opt-in de notificaciones (`RF-015`) y de las conformidades asistidas (`SPEC-004`/`SPEC-005`), no presume legitimación para tratamientos reales y requiere revalidar autorización y vigencia de la constancia antes de exponer resultados.
- **Q2 (Retención, transitoriedad y frescura)** → **A**: El resultado normalizado es estrictamente transitorio, sin caché compartida de identidad ni persistencia intermedia de DNI o nombres. Su vigencia informativa máxima es de `5 minutos` y se invalida ante expiración, cambio de DNI, pérdida de autorización o cierre de sesión. Solo se persiste evidencia minimizada y la procedencia necesaria; cuando se incorporen datos mediante alta (`RF-009`) o corrección (`RF-013`) explícita, el sistema debe garantizar trazabilidad verificable de origen y momento sin confiar en metadatos manipulables por el cliente (mecanismo técnico reservado a Plan).
- **Q3 (Política anti-abuso por actor)** → **A**: Se adoptan los valores de referencia vigentes de `SPEC-006/R04`: `10` intentos por actor `ADMISION_HRA`, ventana de `15 minutos` y bloqueo temporal de `15 minutos`, coordinados de forma compartida entre ambas réplicas Express, sin modificar la política local de `SPEC-006`, sin impedir el registro/corrección manual y sin permitir evasión por cambio de réplica o endpoint equivalente.
- **Q4 (Cuota global sintética y contabilización)** → **A**: Presupuesto sintético inicial configurable de `100` invocaciones diarias con corte UTC y coordinación atómica entre réplicas (no constituye cuota comercial). Se contabiliza cada invocación admitida antes de efectuarla (incluidos misses, errores y timeouts); las solicitudes inválidas o no autorizadas no consumen presupuesto; no existen reintentos externos automáticos; se diferencian explícitamente abuso por actor, agotamiento de cuota global y cuota reportada por proveedor; ante imposibilidad de garantizar el control de cuota, el sistema falla cerrado.
- **Q5 (Modos operativos y activación condicionada)** → **A**: El modo `stub` local determinista es obligatorio para desarrollo, pruebas, CI y demostración. El adaptador API Perú se implementará posteriormente sobre contrato verificado en documentación primaria y pruebas mediante transporte controlado. Los modos `sandbox` externo y proveedor real permanecen deshabilitados hasta autorización independiente y verificación normativa, contractual, técnica y presupuestaria; no se inventan contratos comerciales ni se acredita integración externa no ejecutada.
- **Q6 (Fallo de auditoría obligatoria)** → **A**: Si falla la persistencia de la evidencia de auditoría exigida, Express falla cerrado y no entrega resultados al cliente, sin prometer registros durables durante una indisponibilidad que impida escribirlos.

---

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Consultar datos básicos de un DNI sintético de forma puntual y autorizada (Priority: P1)

Como personal autorizado de `ADMISION_HRA` con sesión vigente, MFA verificado y permiso explícito, quiero realizar una consulta puntual por DNI sintético indicando una finalidad administrativa controlada y una constancia explícita sintética puntual para recibir la proyección mínima normalizada junto con su procedencia, fecha/hora, vigencia informativa (`<= 5 min`) y naturaleza (simulada o externa), sin exponer credenciales del proveedor ni eludir a Express.

**Why this priority**: Constituye el valor central de `RF-010` y `RF-011` bajo los principios constitucionales II y IV: habilita apoyo administrativo puntual al registro hospitalario preservando a Express como autoridad única y al servicio auxiliar como adaptador interno aislado.

**Independent Test**: Autenticar una cuenta `ADMISION_HRA` con MFA vigente y permiso explícito en entorno sintético (`stub` local determinista), ejecutar una consulta puntual con finalidad controlada y constancia explícita sintética puntual, y verificar que Express autoriza la operación, consulta internamente al servicio auxiliar autenticado y devuelve la proyección mínima normalizada con `no-store`, procedencia, marca temporal, vigencia máxima de 5 minutos y modo `stub`, sin reproducir innecesariamente el DNI ingresado ni exponer tokens o respuestas crudas.

**Acceptance Scenarios**:

1. **AC-001.** **Given** personal `ADMISION_HRA` con sesión vigente, MFA verificado y permiso explícito de consulta de DNI, **When** solicita una consulta puntual para un DNI sintético válido consignando finalidad administrativa controlada y constancia explícita sintética puntual ligada al actor, finalidad y objeto autorizado, **Then** Express autoriza la operación, invoca al servicio auxiliar interno autenticado y, ante coincidencia, entrega la proyección mínima normalizada acompañada de origen, fecha/hora de consulta, vigencia informativa máxima de `5 minutos` y naturaleza explícita del modo operativo.
2. **AC-002.** **Given** una consulta autorizada exitosa, un error o un intento no autorizado, **When** se inspeccionan las respuestas HTTP, los registros de auditoría y los logs del sistema, **Then** la respuesta autorizada incluye política `no-store`, expone únicamente la proyección mínima necesaria sin reproducir innecesariamente el DNI ingresado, y en logs, auditoría, errores y respuestas no autorizadas existen cero fugas de DNI completos, nombres, tokens/credenciales del proveedor o respuestas crudas externas; además, el servicio auxiliar permanece inaccesible desde fuera de la red interna.
3. **AC-003.** **Given** una cuenta `PACIENTE`, cualquier otro rol sin permiso explícito, o una cuenta `ADMISION_HRA` sin MFA verificado o con sesión expirada/revocada, **When** intenta ejecutar una consulta de DNI, **Then** Express deniega la solicitud antes de invocar al servicio auxiliar y sin consumir presupuesto global, no revela si el DNI existe o coincide y registra el evento de denegación en la auditoría.
4. **AC-004.** **Given** una solicitud de consulta que omite la finalidad administrativa controlada, omite la constancia explícita sintética puntual, presenta un formato de DNI inválido o utiliza un patrón ajeno al conjunto sintético permitido en entornos de prueba, **When** se envía al sistema, **Then** Express rechaza la solicitud en validación de entrada sin invocar al servicio auxiliar ni consumir cuota global.

---

### User Story 2 - Proteger contra enumeración, búsquedas masivas, abuso y agotamiento de cuotas (Priority: P1)

Como responsable de seguridad y operación del HRA, quiero que toda consulta de DNI esté sujeta a permisos estrictos, prohibición de consultas por lotes o prefijos, control anti-abuso por actor (`10` intentos / ventana `15 min` / bloqueo `15 min`), presupuesto global diario sintético (`100`/día corte UTC, contabilizado atómicamente antes de invocar) coordinados entre ambas réplicas Express y auditoría minimizada, para impedir extracción masiva y consumo descontrolado de cuotas.

**Why this priority**: Responde directamente a `RF-012` (P1) y al Principio IV de la Constitución; sin protección coordinada entre réplicas, control de cuota fail-closed y auditoría minimizada, el adaptador abriría un vector de enumeración masiva y consumo sin control.

**Independent Test**: Con dos réplicas de Express detrás del balanceador, alternar solicitudes de una misma cuenta `ADMISION_HRA` hasta exceder `10` intentos en `15 min` y verificar bloqueo coordinado de `15 min` sin afectar `RF-009`/`RF-013` ni la política local de `SPEC-006`; verificar igualmente la cuota global atómica configurable (`100`/día UTC contabilizando misses/errores/timeouts, cero consumo en inválidas/no autorizadas, cero reintentos externos automáticos y fallo cerrado si el control de cuota no está disponible).

**Acceptance Scenarios**:

1. **AC-005.** **Given** dos réplicas de Express atendiendo tráfico balanceado, **When** una misma cuenta `ADMISION_HRA` supera `10` intentos en una ventana de `15 minutos`, **Then** el bloqueo temporal de `15 minutos` se aplica de forma coordinada entre ambas réplicas (sin evasión por cambio de réplica o endpoint equivalente), bloquea nuevas invocaciones externas sin modificar la política local de `SPEC-006` ni impedir el registro/corrección manual, y registra el evento de abuso en auditoría.
2. **AC-006.** **Given** el presupuesto global sintético diario configurable (`100` invocaciones/día, corte UTC), **When** se admiten consultas válidas y autorizadas a través de ambas réplicas, **Then** cada invocación admitida se contabiliza atómicamente antes de ejecutarse (incluyendo misses, errores y timeouts, sin reintentos externos automáticos), las solicitudes inválidas o no autorizadas no consumen cuota, al agotarse el presupuesto se distingue explícitamente el agotamiento de cuota global frente al abuso por actor y a la cuota reportada por el proveedor, y si no puede garantizarse el control de cuota el sistema falla cerrado sin invocar al adaptador.
3. **AC-007.** **Given** un intento de consulta masiva (múltiples DNI, prefijos, rangos o comodines) o cualquier consulta exitosa, sin coincidencia, fallida, bloqueada o denegada, **When** se inspeccionan la respuesta y la auditoría inmutable, **Then** toda consulta masiva es rechazada sin invocar al adaptador y la auditoría registra actor, finalidad, resultado, procedencia/modo y correlación sin almacenar en texto claro DNI completos, nombres, tokens, credenciales ni cargas crudas del proveedor.

---

### User Story 3 - Garantizar continuidad manual, manejo seguro de fallos y reautorización previa a la exposición (Priority: P1)

Como personal de `ADMISION_HRA`, quiero que ante ausencia de coincidencia, demoras, indisponibilidad del servicio auxiliar o del proveedor, cuota agotada, respuestas inválidas o fallo de auditoría el sistema responda de forma segura y me permita continuar inmediatamente con el registro manual (`RF-009`) o la corrección controlada (`RF-013`), y que nunca exponga resultados si mis permisos, sesión o constancia fueron revocados o expiraron mientras la consulta externa estaba en curso.

**Why this priority**: Asegura resiliencia operativa del hospital (Sección 17 de D4), evita bloqueos del pool transaccional durante I/O externo y protege la seguridad ante revocaciones concurrentes o fallos de auditoría.

**Independent Test**: Simular sucesivamente en modo sintético: (a) ausencia de coincidencia, (b) timeout/indisponibilidad del servicio auxiliar, (c) cuota global agotada y cuota reportada por proveedor, (d) respuesta inválida, (e) revocación concurrente de sesión/MFA/permiso o constancia durante la llamada auxiliar y (f) fallo de persistencia de auditoría; verificar ausencia de transacciones SQL abiertas durante el I/O externo, denegación/fallo cerrado en (e) y (f) y continuidad completa de `RF-009`/`RF-013`.

**Acceptance Scenarios**:

1. **AC-008.** **Given** una consulta autorizada cuyo servicio auxiliar o proveedor no encuentra coincidencia, supera el tiempo de espera, está indisponible, reporta cuota agotada o devuelve una respuesta inválida/incompleta, **When** Express procesa el resultado (sin reintentos externos automáticos), **Then** devuelve un estado diferenciado, claro y libre de detalles internos, no persiste datos corruptos y habilita de inmediato la continuación mediante el flujo manual (`RF-009`/`RF-013`) sin dependencia obligatoria del proveedor.
2. **AC-009.** **Given** una consulta autorizada en ejecución contra el servicio auxiliar interno, **When** la sesión, el estado MFA, el permiso explícito o la vigencia de la constancia puntual de `ADMISION_HRA` son revocados o expiran antes de devolver el resultado al cliente, o cuando falla la persistencia de la auditoría obligatoria, **Then** Express revalida autorización y constancia antes de exponer datos, falla cerrado sin entregar resultados externos y registra la denegación cuando la auditoría esté disponible (sin prometer registros durables durante una indisponibilidad que impida escribirlos).
3. **AC-010.** **Given** una llamada externa en curso hacia el servicio auxiliar, **When** el sistema espera su respuesta o experimenta latencia/timeout, **Then** Express no mantiene ninguna transacción SQL ni bloqueo de base de datos abierto durante la comunicación externa, preservando la disponibilidad del resto de operaciones del HRA.

---

### User Story 4 - Preservar transitoriedad, independencia de consentimientos, inmutabilidad de identificadores y control humano explícito (Priority: P1)

Como personal de `ADMISION_HRA` y como titular de datos, quiero que el resultado consultado sea estrictamente transitorio (`<= 5 min`), que la constancia explícita puntual sea independiente de otros consentimientos del portal y que los resultados nunca creen, vinculen ni modifiquen automáticamente registros hospitalarios ni alteren identificadores inmutables, preservando trazabilidad verificable si luego se incorporan manualmente.

**Why this priority**: Preserva las garantías de privacidad, control humano, no manipulación de procedencia y fronteras de `SPEC-001` y `SPEC-006` (`RF-007`, `RF-009`, `RF-011`, `RF-013`, `RF-014`).

**Independent Test**: Ejecutar una consulta puntual de DNI exitosa y comprobar: (a) ausencia de caché compartida de identidad y de persistencia intermedia de DNI/nombres, (b) invalidación del resultado transitorio al vencer `5 min`, cambiar DNI, perder autorización o cerrar sesión, (c) cero altas, vinculaciones o modificaciones automáticas e inmutabilidad de DNI/código HRA, (d) independencia total respecto de `RF-015` y conformidades `SPEC-004`/`SPEC-005`, y (e) trazabilidad verificable de origen y momento al incorporar datos en `RF-009`/`RF-013` sin confiar en metadatos manipulables por el cliente.

**Acceptance Scenarios**:

1. **AC-011.** **Given** una consulta puntual de DNI completada con coincidencia, **When** Express entrega el resultado normalizado a `ADMISION_HRA`, **Then** el resultado es estrictamente transitorio (sin caché compartida de identidad ni persistencia intermedia de DNI/nombres), tiene vigencia informativa máxima de `5 minutos`, se invalida ante expiración, cambio de DNI, pérdida de autorización o cierre de sesión, y no crea automáticamente un registro de paciente, no vincula cuentas digitales ni sobrescribe expedientes existentes.
2. **AC-012.** **Given** que `ADMISION_HRA` decide incorporar datos consultados mediante alta manual (`RF-009`) o corrección controlada (`RF-013`), **When** confirma la operación, **Then** el sistema conserva inmutables los identificadores hospitalarios consolidados (DNI y código administrativo de historia HRA) y garantiza trazabilidad verificable de origen y momento (`RF-011`) sin confiar en metadatos manipulables por el cliente.
3. **AC-013.** **Given** un paciente o proceso de atención que cuenta con consentimiento opt-in de notificaciones (`RF-015`) o conformidades individuales de asistencia (`SPEC-004`/`SPEC-005`), **When** se registra, revalida o vence la constancia explícita sintética puntual de consulta de DNI, **Then** dicha constancia opera de forma completamente independiente sin modificar ni sustituir los demás consentimientos o conformidades y sin presumir legitimación para tratamientos de datos reales.

---

### User Story 5 - Diferenciar explícitamente modos de operación y evitar falsas equivalencias institucionales (Priority: P2)

Como evaluador, operador o personal de `ADMISION_HRA`, quiero que el adaptador opere obligatoriamente en modo `stub` local determinista en desarrollo, pruebas, CI y demostración, mantenga deshabilitados `sandbox` externo y proveedor real hasta autorización independiente y verificación normativa/contractual/técnica/presupuestaria, y comunique de forma inequívoca que API Perú no equivale a RENIEC, autenticación del titular ni verificación oficial SIS.

**Why this priority**: Garantiza cumplimiento estricto de la Constitución I (datos sintéticos y veracidad del alcance), impide consumos accidentales de créditos y evita acreditar integraciones externas no ejecutadas.

**Independent Test**: Verificar en desarrollo, pruebas, CI y demostración que el adaptador opera exclusivamente en modo `stub` local determinista sin llamadas externas ni consumo de créditos, que cualquier intento de activar `sandbox` externo o proveedor real sin autorización explícita es rechazado en modo cerrado, que el adaptador API Perú (cuando se implemente) se prueba mediante transporte controlado sin contratos inventados, y que la interfaz declara la no equivalencia con RENIEC, autenticación y SIS.

**Acceptance Scenarios**:

1. **AC-014.** **Given** la ejecución en desarrollo, pruebas automatizadas, CI o demostración académica, **When** se opera la consulta puntual de DNI, **Then** el sistema exige modo `stub` local determinista sin llamadas externas reales ni consumo de créditos, mantiene `sandbox` externo y proveedor real deshabilitados hasta autorización independiente y verificación normativa, contractual, técnica y presupuestaria, y prohíbe inventar contratos comerciales o acreditar una integración externa no ejecutada.
2. **AC-015.** **Given** cualquier resultado o pantalla que muestre datos obtenidos mediante el adaptador, **When** `ADMISION_HRA` los revisa, **Then** se indica de manera visible y comprensible sin depender del color el modo operativo (`stub` sintético, `sandbox` autorizado o `externo`) y un aviso explícito de que el resultado es apoyo administrativo que no sustituye validación oficial RENIEC, autenticación del titular ni verificación oficial SIS (`RF-014`).

---

### User Story 6 - Operar la consulta asistida y el respaldo manual con accesibilidad WCAG 2.2 AA (Priority: P2)

Como personal de `ADMISION_HRA` que utiliza teclado o tecnologías de asistencia en escritorio o pantallas estrechas, quiero poder solicitar la consulta puntual de DNI, interpretar sus avisos de procedencia, vigencia (`<= 5 min`), modo simulado y errores, y pasar al registro o corrección manual sin barreras de accesibilidad.

**Why this priority**: Asegura cumplimiento verificable de la Constitución VI (`WCAG 2.2 AA`) en toda nueva superficie interactiva del sistema.

**Independent Test**: Completar el flujo completo de consulta puntual de DNI (éxito, ausencia de coincidencia, error/indisponibilidad con transición a registro manual, bloqueo por abuso y cuota agotada) usando únicamente teclado y validando etiquetas accesibles, anuncios de estado, contraste y reflujo en escritorio, 360 CSS px y 320 CSS px con cero infracciones automatizadas WCAG 2.2 AA aplicables.

**Acceptance Scenarios**:

1. **AC-016.** **Given** la vista administrativa de consulta puntual de DNI, **When** se navega exclusivamente con teclado en escritorio y a 360 CSS px (y se evalúa reflujo a 320 CSS px), **Then** todos los controles (DNI sintético, finalidad administrativa controlada, constancia explícita puntual, acción de consulta y paso a flujo manual) son alcanzables con foco visible, etiquetas asociadas y sin desplazamiento horizontal innecesario.
2. **AC-017.** **Given** un resultado consultado, su expiración/invalidación, un error recuperable o una alerta de modo simulado/no equivalencia institucional, **When** cambia el estado de la consulta, **Then** el sistema anuncia el estado de forma accesible para tecnologías de asistencia y transmite toda información crítica mediante texto claro sin depender únicamente del color.
3. **AC-018.** **Given** una evaluación automatizada de accesibilidad sobre la interfaz de consulta de DNI y su transición al flujo manual con datos sintéticos, **When** se ejecuta bajo reglas automatizadas WCAG 2.2 nivel AA aplicables, **Then** se registran `0` infracciones automatizadas aplicables (complementando la verificación manual de teclado y reflujo, sin presentarse como certificación integral externa).

---

### Edge Cases

- **Ausencia de coincidencia externa**: El servicio auxiliar responde sin coincidencia para un DNI sintético válido; la invocación admitida ya contabilizó en cuota global, Express comunica la ausencia de resultado de forma clara sin inventar datos, audita el evento minimizado y permite continuar inmediatamente con registro manual (`RF-009`).
- **Timeout o indisponibilidad del servicio auxiliar o proveedor**: Si el servicio auxiliar no responde dentro del tiempo acotado o está fuera de servicio, Express no ejecuta reintentos externos automáticos, no mantiene transacciones SQL abiertas, informa indisponibilidad temporal sin detalles internos y mantiene operativo el registro manual y el resto del portal.
- **Diferenciación entre abuso por actor, cuota global y cuota de proveedor**: El sistema distingue inequívocamente (en respuesta controlada y auditoría) el bloqueo temporal de `15 min` por superar `10` intentos/`15 min` por actor (`SPEC-006/R04`), el agotamiento de la cuota global sintética diaria (`100`/día UTC) y una respuesta de cuota agotada reportada por el proveedor externo; ninguno bloquea el registro/corrección manual.
- **Indisponibilidad del mecanismo de control de cuota**: Si Express no puede garantizar de forma atómica el control de cuota global compartida entre réplicas, falla cerrado rechazando la invocación externa sin degradar los flujos manuales.
- **Respuesta inválida, incompleta o malformada del servicio auxiliar**: Si el adaptador devuelve campos inesperados, vacíos o fuera del esquema mínimo normalizado, Express descarta el resultado, no prellena datos corruptos, registra el incidente sanitizado y permite continuar manualmente.
- **Revocación concurrente de sesión, MFA, permiso o vigencia de constancia**: Si los privilegios de `ADMISION_HRA` o la constancia puntual pierden validez mientras Express espera la respuesta auxiliar, la reautorización previa a la exposición deniega la operación (`401`/`403`) y descarta los datos sin entregarlos.
- **Fallo de persistencia de auditoría obligatoria**: Si falla la escritura de la evidencia de auditoría exigida, Express falla cerrado y no entrega resultados al cliente; no promete registros durables cuando la indisponibilidad de almacenamiento impide escribirlos.
- **Expiración o invalidación del resultado transitorio**: Si transcurren más de `5 minutos`, el operador cambia el DNI ingresado, pierde autorización o cierra sesión, el resultado transitorio queda invalidado y no puede emplearse para prellenar ni respaldar procedencia en alta/corrección posterior.
- **Manipulación de metadatos de procedencia por el cliente**: Cualquier intento desde el cliente de falsificar o alterar origen o marca temporal al confirmar un alta (`RF-009`) o corrección (`RF-013`) es rechazado o ignorado en favor de evidencia verificable controlada por el backend.
- **Llamada directa no autorizada al servicio auxiliar o datos fuera del conjunto sintético**: Todo acceso externo o no autenticado hacia FastAPI es rechazado por aislamiento de red y autenticación interna; en desarrollo, pruebas, CI y demostración se rechazan DNI ajenos al rango sintético permitido y toda activación no autorizada de `sandbox` o proveedor real.

---

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001** *(Origen: `RF-010`, Constitución II)*: El sistema DEBE habilitar una operación de consulta puntual por DNI orquestada exclusivamente por Express como única autoridad de autorización, negocio y transacciones, delegando la comunicación con el proveedor únicamente a un servicio auxiliar interno (FastAPI).
- **FR-002** *(Origen: `RF-010`, D4 §3.5, Constitución II y IV)*: El servicio auxiliar FastAPI DEBE operar exclusivamente en red interna sin exposición pública directa, exigir autenticación interna para toda solicitud proveniente de Express, carecer de acceso directo a PostgreSQL y encapsular las credenciales del proveedor sin exponer tokens en respuestas, logs ni frontend.
- **FR-003** *(Origen: `RF-010`, `RF-012`, `SPEC-001`, `SPEC-006`)*: Express DEBE restringir la consulta puntual de DNI exclusivamente a cuentas `ADMISION_HRA` con sesión vigente, MFA verificado, permiso explícito específico, finalidad administrativa controlada obligatoria y constancia explícita sintética puntual, denegando cualquier otro rol o cuenta antes de invocar al adaptador, sin consumir cuota global y sin revelar existencia de registros.
- **FR-004** *(Origen: `RF-010`, D4 §4.4)*: El sistema DEBE aceptar únicamente consultas puntuales de un solo DNI válido por solicitud y prohibir consultas masivas, listas de DNI, búsquedas por prefijo, rangos o comodines.
- **FR-005** *(Origen: `RF-010`, D4 §4.4, `OBS-011-02`)*: El adaptador DEBE devolver únicamente la proyección mínima normalizada necesaria para apoyo administrativo en el HRA en respuestas autorizadas hacia `ADMISION_HRA` con directiva `no-store`, sin reproducir innecesariamente el DNI ingresado, descartando campos excedentes y prohibiendo cualquier exposición de DNI completos, nombres, tokens, credenciales o respuestas crudas del proveedor en logs, auditoría, errores y respuestas no autorizadas.
- **FR-006** *(Origen: `RF-011`, `SPEC-006`, Q2)*: Cada resultado de consulta DEBE ser estrictamente transitorio (sin caché compartida de identidad ni persistencia intermedia de DNI/nombres), incluir metadatos explícitos de procedencia (origen del dato), marca temporal de consulta, vigencia informativa máxima de `5 minutos` y naturaleza del modo operativo (`stub` sintético, `sandbox` autorizado o proveedor real), e invalidarse ante expiración, cambio de DNI, pérdida de autorización o cierre de sesión.
- **FR-007** *(Origen: `RF-012`, `SPEC-006/R04`, `SPEC-009`, `SPEC-010`, Q3, Q4)*: El sistema DEBE aplicar de forma coordinada entre ambas réplicas de Express: (a) control anti-abuso externo por actor `ADMISION_HRA` con valores de referencia `10` intentos en ventana de `15 minutos` y bloqueo temporal de `15 minutos` (sin evasión por cambio de réplica o endpoint equivalente, sin alterar la política local de `SPEC-006` y sin bloquear el flujo manual), y (b) cuota global sintética inicial configurable de `100` invocaciones diarias con corte UTC y coordinación atómica (no comercial), contabilizando cada invocación admitida antes de efectuarla (incluidos misses, errores y timeouts), sin consumir cuota en solicitudes inválidas/no autorizadas, sin reintentos externos automáticos, diferenciando abuso por actor, cuota global agotada y cuota reportada por proveedor, y fallando cerrado si no puede garantizarse el control de cuota.
- **FR-008** *(Origen: `RF-012`, Constitución IV, Q6)*: Toda consulta autorizada, ausencia de coincidencia, fallo técnico, bloqueo por abuso/cuota y denegación de autorización DEBE registrarse en la auditoría inmutable de forma minimizada (actor, finalidad, resultado, procedencia/modo, marca temporal e identificador de correlación), prohibiendo registrar DNI completos, nombres, tokens, credenciales o respuestas crudas; ante fallo de persistencia de la auditoría obligatoria, Express DEBE fallar cerrado sin entregar resultados al cliente y sin prometer registros durables durante una indisponibilidad que impida escribirlos.
- **FR-009** *(Origen: D4 §17, Constitución IV, Q4)*: El sistema DEBE manejar de forma segura y diferenciada la ausencia de coincidencia, el agotamiento de tiempo de espera, la indisponibilidad del servicio auxiliar o proveedor, el bloqueo por abuso del actor, el agotamiento de cuota global, la cuota reportada por el proveedor y las respuestas inválidas o incompletas, sin reintentos externos automáticos y devolviendo mensajes comprensibles sin filtrar detalles internos.
- **FR-010** *(Origen: Constitución IV, `SPEC-009`, Q1)*: Express DEBE ejecutar una reautorización vigente (sesión, MFA, permiso explícito y vigencia de la constancia puntual) antes de exponer cualquier resultado obtenido del servicio auxiliar al cliente, descartando el resultado y auditando la denegación (cuando la auditoría esté disponible) si los privilegios o la constancia fueron revocados o expiraron durante la consulta.
- **FR-011** *(Origen: `RF-009`, `RF-013`, D4 §17, `SPEC-006`)*: El sistema DEBE garantizar la continuidad completa del registro manual sintético (`RF-009`) y la corrección controlada (`RF-013`) sin dependencia obligatoria del servicio auxiliar ni del proveedor externo ante cualquier fallo, bloqueo por abuso externo, agotamiento de cuota o indisponibilidad.
- **FR-012** *(Origen: D4 §4.4, `SPEC-006`, Q1)*: El sistema DEBE exigir y validar una constancia explícita sintética puntual por consulta ligada al actor (`ADMISION_HRA`), finalidad administrativa controlada y objeto autorizado, gestionada de forma estrictamente independiente del consentimiento opt-in de notificaciones (`RF-015`) y de las conformidades individuales de asistencia (`SPEC-004`/`SPEC-005`), sin presumir legitimación para tratamientos de datos reales.
- **FR-013** *(Origen: `RF-007`, `RF-009`, `RF-011`, `RF-013`, `SPEC-006`, Q2)*: El resultado de una consulta de DNI NO DEBE crear, vincular ni modificar automáticamente ningún registro hospitalario ni cuenta digital, y NO DEBE alterar identificadores hospitalarios inmutables (DNI consolidado ni código administrativo de historia HRA); si `ADMISION_HRA` incorpora datos posteriormente mediante alta (`RF-009`) o corrección (`RF-013`) explícita, el sistema DEBE garantizar trazabilidad verificable de origen y momento sin confiar en metadatos manipulables por el cliente.
- **FR-014** *(Origen: Constitución II y IV, `SPEC-009`)*: Express NO DEBE mantener transacciones SQL ni bloqueos de base de datos abiertos mientras espera respuestas del servicio auxiliar interno o del proveedor externo.
- **FR-015** *(Origen: Constitución I, `RF-014`, Q5, `OBS-011-04`)*: El sistema DEBE operar obligatoriamente en modo `stub` local determinista en desarrollo, pruebas, CI y demostración sin llamadas externas ni consumo de créditos; el adaptador hacia API Perú se implementará posteriormente sobre contrato verificado en documentación primaria y validado en pruebas mediante transporte controlado, manteniendo `sandbox` externo y proveedor real deshabilitados hasta autorización independiente y verificación normativa, contractual, técnica y presupuestaria, sin inventar contratos comerciales ni acreditar integraciones externas no ejecutadas, y declarando expresamente que API Perú no constituye validación RENIEC, autenticación del titular ni verificación oficial SIS.
- **FR-016** *(Origen: Constitución VI, `OBS-011-03`)*: La interfaz administrativa de consulta puntual de DNI y su transición al flujo manual DEBE cumplir accesibilidad WCAG 2.2 nivel AA (`0` infracciones automatizadas aplicables), operar íntegramente con teclado en escritorio y 360 CSS px, soportar reflujo a 320 CSS px y comunicar procedencia, vigencia, modo simulado, advertencias y errores sin depender del color.

### Non-Functional Requirements

- **NFR-001 (Seguridad y cero exposición de secretos)**: Ningún token, clave compartida ni credencial del proveedor DEBE versionarse en el repositorio ni aparecer en respuestas HTTP, código del navegador, mensajes de error o registros de auditoría/aplicación.
- **NFR-002 (Aislamiento de red y autoridad única)**: El servicio auxiliar FastAPI DEBE ser inaccesible desde el exterior (sin publicación de puertos en host ni enrutamiento público en NGINX) y NO DEBE poseer credenciales ni conexión directa a PostgreSQL.
- **NFR-003 (Latencia acotada y protección del pool transaccional)**: La comunicación interna Express ↔ servicio auxiliar DEBE aplicar tiempos de espera estrictos y acotados, sin reintentos externos automáticos, ejecutándose completamente fuera de transacciones SQL para evitar saturación del pool de PostgreSQL bajo degradación externa.
- **NFR-004 (Resiliencia y degradación controlada)**: Una caída, reinicio, bloqueo de cuota o lentitud del servicio auxiliar o del proveedor externo NO DEBE degradar la disponibilidad del registro manual (`RF-009`), la corrección controlada (`RF-013`), la reserva de citas ni el portal del paciente.
- **NFR-005 (Privacidad, transitoriedad y minimización de auditoría)**: El resultado normalizado es estrictamente transitorio (`<= 5 min`, `no-store`, sin caché compartida de identidad ni persistencia intermedia de DNI/nombres); los registros de auditoría y observabilidad prohíben DNI completos, nombres, tokens y respuestas crudas, garantizando fallo cerrado si falla la persistencia de auditoría obligatoria (sin prometer registros durables durante indisponibilidad de escritura).
- **NFR-006 (Consistencia multi-réplica y cuota atómica)**: El límite anti-abuso por actor (`10` intentos / `15 min` / bloqueo `15 min`) y la cuota global diaria sintética (`100`/día UTC) DEBEN coordinarse de forma atómica y compartida entre las dos réplicas de Express (`SPEC-010`), fallando cerrado ante indisponibilidad del control de cuota.
- **NFR-007 (Accesibilidad WCAG 2.2 AA)**: Toda pantalla o componente interactivo introducido para la consulta de DNI y su respaldo manual DEBE acreditar `0` infracciones automatizadas WCAG 2.2 nivel AA aplicables junto con verificación manual de teclado y reflujo en escritorio, 360 CSS px y 320 CSS px (sin presentarse como certificación legal externa).
- **NFR-008 (Reproducibilidad sintética y costo cero en pruebas/CI)**: Todas las pruebas automatizadas, validaciones locales, ejecuciones de CI y demostraciones académicas DEBEN ser 100% deterministas sobre modo `stub` sintético o transporte controlado, sin llamadas externas reales, sin DNI reales y con `$0` de consumo de créditos externos.

### Key Entities *(conceptual, technology-agnostic)*

- **Solicitud de Consulta Autorizada de DNI**: Petición puntual emitida por una cuenta `ADMISION_HRA` autenticada con MFA, compuesta por el DNI sintético objetivo, la finalidad administrativa controlada, la constancia explícita sintética puntual ligada al actor/finalidad/objeto y el identificador de correlación.
- **Resultado Normalizado Transitorio de Consulta de DNI**: Proyección mínima de datos básicos administrativos retornada con política `no-store` (sin reproducir innecesariamente el DNI ingresado ni almacenarse en caché compartida ni persistencia intermedia), con vigencia informativa máxima de `5 minutos` y estado diferenciado (`coincidencia`, `sin coincidencia`, `no disponible`, `cuota global agotada`, `cuota de proveedor agotada` o `inválido`).
- **Metadatos de Procedencia y Frescura (`RF-011`)**: Información verificable por backend que identifica el origen del dato, el modo operativo (`stub` sintético, `sandbox` autorizado o externo), la marca temporal de obtención y el vencimiento de vigencia informativa (`<= 5 min`), no manipulable por el cliente al confirmar altas (`RF-009`) o correcciones (`RF-013`).
- **Constancia Explícita Puntual de Consulta**: Registro o validación puntual ligada al actor `ADMISION_HRA`, finalidad administrativa controlada y objeto autorizado que respalda una consulta específica de DNI sintético, estrictamente independiente del opt-in de notificaciones (`RF-015`) y de las conformidades asistidas (`SPEC-004`/`SPEC-005`).
- **Evento de Auditoría Minimizado de Consulta de DNI (`RF-012`)**: Registro inmutable de seguridad que captura actor `ADMISION_HRA`, resultado/categoría (coincidencia, sin coincidencia, fallo técnico, abuso por actor, cuota global agotada, cuota de proveedor agotada o denegación), finalidad, procedencia/modo, marca temporal y correlación, excluyendo DNI completos, nombres, tokens y respuestas crudas.

---

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001** *(armonizado con `OBS-011-01`)*: En pruebas automatizadas sobre datos sintéticos en modo `stub`: (a) el 100% de las consultas autorizadas con coincidencia realizadas por `ADMISION_HRA` con MFA vigente, permiso explícito, finalidad controlada y constancia puntual devuelven la proyección mínima normalizada con `no-store`, procedencia, marca temporal, vigencia máxima de `5 minutos` y naturaleza explícita; (b) el 100% de las consultas autorizadas válidas sin coincidencia o con fallo controlado devuelven el estado diferenciado correspondiente sin datos inventados y habilitan continuidad manual inmediata; y (c) el 100% de los intentos no autorizados o inválidos son denegados antes de invocar al adaptador y sin consumir cuota global.
- **SC-002**: El 100% de los intentos de búsqueda masiva o de superación del límite por actor (`10` intentos / `15 min` → bloqueo `15 min`) o de la cuota global sintética diaria (`100`/día UTC, contabilizada atómicamente antes de invocar) distribuidos entre ambas réplicas Express resultan bloqueados de manera coordinada sin invocar al servicio auxiliar, con diferenciación explícita entre abuso por actor, cuota global y cuota de proveedor, fallo cerrado si falta control de cuota y 100% de eventos registrados en auditoría cuando esté disponible.
- **SC-003** *(armonizado con `OBS-011-02`)*: El 100% de los eventos de auditoría, logs, respuestas de error y respuestas no autorizadas evaluados en pruebas automatizadas presentan `0` fugas de DNI completos, nombres, tokens/credenciales del proveedor o respuestas crudas; y el 100% de las respuestas autorizadas hacia `ADMISION_HRA` incluyen `no-store`, contienen exclusivamente la proyección mínima necesaria y no reproducen innecesariamente el DNI ingresado.
- **SC-004**: El 100% de los escenarios de fallo simulado (ausencia de coincidencia, timeout, indisponibilidad, cuota global o de proveedor agotada, respuesta inválida, revocación concurrente de sesión/MFA/permiso/constancia y fallo de persistencia de auditoría) se resuelven en modo seguro: `0` reintentos externos automáticos, `0` exposiciones tras revocación concurrente o fallo de auditoría, `0` transacciones SQL abiertas durante la llamada externa y 100% de continuidad operativa del registro manual (`RF-009`) y corrección controlada (`RF-013`).
- **SC-005**: El 100% de las consultas exitosas de DNI mantienen transitoriedad estricta (`0` entradas en caché compartida de identidad, `0` persistencia intermedia de DNI/nombres, invalidación verificada a `> 5 min`, cambio de DNI, pérdida de autorización o cierre de sesión), producen `0` altas/vinculaciones/modificaciones automáticas y `0` alteraciones de identificadores hospitalarios inmutables, garantizan trazabilidad verificable no manipulable por el cliente al confirmar `RF-009`/`RF-013` y mantienen `0` interferencias cruzadas con `RF-015` y `SPEC-004`/`SPEC-005`.
- **SC-006**: El 100% de los servicios internos auxiliares verificados en la topología integrada presentan `0` puertos publicados al exterior, `0` accesos no autenticados aceptados y `0` conexiones directas a PostgreSQL.
- **SC-007** *(armonizado con `OBS-011-03`)*: El 100% de las pantallas administrativas nuevas o modificadas para la consulta puntual de DNI y su transición al flujo manual acreditan `0` infracciones automatizadas WCAG 2.2 nivel AA aplicables y recorridos completos por teclado en escritorio, 360 CSS px y reflujo a 320 CSS px (sin presentarse como certificación legal externa).
- **SC-008**: El 100% de las suites de desarrollo, pruebas, CI y demostración ejecutan `SPEC-011` exclusivamente en modo `stub` local determinista o transporte controlado sobre datos sintéticos, con `sandbox` externo y proveedor real deshabilitados por defecto, `0` llamadas externas reales, `0` DNI reales y `$0` de consumo de créditos externos.

---

## Assumptions, Dependencies & Exclusions

### Assumptions & Dependencies

- **Línea base integrada**: Parte de `main` en `4389deff5c89bfe829b31f555d62290d458364c1` (`SPEC-001`–`SPEC-008` y `SPEC-010` cerradas; `SPEC-009` abierta en `103/119` con `SC-005 NO ACREDITADO`).
- **Infraestructura existente reutilizada**: Reutiliza autenticación, MFA, RBAC y auditoría de `SPEC-001`, registro manual y corrección controlada de `SPEC-006`, coordinación compartida (Redis) de `SPEC-009` y topología balanceada con NGINX y dos réplicas Express de `SPEC-010`.
- **Fuente documental externa (D4)**: Las referencias a `RF-010`, `RF-011`, `RF-012`, secciones `3.5`, `4.4`, `17` y Anexo `I.7` (`COM-121`–`COM-126`) corresponden a la confirmación provista por el arquitecto sobre D4 edición 1.1 (23/11/2026); el documento D4 no reside localmente en este repositorio y no se asumen requisitos adicionales no confirmados.
- **Proveedor externo (API Perú)**: No se asumen ni inventan endpoints comerciales, nombres de campos propietarios, tarifas, cuotas comerciales ni términos de servicio de API Perú; la integración futura del adaptador se definirá en planificación sobre documentación primaria verificada y se probará mediante transporte controlado, manteniendo `sandbox` externo y proveedor real deshabilitados hasta autorización independiente.

### Exclusions (Fuera de Alcance de SPEC-011)

- Asistente administrativo con IA o chatbot (`SPEC-012`).
- Lista de espera, integración con REFCON oficial o módulos clínicos ajenos al dominio administrativo del HRA.
- Consultas reales a API Perú, uso de DNI reales de personas, contratación de planes comerciales o consumo de créditos en desarrollo, pruebas, CI o demostración.
- Activación no autorizada de `sandbox` externo o proveedor real sin verificación normativa, contractual, técnica y presupuestaria previa.
- Presentación del servicio como validación oficial RENIEC, mecanismo de autenticación del titular o verificación oficial SIS.
- Modificaciones o remediaciones sobre `SPEC-009` (`16` tareas diferidas de laboratorio dedicado) o sobre criterios de especificaciones cerradas.
