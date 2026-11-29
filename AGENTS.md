# Instrucciones Compartidas de Desarrollo (AGENTS.md)

Guía operativa para agentes y colaboradores que trabajen en este repositorio.
No reemplaza ni duplica las reglas definidas en la constitución del proyecto.

## 1. Fuentes de autoridad

- Consultar y respetar siempre `.specify/memory/constitution.md` antes de planificar,
  editar o validar cualquier cambio.
- Consultar y mantener coherencia con los artefactos vigentes de Spec Kit y sus criterios
  de aceptación aprobados antes de intervenir código o documentación.
- Utilizar las skills nativas de Spec Kit ubicadas en `.agents/skills/` cuando la tarea
  corresponda a su flujo.

## 2. Alcance y disciplina de trabajo

- Trabajar un commit lógico autorizado o una secuencia autorizada de commits lógicos
  dentro de una especificación aprobada, sin mezclar cambios ni ampliar el alcance ni
  alterar los criterios de aceptación vigentes.
- Registrar cada incremento en commits individuales, atómicos, trazables y conformes a
  Conventional Commits.
- Evitar documentación redundante, sobreingeniería, refactorizaciones oportunistas y
  cambios no solicitados.
- No crear archivos adicionales ni introducir requisitos técnicos fuera de la
  instrucción autorizada y los artefactos vigentes.

## 3. Ejecución, verificación y autocorrección

- Cuando se autorice una especificación o secuencia de tareas, ejecutarlas de forma
  autónoma en orden de dependencia, verificando y autocorrigiendo cada incremento dentro
  de la misma ejecución antes de confirmarlo.
- Ejecutar las pruebas y comprobaciones pertinentes al tipo de cambio y a la etapa del
  proyecto.
- Detener la ejecución únicamente ante bloqueos reales, contradicciones normativas o
  decisiones que excedan el alcance autorizado.
- Comunicar siempre resultados reales; nunca reportar como aprobada una verificación o
  prueba no ejecutada o fallida.

## 4. Ramas y publicación

- Trabajar en una rama dedicada creada desde `main`, salvo indicación explícita.
- Confirmar cada incremento en su commit lógico individual y publicar la rama de trabajo
  en el remoto al concluir el cambio o la especificación autorizada.
- No integrar, fusionar ni empujar cambios directamente en `main` sin autorización humana
  expresa.

## 5. Reporte al finalizar

Al concluir cada ejecución, informar de forma breve y verificable:

1. **Commits**: hash y mensaje de cada commit individual realizado.
2. **Tareas completadas**: identificadores o alcance efectivamente completado.
3. **Archivos modificados**: lista exacta de archivos creados, editados o eliminados.
4. **Verificaciones**: comprobaciones o pruebas ejecutadas y sus resultados reales.
5. **Riesgos residuales y bloqueos reales**: riesgos pendientes e impedimentos
   encontrados, o confirmación explícita de ausencia de bloqueos.
