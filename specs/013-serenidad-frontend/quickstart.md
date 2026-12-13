# Validación Serenidad

Desde raíz con Node y dependencias existentes:

```powershell
npm.cmd run typecheck
npm.cmd run build
npm.cmd run lint
npm.cmd run test:e2e --workspace apps/web -- serenidad.spec.ts
```

Pruebas de presentación con respuestas sintéticas, sin proveedores externos: bienvenida, acceso, registro con Turnstile simulado, recuperación por token, navegación por rol, vistas a 320/390/768/1440 px, imágenes locales y axe. Regresión integrada existente requiere PostgreSQL/Redis/Mailpit del laboratorio; nunca apuntar a producción.

Revisión manual: `npm.cmd run dev --workspace apps/web`, luego http://127.0.0.1:5173. Reducir movimiento desactiva animación decorativa. Tablas conservan columnas dentro de región desplazable; documento sin desbordamiento horizontal. Evidencia efectiva y límites en `tasks.md`.
