# Specification Quality Checklist: Portal integral del paciente del HRA y acceso asistido

**Purpose**: Validar la completitud y calidad documental de `SPEC-006` antes de proceder a `/speckit-clarify` y, posteriormente, a `/speckit-plan`.

**Created**: 2026-11-30 (America/Lima)

**Feature**: [SPEC-006](../spec.md)

**Review Ownership**: Las marcas reflejan la validación documental al cierre de Specify y quedan disponibles para auditoría externa previa a Clarify.

**Marker Semantics**: Cada marca acredita calidad documental de la especificación, no implementación ni ejecución de pruebas.

## Content Quality

- [x] Sin detalles de implementación (lenguajes, frameworks, APIs técnicas ni esquemas de persistencia).
- [x] Centrada en valor para el paciente, personal autorizado del HRA y necesidades administrativas del dominio.
- [x] Escrita para partes interesadas no técnicas.
- [x] Todas las secciones obligatorias completadas.

## Requirement Completeness

- [ ] No quedan marcadores `[NEEDS CLARIFICATION]` (existen 3 marcadores acotados en `FR-003`, `FR-007` y `FR-009` reservados para `/speckit-clarify`).
- [ ] Todos los requisitos son completamente verificables y sin ambigüedades materiales (pendiente ratificar en `/speckit-clarify` las 3 decisiones sobre vinculación desde cuenta sin vínculo, mutabilidad de identificadores en corrección controlada y canal de contacto para opt-in).
- [x] Los criterios de éxito son medibles (`SC-001`–`SC-007`).
- [x] Los criterios de éxito son independientes de tecnología (sin detalles de implementación).
- [x] Todos los escenarios de aceptación están definidos (`AC-001`–`AC-021`).
- [x] Casos límite y escenarios negativos identificados.
- [x] Alcance claramente delimitado (reutilización de `SPEC-001`–`SPEC-005`, frontera con `SPEC-011` y `SPEC-007`, exclusiones explícitas).
- [x] Dependencias, fuentes consultadas y supuestos identificados con precisión.

## Feature Readiness

- [x] Todos los requisitos funcionales (`FR-001`–`FR-014`) tienen criterios de aceptación trazados.
- [x] Las historias de usuario (`US1`–`US6`) cubren los recorridos primarios y `E2E-01`–`E2E-03`.
- [x] La funcionalidad define resultados medibles vinculados a criterios de éxito.
- [x] No se filtran detalles de implementación en la especificación.

## Notes

- **Resultado de Specify**: **14/16** criterios aprobados; los 2 criterios pendientes corresponden exclusivamente a los 3 marcadores `[NEEDS CLARIFICATION]` autorizados (máximo 3):
  1. `FR-003`: manejo de cuentas digitales verificadas sin vínculo hospitalario (guía informativa exclusiva vs solicitud no vinculante de vinculación y/o alta + vínculo guiado por `ADMISION_HRA`).
  2. `FR-007`: alcance exacto de campos corregibles en `RF-013` (inmutabilidad vs corrección controlada del DNI sintético y/o código de historia HRA).
  3. `FR-009`: canal aplicable al consentimiento opt-in de notificaciones (`RF-015`: solo correo sintético verificado de `SPEC-001` vs canal sintético adicional sujeto a verificación).
- Trazabilidad completa verificada para `RF-009`–`RF-015`, `RF-034`, `E2E-01`–`E2E-03` y la separación entre `SPEC-001`, `SPEC-004`/`SPEC-005`, `SPEC-006`, `SPEC-007` y `SPEC-011`.
- **Dictamen**: Lista para auditoría externa y paso a `/speckit-clarify`; no debe avanzarse a `/speckit-plan` hasta resolver los 3 marcadores pendientes.
