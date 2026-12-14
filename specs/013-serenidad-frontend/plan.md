# Implementation Plan: Serenidad HRA

**Branch**: `013-serenidad-frontend` | **Date**: 2026-12-13 | **Spec**: [spec.md](spec.md)

## Summary

Implementar la dirección visual de Stitch sobre todas las interfaces React existentes. Sistema de diseño local, navegación por rol, bienvenida con arte 3D, composición de acceso, portal y pasos de reserva. Aplicación transversal a formularios, listas, tablas, reportes y asistente conservando lógica de negocio.

## Technical Context

**Language/Version**: TypeScript, React 19.
**Primary Dependencies**: React Router y Tailwind 4 existentes; sin biblioteca nueva de UI o WebGL.
**Storage**: Ningún cambio. Datos actuales de Express.
**Testing**: TypeScript, ESLint/Prettier, Vite, Playwright y axe existentes.
**Target Platform**: Navegadores actuales; escritorio y móvil desde 320 px.
**Project Type**: Aplicación web.
**Performance Goals**: Arte 3D prerenderizado local optimizado, sin motor 3D ni fuentes remotas en ejecución.
**Constraints**: CSP actual, roles/capacidades, contratos y confirmaciones existentes; pruebas sintéticas.
**Scale/Scope**: Todas las rutas actuales de App.tsx y familias de componentes.

## Constitution Check

PASS antes y después del diseño: alcance administrativo HRA; Express conserva autoridad; ninguna entidad, endpoint, secreto o integración activada. Se preservan constitución y artefactos SPEC-001..012. La solicitud autoriza presentación de integraciones existentes, no ampliar modos reales. Desarrollo por especificación, commits individuales, pruebas proporcionales y sin despliegue en producción.

## Project Structure

```text
apps/web/public/art/             arte 3D local de Stitch
apps/web/public/fonts/           tipografías locales con licencia
apps/web/src/shared/ui/          componentes de presentación
apps/web/src/app/                layout, navegación y bienvenida
apps/web/src/features/           interfaces y lógica existente
apps/web/src/index.css           tokens y estilos compartidos
apps/web/tests/e2e/              regresión y vistas representativas
specs/013-serenidad-frontend/     especificación y evidencia
```

**Structure Decision**: Conservar módulos actuales. Tokens y clases semánticas compartidas cubren pantallas sin duplicar contratos ni copiar HTML estático.

## Complexity Tracking

Sin nuevas excepciones. No se necesita investigación delegada: tecnología, contratos y decisiones ya están disponibles en repositorio y conversación.
