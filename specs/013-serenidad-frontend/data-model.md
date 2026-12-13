# Modelo de presentación

No hay entidades persistentes nuevas. Campos y restricciones de negocio siguen definidos en SPEC-001..012 y sus contratos.

- `NavigationItem`: ruta, etiqueta, icono y grupo. Visibilidad derivada de sesión, rol, MFA y capacidades actuales.
- `RoutePresentation`: sección y orientación administrativa; sin datos privados, métricas ni permisos nuevos.
- `JourneyStep`: etiqueta y estado de presentación para disponibilidad, revisión y ticket; no determina autorización ni resultado de reserva.

Las proyecciones de paciente, cita y referencia provienen de las APIs actuales. No se inventa contenido para rellenar estados vacíos.
