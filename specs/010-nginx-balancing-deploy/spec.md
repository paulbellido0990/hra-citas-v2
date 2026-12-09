# Feature Specification: Proxy Inverso, Balanceo de Carga y Despliegue Reproducible (SPEC-010)

**Feature Branch**: `010-nginx-balancing-deploy`

**Created**: 2026-12-08

**Status**: Draft

**Input**: User description: "SPEC-010: NGINX, balanceo de carga y despliegue, conforme al roadmap y constitución de HRA Citas V2, considerando la optimización del CI/CD dentro de la planificación técnica sin eliminar cobertura ni incrementar gastos sin autorización, manteniendo SPEC-009 formalmente abierta (SC-005 NO ACREDITADO y 16 tareas diferidas)."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Acceso unificado y distribución equitativa de tráfico entre réplicas (Priority: P1)

Como paciente, personal administrativo o administrador del HRA que utiliza el portal web y los servicios de citas y referencias, quiero acceder siempre a través de un único punto de entrada seguro que distribuya las solicitudes entre dos réplicas sin estado del backend, para que la experiencia sea transparente, continua y sin pérdida de sesión independientemente de qué réplica atienda cada solicitud.

**Why this priority**: Es la capacidad central de SPEC-010. Sin un punto de entrada unificado que enrute tanto la interfaz web como las operaciones del backend entre múltiples réplicas sin afinidad, no existe topología balanceada verificable.

**Independent Test**: Se puede probar de forma independiente desplegando la topología completa con datos sintéticos, autenticando usuarios (paciente y personal con MFA) a través del punto de entrada único y ejecutando flujos completos de consulta de catálogos, disponibilidad, reserva, reprogramación, cancelación y referencias mientras se verifica que las solicitudes se reparten entre ambas réplicas sin pérdida de sesión, autorización ni consistencia.

**Acceptance Scenarios**:

1. **Given** la topología desplegada con el punto de entrada único activo y dos réplicas saludables detrás de él, **When** múltiples usuarios realizan solicitudes autenticadas y públicas consecutivas, **Then** el punto de entrada enruta tanto la interfaz web como las solicitudes de negocio correctamente y distribuye la carga entre ambas réplicas sin requerir sesiones pegajosas.
2. **Given** un usuario autenticado que inició sesión cuando su solicitud fue atendida por la réplica A, **When** sus solicitudes posteriores (incluyendo reserva de cita, consulta de estado o cierre de sesión) son atendidas por la réplica B, **Then** la sesión, el control de acceso por roles (RBAC), la auditoría y la integridad transaccional se preservan sin errores ni duplicaciones.
3. **Given** múltiples solicitudes concurrentes que compiten por el mismo cupo de cita a través del punto de entrada único, **When** el balanceador las reparte entre ambas réplicas, **Then** exactamente una reserva se confirma y las demás reciben rechazo controlado de conflicto, preservando la integridad transaccional y la idempotencia.

---

### User Story 2 - Continuidad operativa y conmutación ante caída o degradación de una réplica (Priority: P1)

Como responsable de operación del HRA, quiero que el punto de entrada detecte automáticamente cuando una réplica del backend no está lista o deja de responder y desvíe el tráfico hacia la réplica saludable, para mantener la disponibilidad del sistema de citas sin interrupción total del servicio ni exposición de errores internos.

**Why this priority**: La redundancia con dos réplicas solo aporta valor real si el sistema absorbe la caída o el reinicio controlado de una instancia sin interrumpir el servicio ni corromper operaciones en curso.

**Independent Test**: Se puede probar de forma independiente deteniendo o degradando una de las dos réplicas mientras se ejecuta tráfico sintético de lectura y escritura a través del punto de entrada, comprobando que el tráfico se redirige a la réplica sana, que las páginas/respuestas de error no filtran detalles internos y que la réplica recuperada vuelve a recibir tráfico únicamente cuando reporta disponibilidad real.

**Acceptance Scenarios**:

1. **Given** dos réplicas operativas recibiendo tráfico balanceado, **When** una réplica se detiene de forma controlada o falla abruptamente, **Then** el punto de entrada deja de enviarle solicitudes nuevas y mantiene operativo el servicio mediante la réplica restante.
2. **Given** una réplica previamente caída que reinicia su proceso, **When** aún no completa su verificación de disponibilidad operativa, **Then** el punto de entrada no la reincorpora al balanceo hasta que confirme estar lista para atender tráfico.
3. **Given** ambas réplicas temporalmente indisponibles, **When** un usuario intenta acceder al sistema, **Then** recibe una respuesta controlada de indisponibilidad temporal sin revelar trazas internas, rutas de servidor, versiones ni datos sensibles.

---

### User Story 3 - Frontera de seguridad en el borde y protección de encabezados y transporte (Priority: P2)

Como responsable de seguridad y privacidad del HRA, quiero que el punto de entrada aplique controles de seguridad consistentes en el borde (encabezados de protección, preservación fiel de la identidad de origen para auditoría y control de abuso, límites de tamaño de carga y protección contra exposición de servicios internos), para reducir la superficie de ataque y garantizar el cumplimiento normativo y de privacidad.

**Why this priority**: El punto de entrada es la primera línea expuesta al usuario; una configuración permisiva o inconsistente debilitaría el antiabuso, la auditoría de IP/correlación o la seguridad de sesiones establecidas en SPEC-001 a SPEC-009.

**Independent Test**: Se puede probar de forma independiente inspeccionando respuestas del punto de entrada frente a solicitudes válidas, malformadas, sobredimensionadas y con encabezados de reenvío falsificados, verificando que los servicios internos no son accesibles directamente desde el exterior, que los encabezados de seguridad están presentes y que la trazabilidad de origen no puede ser suplantada por el cliente.

**Acceptance Scenarios**:

1. **Given** un cliente externo que envía encabezados de origen falsificados al punto de entrada, **When** la solicitud llega al backend para auditoría o control de abuso, **Then** el punto de entrada sobrescribe y establece de forma confiable la identidad de origen real y el identificador de correlación sin permitir suplantación.
2. **Given** una solicitud cuyo cuerpo excede el tamaño máximo permitido para el portal o la API, **When** llega al punto de entrada, **Then** es rechazada de forma temprana con una respuesta controlada sin consumir recursos de las réplicas ni de la base de datos.
3. **Given** cualquier respuesta servida por el punto de entrada (éxito o error), **When** se inspeccionan sus encabezados y contenido, **Then** incluye encabezados de endurecimiento de seguridad, omite identificación innecesaria de versiones de servidor y no expone datos sensibles ni detalles internos.
4. **Given** un entorno desplegado bajo la topología de SPEC-010, **When** se verifica la exposición de red, **Then** únicamente el punto de entrada es accesible desde el exterior mientras las réplicas del backend, la caché y la base de datos permanecen aisladas en la red interna.

---

### User Story 4 - Despliegue reproducible, configuración externalizada y respaldo/restauración verificable (Priority: P2)

Como operador o evaluador académico del proyecto, quiero desplegar, reiniciar, actualizar y respaldar/restaurar el entorno completo de forma reproducible usando configuración externalizada sin secretos embebidos y exclusivamente datos sintéticos, para operar el sistema con previsibilidad y verificar su recuperación ante incidentes.

**Why this priority**: Un balanceador sin empaquetado ni procedimiento reproducible de despliegue, variables validadas y respaldo/restauración verificable no permite demostrar operabilidad real ni cubrir `RF-062` (copia y restauración verificada de base de prueba).

**Independent Test**: Se puede probar de forma independiente levantando el entorno completo desde cero en un entorno limpio con configuración de ejemplo y datos sintéticos, verificando salud y disponibilidad de todos los componentes, ejecutando un respaldo de la base de prueba, alterando o vaciando datos sintéticos y restaurando el respaldo para comprobar integridad referencial y operativa.

**Acceptance Scenarios**:

1. **Given** un entorno limpio con los artefactos de despliegue y variables de configuración válidas (sin secretos versionados en el repositorio), **When** se ejecuta el procedimiento de despliegue, **Then** todos los componentes inician en orden de dependencia, aplican migraciones pendientes de forma controlada y superan las verificaciones de salud y disponibilidad.
2. **Given** una variable crítica de configuración faltante o insegura al iniciar el despliegue, **When** se intenta levantar el entorno, **Then** el sistema falla de forma explícita y segura antes de aceptar tráfico, indicando la omisión sin exponer valores secretos.
3. **Given** un entorno operativo con datos sintéticos de citas y referencias, **When** se ejecuta una copia de seguridad de la base de prueba y posteriormente su restauración controlada, **Then** la restauración concluye con éxito y las verificaciones automáticas confirman consistencia referencial y continuidad operativa de citas, catálogos y auditoría.

---

### User Story 5 - Validación reproducible de la topología balanceada y eficiencia sostenible de CI/CD (Priority: P3)

Como equipo de ingeniería y evaluador del proyecto, quiero contar con verificaciones automatizadas de la topología balanceada (incluyendo comparativa reproducible entre 1 y 2 réplicas tras el balanceador y validación de degradación controlada) junto con una evolución planificada de la eficiencia de CI/CD que mantenga íntegra la cobertura de pruebas sin generar costos adicionales no autorizados, para sostener ciclos rápidos y confiables de verificación.

**Why this priority**: Permite acreditar el comportamiento real detrás del balanceador y preparar la validación integral de capacidad en laboratorio dedicado sin degradar la velocidad ni el rigor de la integración continua.

**Independent Test**: Se puede probar de forma independiente ejecutando la suite automatizada de la topología balanceada (verificando distribución, conmutación ante fallo, cabeceras de seguridad, respaldo/restauración y preservación de WCAG 2.2 AA en la interfaz servida por el punto de entrada) y auditando que los tiempos de CI/CD se optimizan manteniendo 100% de cobertura efectiva y cero costos adicionales no autorizados.

**Acceptance Scenarios**:

1. **Given** la topología balanceada ejecutándose en entorno de prueba reproducible, **When** se ejecuta la verificación automatizada de extremo a extremo a través del punto de entrada, **Then** los flujos críticos de usuario, la accesibilidad WCAG 2.2 AA y las pruebas de conmutación entre réplicas aprueban de forma determinista.
2. **Given** la necesidad de evaluar el rendimiento con 1 frente a 2 réplicas detrás del balanceador, **When** se prepara o ejecuta el perfil de comparación reproducible bajo condiciones equivalentes, **Then** se documenta el hardware y entorno real sin declarar acreditada capacidad objetivo de 2000 usuarios fuera de un laboratorio dedicado calificado.
3. **Given** la ejecución ordinaria de integración continua tras introducir SPEC-010, **When** se analizan cobertura, duración y costos de CI/CD, **Then** se conservan todas las puertas de calidad obligatorias sin omitir pruebas ni habilitar infraestructura paga sin autorización expresa.

---

### Edge Cases

- ¿Qué ocurre si una réplica responde lentamente (latencia degradada o conexión colgada) sin cerrar el socket TCP? El punto de entrada debe aplicar tiempos de espera acotados y evitar que una réplica lenta bloquee indefinidamente al cliente o agote las conexiones del balanceador.
- ¿Qué ocurre si falla la conexión con una réplica durante una operación no idempotente (por ejemplo, creación de cita `POST`) después de haber enviado el cuerpo de la solicitud? El balanceador NO debe reintentar automáticamente solicitudes de escritura no idempotentes que ya pudieron haberse procesado, evitando duplicidades o efectos secundarios inesperados; solo puede reintentar de forma segura lecturas idempotentes o fallos previos al envío.
- ¿Qué ocurre si Redis cae mientras el punto de entrada está balanceando tráfico entre las dos réplicas? El sistema debe preservar el modo degradado ya acreditado en SPEC-009: las lecturas continúan mediante respaldo transaccional controlado y las escrituras de citas no se corrompen ni se duplican.
- ¿Qué ocurre si se solicita un archivo estático inexistente o una ruta profunda del portal web (SPA)? El punto de entrada debe resolver correctamente las rutas de la aplicación cliente sin interceptar ni enmascarar los errores `404` legítimos de las rutas de la API.
- ¿Qué ocurre si se intenta restaurar un respaldo corrupto, incompleto o proveniente de un esquema incompatible? El procedimiento de restauración debe detectar la inconsistencia y abortar de forma segura sin dejar la base en estado corrupto ni declarar éxito falso.
- ¿Qué ocurre si el usuario intenta acceder en entorno de desarrollo o prueba con datos reales de pacientes? El despliegue y los seeds automatizados deben aceptar únicamente conjuntos de datos sintéticos, sin incorporar ni versionar datos personales o clínicos reales.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: El sistema DEBE exponer un único punto de entrada de red que sirva la aplicación web del portal del HRA y enrute las solicitudes de la API hacia las réplicas del backend.
- **FR-002**: El punto de entrada DEBE balancear el tráfico de la API entre dos réplicas sin estado del backend sin requerir afinidad de sesión, preservando sesiones, autorización RBAC, MFA, auditoría y comportamiento funcional idéntico al acceso directo.
- **FR-003**: El punto de entrada DEBE distinguir entre rutas de aplicación web (incluyendo recarga de rutas cliente y activos estáticos) y rutas de API, evitando que respuestas de la aplicación web enmascaren errores propios de la API.
- **FR-004**: El punto de entrada DEBE detectar réplicas no disponibles o no listas mediante verificaciones periódicas o detección pasiva de fallos y excluirlas del balanceo hasta que recuperen su estado operativo listo.
- **FR-005**: El punto de entrada NO DEBE reintentar automáticamente operaciones de escritura potencialmente no idempotentes una vez transmitidas a una réplica, garantizando que los reintentos del balanceador no provoquen reservas duplicadas ni efectos secundarios repetidos.
- **FR-006**: El punto de entrada DEBE aplicar tiempos de espera acotados para conexión, envío y lectura hacia las réplicas, así como límites explícitos de tamaño de carga útil acordes al dominio administrativo del HRA.
- **FR-007**: El punto de entrada DEBE aplicar encabezados de endurecimiento de seguridad en sus respuestas, suprimir la divulgación innecesaria de versiones internas y presentar respuestas de error controladas sin filtrar trazas, rutas internas ni datos sensibles.
- **FR-008**: El punto de entrada DEBE preservar y establecer de forma confiable la dirección de origen del cliente y el identificador de correlación de solicitud, impidiendo que encabezados falsificados por clientes externos alteren la auditoría o los controles antiabuso.
- **FR-009**: La topología de despliegue DEBE aislar en red interna las réplicas del backend, la caché compartida y la base de datos relacional, exponiendo hacia el exterior únicamente el punto de entrada autorizado.
- **FR-010**: El sistema DEBE proveer una definición reproducible de despliegue para entornos locales de validación y preproducción que orqueste el arranque ordenado de base de datos, migraciones, caché, dos réplicas del backend, aplicación web y punto de entrada, operando exclusivamente con datos sintéticos.
- **FR-011**: Toda configuración sensible o dependiente del entorno DEBE externalizarse mediante variables validadas al inicio, prohibiendo secretos versionados en el repositorio y fallando de forma explícita y segura ante configuraciones faltantes o inválidas.
- **FR-012**: El sistema DEBE ofrecer un procedimiento automatizado y verificable de copia de seguridad y restauración de la base de datos de prueba (`RF-062`), que valide la integridad y consistencia de los datos sintéticos tras la restauración y rechace respaldos corruptos o incompletos.
- **FR-013**: La topología desplegada tras el punto de entrada DEBE mantener intactas todas las garantías previas de SPEC-001 a SPEC-009: autoridad única del backend sobre reglas de negocio y transacciones, PostgreSQL como única fuente de verdad, tolerancia a caída de Redis, accesibilidad WCAG 2.2 AA en la interfaz servida y ausencia de notificaciones operativas externas no autorizadas.
- **FR-014**: El sistema DEBE incluir verificaciones automatizadas reproducibles que comprueben distribución de tráfico entre dos réplicas, conmutación ante caída y recuperación de una réplica, aislamiento de servicios internos, encabezados de seguridad, integridad de reservas concurrentes a través del balanceador y respaldo/restauración verificada.
- **FR-015**: La estrategia de despliegue y verificación DEBE preservar la frontera estricta con las validaciones diferidas de SPEC-009: registrar explícitamente hardware y condiciones del entorno en cualquier medición de rendimiento bajo balanceador y NO declarar acreditado `SC-005` (2000 usuarios concurrentes) fuera de un laboratorio dedicado calificado.
- **FR-016**: La planificación técnica de SPEC-010 DEBE contemplar la optimización de tiempos y estructura del flujo de CI/CD de forma proporcional al cambio, manteniendo intacta la cobertura de pruebas y puertas de calidad existentes y sin habilitar gastos ni infraestructura paga adicional sin autorización expresa.

### Key Entities *(include if feature involves data)*

- **Topología de Despliegue**: Conjunto coordinado de componentes (punto de entrada, interfaz web, dos réplicas sin estado del backend, caché compartida y base de datos relacional) con dependencias de arranque, aislamiento de red y verificaciones de salud/disponibilidad.
- **Perfil de Configuración de Entorno**: Conjunto externalizado de parámetros operativos y de seguridad (puertos expuestos, límites de tiempo y carga, parámetros de conexión y credenciales inyectadas en tiempo de ejecución) validado antes de aceptar tráfico.
- **Artefacto de Respaldo de Base de Prueba**: Instantánea consistente y verificable de los datos sintéticos de la base relacional, acompañada de metadatos de integridad (fecha, esquema/migración y verificación de consistencia) para auditoría de restauración (`RF-062`).
- **Registro de Verificación de Topología**: Evidencia reproducible de las pruebas de distribución entre réplicas, conmutación por fallo, seguridad de borde, restauración de respaldo y condiciones reales del entorno donde se ejecutaron.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: El 100% de los flujos críticos del portal y de la API (autenticación con y sin MFA, consulta de catálogos y disponibilidad, reserva, reprogramación, cancelación, referencias recibidas y auditoría) completan exitosamente a través del punto de entrada único con tráfico distribuido entre ambas réplicas y cero pérdidas de sesión o duplicaciones de reserva.
- **SC-002**: Ante la detención o fallo controlado de una de las dos réplicas durante tráfico activo, el punto de entrada mantiene la disponibilidad del servicio mediante la réplica restante y completa la exclusión de la réplica caída en menos de 10 segundos, reincorporándola únicamente tras superar su verificación real de disponibilidad.
- **SC-003**: Bajo concurrencia de 100 o más solicitudes simultáneas compitiendo por un único cupo de cita a través del punto de entrada balanceado, exactamente 1 reserva resulta confirmada y el 100% de las restantes reciben rechazo controlado de conflicto, con 0 duplicaciones y 0 corrupciones de estado.
- **SC-004**: El 100% de las respuestas del punto de entrada evaluadas en pruebas automatizadas cumplen la política de encabezados de seguridad, rechazan cargas sobredimensionadas de forma temprana, preservan la identidad real de origen frente a encabezados falsificados y mantienen 0 servicios internos (réplicas, caché, base de datos) accesibles directamente desde el exterior.
- **SC-005**: Un operador puede levantar el entorno completo desde cero con datos sintéticos mediante un procedimiento reproducible y documentado en menos de 5 minutos en un equipo estándar de validación, con verificación automática de salud y disponibilidad en todos los servicios.
- **SC-006**: El procedimiento de respaldo y restauración de la base de prueba (`RF-062`) completa una copia y restauración íntegra sobre datos sintéticos verificando 100% de consistencia referencial y operativa, y falla de forma segura ante respaldos alterados o incompletos.
- **SC-007**: El 100% de las pruebas automatizadas existentes (API, contratos, E2E y accesibilidad WCAG 2.2 AA) más las nuevas verificaciones de SPEC-010 aprueban en la topología integrada sin regresiones funcionales ni de accesibilidad.
- **SC-008**: La optimización de CI/CD diseñada en la planificación técnica reduce el tiempo de retroalimentación o evita ejecuciones redundantes manteniendo el 100% de la cobertura obligatoria vigente y $0 de incremento de costos no autorizados.

## Assumptions

- **Base integrada**: SPEC-010 parte de `main` integrado (`c0ebfd3`, SPEC-001 a SPEC-008 completos y SPEC-009 con `103/119` tareas cerradas y CI `#48114089386` en verde).
- **Frontera con SPEC-009 (abierta)**: Las 16 tareas de SPEC-009 dependientes de infraestructura dedicada (`T096–T108`, `T110`, `T118–T119`) y el criterio `SC-005` (2000 usuarios concurrentes) permanecen formalmente abiertos y diferidos hasta contar con laboratorio dedicado. SPEC-010 construye y valida la topología balanceada y reproducible sin declarar acreditada capacidad integral de 2000 usuarios fuera de dicho laboratorio.
- **Alcance constitucional y exclusiones**: Se mantienen React/TypeScript, Express/TypeScript como monolito modular con dos réplicas sin estado, PostgreSQL 16 como fuente única de verdad, Redis como auxiliar y NGINX como proxy inverso/balanceador conforme a la Constitución v1.0.0. Quedan fuera de alcance DNI/API Perú (`SPEC-011`), asistencia administrativa IA (`SPEC-012`), `RF-031`, microservicios, Kubernetes, Kafka y habilitación de notificaciones operativas reales.
- **Entorno y TLS**: En validación local y CI el punto de entrada puede operar con perfil HTTP reproducible y perfil TLS listo para certificados gestionados externamente en despliegue objetivo, sin versionar claves privadas ni certificados productivos en el repositorio.
- **Datos sintéticos**: Todo despliegue de prueba, respaldo/restauración y demostración académica utiliza exclusivamente datos sintéticos.
- **Planificación técnica**: Los detalles concretos de directivas del balanceador (algoritmo de distribución, keepalive, buffers, timeouts exactos), definición de contenedores/redes, scripts de respaldo/restauración y diseño de optimización del flujo de CI/CD se concretarán en `$speckit-plan`, sin introducir complejidad especulativa (YAGNI).
