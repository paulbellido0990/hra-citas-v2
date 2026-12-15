# Feature Specification: Frontend integral Serenidad HRA

**Feature Branch**: `013-serenidad-frontend`
**Created**: 2026-12-13
**Status**: Autorizada por la solicitud de implementación del propietario en esta conversación.
**Input**: Implementar todo el frontend existente con la propuesta de Stitch y los flujos agregados de registro, DNI, verificación y asistencia administrativa.

## User Scenarios & Testing

### User Story 1 - Acceso cercano y comprensible (Priority: P1)

El visitante reconoce al HRA, encuentra registro e inicio de sesión y completa los formularios existentes con una presentación clara y consistente.

**Why this priority**: El acceso es la entrada a todos los trámites.
**Independent Test**: Navegar por bienvenida, registro, verificación, recuperación y MFA con respuestas sintéticas controladas.
**Acceptance Scenarios**:
1. **Given** un visitante, **When** abre inicio, **Then** ve identidad HRA, acciones de acceso y una ilustración 3D local sin datos inventados de atención.
2. **Given** registro con consulta opcional habilitada, **When** revisa el formulario, **Then** identifica consentimiento, protección anti-bot, resultado informativo y alternativa manual, conservando los contratos actuales.
3. **Given** verificación o recuperación por enlace, **When** abre un token en la URL, **Then** el flujo existente continúa sin sustituirlo por un código ficticio.

### User Story 2 - Atención del paciente (Priority: P1)

El paciente consulta sus próximas citas y referencias, busca disponibilidad, confirma su reserva y accede al ticket usando los servicios existentes.

**Why this priority**: Es el recorrido principal del producto.
**Independent Test**: Fixture sintética de paciente, cita y referencia en escritorio y móvil.
**Acceptance Scenarios**:
1. **Given** un paciente vinculado, **When** abre su portal, **Then** la próxima atención y sus acciones se distinguen de perfil y preferencias secundarias.
2. **Given** disponibilidad publicada, **When** elige cupo, **Then** se conserva la revisión y confirmación explícita antes de reservar.
3. **Given** listas vacías o error de servicio, **When** consulta, **Then** recibe un estado legible con la acción aplicable, sin citas o métricas ficticias añadidas por presentación.

### User Story 3 - Operación por rol (Priority: P1)

Admisión y seguridad usan todas sus interfaces actuales con navegación agrupada, filtros, formularios y tablas coherentes.

**Why this priority**: Unifica la operación sin alterar autorizaciones.
**Independent Test**: Sesiones sintéticas PACIENTE, ADMISION_HRA y ADMIN_SEGURIDAD; comprobar navegación y rutas permitidas.
**Acceptance Scenarios**:
1. **Given** un rol autenticado, **When** abre navegación, **Then** encuentra solo entradas permitidas por roles y capacidades actuales; seguridad puede encontrar cuentas, auditoría y recuperación MFA.
2. **Given** una pantalla operativa, **When** filtra, consulta o realiza una acción, **Then** conserva los controles, permisos, motivos y confirmaciones existentes.

### User Story 4 - Uso móvil y accesible (Priority: P1)

La interfaz funciona desde 320 px con teclado, foco visible, movimiento reducido y estados explícitos.

**Why this priority**: Pacientes y personal deben poder completar tareas desde distintos dispositivos.
**Independent Test**: Reflujo a 320, 390, 768 y 1440 px, axe, teclado y preferencias de movimiento.
**Acceptance Scenarios**:
1. **Given** móvil, **When** abre un menú o tabla, **Then** no se pierde contenido fuera de la ventana ni queda oculto por barras fijas.
2. **Given** reducción de movimiento, **When** navega, **Then** el contenido 3D decorativo permanece estático y funcional.

### Edge Cases

Sesión expirada, MFA pendiente, rol incorrecto, cupo ocupado, vínculo hospitalario ausente, consentimiento revocado, servicio externo caído, token inválido y textos administrativos largos conservan sus controles y mensajes actuales.

## Requirements

### Functional Requirements

- **FR-001**: Aplicar paleta petróleo/salvia/marfil y tipografía coherente a todas las rutas existentes.
- **FR-002**: Incorporar arte 3D local y decorativo; no depender de enlaces temporales de Stitch.
- **FR-003**: Conservar operaciones, validaciones, confirmaciones, estado y contratos de SPEC-001 a SPEC-012.
- **FR-004**: Presentar acceso mediante correo y contraseña, y verificación/recuperación por token existente.
- **FR-005**: Presentar las opciones de DNI/Turnstile únicamente cuando la configuración existente las habilite; no habilitar integraciones externas desde este cambio.
- **FR-006**: Mantener navegación por rol y capacidad, con acceso a las vistas existentes de cuentas, auditoría y MFA.
- **FR-007**: Adaptar formularios, listas, tablas, tickets y asistente a escritorio y móvil.
- **FR-008**: Conservar indicación de datos sintéticos y SIS simulado; no emitir diagnósticos, simular cobros ni incorporar operaciones de otros hospitales.
- **FR-009**: Respetar foco, etiquetas, anuncios de estado, contraste AA y reducción de movimiento.
- **FR-010**: Servir imágenes y fuentes localmente, sin ampliar la política de seguridad del despliegue.

### Key Entities

No se crean entidades persistentes. Se presentan las proyecciones ya autorizadas de cuenta, registro hospitalario, cita, ticket, referencia, programación, notificación, auditoría y capacidades.

## Success Criteria

### Measurable Outcomes

- **SC-001**: Todas las rutas actuales reciben el sistema visual y siguen siendo navegables.
- **SC-002**: Cero desbordamientos del documento a 320, 390, 768 y 1440 px en las vistas representativas verificadas.
- **SC-003**: Cero infracciones automatizadas de accesibilidad en las vistas representativas verificadas, sin afirmar certificación completa.
- **SC-004**: Registro, reserva y navegación por rol conservan los escenarios existentes ejecutables; ninguna prueba realiza consultas externas reales por este cambio.
- **SC-005**: Compilación, tipado y controles de calidad pertinentes pasan; se informa cualquier límite real de validación.

## Assumptions

- La solicitud actual autoriza la implementación del diseño ya elegido y la especificación de este incremento.
- Se parte de main y se incorpora por avance rápido la rama de despliegue vigente para conservar sus artefactos.
- La contradicción preexistente entre modos reales y constitución no se amplía: esta especificación solo cambia presentación, usa pruebas sintéticas y no activa proveedores.
- AWS, SSM, Cloudflare y secretos continúan operándose con las herramientas actuales, sin crear paneles públicos nuevos de infraestructura.
- Referencia visual: https://stitch.withgoogle.com/projects/7908449595567017589. Las láminas de componentes se implementan como componentes reutilizables, no como nuevas funciones de negocio.
