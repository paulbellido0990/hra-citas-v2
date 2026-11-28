# Instrucciones Compartidas de Desarrollo (AGENTS.md)

Guía operativa para agentes y colaboradores que trabajen en este repositorio.
No reemplaza ni duplica las reglas definidas en la constitución del proyecto.

## 1. Fuentes de autoridad

- Consultar y respetar siempre `.specify/memory/constitution.md` antes de planificar,
  editar o validar cualquier cambio.
- Consultar y mantener coherencia con los artefactos vigentes de Spec Kit antes de
  intervenir código o documentación.
- Utilizar las skills nativas de Spec Kit ubicadas en `.agents/skills/` cuando la tarea
  corresponda a su flujo.

## 2. Alcance y disciplina de trabajo

- Trabajar un único commit lógico autorizado a la vez, sin mezclar cambios ni ampliar
  el alcance aprobado.
- Evitar documentación redundante, sobreingeniería, refactorizaciones oportunistas y
  cambios no solicitados.
- No crear archivos adicionales ni introducir requisitos técnicos fuera de la
  instrucción autorizada y los artefactos vigentes.

## 3. Ejecución, verificación y autocorrección

- Implementar, verificar y autocorregir dentro de la misma ejecución antes de dar por
  concluida la tarea.
- Ejecutar las pruebas y comprobaciones pertinentes al tipo de cambio y a la etapa del
  proyecto.
- Comunicar siempre resultados reales; nunca reportar como aprobada una verificación o
  prueba no ejecutada o fallida.

## 4. Ramas y publicación

- Trabajar en una rama dedicada creada desde `main`, salvo indicación explícita.
- Confirmar el cambio en su commit lógico y publicar la rama de trabajo en el remoto.
- No integrar, fusionar ni empujar cambios directamente en `main` hasta recibir
  autorización expresa.

## 5. Reporte al finalizar

Al concluir cada ejecución, informar de forma breve y verificable:

1. **Commit**: hash y mensaje del commit realizado.
2. **Archivos modificados**: lista exacta de archivos creados, editados o eliminados.
3. **Verificaciones**: comprobaciones o pruebas ejecutadas y sus resultados reales.
4. **Bloqueos reales**: impedimentos encontrados, o confirmación de que no hubo bloqueos.
