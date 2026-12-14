# Contrato UI de Serenidad

- Rutas de `apps/web/src/app/App.tsx` conservan URL, rol, handlers y contratos actuales.
- Conservar `#main-content`, enlace de salto, foco al cambiar ruta, navegación `Navegación principal` y botón con `aria-controls="app-navigation"`.
- Navegación según sesión y permisos; no habilitar visualmente paneles sensibles sin autorización.
- Registro conserva `/auth/registration-config`, `/auth/register/dni-lookup`, `/auth/register` y consentimiento. No crear configuración de secretos en frontend.
- Verificación/recuperación conservan `token`; acceso conserva correo/contraseña; MFA mantiene SPEC-001.
- Reserva conserva confirmación humana e idempotencia. Ticket conserva fuente autoritativa y vigencia; sin pago o QR inventado.
- Estilos comunes incluyen foco, controles, feedback, tablas desplazables y estados vacíos. Arte decorativo con alt vacío y movimiento reducido.
- Payloads definidos en contratos SPEC-001..012, sin modificaciones.
