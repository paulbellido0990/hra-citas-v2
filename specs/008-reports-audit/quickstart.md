# Quickstart de validación futura · SPEC-008

Esta guía describe la validación después de Implement. Consulte [contrato](contracts/reports-openapi.json), [modelo](data-model.md) y [plan](plan.md). En Plan se valida documentación, sin ejecutar los recorridos siguientes.

## Laboratorio en Windows/PowerShell

Usar Node 24+, PostgreSQL 16 y los recursos de prueba aislados del repositorio. Preparar una base nueva con nombre de prueba local exclusivo, usuario sintético y acceso limitado. Confirmar el nombre, host y puerto de TEST mediante el inventario del laboratorio antes de ejecutar migraciones o sembrar. Configurar DATABASE_URL y las demás variables desde .env.example con valores locales de prueba. La captura de autenticación puede usar el transporte sintético habitual del laboratorio. El correo operativo administrativo sigue fuera de alcance.

En la raíz, tras Implement:

```powershell
npm.cmd ci
npm.cmd run db:generate
npm.cmd run db:migrate
npm.cmd run db:seed:synthetic
npm.cmd run lint
npm.cmd run typecheck
npm.cmd run build
npm.cmd test
npm.cmd run test:e2e
```

Para recorridos manuales, iniciar en terminales distintas `npm.cmd run dev --workspace @hra/api` y `npm.cmd run dev --workspace @hra/web` usando el mismo entorno TEST. Usar el bootstrap sintético de SPEC-001 para el gestor, completar MFA y conceder las acciones desde la administración de cuentas. Usar al menos un operador de reportes, uno de diagnóstico, un fiscalizador y cuentas sintéticas de control sin permisos o sin MFA. Registrar resultados con correlación y guardar evidencia exclusivamente sintética.

## Estrategia TDD y evidencia

Primero comprobar RED real con Vitest/Supertest y PostgreSQL para cada comportamiento nuevo. Comprobar GREEN con la implementación mínima y rerun de regresiones afectadas. Los cálculos de fechas, neutralización CSV, verificación del sello, clasificación y percentiles admiten unitarias puras. Las fronteras de permisos, transacciones, locks, FK, evidencia y recuperación requieren PostgreSQL real. Validar respuestas y esquemas OpenAPI con Ajv y las convenciones existentes. Playwright cubre la navegación, el artefacto descargado y WCAG junto a revisión humana. Coordinar carreras con barreras y estado de locks, no con esperas arbitrarias. Conservar semilla, oráculo, tiempo controlado, resultado y correlación por caso. El equipo de evaluación podrá contrastarlos con los criterios de [plan.md](plan.md).

## A. Citas, cancelaciones y capacidad

Preparar cuatro citas distintas en los cuatro estados, una por estado, para un día/especialidad. Marcar dos como modalidad SIS, incluida la cancelada. En la cohorte total se esperan 4 citas y 25 % de cancelación. Seleccionar CONFIRMED conserva 1/4, con un solo elemento en la distribución visible. Filtrar SIS cambia la tasa a 1/2. Separar capacidad con cuatro cupos elegibles futuros, dos ocupados, un cupo futuro ocupado pero excluido por afectación y otro exactamente al inicio. Se esperan D=4, O=2, libres=2, 50 % y una ocupación futura fuera de D. Cambiar estado o modalidad conserva todos esos valores. Un rango de cero capacidad produce null. El oráculo lee asignaciones y estados con SELECT independientes y comprueba cupos comparando contra el inventario de fixtures y la política sembrada. Evitar invocar el repositorio de reportes para construir el esperado.

Consolidar dos reprogramaciones de una cita ordinaria con destinos de distinta especialidad y repetir una solicitud idempotente. El oráculo SQL agrupa AppointmentEvent por recorded_at y especialidad de su asignación de destino y obtiene dos eventos únicos. El tablero de citas solo cuenta la última asignación. Repetir justo en el límite civil de Lima. Durante el reporte cambiar cita/agenda desde otra conexión a mitad de lectura. Las cifras deben pertenecer a una sola versión observable y ninguna consulta provoca eventos de negocio. Probar rango demasiado largo, catálogo ajeno, exceso de volumen y timeout. Deben producir errores, no cero.

## B. Referencias y coherencia

Preparar referencias en los seis estados y comprobar distribución contra las filas persistidas de la cohorte por recepción. Agregar una aceptada sin cita, una pendiente, una negativa y una con cita cancelada y reemplazo confirmado. Para esta última verificar una referencia programada, dos citas históricas y una referencia con cita activa. Aislar el caso de recibo incompatible de la suite SPEC-005. Su estado durable puede ser COMMITTED y debe quedar fuera de éxitos. Contar los intentos con SELECT independiente y cruzar recibo, primera asignación, ticket y vínculo conocidos de fixture. Comprobar que la consulta no toca estados, conciliaciones ni reservas. Consultar una cohorte de una unidad con permisos y revisar proyección y CSV por ausencia de identificadores o enlace a expedientes.

## C. Exportación

Consultar una familia con lectura y exportación activas. Guardar cifras, filtros y corte de la pantalla. Cambiar el dominio desde otra sesión y descargar el CSV original. Comparar cada valor del archivo con el resultado de la revisión y su longitud/digest. Alterar el sello, cambiar de familia, sesión o cuenta, expirar reloj controlado, rotar clave, revocar o reconceder permisos y comprobar rechazo conforme al contrato. Repetir dos descargas válidas antes de expirar y verificar evidencia independiente. Probar caracteres de delimitación, CRLF, comillas y prefijos de fórmula en las pruebas de codificación. Usar prueba de transferencia truncada y digest incorrecto para confirmar que la interfaz no ofrece archivo. Ante rollback de auditoría no hay respuesta de éxito ni bytes CSV. Inspeccionar archivos, nombre y metadatos por ausencia de PII, sellos e identificadores privados.

## D. Autorización, revocación y auditoría

Con una matriz de roles/acciones, comprobar lectura sin exportación, ausencia de acceso por rol solo, sesión sin MFA, cuenta inactiva, aislamiento de ámbitos, diagnóstico independiente y ausencia de privilegios operativos extra. Probar autoconcesión rechazada, gestión idempotente y rollback de concesión. Sincronizar dos conexiones para que cada orden de revocación/lectura y revocación/exportación ocurra. Si gana la revocación, no se entrega el resultado protegido. Si gana la operación, existe evidencia confirmada antes de la entrega. Repetir para cambio de rol, sesión y concesión y para expiración durante espera. Validar la selección y paginación de auditoría con eventos de referencias y notificaciones de prueba. Verificar proyección mínima, correlación, filtros, inmutabilidad y denegaciones. Correlacionar el intento con la evidencia, sin almacenar criterios privados.

## E. Señales, fallos y diagnóstico

Consultar `Invoke-RestMethod http://127.0.0.1:4000/health` y `Invoke-RestMethod http://127.0.0.1:4000/ready`. En laboratorio aislado interrumpir solo PostgreSQL de TEST, medir el tiempo total de la comprobación e inspeccionar 503 mínimo. Health conserva 200 y su cuerpo. Restablecer PostgreSQL y verificar readiness 200. Con integración real repetir con pool saturado, conexión lenta, sonda interrumpida, lease tardío y SQL bloqueado mediante fixture de prueba. Instrumentar checkout y release con barreras y comprobar cierre o liberación única de cada cliente, inclusive si la adquisición o una respuesta llegan tarde. Validar cancelación efectiva con statement_timeout y terminación del transporte mediante release destructivo. Comprobar pool y conexiones PostgreSQL tras cada prueba y repetir las suites SPEC-001–007 que usan el pool compartido. Deben volver a progresar las solicitudes de negocio sin clientes, timers o listeners retenidos.

Provocar éxitos, conflictos y rechazos esperados y un fallo técnico autorizado en fixture. Calcular tasas y rangos p50/p95 con datos de tiempo controlados e independientes. Comprobar reinicio, frontera de ventana, límite de 128 series y 32 MiB, censura y saturación. Consultar el registro del app ensamblado y comparar su cardinalidad con R5. Comprobar 129 series como error de configuración, rutas variables en una reserva fija, ningún doble conteo de close/finish y exclusión de desconexión antes de finish. Inspeccionar logs y respuestas mediante sentinelas sintéticos de datos personales, parámetros y errores. Comprobar que esos valores no aparecen y que se conserva correlation_id válido.

## F. Interfaz y accesibilidad

Recorrer ambos tableros, catálogos de filtros, descarga, diagnóstico y auditoría por teclado en escritorio y 360 CSS px. Revisar el reflujo a 320 CSS px, foco tras consultas, etiquetas y errores vinculados, estados anunciados y equivalencia textual de indicadores. Cubrir carga, vacío, no aplicable y degradación visible. Confirmar que una revocación entre consulta y descarga limpia la pantalla y los datos mantenidos por la interfaz. Ejecutar Playwright y axe y completar revisión humana de teclado y lectura de estados. Archivar las evidencias con los IDs de aceptación correspondientes.
