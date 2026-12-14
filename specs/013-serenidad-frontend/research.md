# Decisiones de presentación

- **Decision**: React/Tailwind existentes y CSS semántico compartido. **Rationale**: conserva handlers y validación. **Alternatives**: copiar HTML estático rompería conexión con API y permisos.
- **Decision**: Arte 3D prerenderizado de Stitch alojado localmente. **Rationale**: conserva diseño y CSP sin enlaces firmados. **Alternatives**: WebGL añade coste y movimiento sin utilidad en trámites.
- **Decision**: Fuentes locales con fallback del sistema. **Rationale**: evita conexiones del navegador a terceros.
- **Decision**: Mantener registro, enlaces por token, DNI y Turnstile existentes. **Rationale**: la interfaz refleja configuración sin activar proveedores.
- **Decision**: Pruebas de navegador sintéticas y regresión existente cuando el laboratorio esté disponible. **Rationale**: verifica presentación sin datos reales ni llamadas externas.
