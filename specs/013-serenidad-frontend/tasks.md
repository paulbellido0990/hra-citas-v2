# Tasks: Frontend Serenidad HRA

**Input**: spec.md, plan.md, research.md, data-model.md y contracts/ui-contract.md.

## Phase 1: Setup

- [x] T001 Registrar especificación y contratos en `specs/013-serenidad-frontend/`, rama desde main e integraciones vigentes.

## Phase 2: Foundational

- [x] T002 Incorporar arte de Stitch y fuentes locales en `apps/web/public/art/` y `apps/web/public/fonts/`.
- [x] T003 Implementar tokens y componentes reutilizables en `apps/web/src/index.css` y `apps/web/src/shared/ui/`.

## Phase 3: US1 Acceso

- [x] T004 [US1] Implementar bienvenida, composición de acceso y formularios actuales en `apps/web/src/app/` y `apps/web/src/features/auth/`, manteniendo DNI/Turnstile y tokens.

## Phase 4: US2 Paciente

- [x] T005 [US2] Adaptar portal, disponibilidad, reserva, ticket, perfil y referencias en `apps/web/src/features/`, preservando contratos y confirmaciones.

## Phase 5: US3 Operación

- [x] T006 [US3] Implementar navegación por rol/capacidad en `apps/web/src/app/Layout.tsx`; representar `NavigationItem` y `RoutePresentation` de `data-model.md`.
- [x] T007 [US3] Unificar controles, tablas y superficies de todos los módulos operativos en `apps/web/src/features/` sin cambiar lógica.

## Phase 6: US4 Validación y cierre

- [x] T008 [US4] Añadir pruebas de vistas, teclado, registro opcional y permisos en `apps/web/tests/e2e/serenidad.spec.ts`.
- [x] T009 [US4] Verificar tipado, build, lint, pruebas de presentación y regresión disponible; corregir hallazgos y registrar evidencia aquí.
- [x] T010 Publicar commits de la rama y entregar resumen verificable sin desplegar a producción.

## Dependencies

T001 → T002/T003 → T004 → T005/T006/T007 → T008 → T009 → T010. `JourneyStep` de `data-model.md` se representa en T005. No hay campos persistentes nuevos.

## Parallel Example

Después de T003, acceso y operación podrían verificarse de forma independiente; esta ejecución mantiene cambios secuenciales para evitar conflictos en estilos compartidos.

## Implementation Strategy

Incrementos: especificación; sistema visual y acceso; paciente/operación; validación y evidencia. Cada incremento se registra con un commit lógico. No se alteran criterios durante implementación.

## Evidence

### Incremento visual solicitado: fondo de landing saturado

- [x] T012 Convertir las tres tarjetas de inicio en cinta con avance de 6 segundos, transición suave de 650 ms, controles de pausa/anterior/siguiente, pausa al enfocar/pasar cursor y reducción de movimiento; mejorar escala tipográfica global sin cambiar contratos. Verificación: avance/pausa/ciclo y conservación de foco aprobados con reloj controlado; accesibilidad y reflujo de landing aprobados; tipado de frontend, build, ESLint y Prettier aprobados. Regresión de 25 escenarios: 24 aprobados en ejecución conjunta; uno de foco de reportes falló de forma intermitente y pasó al repetir íntegramente ese módulo (3/3), sin modificar el módulo o su prueba. Capturas de escritorio y móvil revisadas.

- [x] T011 Aplicar fondo esmeralda/turquesa con malla de gradientes, compatible con arte 3D y tarjetas marfil, limitado a inicio; comprobar contraste, reflujo y compilación. Referencia de diseño consultada: https://meshsvg.com/gradients/teal/ (Deep Sea / Tidal Glass). CSS local adaptado a la identidad HRA; no se incorporan imágenes remotas. Verificación: 2/2 pruebas de landing aprobadas (smoke y Serenidad public access), axe/reflujo a 320/390/768/1440 px, build de frontend, ESLint y Prettier aprobados; captura real revisada.

- Checklist de especificación: 8/8 satisfechos antes de implementar.
- Tipado de frontend y pruebas nuevas con configuración aislada: aprobado. Tipado global: aprobado en la repetición final, tras estabilizarse cambios concurrentes ajenos del asistente.
- ESLint y Prettier globales: aprobados en la repetición final.
- Compilación global (API y Vite del frontend): aprobada en la repetición final; aviso de bundle inicial superior a 500 kB, sin error de compilación.
- Playwright: **24/24 aprobadas** en una ejecución conjunta (2.7 minutos), incluyendo `serenidad`, `smoke`, `shell-and-httpclient`, `role-navigation`, programación, citas, referencias, portal, notificaciones, reportes y asistente. Se usaron respuestas controladas y bases de laboratorio sintéticas, sin consultas externas reales.
- Reflujo y axe en vistas representativas a 320/390/768/1440 px; foco al navegar, menú móvil, movimiento reducido, campos, confirmación e idempotencia de reserva y ticket verificados. No se afirma certificación completa WCAG.
- Capturas revisadas de bienvenida y acceso; imágenes 3D y fuentes locales cargadas.
- Se actualizaron selectores obsoletos de pruebas para la bienvenida y los accesos actuales del portal; no se retiraron escenarios ni controles de seguridad.
- Rama publicada y seguimiento confirmado: `origin/013-serenidad-frontend`. No se integró en main ni se desplegó a producción.
- Los cambios concurrentes de backend, voz y lógica de asistente se conservaron fuera de estos commits. Del widget se registra únicamente la clase de presentación del contenedor.
