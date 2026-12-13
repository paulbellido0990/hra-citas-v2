# Tasks: Frontend Serenidad HRA

**Input**: spec.md, plan.md, research.md, data-model.md y contracts/ui-contract.md.

## Phase 1: Setup

- [x] T001 Registrar especificación y contratos en `specs/013-serenidad-frontend/`, rama desde main e integraciones vigentes.

## Phase 2: Foundational

- [ ] T002 Incorporar arte de Stitch y fuentes locales en `apps/web/public/art/` y `apps/web/public/fonts/`.
- [ ] T003 Implementar tokens y componentes reutilizables en `apps/web/src/index.css` y `apps/web/src/shared/ui/`.

## Phase 3: US1 Acceso

- [ ] T004 [US1] Implementar bienvenida, composición de acceso y formularios actuales en `apps/web/src/app/` y `apps/web/src/features/auth/`, manteniendo DNI/Turnstile y tokens.

## Phase 4: US2 Paciente

- [ ] T005 [US2] Adaptar portal, disponibilidad, reserva, ticket, perfil y referencias en `apps/web/src/features/`, preservando contratos y confirmaciones.

## Phase 5: US3 Operación

- [ ] T006 [US3] Implementar navegación por rol/capacidad en `apps/web/src/app/Layout.tsx`; representar `NavigationItem` y `RoutePresentation` de `data-model.md`.
- [ ] T007 [US3] Unificar controles, tablas y superficies de todos los módulos operativos en `apps/web/src/features/` sin cambiar lógica.

## Phase 6: US4 Validación y cierre

- [ ] T008 [US4] Añadir pruebas de vistas, teclado, registro opcional y permisos en `apps/web/tests/e2e/serenidad.spec.ts`.
- [ ] T009 [US4] Verificar tipado, build, lint, pruebas de presentación y regresión disponible; corregir hallazgos y registrar evidencia aquí.
- [ ] T010 Publicar commits de la rama y entregar resumen verificable sin desplegar a producción.

## Dependencies

T001 → T002/T003 → T004 → T005/T006/T007 → T008 → T009 → T010. `JourneyStep` de `data-model.md` se representa en T005. No hay campos persistentes nuevos.

## Parallel Example

Después de T003, acceso y operación podrían verificarse de forma independiente; esta ejecución mantiene cambios secuenciales para evitar conflictos en estilos compartidos.

## Implementation Strategy

Incrementos: especificación; sistema visual y acceso; paciente/operación; validación y evidencia. Cada incremento se registra con un commit lógico. No se alteran criterios durante implementación.

## Evidence

Pendiente de ejecución.
