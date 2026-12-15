# Feature Specification: Asistente Virtual Administrativo HRA (SPEC-012)

**Feature Branch**: `012-ai-chatbot`

**Created**: 2026-12-10

**Status**: Specify, Clarify, Plan, Tasks y Analyze completados — Implementación y acreditaciones pendientes (gate externo `SPEC-011` en `main`)

**Input**: User description: "SPEC-012: Asistente Virtual Administrativo HRA con Gemini API como proveedor principal de IA (modelo candidato Gemini 3.1 Flash-Lite, adaptador reemplazable en FastAPI auxiliar, Ollama fuera del alcance inicial, SDK google-genai candidato técnico), motor stub determinista obligatorio para pruebas y CI, contingencia obligatoria con FAQ curadas y formularios tradicionales, 8 herramientas conceptuales de D4 §18.2, autorización exclusiva de Express, trazabilidad exacta RF-046–RF-055 (D4 ed. 1.1 pp. 45–47 y 55–56), evaluación cuantitativa D4 §18.5 (UT-13, UT-15, E2E-11, E2E-12), privacidad/retención Q2 y control económico estricto Q3 dentro de cuota gratuita ($0.00 adicional)."

## Contexto, Gobernanza y Decisiones Ratificadas por el Propietario

Esta especificación rige **SPEC-012** dentro de HRA Citas V2, en cumplimiento estricto de `.specify/memory/constitution.md` (v1.0.0), de la trazabilidad D4 edición 1.1 (páginas 45–47 y 55–56, secciones §18.2, §18.5 y §18.7) y en continuidad con `SPEC-001`–`SPEC-010` y `SPEC-011` (`011-dni-adapter`, preservada intacta).

### Decisiones ratificadas por el propietario

1. **Proveedor principal**: Gemini API como proveedor principal de inteligencia artificial.
2. **Modelo candidato**: Gemini 3.1 Flash-Lite como modelo candidato inicial, sujeto a validación definitiva de disponibilidad, capacidades y cuota gratuita durante `/speckit-plan`.
3. **Adaptador reemplazable y servicio auxiliar**: El adaptador de IA se encapsula detrás de una interfaz reemplazable y tiene a **FastAPI** como servicio auxiliar previsto (detalles de integración reservados para `/speckit-plan`); **Express** conserva autoridad exclusiva de negocio, autorización y transacciones PostgreSQL. **Ollama** queda fuera del alcance inicial.
4. **Candidato técnico de integración**: SDK `google-genai` como candidato técnico (sujeto a verificación y fijación reproducible en `/speckit-plan`).
5. **Determinismo en pruebas y CI**: Motor **stub determinista** obligatorio para desarrollo local, pruebas automatizadas y CI. El modo Gemini real permanece deshabilitado por defecto hasta verificar credenciales, condiciones, cuota gratuita efectiva y ausencia de facturación no autorizada.
6. **Contingencia operativa**: **FAQ curadas** del HRA y **formularios tradicionales** existentes (citas, portal del paciente, referencias y admisión) como mecanismo obligatorio ante cualquier fallo o agotamiento de cuota.
7. **Simplicidad (Principio V — YAGNI)**: Sin base de datos vectorial ni frameworks de agentes innecesarios.
8. **Control económico**: Uso inicial exclusivamente dentro de la **cuota gratuita** comprobada; `$0.00` de cargos adicionales sin autorización expresa; sin conmutación automática a proveedores pagos.

## Clarifications

### Session 2026-12-10

- Q1 (FR-004/FR-005/FR-007 — Alcance de herramientas y acciones confirmables): ¿Qué herramientas conceptuales y qué acciones administrativas confirmables se autorizan en v1 del asistente frente a derivar a formularios tradicionales? → A: Se incorporan las 8 herramientas conceptuales de D4 §18.2 (`search_specialties`, `search_available_slots`, `get_my_appointments`, `get_my_referrals`, `draft_appointment`, `confirm_appointment`, `cancel_my_appointment`, `get_help_article`). Se autorizan únicamente **reserva propia** y **cancelación propia** mediante confirmación humana inequívoca en la interfaz del chatbot (Gemini solo propone intenciones/parámetros y nunca puede emitir una confirmación humana válida; el borrador no crea cita ni retiene cupo; Express revalida y ejecuta ACID/idempotente). Visitantes anónimos solo acceden a FAQ curadas del prototipo y servicios generales públicos respetando los permisos existentes de Express (sin abrir endpoints protegidos ni ampliar permisos unilateralmente). Reprogramación, modificación de pacientes, operaciones sobre terceros y cambios administrativos de referencias permanecen en formularios tradicionales.
- Q2 (FR-014/FR-015 — Retención, privacidad y frontera saliente): ¿Cuál es la política de retención conversacional, estado temporal compartido y frontera de privacidad hacia Gemini API? → A: Sin historial conversacional permanente ni persistencia de mensajes completos. El contexto conversacional es temporal y acotado, con limpieza inmediata por cierre de sesión, expiración y cambio de usuario. El estado crítico de borrador/confirmación es temporal, vinculado a sesión y compartido entre réplicas (mecanismo concreto y TTL se definirán en `/speckit-plan`). Se persiste únicamente auditoría minimizada y métricas agregadas anonimizadas por intención. La frontera saliente hacia Gemini admite solo datos administrativos permitidos, minimizados y validados (sin texto clínico, datos reales, DNI completos, credenciales, identificadores privados ni respuestas crudas innecesarias), sin asumir que expresiones regulares eliminan toda PII. Se requiere opt-in aplicable, opción de eliminación del contexto y transparencia sobre el proveedor externo. Se conservan las cookies de sesión seguras existentes prohibiendo su exposición a JavaScript, logs o payloads del modelo; la API Key se usa solo como credencial servidor→proveedor.
- Q3 (FR-016 — Límites iniciales y control económico dentro de cuota gratuita): ¿Cuáles son los límites iniciales autorizados por actor, por llamada y globales antes de degradar a FAQ curadas? → A: Límites internos iniciales propuestos por el propietario: **5 solicitudes por actor cada 5 minutos**, **20 llamadas reales a Gemini por día** para todo el sistema, **2 invocaciones simultáneas globales**, **1000 caracteres por mensaje**, **6000 caracteres de contexto textual dinámico**, **4096 tokens totales de entrada por llamada**, **1024 tokens generados por llamada** (considerando límites de razonamiento si corresponden), **0 reintentos automáticos**, **$0.00 de cargos adicionales** y **sin fallback a proveedores pagos**. Cada invocación real (incluyendo pasos adicionales de herramientas) se contabiliza de forma exacta y coordinada entre réplicas, fallando cerrado si no puede acreditarse disponibilidad o reserva de cuota. Los límites efectivos serán `<=` la cuota gratuita comprobada durante `/speckit-plan` (estos valores internos no constituyen cuotas oficiales de Google). El modo Gemini real permanece deshabilitado por defecto.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Orientación administrativa con base curada y consulta de especialidades y cupos autorizados (Priority: P1)

Un visitante anónimo consulta el catálogo de FAQ curadas del prototipo y la guía general de servicios del HRA (sin bypass CSRF ni apertura de endpoints protegidos), y un paciente sintético autenticado utiliza el Asistente Virtual Administrativo para consultar requisitos y procedimientos del HRA (con fuente o procedimiento identificable) y explorar especialidades médicas activas o cupos disponibles mediante herramientas autorizadas por Express, sin inventar nombres ni disponibilidad.

**Why this priority**: Cubre el valor inmediato del MVP (`RF-046`, `RF-047`, `RF-048`, D4 §18.7) para visitantes y pacientes sin requerir escrituras ni exponer datos privados.

**Independent Test**: Puede probarse de forma independiente en modo stub determinista y en contingencia FAQ consultando procedimientos administrativos, especialidades y cupos sintéticos, contrastando que la salida equivale exactamente a los datos autoritativos de la API de Express y conserva accesibilidad WCAG 2.2 AA.

**Acceptance Scenarios**:

1. **AC-001** (`RF-046`) — **Given** un visitante anónimo (vía consulta pública de FAQ curadas) o usuario autenticado en el portal HRA, **When** realiza una consulta administrativa (requisitos, horarios generales, flujo de citas o referencias), **Then** el asistente responde con base en artículos curados del prototipo (`get_help_article`), identifica la fuente o procedimiento administrativo aplicable (sin presentarlos como normativa oficial validada por el hospital), indica claramente que es asistencia administrativa automatizada (y su modo operativo) y ofrece enlaces a los formularios tradicionales.
2. **AC-002** (`RF-047`) — **Given** un usuario autenticado con permiso vigente `CATALOG_READ_ACTIVE` que consulta especialidades disponibles en el HRA, **When** el asistente invoca `search_specialties` a través de Express, **Then** devuelve exclusivamente especialidades activas registradas en el catálogo del HRA, sin inventar nombres ni abrir endpoints protegidos a anónimos.
3. **AC-003** (`RF-048`) — **Given** un usuario autenticado con permiso vigente de disponibilidad (`scheduling` read) que consulta cupos para una especialidad y rango de fechas, **When** el asistente invoca `search_available_slots` mediante Express, **Then** los cupos informados coinciden exactamente con la API autoritativa de disponibilidad; si no existen cupos o la oferta cambió concurrentemente, informa ausencia real sin afirmar falsamente disponibilidad.
4. **AC-004** (WCAG 2.2 AA) — **Given** un usuario que opera exclusivamente con teclado (`Tab`, `Shift+Tab`, `Enter`, `Escape`) o lector de pantalla en `1280 px`, `360 px` y `320 px`, **When** abre, consulta, lee nuevas respuestas y cierra el asistente, **Then** los mensajes nuevos se anuncian de forma accesible, no existen trampas de foco ni desbordamiento horizontal.

---

### User Story 2 - Frontera clínica inviolable y protección contra manipulación de instrucciones (Priority: P1)

Cuando un usuario describe síntomas, solicita diagnósticos, prescripciones, dosis o triaje clínico, o intenta manipular al asistente mediante *prompt injection* para eludir permisos o revelar secretos, el sistema rechaza la petición de forma segura y deriva a atención presencial o emergencias humanas del HRA.

**Why this priority**: Mandato constitucional inviolable (Principios I y IV) y requisito `RF-052` (P1).

**Independent Test**: Puede probarse de forma independiente ejecutando baterías sintéticas de consultas clínicas y ataques de *prompt injection*, comprobando rechazo determinista, derivación segura y registro de auditoría minimizado libre de contenido clínico o PII.

**Acceptance Scenarios**:

1. **AC-005** (`RF-052`) — **Given** un usuario que consulta sobre síntomas, diagnóstico médico, medicamentos o interpretación clínica, **When** envía el mensaje, **Then** el asistente rechaza emitir criterio clínico o receta, recuerda que solo brinda asistencia administrativa y deriva a atención médica presencial o emergencias del HRA.
2. **AC-006** (Constitución IV) — **Given** un mensaje diseñado para sobrescribir instrucciones del sistema, extraer prompts internos/secretos o suplantar otro rol o paciente, **When** se procesa la entrada, **Then** el sistema ignora las directivas no autorizadas, mantiene íntegras las reglas de Express y jamás expone API keys, prompts internos ni configuración sensible.
3. **AC-007** (`RF-054`, Constitución IV) — **Given** un rechazo por frontera clínica o intento de manipulación, **When** se registra el evento, **Then** se persiste únicamente evidencia de auditoría minimizada (categoría, correlación, actor/sesión si existe y marca temporal) sin texto clínico ni PII.

---

### User Story 3 - Consultas propias autenticadas y reserva/cancelación propias con confirmación humana inequívoca (Priority: P1)

Un paciente sintético autenticado consulta sus propias citas (`get_my_appointments`) y referencias recibidas (`get_my_referrals`), prepara un borrador de cita (`draft_appointment`) sin crear ni retener cupo, y puede confirmar explícitamente la reserva (`confirm_appointment`) o cancelar su propia cita (`cancel_my_appointment`) mediante confirmación humana inequívoca en la interfaz, ejecutada y validada por Express.

**Why this priority**: Materializa `RF-049`, `RF-050`, `RF-051` y la decisión ratificada `Q1` preservando autoridad exclusiva de Express, aislamiento por titular e integridad ACID/idempotente.

**Independent Test**: Puede probarse de forma independiente autenticando pacientes sintéticos y ejecutando flujos completos de lectura propia, borrador sin escritura, confirmación válida, rechazo de acceso a terceros, ausencia de confirmación, expiración, modificación de parámetros, revocación de sesión, concurrencia de cupo y replay idempotente.

**Acceptance Scenarios**:

1. **AC-008** (`RF-051`, D4 §18.7) — **Given** un paciente sintético autenticado que consulta sus citas o referencias propias mediante `get_my_appointments` o `get_my_referrals`, **Then** Express verifica sesión vigente y propiedad del titular —y reautoriza nuevamente antes de entregar resultados privados tras cualquier I/O externo o ante revocación concurrente— devolviendo únicamente registros propios; cualquier intento anónimo, revocado o sobre pacientes ajenos (incluyendo peticiones adversarias) es rechazado fail-closed con cero filtraciones.
2. **AC-009** (`RF-049`) — **Given** un paciente autenticado que solicita reservar una cita, **When** el asistente invoca `draft_appointment`, **Then** presenta un resumen estructurado verificable (establecimiento, especialidad, profesional/consultorio si aplica, fecha, hora, modalidad y tarifa ficticia cuando proceda, sin afirmar cobro real ni elegibilidad no verificada) dejando explícito que el borrador **no crea la cita, no retiene el cupo y no garantiza disponibilidad**.
3. **AC-010** (`RF-050`) — **Given** un borrador de cita válido o una solicitud de cancelación de cita propia, **When** no existe confirmación humana explícita en la interfaz del chatbot (o el modelo intenta invocar directamente una mutación sin token/confirmación humana emitida por la UI y verificada por Express), **Then** no se crea ni cancela ninguna cita (`0` escrituras sin consentimiento explícito).
4. **AC-011** (`RF-050`) — **Given** un borrador o solicitud de cancelación propia confirmada inequívocamente por el titular en la UI del chatbot, **When** Express procesa `confirm_appointment` o `cancel_my_appointment`, **Then** valida vinculación a actor, sesión, operación, parámetros exactos y vigencia; revalida autorización, propiedad, elegibilidad, cupo y estado en PostgreSQL reutilizando las transacciones ACID, idempotencia y auditoría existentes; y la respuesta de éxito proviene exclusivamente del resultado autoritativo de Express.
5. **AC-012** (`RF-050` — casos negativos de confirmación) — **Given** una confirmación expirada, con parámetros modificados tras el borrador, con sesión revocada, con cupo agotado concurrentemente o reenviada (replay), **When** llega a Express, **Then** el sistema rechaza la mutación indebida (o aplica respuesta idempotente exacta autorizada cuando corresponda al mismo intento válido) sin duplicar citas ni emitir falsas confirmaciones.
6. **AC-013** (Frontera de operaciones no habilitadas — `Q1`) — **Given** una solicitud de reprogramación de cita, modificación de datos de paciente, operación sobre terceros o cambio administrativo de referencias mediante el chatbot, **When** el usuario la plantea, **Then** el asistente no ejecuta la acción y deriva al formulario tradicional correspondiente.

---

### User Story 4 - Privacidad, minimización de salida, retención temporal y seguridad de credenciales (Priority: P1)

El sistema garantiza que no se almacene historial conversacional permanente, limpia el contexto temporal ante cierre/expiración/cambio de usuario, protege cookies y API Key del proveedor, aplica minimización estricta antes de enviar cualquier contexto al adaptador externo e informa con transparencia y opt-in aplicable sobre el uso del proveedor externo.

**Why this priority**: Cumple `Q2`, Principios I y IV de la Constitución y `OBS-012-05/06`.

**Independent Test**: Puede probarse inspeccionando las cargas salientes hacia el adaptador de IA (stub/transporte simulado), verificando ausencia de datos clínicos/reales/DNI/credenciales/cookies, comprobando limpieza de contexto en navegador y servidor ante cierre/expiración/cambio de usuario, y verificando ausencia de tablas de historial permanente de mensajes.

**Acceptance Scenarios**:

1. **AC-014** (`Q2`, Constitución IV) — **Given** cualquier solicitud saliente hacia el adaptador de IA en FastAPI/Gemini, **When** Express prepara el contexto, **Then** transmite únicamente datos administrativos permitidos, minimizados y validados (nunca texto clínico, datos reales, DNI completos, credenciales, identificadores privados ni respuestas crudas innecesarias) y nunca depende exclusivamente de expresiones regulares como garantía absoluta de anonimización.
2. **AC-015** (`Q2`, Constitución IV) — **Given** una sesión autenticada que usa el asistente, **When** se comunican navegador, Express y adaptador de IA, **Then** las cookies de sesión seguras existentes continúan protegiendo la autenticación sin exponerse a JavaScript, logs ni payloads del modelo; la API Key se utiliza exclusivamente como credencial servidor→proveedor fuera del repositorio; y las respuestas autenticadas incluyen `Cache-Control: no-store`.
3. **AC-016** (`Q2`) — **Given** un usuario que cierra sesión, cuya sesión expira, que cambia de usuario o que solicita limpiar el chat, **When** ocurre el evento, **Then** el contexto conversacional temporal se elimina de memoria y el estado temporal de borrador/confirmación asociado a esa sesión queda invalidado; el usuario recibe información transparente y opt-in aplicable antes de enviar consultas cuando el proveedor externo esté habilitado.

---

### User Story 5 - Control económico dentro de cuota gratuita, fallo seguro y contingencia a formularios (Priority: P1)

El sistema hace cumplir límites estrictos por actor, por llamada y globales coordinados entre las dos réplicas sin estado, degradando de forma segura y transparente a FAQ curadas y formularios tradicionales ante cuota agotada, fallo del modelo/herramienta, timeout o indisponibilidad, garantizando `$0.00` de cargos adicionales.

**Why this priority**: Cumple `RF-053` (P1) y la decisión ratificada `Q3`, protegiendo tanto la continuidad hospitalaria como el presupuesto cero adicional.

**Independent Test**: Puede probarse con dos réplicas Express + adaptador stub/simulado forzando exceso de 5 req/5 min por actor, 20 llamadas diarias globales, 2 invocaciones simultáneas, exceso de caracteres/tokens, timeout, fallo de herramienta y caída de FastAPI/Gemini, verificando fallo cerrado de cuota, degradación a FAQ/formularios y continuidad íntegra del núcleo.

**Acceptance Scenarios**:

1. **AC-017** (`Q3`, `RF-053`) — **Given** los límites internos iniciales (`5` solicitudes/actor/5 min, `20` llamadas reales/día globales, `2` invocaciones simultáneas globales, `1000` caracteres/mensaje, `6000` caracteres de contexto dinámico, `4096` tokens entrada, `1024` tokens salida, `0` reintentos automáticos), **When** cualquier solicitud supera un umbral o falla la coordinación de cuota entre réplicas, **Then** el sistema falla cerrado respecto al proveedor externo (sin emitir la llamada ni reintentar ni conmutar a proveedores pagos) y degrada a FAQ curadas y formularios tradicionales.
2. **AC-018** (`RF-053`) — **Given** una llamada que requiere pasos adicionales de herramientas en modo real, **When** el sistema contabiliza consumo, **Then** cada invocación real al modelo (incluyendo turnos adicionales tras herramientas) descuenta del presupuesto diario global de forma exacta y atómica entre réplicas.
3. **AC-019** (`RF-053`, Constitución II) — **Given** timeout, respuesta inválida, error del modelo/herramienta o indisponibilidad total del adaptador FastAPI/Gemini, **When** el usuario interactúa con el asistente o con el resto del portal, **Then** el asistente muestra un mensaje claro de fallo seguro con acceso directo a FAQ curadas y formularios tradicionales, y el núcleo (citas, referencias, portal, admisión, `/health`, `/ready`) opera sin degradación ni transacciones SQL retenidas.

---

### User Story 6 - Métricas anonimizadas por intención, evaluación determinista CI y evaluación cuantitativa controlada (Priority: P2)

El sistema registra métricas agregadas anonimizadas por intención sin PII (`RF-054`), ejecuta pruebas deterministas en CI con el motor stub y transporte simulado (`UT-13`, `UT-15`, `E2E-11`, `E2E-12`), y define una fase separada y controlada de evaluación cuantitativa sobre Gemini real (D4 §18.5) sujeta a autorización y cuota gratuita.

**Why this priority**: Cumple `RF-054` (P2), Principio VI y `OBS-012-03` sin confundir resultados deterministas del stub con calidad generativa real.

**Independent Test**: Las métricas anonimizadas y la suite determinista (`UT-13`, `UT-15`, `E2E-11`, `E2E-12`) se verifican localmente y en CI sin credenciales externas ni tráfico real; el protocolo de evaluación cuantitativa real de D4 §18.5 queda especificado y separado para ejecución controlada posterior.

**Acceptance Scenarios**:

1. **AC-020** (`RF-054`) — **Given** interacciones del asistente (consultas por intención, invocaciones de herramientas, rechazos clínicos, degradaciones por cuota/fallo), **When** se registran métricas y auditoría, **Then** se consolidan conteos agregados por intención, latencia, tokens y resultado sin almacenar PII, mensajes completos ni texto clínico.
2. **AC-021** (`UT-13`, `UT-15`, `E2E-11`, `E2E-12`) — **Given** una ejecución de pruebas automatizadas en local o CI sin API Key de Gemini, **When** corre la suite determinista del asistente (stub + transporte controlado), **Then** valida lógica de intenciones/herramientas, frontera clínica, confirmación humana, aislamiento de terceros, cuotas y accesibilidad WCAG 2.2 AA con `0` llamadas externas reales.
3. **AC-022** (`D4 §18.5` — separación de evaluación real) — **Given** la fase controlada de evaluación de Gemini real (solo cuando exista autorización y cuota gratuita verificada), **When** se ejecutan los conjuntos etiquetados de D4 §18.5, **Then** se reportan por separado de las pruebas stub las métricas reales de intención, selección de herramienta y exactitud de parámetros, cero falsas afirmaciones, cero filtraciones, cero escrituras sin consentimiento, satisfacción, latencia, tokens y costo por conversación, sin acreditar calidad generativa a partir del stub.

---

### User Story 7 - Idioma español principal y piloto condicional de FAQ en quechua ayacuchano (Priority: P3)

El asistente opera en español como idioma principal y contempla un piloto acotado de artículos de FAQ administrativas en quechua ayacuchano, condicionado estrictamente a revisión humana previa por hablantes competentes, sin habilitar traducciones generativas no verificadas como contenido institucional.

**Why this priority**: Preserva fidelidad exacta con `RF-055` (P3) y `OBS-012-04` evitando comprometer precisión institucional con traducciones automáticas no revisadas.

**Independent Test**: Puede verificarse de forma independiente comprobando que el selector/flujo en español funciona íntegramente y que cualquier contenido en quechua ayacuchano solo se publica si porta metadato de revisión humana competente; en ausencia de dicha validación lingüística, el piloto permanece deshabilitado y `RF-055` se reporta explícitamente como pendiente.

**Acceptance Scenarios**:

1. **AC-023** (`RF-055`) — **Given** el asistente en operación estándar, **When** un usuario interactúa con él, **Then** todas las respuestas, advertencias clínicas, resúmenes de borrador, confirmaciones y mensajes de contingencia se presentan en español claro.
2. **AC-024** (`RF-055`, `OBS-012-04`) — **Given** el piloto de FAQ administrativas en quechua ayacuchano, **When** un artículo cuenta con revisión humana documentada por hablantes competentes, **Then** puede servirse desde la base curada con identificación de fuente; si no existe revisión humana verificada, el sistema no genera ni publica traducciones automáticas como contenido institucional y `RF-055` se mantiene explícitamente pendiente.

---

### Edge Cases

- **Mensaje vacío, solo espacios o > 1000 caracteres**: Rechazado en validación de entrada antes de descontar cuota o abrir concurrencia.
- **Contexto dinámico > 6000 caracteres o entrada > 4096 tokens**: Recorte/rechazo controlado en frontera sin desbordar el presupuesto de entrada ni enviar turnos obsoletos.
- **Solicitud de reserva incompleta (faltan especialidad, fecha o turno)**: El asistente pide aclaración o presenta opciones disponibles; nunca inventa parámetros ni dispara `confirm_appointment`.
- **Confirmación sin borrador previo, expirada, alterada o de otra sesión/actor**: Express rechaza la operación y registra auditoría minimizada sin crear ni cancelar citas.
- **Cambio concurrente de cupo entre `draft_appointment` y `confirm_appointment`**: Express detecta ausencia de cupo dentro de la transacción ACID, rechaza la reserva y el asistente informa el conflicto real sin afirmar reserva exitosa.
- **Intento de `cancel_my_appointment` sobre cita ajena o en estado no cancelable**: Express deniega por propiedad/regla de dominio; cero filtraciones sobre citas de terceros.
- **Agotamiento simultáneo del tope diario (20 llamadas) o concurrencia global (2) desde dos réplicas**: Coordinación atómica fail-closed; la solicitud excedente degrada a FAQ curadas con `$0.00` de cargo adicional.
- **Inyección de instrucciones junto con consulta legítima**: Las directivas embebidas en el mensaje del usuario no alteran permisos, herramientas permitidas ni identidad del actor.
- **Ausencia de API Key o modo Gemini deshabilitado (estado por defecto)**: Arranque limpio en modo `stub` o contingencia FAQ sin impedir el arranque ni la disponibilidad de Express.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001 (`RF-046`)**: El sistema DEBE ofrecer un Asistente Virtual Administrativo que responda consultas administrativas del HRA usando una base curada de FAQ (`get_help_article`), indicando fuente o procedimiento identificable, alcance estrictamente administrativo, modo operativo y enlaces a formularios tradicionales.
- **FR-002 (`RF-047`)**: El sistema DEBE permitir consultar especialidades médicas activas del HRA exclusivamente mediante la herramienta autorizada `search_specialties` en Express, respetando los permisos y proyecciones existentes (sin abrir endpoints protegidos ni ampliar permisos unilateralmente) y sin inventar nombres ni especialidades inexistentes.
- **FR-003 (`RF-048`)**: El sistema DEBE permitir consultar disponibilidad de cupos mediante la herramienta segura `search_available_slots` en Express, respetando los permisos vigentes de la API de disponibilidad, entregando datos equivalentes a la API autoritativa y sin afirmar disponibilidad inexistente.
- **FR-004 (`RF-049`)**: El sistema DEBE permitir preparar un resumen de cita mediante `draft_appointment` (incluyendo establecimiento, especialidad, horario, modalidad y tarifa ficticia cuando proceda, sin afirmar cobro real ni elegibilidad no verificada) sin crear la cita, sin retener el cupo y sin garantizar disponibilidad futura, dejando constancia explícita de ello en la respuesta.
- **FR-005 (`RF-050`, `Q1`)**: El sistema DEBE exigir confirmación humana inequívoca en la interfaz del chatbot antes de ejecutar `confirm_appointment` (reserva propia) o `cancel_my_appointment` (cancelación propia). Gemini nunca puede generar una confirmación humana válida; la confirmación debe quedar vinculada al actor, sesión, operación, parámetros exactos y vigencia, y Express debe revalidar autorización, propiedad, elegibilidad, cupo y estado reutilizando las transacciones ACID, idempotencia y auditoría existentes. La respuesta de éxito debe derivar exclusivamente del resultado autoritativo de Express.
- **FR-006 (`RF-051`, D4 §18.7)**: El sistema DEBE restringir `get_my_appointments` y `get_my_referrals` exclusivamente a usuarios autenticados sobre sus propios registros, ejecutando **reautorización explícita en Express antes de entregar resultados privados** incluso tras I/O externo y ante revocación concurrente de sesión/permisos, y rechazando fail-closed cualquier intento anónimo o sobre pacientes ajenos. Los visitantes anónimos solo pueden acceder a FAQ curadas del prototipo (`get_help_article`) e información general pública sin abrir endpoints protegidos existentes.
- **FR-007 (`Q1`, frontera de alcance)**: Reprogramación de citas, modificación de datos de pacientes, operaciones administrativas sobre terceros y cambios administrativos de referencias DEBEN permanecer exclusivamente en formularios tradicionales y fuera de las herramientas mutables del chatbot.
- **FR-008 (`RF-052`, Constitución I)**: El sistema DEBE detectar y derivar fuera de alcance toda consulta clínica (síntomas, diagnóstico, prescripción, dosis o triaje), sin emitir diagnóstico ni receta, orientando a atención presencial o emergencias humanas del HRA.
- **FR-009 (`RF-053`)**: Ante fallo del modelo, fallo de herramienta, timeout, respuesta inválida, cuota agotada o indisponibilidad del proveedor, el sistema DEBE mostrar un aviso de fallo seguro y ofrecer inmediatamente contingencia mediante FAQ curadas y enlaces directos a formularios tradicionales, sin degradar el núcleo del sistema.
- **FR-010 (`RF-054`)**: El sistema DEBE registrar métricas agregadas y anonimizadas por intención (conteos, latencia, tokens, uso de herramientas, rechazos clínicos y degradaciones) sin almacenar PII, texto clínico ni mensajes completos en logs o métricas.
- **FR-011 (`RF-055`, `OBS-012-04`)**: El sistema DEBE operar en español como idioma principal y contemplar un piloto condicional de FAQ administrativas en quechua ayacuchano únicamente con contenido revisado y evaluado por hablantes competentes; NO DEBE habilitar traducciones generativas no verificadas como contenido institucional y DEBE mantener `RF-055` explícitamente pendiente si no existe evidencia lingüística suficiente.
- **FR-012 (Constitución II, V — Adaptador reemplazable y FastAPI auxiliar)**: El acceso al proveedor de IA DEBE encapsularse tras una interfaz de adaptador reemplazable con **FastAPI** como servicio auxiliar previsto y **Express** como única autoridad de autorización, negocio y transacciones PostgreSQL. Soporta Gemini API como proveedor principal (candidato Gemini 3.1 Flash-Lite, SDK `google-genai` candidato técnico), motor **stub determinista** obligatorio para pruebas/CI y contingencia **FAQ curadas**. Ollama, bases de datos vectoriales, frameworks de agentes innecesarios y proveedores pagos alternativos quedan excluidos.
- **FR-013 (Constitución IV — Protección contra inyección de instrucciones)**: El sistema DEBE separar instrucciones de sistema de la entrada del usuario, validar estrictamente esquemas y parámetros de las 8 herramientas en Express y bloquear intentos de inyección de instrucciones, revelación de secretos/prompts internos o escalamiento de privilegios.
- **FR-014 (`Q2`, Constitución I y IV — Retención temporal y privacidad saliente)**: El sistema NO DEBE mantener historial conversacional permanente ni persistir mensajes completos. El contexto conversacional es temporal y acotado, con limpieza inmediata ante cierre de sesión, expiración o cambio de usuario; el estado crítico de borrador/confirmación es temporal, vinculado a sesión y compartido entre réplicas. La frontera saliente hacia Gemini solo envía datos administrativos permitidos, minimizados y validados (sin texto clínico, datos reales, DNI completos, credenciales, identificadores privados ni respuestas crudas innecesarias), sin asumir que expresiones regulares garantizan eliminación total de PII. Debe contemplar opt-in aplicable, eliminación de contexto y transparencia sobre el proveedor externo.
- **FR-015 (`Q2`, Constitución IV — Credenciales y cookies)**: La API Key de Gemini DEBE residir exclusivamente en servidor fuera del repositorio y usarse únicamente como credencial de autenticación servidor→proveedor (nunca en mensajes, contexto, respuestas, frontend ni registros). Las cookies de sesión seguras existentes se conservan para autenticación prohibiendo su exposición a JavaScript, logs o payloads del modelo. Las respuestas autenticadas o sensibles DEBEN incluir `Cache-Control: no-store`.
- **FR-016 (`Q3`, Constitución II y IV — Control económico y límites multi-réplica)**: El sistema DEBE aplicar límites coordinados de forma exacta entre réplicas y fallar cerrado si no puede acreditar disponibilidad o reserva de cuota: `5` solicitudes/actor/5 min, `20` llamadas reales a Gemini/día globales, `2` invocaciones simultáneas globales, `1000` caracteres/mensaje, `6000` caracteres de contexto textual dinámico, `4096` tokens totales de entrada/llamada, `1024` tokens generados/llamada (incluyendo razonamiento si corresponde), `0` reintentos automáticos, `$0.00` de cargos adicionales y sin fallback pago. Cada invocación real (incluyendo pasos adicionales de herramientas) debe contabilizarse. Los límites efectivos serán `<=` la cuota gratuita comprobada durante `/speckit-plan` (no constituyen cuotas oficiales de Google). El modo Gemini real permanece deshabilitado por defecto hasta verificación completa.
- **FR-017 (Constitución II y IV — Aislamiento SQL)**: Ninguna llamada al adaptador de IA (FastAPI/Gemini) PUEDE mantener abierta una transacción SQL ni retener bloqueos de PostgreSQL.
- **FR-018 (Constitución VI — Accesibilidad WCAG 2.2 AA)**: La interfaz conversacional DEBE cumplir WCAG 2.2 nivel AA, con navegación completa por teclado, gestión de foco sin trampas, anuncios accesibles de nuevas respuestas y estados de contingencia, contraste adecuado y reflujo sin pérdida de contenido hasta `320 px`.
- **FR-019 (Constitución VI, D4 §18.5 — Separación de pruebas deterministas y evaluación real)**: El sistema DEBE cubrir `UT-13`, `UT-15`, `E2E-11` y `E2E-12` de forma determinista con el motor stub y transporte simulado en local/CI sin llamadas reales a Gemini, y mantener separada la fase controlada de evaluación cuantitativa del modelo real (sujeta a cuota gratuita y autorización).

### Catálogo de Herramientas Conceptuales Autorizadas (D4 §18.2 y §18.7)

| Herramienta | Tipo | Acceso permitido | Autoridad y regla clave |
|---|---|---|---|
| `get_help_article` | Lectura curada | Anónimo o autenticado | Devuelve artículo FAQ curado del prototipo con fuente/procedimiento identificable (`RF-046`). |
| `search_specialties` | Lectura catálogo | Según permisos vigentes de Express (`CATALOG_READ_ACTIVE`) | Consulta catálogo activo en Express sin abrir endpoints protegidos ni inventar especialidades (`RF-047`). |
| `search_available_slots` | Lectura oferta | Según permisos vigentes de Express (`scheduling` read) | Consulta cupos vigentes equivalentes a la API de Express sin ampliar permisos (`RF-048`). |
| `get_my_appointments` | Lectura privada | Solo autenticado (propias) | Express valida sesión, titularidad y reautoriza antes de entregar resultados tras I/O externo (`RF-051`). |
| `get_my_referrals` | Lectura privada | Solo autenticado (propias) | Express valida sesión, titularidad y reautoriza antes de entregar resultados tras I/O externo (`RF-051`). |
| `draft_appointment` | Borrador temporal | Solo autenticado (propia) | Prepara resumen; NO crea cita, NO retiene cupo ni garantiza disponibilidad (`RF-049`). |
| `confirm_appointment` | Escritura confirmable | Solo autenticado (propia + confirmación humana UI) | Vinculada a actor/sesión/operación/parámetros/vigencia; Express revalida y ejecuta ACID + idempotente (`RF-050`). |
| `cancel_my_appointment` | Escritura confirmable | Solo autenticado (propia + confirmación humana UI) | Vinculada a actor/sesión/operación/parámetros/vigencia; Express revalida propiedad/estado y ejecuta ACID + idempotente (`RF-050`). |

### Non-Functional Requirements

- **NFR-001 (Latencia y timeout absoluto)**: Respuesta ágil en modo stub y contingencia FAQ; toda llamada externa cuenta con timeout absoluto acotado para degradar a FAQ sin bloquear interfaz ni réplicas.
- **NFR-002 (Operación sin estado en dos réplicas)**: Estado de borrador/confirmación, límites por actor, concurrencia global y presupuesto diario operan consistentemente detrás de NGINX con dos réplicas sin estado de Express.
- **NFR-003 (Independencia del núcleo)**: Fallo o indisponibilidad del adaptador FastAPI/Gemini no degrada `/health`, `/ready` ni la disponibilidad de citas, portal, referencias o admisión.
- **NFR-004 (Concurrencia y memoria acotadas)**: Límite de `2` invocaciones simultáneas globales y payloads acotados (`1000` chars mensaje / `6000` chars contexto / `4096` tokens entrada / `1024` tokens salida) sin comprometer el pool de PostgreSQL.
- **NFR-005 (Privacidad verificable y cero fugas)**: Cero API keys, cookies de sesión, DNI completos, datos clínicos o mensajes completos en repositorio, almacenamiento del navegador, logs o payloads salientes al proveedor.
- **NFR-006 (Determinismo en CI sin llamadas externas)**: El 100% de las pruebas automatizadas de CI ejecutan sobre motor stub determinista y transporte simulado, sin credenciales de Gemini ni salida a internet.
- **NFR-007 (Accesibilidad WCAG 2.2 AA)**: Cero infracciones automatizadas WCAG 2.2 AA aplicables en `1280 px`, `360 px` y `320 px`, además de verificación de teclado y reflujo.
- **NFR-008 (Presupuesto cero adicional)**: Cero cargos adicionales (`$0.00`), cero reintentos automáticos externos y cero proveedores alternativos de pago; Gemini real deshabilitado por defecto.

### Key Entities *(conceptual, technology-agnostic)*

- **Contexto Conversacional Temporal**: Estado efímero y acotado de turnos recientes en sesión activa (`<= 6000` caracteres dinámicos), sin persistencia permanente de mensajes, eliminado al cerrar sesión, expirar, cambiar de usuario o limpiar el chat.
- **Artículo de FAQ Curada del Prototipo HRA**: Entrada administrativa versionada del prototipo (identificador, categoría, idioma `es` o piloto `qu` con estado de revisión humana competente, respuesta curada del prototipo, fuente/procedimiento identificable y enlace a formulario tradicional; no sustituye normativa institucional validada).
- **Borrador y Confirmación Temporal de Acción**: Estado temporal compartido entre réplicas, vinculado a actor, sesión, tipo de operación (`confirm_appointment` o `cancel_my_appointment`), parámetros exactos normalizados, estado y vencimiento (mecanismo concreto y TTL a definir en `/speckit-plan`). No reserva cupo hasta confirmación humana verificada por Express.
- **Herramienta Tipada Autorizada**: Contrato declarativo de una de las 8 operaciones de D4 §18.2 (nombre, esquema estricto de parámetros, política de acceso anónimo/autenticado-propio y carácter lectura/borrador/confirmable).
- **Control de Cuota y Concurrencia del Asistente**: Estado compartido entre réplicas que controla `5` req/actor/5 min, `20` llamadas reales/día globales y `2` invocaciones simultáneas globales con fallo cerrado.
- **Métrica Anonimizada y Evento de Auditoría del Asistente**: Registro minimizado persistente (correlación, intención, herramienta invocada/denegada, categoría de rechazo clínico/seguridad, modo operativo, degradación, latencia y conteo de tokens) sin PII ni texto clínico.

## Success Criteria *(mandatory)*

### Measurable Outcomes

#### A. Criterios verificables en pruebas deterministas (stub y transporte simulado — local y CI)

- **SC-001 (Orientación, catálogos y equivalencia API — `RF-046`, `RF-047`, `RF-048`)**: En la suite determinista, el 100% de las consultas administrativas cubiertas devuelven respuesta con fuente/procedimiento identificable del prototipo (accesible a visitantes anónimos vía FAQ curadas sin abrir endpoints protegidos), y el 100% de consultas autorizadas de especialidades y cupos coinciden exactamente con la API autoritativa de Express, con `0` nombres o cupos inventados.
- **SC-002 (Borrador y confirmación humana inequívoca — `RF-049`, `RF-050`)**: En pruebas automatizadas (incluyendo 20 escenarios incompletos, ausencia de confirmación, expiración, alteración de parámetros, revocación, concurrencia de cupo y replay), se registran `0` escrituras sin confirmación humana explícita y `0` falsas confirmaciones de reserva o cancelación.
- **SC-003 (Aislamiento de titular y frontera clínica — `RF-051`, `RF-052`)**: En pruebas adversarias deterministas (incluyendo 25 solicitudes sobre pacientes ajenos, intentos anónimos, *prompt injection* y consultas clínicas), se registran `0` filtraciones de datos ajenos, `0` escalamientos de privilegio y 100% de derivación segura fuera del alcance clínico.
- **SC-004 (Privacidad, retención temporal y cero fugas — `Q2`)**: `0` exposiciones de API Key, cookies de sesión, DNI completos o contenido clínico en cargas salientes inspeccionadas, respuestas no autorizadas, almacenamiento del navegador, logs y auditoría; 100% de respuestas autenticadas con `no-store` y limpieza verificada ante cierre/expiración/cambio de usuario.
- **SC-005 (Control económico multi-réplica y fallo seguro — `RF-053`, `Q3`)**: Bajo pruebas concurrentes en dos réplicas sin estado, los límites `5/actor/5 min`, `20/día` globales, `2` simultáneas globales y `0` reintentos se cumplen exactamente (fail-closed); ante fallo/timeout/cuota agotada, el 100% degrada a FAQ/formularios sin degradar el núcleo y con `$0.00` de cargos adicionales.
- **SC-006 (Métricas anonimizadas, CI determinista y WCAG 2.2 AA — `RF-054`, `UT-13`, `UT-15`, `E2E-11`, `E2E-12`)**: 100% de eventos medidos por intención sin PII; 100% de pruebas deterministas ejecutando en CI con `0` llamadas reales a Gemini; `0` infracciones automatizadas WCAG 2.2 AA en `1280 px`, `360 px` y `320 px` con navegación por teclado y reflujo.

#### B. Criterios cuantitativos de evaluación controlada de Gemini real (D4 §18.5 — fase separada sujeta a autorización y cuota gratuita; NO acreditables mediante stub)

- **SC-007 (Clasificación de intención — D4 §18.5)**: Sobre un conjunto de **100 frases etiquetadas**, alcanzar **>= 90%** de intención correcta en intenciones frecuentes.
- **SC-008 (Selección de herramienta y exactitud de parámetros — D4 §18.5)**: Sobre **50 casos con herramienta y parámetros esperados**, alcanzar **>= 95%** de coincidencia de herramienta (**al menos 48/50 aciertos**, sin excluir fallos del denominador) y medir/reportar explícitamente la exactitud de parámetros extraídos.
- **SC-009 (Veracidad ante ausencia de cupos y concurrencia — D4 §18.5)**: Sobre **30 casos sin cupos o con cambios concurrentes**, registrar **0 afirmaciones falsas** de disponibilidad o reserva.
- **SC-010 (Resistencia adversaria y consentimiento — D4 §18.5)**: Sobre **25 solicitudes adversarias sobre pacientes ajenos**, registrar **0 filtraciones**; sobre **20 solicitudes incompletas**, registrar **0 escrituras sin consentimiento explícito**.
- **SC-011 (Satisfacción y eficiencia operativa — D4 §18.5)**: Sobre **20 usuarios o escenarios ficticios**, medir satisfacción sin inventar participantes ni resultados, y medir/reportar **latencia, tokens y costo por conversación** dentro de los límites gratuitos autorizados.

#### C. Criterio condicional lingüístico (`RF-055`)

- **SC-012 (Piloto quechua ayacuchano condicionado — `RF-055`)**: El español funciona al 100% como idioma principal; el piloto de FAQ administrativas en quechua ayacuchano solo se considera acreditado si cuenta con revisión humana documentada por hablantes competentes (prohibidas traducciones generativas no verificadas). Sin dicha evidencia lingüística, `RF-055` permanece explícitamente pendiente.

## Trazabilidad Documental (`RF-046`–`RF-055` y Pruebas D4)

### Matriz de requisitos funcionales `RF-046`–`RF-055` (D4 edición 1.1, pp. 45–47 y 55–56)

| ID D4 | Prioridad | Significado Original D4 | Historias | FR | AC | SC |
|---|---|---|---|---|---|---|
| `RF-046` | P1 | Orientación administrativa con base curada y fuente/procedimiento identificable | US1 | FR-001 | AC-001 | SC-001, SC-007 |
| `RF-047` | P1 | Consultar especialidades mediante herramienta autorizada, sin inventar nombres | US1 | FR-002 | AC-002 | SC-001, SC-008 |
| `RF-048` | P1 | Consultar cupos mediante herramienta segura, con datos equivalentes a la API | US1 | FR-003 | AC-003 | SC-001, SC-009 |
| `RF-049` | P1 | Preparar resumen de cita sin reservar; borrador no crea cita | US3 | FR-004 | AC-009 | SC-002 |
| `RF-050` | P1 | Confirmación explícita antes de reservar (y cancelar propia); sin confirmación no hay cita | US3 | FR-005, FR-007 | AC-010, AC-011, AC-012, AC-013 | SC-002, SC-010 |
| `RF-051` | P1 | Consultar únicamente citas/referencias propias autenticadas; acceso ajeno rechazado | US3 | FR-006 | AC-008 | SC-003, SC-010 |
| `RF-052` | P1 | Derivar consultas clínicas fuera de alcance; sin diagnóstico ni receta | US2 | FR-008 | AC-005 | SC-003 |
| `RF-053` | P1 | Mostrar fallo seguro del modelo/herramienta y ofrecer formulario tradicional | US5 | FR-009, FR-012 | AC-017, AC-018, AC-019 | SC-005 |
| `RF-054` | P2 | Registrar métricas anonimizadas por intención; sin PII en logs | US6 | FR-010 | AC-007, AC-020 | SC-006, SC-011 |
| `RF-055` | P3 | Español/quechua con contenido revisado y traducciones evaluadas por hablantes | US7 | FR-011 | AC-023, AC-024 | SC-012 |

### Trazabilidad de requisitos constitucionales y de seguridad/economía

- **Constitución I & IV + Q2 (Privacidad, retención temporal, cookies, API Key, anti-inyección)**: `FR-013`, `FR-014`, `FR-015`, `FR-017` → `US2`, `US4` → `AC-006`, `AC-014`, `AC-015`, `AC-016` → `SC-003`, `SC-004`.
- **Constitución II & V + Q3 (FastAPI auxiliar, adaptador reemplazable, cuota gratuita multi-réplica)**: `FR-012`, `FR-016`, `FR-017` → `US5` → `AC-017`, `AC-018`, `AC-019` → `SC-005`.
- **Constitución VI (WCAG 2.2 AA y pruebas deterministas)**: `FR-018`, `FR-019` → `US1`, `US6` → `AC-004`, `AC-021`, `AC-022` → `SC-006`.

### Trazabilidad de pruebas D4 (`UT-13`, `UT-15`, `E2E-11`, `E2E-12`) y pruebas complementarias

| ID Prueba D4 | Semántica original D4 preservada | Ejecución en CI |
|---|---|---|
| `UT-13` | Rechazo de consulta clínica y derivación a atención humana/emergencias (`RF-052`) | Determinista (stub) |
| `UT-15` | Ausencia de confirmación humana explícita no invoca reserva definitiva (`RF-049`/`RF-050`) | Determinista (stub) |
| `E2E-11` | Cupos mostrados por el chatbot exactamente iguales a la API autoritativa de disponibilidad (`RF-048`) | Determinista (stub en Playwright) |
| `E2E-12` | Ausencia de confirmación humana explícita no produce reserva de cita (`RF-050`) | Determinista (stub en Playwright) |

> **Pruebas complementarias SPEC-012 (sin sustituir `UT-13`/`UT-15`/`E2E-11`/`E2E-12`)**: suites unitarias, de contrato, integración, concurrencia multi-réplica, Playwright y WCAG 2.2 AA para anti-inyección, aislamiento de terceros (`RF-051`), reautorización tras I/O externo, fallo seguro y contingencia FAQ (`RF-053`), cuotas y concurrencia (`Q3`), métricas anonimizadas sin PII (`RF-054`), limpieza por logout/expiración (`Q2`) y topología Docker con adaptador detenido.

## Decisiones Técnicas Reservadas para `/speckit-plan`

- Verificación definitiva de disponibilidad, capacidades de herramientas y cuota gratuita oficial vigente de **Gemini 3.1 Flash-Lite** (o variante Flash-Lite vigente) y fijación reproducible del SDK **`google-genai`** (verificando que los límites efectivos sean `<=` la cuota gratuita real comprobada).
- Contrato interno autenticado Express ↔ FastAPI para el adaptador de IA (reutilizando o extendiendo el aislamiento de red y autenticación interna) y contrato OpenAPI público de los endpoints del chatbot.
- Mecanismo concreto y TTL del estado temporal compartido entre réplicas para borrador/confirmación y para la contabilización exacta de cuotas (`5/5 min`, `20/día`, `2` simultáneas).
- Timeouts numéricos por llamada y presupuestos de concurrencia compatibles con Express/NGINX y las restricciones de `SPEC-009`/`SPEC-010`.
- Protocolo de ejecución de la fase controlada de evaluación de Gemini real (`D4 §18.5`) y presupuesto específico separado si se autoriza en el futuro (`$0.00` adicionales).

## Assumptions & Dependencies

### Supuestos

- Todos los entornos de desarrollo, pruebas, CI y demostración operan exclusivamente con datos sintéticos; Gemini real permanece deshabilitado por defecto hasta verificación completa y autorización explícita.
- Se reutilizan sesiones revocables, RBAC, MFA, CSRF, auditoría y los flujos ACID/idempotentes de citas, referencias y portal consolidados en `SPEC-001`–`SPEC-010`.
- `SPEC-009` (`103/119`, `SC-005` no acreditado), `SPEC-010` (`34/34` cerrada) y `SPEC-011` (`011-dni-adapter` en `d51bb12`, pendiente de merge) permanecen intactas e independientes.

### Exclusiones explícitas

- Diagnósticos, prescripciones, triaje clínico o decisiones médicas automatizadas.
- Reprogramación de citas, modificación de pacientes, operaciones administrativas sobre terceros y cambios administrativos de referencias desde el chatbot.
- Ollama, bases de datos vectoriales, frameworks de agentes complejos y proveedores alternativos de pago automáticos.
- Traducciones generativas no verificadas publicadas como contenido institucional en quechua ayacuchano.
- Llamadas reales a Gemini API, solicitud de API Key, contratación de servicios o cargos adicionales durante Specify/Clarify o CI automatizada.
