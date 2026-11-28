# Constitución de HRA Citas V2

## Principios Fundamentales

### I. Alcance Exclusivo del HRA, Datos Sintéticos y Asistencia Administrativa

Todo diseño, requisito y componente de HRA Citas V2 DEBE limitarse estrictamente al
alcance operativo del HRA: gestión de citas, gestión de referencias recibidas por el
HRA y soporte administrativo. NO DEBE incluir la operación de hospitales remitentes ni
módulos clínicos ajenos a dicho dominio, salvo enmienda constitucional explícita.

Todos los entornos de desarrollo, prueba, demostración y evaluación académica DEBEN
operar exclusivamente con datos sintéticos; NO DEBE incorporarse, almacenarse ni
versionarse información personal o clínica real de pacientes o personal.

Toda capacidad automatizada o asistida DEBE operar únicamente como asistencia
administrativa (orientación de flujo, programación y soporte operativo) y NO DEBE
emitir diagnósticos, prescripciones ni decisiones clínicas automatizadas.

**Justificación**: Acotar el dominio al HRA y sus referencias recibidas evita la
dispersión del alcance, elimina el riesgo de exposición de datos reales sensibles y
mantiene una frontera ética y legal clara frente a la práctica clínica.

### II. Arquitectura de Monolito Modular, Autoridad Única y Evolución Progresiva

El sistema DEBE construirse como un monolito modular con límites de dominio claros,
interfaces internas explícitas y separación limpia entre presentación, lógica de
negocio y persistencia, utilizando PostgreSQL como única fuente de verdad transaccional.

Express DEBE ser la única autoridad de reglas de negocio, autorización y transacciones.
FastAPI y cualquier componente de IA NO DEBEN escribir directamente en PostgreSQL ni
eludir a Express.

La incorporación de caché compartida, servicios auxiliares y balanceo con múltiples
réplicas sin estado DEBE realizarse de forma progresiva mediante incrementos
planificados, preservando en todo momento la compatibilidad operativa.

**Justificación**: Centralizar reglas de negocio, autorización y transacciones en
Express sobre un monolito modular garantiza consistencia y control único de acceso,
mientras la evolución progresiva introduce escalabilidad solo cuando aporta valor
verificable.

### III. Desarrollo Guiado por Especificaciones (SDD) e Incrementos Atómicos

Toda funcionalidad DEBE desarrollarse bajo Desarrollo Guiado por Especificaciones
(SDD) empleando Spec Kit nativo (especificación, clarificación cuando aplique, plan
técnico, lista de tareas e implementación), garantizando alineación previa con esta
constitución antes de escribir código de producción.

La entrega DEBE organizarse en incrementos funcionales verticales, verificables de
forma independiente y capaces de dejar el repositorio siempre en estado válido.

Cada cambio lógico o tarea completada DEBE registrarse mediante commits individuales,
atómicos y trazables con mensajes claros según Conventional Commits, prohibiendo
commits monolíticos que mezclen cambios no relacionados.

**Justificación**: El ciclo SDD nativo previene ambigüedades y retrabajo, mientras los
incrementos funcionales y commits individuales aseguran auditoría limpia, reversión
segura y evidencia continua de avance.

### IV. Seguridad por Diseño, Privacidad e Integridad Transaccional

La seguridad DEBE integrarse desde el diseño aplicando el principio de mínimo
privilegio, control de acceso basado en roles (RBAC), validación estricta de entradas
en cada frontera, manejo seguro de credenciales y prohibición absoluta de secretos en
el repositorio.

Toda cuenta con privilegios administrativos o acceso a operaciones sensibles DEBE
exigir autenticación multifactor (MFA) obligatoria.

La privacidad DEBE resguardarse mediante minimización de datos, ausencia de exposición
de campos sensibles en registros o respuestas de error y auditoría de accesos y
acciones críticas.

Toda operación que modifique estado crítico —en especial reserva, reprogramación,
cancelación de citas y gestión de referencias recibidas— DEBE garantizar integridad
transaccional ACID en PostgreSQL e idempotencia verificable, evitando duplicidades,
condiciones de carrera o efectos secundarios repetidos ante reintentos o múltiples
réplicas.

**Justificación**: En un sistema hospitalario de citas, la consistencia transaccional y
la protección de accesos privilegiados son requisitos críticos que no admiten parches
posteriores.

### V. Simplicidad, Soluciones Maduras y Cero Redundancia Documental

Toda solución técnica DEBE priorizar la simplicidad (YAGNI) y el uso de bibliotecas,
patrones y estándares maduros y ampliamente adoptados; NO DEBE introducirse
complejidad accidental, abstracciones especulativas ni dependencias experimentales sin
justificación explícita y verificable.

Cada conocimiento del proyecto DEBE residir en una única fuente documental autorizada
(constitución para gobernanza, artefactos de Spec Kit para especificaciones, planes y
tareas, y código/contratos para implementación). NO DEBEN crearse documentos
paralelos, resúmenes duplicados ni artefactos redundantes evitables.

**Justificación**: La simplicidad reduce defectos y carga cognitiva, mientras la
eliminación de redundancia documental evita contradicciones y costos innecesarios de
mantenimiento.

### VI. Calidad Verificable, Accesibilidad, CI/CD y Cumplimiento Académico

Toda capacidad ejecutable DEBE respaldarse con pruebas automatizadas reproducibles y
deterministas sobre datos sintéticos, ejecutables de forma consistente tanto en local
como en integración continua.

La interfaz de usuario DEBE cumplir estándares de accesibilidad web alineados con
WCAG 2.2 nivel AA.

Cada requisito, tarea, commit, prueba y artefacto de verificación DEBE mantener
trazabilidad bidireccional, con controles de CI/CD y pruebas aplicados de forma
proporcional al tipo de cambio y a la etapa del proyecto.

El proyecto DEBE asegurar y evidenciar de forma sistemática el cumplimiento íntegro de
los 16 criterios académicos aplicables a HRA Citas V2.

**Justificación**: La reproducibilidad, la accesibilidad WCAG 2.2 AA y la trazabilidad
proporcional a cada etapa convierten la calidad y el cumplimiento académico en
propiedades verificables de forma continua sin frenar fases iniciales.

### VII. Criterios de Aceptación Estables y Revisiones Proporcionales al Riesgo

Los criterios de aceptación de cada incremento DEBEN definirse de forma explícita,
inequívoca y verificable antes de iniciar la implementación y permanecer estables
durante su ejecución; cualquier modificación DEBE formalizarse mediante actualización
previa de la especificación correspondiente.

La profundidad de las revisiones técnicas, de seguridad y de pruebas DEBE ser
proporcional al riesgo del cambio, concentrando los controles más estrictos en áreas
de alto impacto y aplicando validaciones ágiles en cambios de bajo riesgo sin omitir
las verificaciones pertinentes.

**Justificación**: Criterios estables evitan la deriva de alcance y permiten evaluar el
cierre objetivamente, mientras las revisiones proporcionales al riesgo asignan el
esfuerzo de control donde el impacto potencial es mayor.

## Restricciones Tecnológicas

- **Frontend**: React con TypeScript.
- **Backend**: Express con TypeScript organizado como monolito modular, preparado para
  operar en dos réplicas sin estado local compartido.
- **Persistencia**: PostgreSQL como base de datos relacional única.
- **Incorporación progresiva**: Redis (caché, limitación de tasa o coordinación
  compartida), FastAPI (asistencia administrativa auxiliar) y NGINX (proxy inverso y
  balanceador frente a las dos réplicas del backend).

## Flujo de Desarrollo, Revisión y Puertas de Calidad

- **Secuencia operativa**: Todo trabajo se desarrolla en ramas dedicadas desde `main`,
  siguiendo el flujo nativo de Spec Kit y sin integrar en `main` sin revisión previa.
- **Controles de CI y pruebas proporcionales a la etapa y al cambio**:
  - *Cambios documentales o de especificación (y etapas sin código ejecutable)*: Se
    validan formato, coherencia interna, conformidad constitucional y trazabilidad; NO
    DEBEN exigirse compilación, tipado estático ni suites de pruebas inexistentes.
  - *Cambios de código en etapas ejecutables*: Se ejecutan los controles vigentes
    pertinentes al alcance afectado (linting, tipado estático, compilación y pruebas
    reproducibles disponibles), incorporando nuevas puertas de CI conforme evoluciona
    cada incremento.
- **Niveles de revisión por riesgo**:
  - *Alto riesgo* (autenticación, MFA, RBAC, transacciones PostgreSQL, idempotencia,
    frontera Express/FastAPI/IA, balanceo NGINX/réplicas o límites de asistencia
    administrativa): revisión exhaustiva, validación de seguridad y pruebas de regresión
    aplicables.
  - *Riesgo medio* (nuevos flujos funcionales de citas o referencias recibidas, contratos
    API o cambios de esquema): revisión estándar con pruebas unitarias y de integración
    reproducibles.
  - *Bajo riesgo* (documentación, especificaciones o ajustes menores sin impacto
    funcional): revisión ágil verificando claridad, accesibilidad cuando aplique y
    ausencia de redundancia.

## Gobernanza

Esta constitución prevalece sobre cualquier práctica informal, guía secundaria o
decisión técnica ad hoc dentro de HRA Citas V2. Todos los planes, especificaciones,
tareas y revisiones DEBEN verificar el cumplimiento de sus principios; toda complejidad
adicional o excepción puntual DEBE justificarse por escrito, acotarse en alcance y
aprobarse antes de su adopción.

**Procedimiento de enmienda**: Toda modificación a esta constitución DEBE proponerse en
una rama dedicada con justificación explícita, evaluación de impacto sobre los
principios vigentes, actualización del número de versión y de la fecha de última
enmienda, y aprobación explícita previa a su integración.

**Política de versionado semántico (`MAYOR.MENOR.PARCHE`)**:

- `MAYOR`: Eliminación o redefinición incompatible de principios o reglas de
  gobernanza.
- `MENOR`: Incorporación de nuevos principios o secciones, o expansión material de
  requisitos vinculantes.
- `PARCHE`: Aclaraciones editoriales, correcciones tipográficas o refinamientos que no
  alteran el alcance normativo.

**Revisión de cumplimiento**: La conformidad constitucional DEBE comprobarse en cada
planificación técnica, revisión de pull request y evaluación de hitos académicos. Las
plantillas de Spec Kit consumen esta constitución en tiempo de ejecución y NO DEBEN
modificarse fuera de cambios explícitos al marco del proyecto.

**Versión**: 1.0.0 | **Ratificada**: 2026-11-28 | **Última enmienda**: 2026-11-28
