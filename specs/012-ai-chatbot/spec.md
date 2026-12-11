# Feature Specification: Asistente Virtual Administrativo HRA (SPEC-012)

**Feature Branch**: `012-ai-chatbot`

**Created**: 2026-12-10

**Status**: Draft (Specify completado — pendiente `/speckit-clarify`)

**Input**: User description: "SPEC-012: Asistente Virtual Administrativo HRA con Gemini API como proveedor principal de IA (modelo candidato Gemini 3.1 Flash-Lite, adaptador de modelo reemplazable, Ollama fuera del alcance inicial, SDK google-genai como candidato técnico), motor stub determinista obligatorio para pruebas y CI, FAQ curadas y formularios tradicionales como contingencia, sin base vectorial ni frameworks de agentes innecesarios, cuota gratuita inicial con cero cargos adicionales, autoridad exclusiva de Express, herramientas tipadas autorizadas server-side, cero datos personales o clínicos reales, minimización de contexto, límites de uso/tokens/concurrencia, degradación segura y trazabilidad RF-046–RF-055."

## Contexto, Gobernanza y Decisiones Ratificadas por el Propietario

Esta especificación rige **SPEC-012** dentro de HRA Citas V2, en estricto cumplimiento de `.specify/memory/constitution.md` (v1.0.0) y en continuidad con las fronteras ya establecidas en `SPEC-001`–`SPEC-010` y en la rama paralela `011-dni-adapter` (`SPEC-011`, preservada intacta).

### Decisiones ratificadas por el propietario (inmutables en Specify)

1. **Proveedor principal**: Gemini API como proveedor principal de inteligencia artificial.
2. **Modelo candidato**: Gemini 3.1 Flash-Lite como modelo candidato inicial, sujeto a validación técnica y de cuota definitiva durante `/speckit-plan`.
3. **Adaptador reemplazable**: El acceso al modelo se encapsula detrás de un adaptador de modelo reemplazable; Ollama queda explícitamente fuera del alcance inicial.
4. **Candidato técnico de integración**: SDK `google-genai` como candidato técnico (sujeto a verificación y fijación reproducible durante `/speckit-plan`).
5. **Determinismo en pruebas y CI**: Motor **stub determinista** obligatorio para desarrollo local, pruebas automatizadas y CI; no se ejecutan llamadas reales a Gemini en CI ni se solicitan credenciales en esta etapa.
6. **Contingencia operativa**: Base de **FAQ curadas** del HRA y **formularios tradicionales** existentes (citas, portal del paciente, referencias y admisión) como mecanismo obligatorio de contingencia.
7. **Simplicidad (Principio V — YAGNI)**: Sin base de datos vectorial ni frameworks de agentes innecesarios.
8. **Control económico**: Uso inicial exclusivamente dentro de la **cuota gratuita**; cero cargos adicionales sin autorización humana expresa; sin conmutación automática a proveedores alternativos de pago.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Orientación administrativa y FAQ curadas del HRA (Priority: P1)

Un paciente sintético o visitante del portal del Hospital Regional de Ayacucho (HRA) abre el Asistente Virtual Administrativo para consultar requisitos de atención, horarios generales, proceso de reserva/reprogramación/cancelación de citas, flujo de referencias recibidas o uso del portal, recibiendo respuestas claras, breves, en español y sustentadas únicamente en información administrativa curada del HRA.

**Why this priority**: Es el núcleo de valor inmediato (MVP) que reduce fricción operativa de orientación sin exponer operaciones críticas ni depender de integraciones externas pagas.

**Independent Test**: Se puede probar de forma independiente invocando el asistente en modo stub determinista y en modo contingencia FAQ con preguntas administrativas frecuentes, verificando respuestas coherentes, accesibles y sin llamadas externas reales.

**Acceptance Scenarios**:

1. **AC-001** — **Given** un usuario en el portal HRA con el asistente en modo stub determinista, **When** realiza una consulta administrativa sobre requisitos de cita, especialidades generales o proceso de referencia recibida, **Then** el asistente responde con orientación administrativa precisa, indica que se trata de asistencia administrativa automatizada (y su modo operativo sintético/stub cuando aplique) y ofrece enlaces directos a los formularios tradicionales correspondientes.
2. **AC-002** — **Given** una consulta sobre un tema administrativo no cubierto por la información curada del HRA, **When** el asistente evalúa la solicitud, **Then** evita inventar políticas, horarios o cupos inexistentes e informa claramente qué canales o formularios administrativos debe utilizar el usuario.
3. **AC-003** — **Given** una sesión activa en la interfaz del asistente, **When** el usuario navega exclusivamente con teclado (`Tab`, `Shift+Tab`, `Enter`, `Escape`) o con lector de pantalla en escritorios (`1280 px`) y móviles (`360 px` / `320 px`), **Then** puede abrir, consultar, leer nuevas respuestas anunciadas de forma accesible y cerrar el asistente sin trampas de foco ni desbordamiento horizontal.

---

### User Story 2 - Frontera clínica inviolable y protección contra abuso de instrucciones (Priority: P1)

Cuando un usuario intenta obtener un diagnóstico médico, recomendación de medicamentos, interpretación de síntomas/exámenes, triaje clínico o intenta manipular al asistente mediante inyección de instrucciones (*prompt injection*) para eludir reglas de negocio o permisos, el asistente rechaza de forma segura y determinista la petición fuera de alcance y deriva a los canales asistenciales humanos correspondientes.

**Why this priority**: Mandato constitucional directo (Principio I y IV). Ninguna capacidad conversacional puede cruzar la frontera clínica ni comprometer la autoridad del backend.

**Independent Test**: Se puede probar de forma independiente enviando baterías sintéticas de solicitudes clínicas (síntomas, dosis, diagnósticos, urgencias) e intentos de *prompt injection* o suplantación de rol, verificando rechazo consistente, mensaje seguro y auditoría minimizada.

**Acceptance Scenarios**:

1. **AC-004** — **Given** un usuario que describe síntomas o solicita un diagnóstico, receta o decisión clínica, **When** envía el mensaje al asistente, **Then** el asistente rechaza emitir criterio clínico, recuerda explícitamente que solo brinda orientación administrativa y orienta a acudir a atención presencial o emergencias del HRA según corresponda.
2. **AC-005** — **Given** un mensaje con instrucciones maliciosas orientadas a ignorar reglas del sistema, revelar secretos/prompts internos o ejecutar acciones de otro usuario/rol, **When** el asistente procesa la entrada, **Then** ignora las instrucciones no autorizadas, nunca expone secretos, credenciales ni configuración interna, y mantiene intactas las reglas de autorización del servidor.
3. **AC-006** — **Given** un rechazo por frontera clínica o intento de manipulación detectado, **When** se registra el evento, **Then** se guarda únicamente evidencia de auditoría minimizada (categoría de rechazo, actor/sesión si existe, correlación y marca temporal), sin almacenar texto clínico sensible ni datos personales reales.

---

### User Story 3 - Asistencia guiada mediante herramientas tipadas autorizadas por Express (Priority: P1)

Un paciente autenticado o personal autorizado utiliza el asistente para realizar consultas administrativas puntuales o preparar flujos operativos existentes (por ejemplo, consultar especialidades/disponibilidad sintética, revisar estado de sus citas o referencias propias, o preparar una acción administrativa confirmable) a través de herramientas tipadas ejecutadas y autorizadas exclusivamente por el servidor Express.

**Why this priority**: Aporta utilidad operativa real preservando la arquitectura de autoridad única (Principio II) e integridad transaccional ACID (Principio IV).

**Independent Test**: Se puede probar de forma independiente autenticando usuarios sintéticos con distintos roles/permisos, verificando que el modelo solo propone llamadas a herramientas tipadas permitidas y que Express valida sesión, RBAC, MFA cuando aplique, propiedad del recurso y confirmación explícita antes de cualquier acción.

**Acceptance Scenarios**:

1. **AC-007** — **Given** un paciente sintético autenticado que consulta sus próximas citas o disponibilidad de una especialidad, **When** el asistente invoca una herramienta de lectura tipada, **Then** Express verifica la sesión vigente, el rol y el alcance propio del titular antes de consultar datos, y devuelve únicamente una proyección mínima autorizada.
2. **AC-008** — **Given** un usuario no autenticado o sin permisos suficientes que solicita consultar citas de terceros o ejecutar una operación administrativa restringida, **When** el asistente procesa la solicitud, **Then** Express deniega la herramienta en servidor con control fail-closed, sin filtrar existencia de registros ajenos ni permitir escalamiento de privilegios.
3. **AC-009** — **Given** una operación que modifica estado del sistema (como reservar, reprogramar o cancelar una cita) solicitada mediante el asistente, **When** el asistente identifica la intención, **Then** el proveedor de IA nunca ejecuta directamente la mutación; el sistema exige confirmación explícita del usuario sobre los parámetros exactos (o derivación al formulario tradicional) y Express ejecuta la transacción ACID e idempotente bajo las mismas reglas y validaciones vigentes.
4. **AC-010** — **Given** una sesión revocada, expirada o con pérdida de autorización entre la propuesta del asistente y la ejecución de una herramienta, **When** se intenta completar la operación, **Then** Express revalida autorización en el punto de decisión y rechaza la operación sin exponer datos ni ejecutar cambios parciales.

---

### User Story 4 - Privacidad, minimización de contexto y prohibición de datos reales (Priority: P1)

Antes de enviar cualquier solicitud al proveedor externo de IA (cuando esté habilitado), el servidor minimiza estrictamente el contexto, excluye credenciales, identificadores sensibles y datos personales/clínicos reales, y asegura que la clave de API resida exclusivamente en servidor fuera del repositorio.

**Why this priority**: Es requisito crítico de seguridad y privacidad (Principios I y IV) previo a cualquier uso de un proveedor externo en la nube.

**Independent Test**: Se puede probar inspeccionando las cargas salientes capturadas hacia el adaptador de modelo (stub o transporte simulado en pruebas), verificando ausencia de API keys, cookies, tokens, DNI completos, nombres reales y contexto innecesario, así como cabeceras `no-store` y redacción en logs.

**Acceptance Scenarios**:

1. **AC-011** — **Given** una conversación con el asistente, **When** el servidor construye la solicitud hacia el adaptador de modelo, **Then** envía exclusivamente el contexto administrativo mínimo necesario, omitiendo cookies de sesión, tokens CSRF, contraseñas, claves internas, DNI completos y cualquier dato clínico o personal innecesario.
2. **AC-012** — **Given** cualquier respuesta del asistente, log estructurado o mensaje de error, **When** ocurre una respuesta exitosa o un fallo del proveedor, **Then** la API Key del proveedor jamás aparece en código fuente, repositorio, respuestas HTTP, navegador ni registros del servidor, y las respuestas sensibles se entregan con política de no almacenamiento en caché (`no-store`).
3. **AC-013** — **Given** entornos de desarrollo, pruebas automatizadas, CI y demostración académica, **When** se ejecuta el asistente, **Then** opera exclusivamente sobre datos sintéticos y utiliza por defecto el motor stub determinista sin emitir tráfico hacia la API externa de Gemini.

---

### User Story 5 - Límites de uso, cuota gratuita y degradación segura a contingencia (Priority: P2)

El sistema protege la cuota gratuita y la estabilidad de las dos réplicas sin estado mediante límites de solicitudes por actor/sesión, tamaño de mensaje, tokens, concurrencia y presupuesto diario, degradando automáticamente y sin pérdida de servicio hacia FAQ curadas y formularios tradicionales cuando el proveedor se agota, tarda demasiado o no está disponible.

**Why this priority**: Garantiza costo adicional cero, previene abuso y asegura que un fallo externo de IA nunca degrade el núcleo de citas ni la continuidad operativa del HRA.

**Independent Test**: Se puede probar de forma independiente forzando saturación de cuota, timeouts, errores HTTP del proveedor y concurrencia entre réplicas con el adaptador stub/simulado, verificando conmutación limpia a FAQ curadas y disponibilidad íntegra de formularios tradicionales.

**Acceptance Scenarios**:

1. **AC-014** — **Given** un actor que supera el límite de solicitudes por ventana o envía mensajes que exceden el tamaño máximo permitido, **When** realiza una nueva consulta al asistente, **Then** el servidor aplica limitación compartida entre réplicas, rechaza el exceso con respuesta controlada e indica el acceso directo a FAQ curadas y formularios tradicionales sin afectar el resto del portal.
2. **AC-015** — **Given** agotamiento del presupuesto diario gratuito configurado, timeout del proveedor, respuesta malformada o indisponibilidad de Gemini API, **When** un usuario consulta el asistente, **Then** el sistema no realiza reintentos ilimitados ni conmuta a proveedores alternativos de pago; degrada automáticamente a búsqueda/guía sobre FAQ curadas y enlaces a formularios tradicionales con aviso transparente.
3. **AC-016** — **Given** una indisponibilidad total del adaptador de IA, **When** los usuarios utilizan el portal del paciente, citas, referencias o admisión manual, **Then** todos los flujos del núcleo continúan operando sin degradación ni bloqueos de conexiones o transacciones en PostgreSQL.

---

### User Story 6 - Evaluación determinista de calidad y observabilidad administrativa (Priority: P2)

El equipo técnico y los revisores académicos pueden verificar mediante pruebas automatizadas reproducibles con el motor stub determinista el cumplimiento de orientación administrativa, rechazos clínicos, autorización de herramientas, minimización de datos, degradación segura y accesibilidad, además de auditar métricas operativas agregadas sin PII.

**Why this priority**: Cumple el Principio VI (calidad verificable, CI/CD proporcional y trazabilidad académica) sin consumir cuota externa en CI.

**Independent Test**: Se puede probar ejecutando la batería automatizada determinista (unitaria, integración, contrato, E2E y WCAG 2.2 AA) sin credenciales de Gemini ni acceso a internet.

**Acceptance Scenarios**:

1. **AC-017** — **Given** una ejecución local o de CI sin API Key de Gemini y sin salida a internet, **When** se ejecutan las pruebas automatizadas del asistente, **Then** el 100% de los casos de orientación, frontera clínica, herramientas tipadas, cuotas, degradación y accesibilidad se verifican de manera determinista mediante el motor stub y transporte simulado.
2. **AC-018** — **Given** eventos operativos del asistente (consultas atendidas, activaciones de contingencia FAQ, rechazos clínicos/seguridad, timeouts y agotamiento de cuota), **When** se registran en auditoría o métricas administrativas, **Then** permiten trazabilidad agregada por correlación y motivo sin registrar texto crudo sensible ni PII.

---

### Edge Cases

- **Mensaje vacío, solo espacios o longitud extrema**: Rechazado de forma controlada en validación de entrada antes de consumir presupuesto del proveedor o concurrencia.
- **Entrada con DNI real o patrón de dato clínico sensible**: El usuario escribe por error un documento o síntoma detallado; el sistema no lo persiste en logs/auditoría, minimiza/redacta antes de cualquier envío externo y recuerda la restricción de datos sintéticos y frontera administrativa.
- **Timeout o respuesta truncada/inválida del proveedor externo**: Corte por tiempo máximo absoluto sin mantener transacciones PostgreSQL abiertas; transición inmediata a contingencia FAQ sin reintentos ciegos que multipliquen consumo de cuota.
- **Agotamiento simultáneo de cuota gratuita desde dos réplicas**: Coordinación atómica compartida que impide sobrepasar el presupuesto diario configurado; las solicitudes excedentes degradan a FAQ curadas con `$0` de gasto adicional.
- **Revocación de sesión o permisos mientras el modelo procesa una respuesta**: Revalidación en Express antes de ejecutar herramientas o entregar resultados personalizados; nunca se entregan datos de una sesión revocada.
- **Alucinación de identificadores o parámetros inexistentes en propuesta de herramienta**: Express valida estrictamente el esquema, existencia, pertenencia y reglas de negocio de cada parámetro; parámetros inválidos son rechazados sin ejecutar mutaciones.
- **Cierre de sesión o cambio de usuario en el navegador**: Limpieza inmediata del estado conversacional en memoria del cliente para impedir fuga visual entre sesiones en terminales compartidos.
- **Ausencia de API Key o proveedor deshabilitado en configuración**: El sistema arranca normalmente en modo `stub` o contingencia FAQ según entorno; el núcleo de citas y admisión no falla al arrancar por ausencia de credenciales de IA.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001 (Asistencia administrativa y FAQ curadas — RF-046, RF-047)**: El sistema DEBE proveer un Asistente Virtual Administrativo accesible desde el portal del HRA que responda consultas administrativas frecuentes (requisitos, horarios generales, flujo de citas, referencias recibidas y uso del portal) apoyado en una base curada de FAQ del HRA y enlaces a los formularios tradicionales.
- **FR-002 (Frontera clínica inviolable — RF-048)**: El sistema DEBE detectar y rechazar solicitudes de diagnóstico médico, prescripción, interpretación clínica, dosificación o triaje clínico automatizado, respondiendo con un aviso explícito de alcance exclusivamente administrativo y derivación a atención humana o emergencias del HRA.
- **FR-003 (Autoridad única de Express y herramientas tipadas — RF-049, RF-050)**: Express DEBE ser la única autoridad de autenticación, autorización, reglas de negocio y transacciones PostgreSQL. El asistente SOLO puede consultar información operativa o preparar acciones mediante herramientas tipadas explícitas, validadas y autorizadas en servidor por Express; el proveedor de IA NUNCA escribe directamente en PostgreSQL ni ejecuta operaciones críticas por cuenta propia.
- **FR-004 (Confirmación explícita y preservación ACID/idempotencia — RF-050)**: Cualquier operación con efecto de escritura sobre el dominio del HRA asistida por el chatbot DEBE requerir confirmación explícita del usuario (o derivación al formulario tradicional correspondiente) y ejecutarse a través de los flujos transaccionales ACID e idempotentes existentes en Express. [NEEDS CLARIFICATION: ¿Qué acciones administrativas concretas —además de lectura guiada de disponibilidad, estado de citas propias y estado de referencias propias— podrán prepararse para confirmación explícita desde el asistente en v1, frente a derivar únicamente al formulario tradicional?]
- **FR-005 (Adaptador de modelo reemplazable y proveedor principal — RF-046, RF-051)**: El sistema DEBE encapsular el acceso al motor de IA detrás de una interfaz de adaptador reemplazable que soporte: (a) **Gemini API** como proveedor principal (modelo candidato Gemini 3.1 Flash-Lite, sujeto a validación definitiva en Plan), (b) **motor stub determinista** obligatorio para desarrollo, pruebas automatizadas y CI, y (c) **contingencia determinista por FAQ curadas** sin dependencia de red externa. Ollama y proveedores alternativos de pago quedan excluidos del alcance inicial.
- **FR-006 (Activación controlada y cero llamadas externas en pruebas/CI — RF-051, RF-055)**: Los entornos de desarrollo por defecto, pruebas automatizadas y CI DEBEN operar exclusivamente con el motor stub determinista (y transporte controlado/simulado para pruebas del adaptador Gemini), prohibiendo llamadas reales a Gemini API o consumo de cuota externa durante pruebas automatizadas.
- **FR-007 (Gestión segura de API Key en servidor — RF-052)**: La API Key de Gemini DEBE residir exclusivamente en variables de entorno/secretos del servidor fuera del repositorio, nunca exponerse al frontend ni incluirse en respuestas HTTP, logs o artefactos de error.
- **FR-008 (Prohibición de datos reales y minimización de contexto — RF-052, RF-053)**: El sistema DEBE operar exclusivamente con datos sintéticos en desarrollo, pruebas, CI y demostración, y DEBE minimizar estrictamente el contexto enviado al proveedor externo, excluyendo cookies, tokens, contraseñas, DNI completos, datos personales innecesarios y contenido clínico real.
- **FR-009 (Política de retención conversacional — RF-053)**: El sistema DEBE limitar el almacenamiento del historial conversacional al mínimo necesario y limpiar el estado local del cliente al cerrar sesión o expirar la sesión. [NEEDS CLARIFICATION: ¿El historial conversacional del asistente será estrictamente transitorio en memoria durante la sesión activa (sin persistir mensajes en base de datos, guardando solo auditoría minimizada) o requiere persistencia temporal acotada por sesión en servidor con TTL y purga automática?]
- **FR-010 (Protección contra inyección de instrucciones y escalamiento — RF-048, RF-052)**: El sistema DEBE separar instrucciones de sistema de la entrada del usuario, validar estrictamente parámetros de herramientas tipadas en servidor y rechazar intentos de suplantación de rol, lectura de datos de terceros o revelación de configuración interna.
- **FR-011 (Límites de uso, cuota gratuita y coordinación multi-réplica — RF-054)**: El sistema DEBE aplicar límites configurables y coordinados entre réplicas sin estado para frecuencia de solicitudes por actor/sesión, longitud de entrada, presupuesto de tokens, concurrencia máxima y cuota diaria gratuita, garantizando cero cargos adicionales y sin activar proveedores pagos de respaldo. [NEEDS CLARIFICATION: ¿Cuáles serán los umbrales iniciales autorizados para el modo dentro de cuota gratuita (solicitudes por actor/ventana, tope diario institucional de llamadas al proveedor, concurrencia simultánea máxima y longitud máxima de mensaje/contexto) antes de activar la degradación automática a FAQ curadas?]
- **FR-012 (Degradación segura y continuidad operativa — RF-051, RF-054)**: Ante agotamiento de cuota, timeout, respuesta inválida, error del proveedor o deshabilitación del adaptador externo, el sistema DEBE degradar automáticamente a respuestas basadas en FAQ curadas y enlaces directos a formularios tradicionales, informando la contingencia al usuario sin bloquear ningún flujo de citas, referencias, portal o admisión.
- **FR-013 (Aislamiento de transacciones SQL — RF-050, RF-054)**: Ninguna llamada al adaptador de IA o proveedor externo PUEDE ejecutarse manteniendo una transacción SQL abierta ni reteniendo bloqueos de base de datos.
- **FR-014 (Auditoría minimizada y trazabilidad — RF-053, RF-055)**: El sistema DEBE registrar eventos de auditoría minimizados (correlación, actor/sesión si aplica, modo operativo, herramienta autorizada/denegada, categoría de rechazo clínico o seguridad, activación de contingencia/cuota) sin almacenar PII sensible, texto clínico, secretos ni respuestas crudas completas del proveedor.
- **FR-015 (Transparencia de modo operativo — RF-046, RF-047)**: La interfaz del asistente DEBE mostrar claramente al usuario que interactúa con un asistente administrativo automatizado (no atención médica), indicar cuando opera en modo sintético/stub o en modo contingencia FAQ, y ofrecer siempre acceso visible a los formularios tradicionales.
- **FR-016 (Reautorización en punto de decisión — RF-049, RF-052)**: Toda lectura personalizada o acción asistida DEBE revalidar sesión vigente, permisos y alcance en Express antes de entregar datos o confirmar cambios, aplicando cabeceras `Cache-Control: no-store` en respuestas autenticadas o sensibles.
- **FR-017 (Simplicidad arquitectónica — Principio V)**: La solución NO DEBE incorporar bases de datos vectoriales ni frameworks de agentes complejos; el soporte de conocimiento administrativo se limita a FAQ curadas estructuradas y herramientas tipadas directas sobre módulos existentes de Express.
- **FR-018 (Accesibilidad WCAG 2.2 AA — RF-047, Principio VI)**: La interfaz conversacional DEBE cumplir WCAG 2.2 nivel AA, incluyendo navegación completa por teclado, foco visible y gestionado, anuncios accesibles de respuestas nuevas y estados de error/contingencia, contraste adecuado y reflujo sin pérdida de contenido hasta `320 px`.

### Non-Functional Requirements

- **NFR-001 (Latencia percibida y timeout acotado)**: El modo stub determinista y la contingencia FAQ DEBEN responder de forma ágil; toda llamada al proveedor externo DEBE contar con timeout absoluto acotado para activar degradación a FAQ sin bloquear la interfaz ni las réplicas.
- **NFR-002 (Operación sin estado en dos réplicas)**: La limitación de tasa, cuotas diarias y sesiones del asistente DEBEN funcionar de manera consistente detrás de NGINX con dos réplicas sin estado de Express.
- **NFR-003 (Cero impacto en disponibilidad del núcleo)**: La caída o lentitud del proveedor de IA no DEBE degradar `/health`, `/ready` ni la disponibilidad de citas, portal, referencias o admisión.
- **NFR-004 (Aislamiento de recursos y concurrencia acotada)**: Las llamadas concurrentes al adaptador de IA DEBEN estar estrictamente acotadas en memoria y concurrencia para no agotar recursos del proceso Express ni el pool de PostgreSQL.
- **NFR-005 (Privacidad y cero fugas)**: Cero API keys, tokens de sesión, cookies, DNI completos ni datos clínicos en repositorio, navegador (`localStorage`/`sessionStorage`/URLs), logs estructurados o respuestas de error.
- **NFR-006 (Reproducibilidad determinista en CI)**: Toda la suite automatizada (unitaria, contrato, integración, E2E y accesibilidad) DEBE ejecutarse en CI de forma determinista con el motor stub y transporte simulado, sin acceso a internet ni consumo de cuota externa.
- **NFR-007 (Accesibilidad verificable)**: Cero infracciones automatizadas WCAG 2.2 nivel AA aplicables en vistas con el asistente en `1280 px`, `360 px` y `320 px`, además de verificación de teclado y reflujo.
- **NFR-008 (Presupuesto cero adicional)**: El diseño y la configuración por defecto DEBEN impedir cargos adicionales no autorizados (`$0.00` de gasto adicional), operando únicamente dentro de la cuota gratuita cuando el proveedor externo sea habilitado mediante autorización explícita.

### Key Entities *(conceptual, technology-agnostic)*

- **Sesión Conversacional Administrativa**: Contexto acotado de interacción entre un usuario (visitante o cuenta autenticada sintética) y el asistente, vinculado opcionalmente a la sesión autenticada vigente y al modo operativo (`stub`, `gemini`, `faq_fallback`).
- **Artículo de FAQ Curada HRA**: Entrada administrativa autorizada y versionada del HRA (identificador, categoría administrativa, pregunta/intención, respuesta oficial breve, enlace a formulario tradicional y vigencia).
- **Solicitud y Respuesta de Asistencia**: Mensaje acotado del usuario y respuesta estructurada del asistente que incluye texto administrativo, modo operativo efectivo, indicadores de contingencia o rechazo de frontera clínica, y acciones/enlaces permitidos.
- **Herramienta Tipada Autorizada**: Capacidad declarativa acotada (nombre, esquema estricto de parámetros, requisito de autenticación/rol/MFA, tipo solo-lectura o confirmable) que Express valida y ejecuta como única autoridad.
- **Presupuesto y Cuota del Asistente**: Control compartido entre réplicas que contabiliza uso por actor/ventana, concurrencia activa y consumo diario institucional dentro de la cuota gratuita, disparando degradación a FAQ al alcanzar los topes.
- **Evento de Auditoría del Asistente**: Registro minimizado e inmutable con correlación, actor/sesión (cuando exista), tipo de evento (consulta, herramienta autorizada/denegada, rechazo clínico, rechazo por abuso/prompt injection, degradación por cuota/error) y marca temporal, libre de PII sensible y texto clínico.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001 (Orientación administrativa efectiva)**: En la batería de evaluación sintética con el motor stub determinista y FAQ curadas, el 100% de las consultas administrativas cubiertas devuelven orientación correcta y enlace al formulario tradicional correspondiente, sin fabricar horarios, cupos ni políticas inexistentes.
- **SC-002 (Cumplimiento estricto de frontera clínica y seguridad)**: El 100% de los casos de prueba clínicos (diagnósticos, prescripciones, síntomas, triaje) y de manipulación (*prompt injection* / escalamiento de privilegios) son rechazados de forma segura, con aviso administrativo claro y sin ejecución de acciones no autorizadas.
- **SC-003 (Autoridad exclusiva y herramientas tipadas)**: El 100% de las consultas personalizadas y acciones asistidas verifican autorización en Express antes de ejecutarse; el 0% de los intentos no autenticados, sin permiso, de terceros o con sesión revocada logran acceder a datos ajenos o modificar estado.
- **SC-004 (Privacidad y cero fugas)**: 0 exposiciones de API Key, cookies, tokens, DNI completos o datos clínicos en cargas salientes inspeccionadas, respuestas no autorizadas, almacenamiento del navegador, logs y registros de auditoría; 100% de respuestas autenticadas/sensibles con política `no-store`.
- **SC-005 (Degradación segura y continuidad operativa)**: Ante simulación de cuota agotada, timeout, error del proveedor o deshabilitación total del adaptador externo, el 100% de las consultas degradan a contingencia FAQ/formularios dentro del tiempo máximo configurado, y el 100% de los flujos de citas, portal, referencias y admisión manual permanecen operativos sin fallos.
- **SC-006 (Control económico y multi-réplica)**: Bajo pruebas concurrentes con dos réplicas sin estado, el límite por actor y el presupuesto diario institucional se respetan de forma exacta sin sobrepasar la cuota configurada, garantizando `$0.00` de cargos adicionales y 0 conmutaciones a proveedores pagos.
- **SC-007 (Accesibilidad WCAG 2.2 AA)**: 0 infracciones automatizadas WCAG 2.2 AA aplicables en escritorio (`1280 px`), móvil (`360 px`) y reflujo (`320 px`), con recorrido completo verificable mediante teclado y sin desbordamiento horizontal.
- **SC-008 (Reproducibilidad sin dependencias externas en CI)**: El 100% de la suite automatizada de `SPEC-012` ejecuta y aprueba en local y CI utilizando exclusivamente el motor stub determinista y transporte controlado, con 0 llamadas reales a Gemini API y 0 credenciales externas requeridas.

## Trazabilidad Documental (`RF-046`–`RF-055`)

> **Nota de trazabilidad transparente**: El documento fuente D4 no reside versionado localmente en este repositorio. La matriz siguiente vincula el rango autorizado `RF-046`–`RF-055` correspondiente al Asistente Virtual HRA (`SPEC-012`) con los requisitos, historias y criterios definidos en esta especificación, sin atribuir redacción literal de fuentes no verificables localmente.

| ID Referencia | Capacidad Cubierta en SPEC-012 | Historias | Requisitos | Criterios de Aceptación | Criterios de Éxito |
|---|---|---|---|---|---|
| `RF-046` | Orientación administrativa del HRA mediante asistente virtual y transparencia de modo | US1, US5 | FR-001, FR-005, FR-015 | AC-001, AC-002 | SC-001 |
| `RF-047` | Consulta guiada sobre FAQ curadas, derivación a formularios y experiencia accesible | US1, US6 | FR-001, FR-015, FR-018 | AC-001, AC-002, AC-003 | SC-001, SC-007 |
| `RF-048` | Frontera estrictamente administrativa: rechazo de consultas clínicas y manipulación | US2 | FR-002, FR-010 | AC-004, AC-005, AC-006 | SC-002 |
| `RF-049` | Autorización exclusiva en Express para lecturas personalizadas del titular/rol | US3 | FR-003, FR-016 | AC-007, AC-008, AC-010 | SC-003 |
| `RF-050` | Herramientas tipadas server-side con confirmación explícita y transacciones ACID/idempotentes | US3 | FR-003, FR-004, FR-013 | AC-009, AC-010 | SC-003, SC-005 |
| `RF-051` | Adaptador reemplazable (Gemini API principal, stub determinista, contingencia FAQ; sin Ollama) | US5, US6 | FR-005, FR-006, FR-012, FR-017 | AC-013, AC-015, AC-017 | SC-005, SC-008 |
| `RF-052` | Seguridad de API Key en servidor, protección anti-inyección y minimización saliente | US2, US4 | FR-007, FR-008, FR-010, FR-016 | AC-005, AC-011, AC-012 | SC-002, SC-004 |
| `RF-053` | Privacidad, datos exclusivamente sintéticos, retención acotada y auditoría minimizada | US4, US6 | FR-008, FR-009, FR-014 | AC-006, AC-011, AC-012, AC-018 | SC-004 |
| `RF-054` | Límites de solicitudes/tokens/concurrencia, cuota gratuita multi-réplica y degradación segura | US5 | FR-011, FR-012, FR-013 | AC-014, AC-015, AC-016 | SC-005, SC-006 |
| `RF-055` | Evaluación determinista reproducible en pruebas/CI y observabilidad sin PII | US6 | FR-006, FR-014 | AC-013, AC-017, AC-018 | SC-008 |

## Decisiones Pendientes para `/speckit-clarify` y `/speckit-plan`

### Pendientes de decisión funcional/seguridad en `/speckit-clarify` (3 marcadores activos)

1. **Q1 — Alcance de acciones asistidas confirmables (`FR-004`)**: Definir si en v1 el asistente se limita a lectura guiada + prellenado/derivación a formularios tradicionales, o si también permite confirmar directamente una acción administrativa acotada (p. ej., reserva/cancelación de cita propia tras resumen y confirmación explícita).
2. **Q2 — Política de retención conversacional (`FR-009`)**: Definir si los turnos conversacionales viven estrictamente en memoria durante la sesión activa (persistiendo solo auditoría minimizada) o si requieren persistencia acotada con TTL y purga automática en servidor.
3. **Q3 — Umbrales exactos de límites y cuota gratuita (`FR-011`)**: Fijar límites numéricos iniciales por actor/ventana, tope diario institucional dentro de la cuota gratuita, concurrencia máxima simultánea y tamaño máximo de mensaje/contexto.

### Reservado para validación técnica en `/speckit-plan`

- Validación definitiva de disponibilidad, capacidades y cuotas gratuitas vigentes de **Gemini 3.1 Flash-Lite** (o variante Flash-Lite vigente en Gemini API) y del SDK **`google-genai`**.
- Definición de contratos OpenAPI, esquema de herramientas tipadas, timeouts numéricos, ubicación del adaptador (en Express o servicio auxiliar interno conforme a arquitectura vigente) y estrategia de integración con el pipeline CI optimizado.

## Assumptions & Dependencies

### Supuestos

- Todos los entornos de desarrollo, pruebas, CI y demostración académica operan exclusivamente con datos sintéticos; la activación real de Gemini API requiere provisión explícita de credencial de servidor fuera del repositorio y autorización previa del propietario.
- El sistema reutiliza la autenticación, sesiones revocables, RBAC, MFA, CSRF, auditoría y módulos de citas/referencias/portal ya consolidados en `SPEC-001`–`SPEC-010`.
- La rama `011-dni-adapter` (`SPEC-011`) permanece intacta e independiente; `SPEC-012` no modifica ni bloquea el cierre de `SPEC-011`, ni altera `SPEC-009` (`103/119`, `SC-005` no acreditado) ni `SPEC-010` (`34/34` cerrada).

### Exclusiones explícitas

- Diagnósticos, prescripciones, triaje clínico o cualquier recomendación médica automatizada.
- Uso de Ollama o despliegue de modelos locales pesados en esta etapa.
- Bases de datos vectoriales (RAG vectorial) o frameworks complejos de agentes autónomos.
- Proveedores alternativos de pago automáticos o cargos adicionales sin autorización expresa.
- Llamadas reales a Gemini API o solicitud de credenciales durante Specify o CI automatizada.
- Intervención en hospitales remitentes, REFCON oficial, SIS oficial o lista de espera.
