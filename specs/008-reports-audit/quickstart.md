# Quickstart de validación futura · SPEC-008

Esta guía describe la validación después de Implement. Consulte [contrato](contracts/reports-openapi.json), [modelo](data-model.md) y [plan](plan.md). En Plan se valida documentación, sin ejecutar los recorridos siguientes.

## Laboratorio en Windows/PowerShell

Usar Node 24+, PostgreSQL 16 y los recursos de prueba aislados del repositorio. Preparar una base nueva con nombre de prueba local exclusivo, usuario sintético y acceso limitado. Confirmar el nombre, host y puerto de TEST mediante el inventario del laboratorio antes de ejecutar migraciones o sembrar. Configurar DATABASE_URL y las demás variables desde .env.example con valores locales de prueba. La captura de autenticación puede usar el transporte sintético habitual del laboratorio. El correo operativo administrativo sigue fuera de alcance.

**Fixture real (C1).** Reutilizar el patrón de `apps/web/tests/e2e/spec005-referral-scheduling.spec.ts` y `apps/api/tests/integration/referrals-scheduling-fixture.ts`: base PostgreSQL TEST propiedad de la fixture, con nombre único por prueba/trabajador y destino local permitido. Extender el guard de origen y limpieza de `notification-fixture.ts`. Aplicar las migraciones en esa base y sembrar datos, cuentas y ámbitos sintéticos. Iniciar `createApp` con su propio contexto y `listen(0, '127.0.0.1')`. En el navegador reescribir exclusivamente el origen API configurado mediante `route.continue`, preservando método, ruta, query y cuerpo. Verificar una respuesta identificable del backend y contrastar en PostgreSQL la acción y evidencia por correlación. La reescritura encamina tráfico real. Los fallos de transporte de la descarga se inducen después de obtener una respuesta de la API real. Autenticar roles sintéticos y completar desafío MFA con el flujo real. Comprobar un caso sin MFA y uno tras revocación. Si una regresión necesita un proceso separado, usar el patrón de spawn y entorno explícito de US2.

Proveer `REPORT_SEAL_KEY` según [R3](research.md#r3-exportación). Para desarrollo, generar una clave distinta con `node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"` en terminal local sin compartir salida ni guardarla en Git. En TEST, la fixture inyecta un valor efímero propio y lo propaga solo a sus procesos secundarios. Vite sigue usando el runner vigente. `npm.cmd run test:e2e` invoca la misma fixture localmente y en CI. Las pruebas no dependen de una API iniciada a mano. Revisar concurrencia con dos fixtures distintas y comprobar que sus puertos, bases, cookies/contextos y claves no se comparten.

En `finally`, retirar la regla de redirección del navegador y cerrar contexto/solicitudes. Detener la escucha HTTP y desconectar solicitudes pendientes dentro del límite del arnés. Drenar `drainBackgroundWork`, cerrar conexiones y pool, y eliminar exclusivamente la base TEST creada por esa fixture tras validar identidad y propietario. Aplicar limpieza parcial si falla el arranque y verificar las postcondiciones en pruebas. Los comandos en terminales descritos abajo son solo para validación humana.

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

Consultar cada familia con lectura y exportación activas. Guardar cifras, filtros y corte, cambiar la base desde otra sesión y descargar el CSV original. Comparar cada valor y comprobar longitud/digest. Alterar el sello, cambiar de familia, sesión o cuenta, expirar reloj controlado, rotar clave y revocar o reconceder permisos. Repetir dos descargas válidas y verificar accesos separados. En ambos tableros editar filtros antes de consultar, liberar dos respuestas en orden inverso, inducir error, salir de la página, expirar y revocar. Comprobar que solo el reporte vigente habilita la descarga y que una descarga en curso descartada no produce archivo. Probar fórmulas y delimitadores, transferencia truncada, digest incorrecto, limpieza de objetos URL y rollback de auditoría previo a bytes. Inspeccionar archivos, nombre y metadatos por ausencia de PII, sellos e identificadores privados.

## D. Autorización, revocación y auditoría

Con una matriz de roles/acciones comprobar lectura sin exportación, ausencia de acceso por rol solo, MFA y ámbito, diagnóstico independiente, autoconcesión rechazada, replay y revocación/reconcesión. Sincronizar los dos órdenes de revocación con lectura y descarga. Hacer valer expiración durante espera. Para cada operación de la tabla de [evidencia](data-model.md#evidencia-de-operaciones-protegidas), incluido capabilities vacío y replay histórico, verificar actor, resultado, correlación, variante y campos mínimos. Provocar rollback de la evidencia y comprobar ausencia de entrega protegida. Probar rechazo/fallo y ausencia de éxito inventado. Validar filtros, paginación, inmutabilidad y el catálogo de auditoría con eventos de SPEC-005 y SPEC-007.

**Cierre de reportes.** Con barreras y transporte de prueba, separar saturación, bloqueo, SQL activo, checkout tardío, caída de transporte, rollback bloqueado y commit sin confirmación. Medir plazo de respuesta y, aparte, el cierre local y la terminación observable de la consulta PostgreSQL. Comprobar conteos de release, sesiones pendientes y recuperación con una conexión nueva. Probar 40001/40P01 con rollback confirmado y nueva autorización/corte. Verificar cero replay de commit incierto y trazabilidad por correlación.

## E. Señales, fallos y diagnóstico

Consultar `Invoke-RestMethod http://127.0.0.1:4000/health` y `Invoke-RestMethod http://127.0.0.1:4000/ready`. En laboratorio aislado interrumpir solo PostgreSQL de TEST, medir el tiempo total de la comprobación e inspeccionar 503 mínimo. Health conserva 200 y su cuerpo. Restablecer PostgreSQL y verificar readiness 200. Con integración real repetir con pool saturado, conexión lenta, sonda interrumpida, lease tardío y SQL bloqueado mediante fixture de prueba. Instrumentar checkout y release con barreras y comprobar cierre o liberación única de cada cliente, inclusive si la adquisición o una respuesta llegan tarde. Validar cancelación efectiva con statement_timeout y terminación del transporte mediante release destructivo. Comprobar pool y conexiones PostgreSQL tras cada prueba y repetir las suites SPEC-001–007 que usan el pool compartido. Deben volver a progresar las solicitudes de negocio sin clientes, timers o listeners retenidos.

Provocar éxitos, conflictos y rechazos esperados y un fallo técnico autorizado en fixture. Calcular tasas y rangos p50/p95 con datos de tiempo controlados e independientes. Comprobar reinicio, frontera de ventana, límite de 128 series y 32 MiB, censura y saturación. Consultar el registro del app ensamblado y comparar su cardinalidad con R5. Comprobar 129 series como error de configuración, rutas variables en una reserva fija, ningún doble conteo de close/finish y exclusión de desconexión antes de finish. Inspeccionar logs y respuestas mediante sentinelas sintéticos de datos personales, parámetros y errores. Comprobar que esos valores no aparecen y que se conserva correlation_id válido.

## F. Interfaz y accesibilidad

Recorrer ambos tableros, catálogos de filtros, descarga, diagnóstico y auditoría por teclado en escritorio y 360 CSS px. Revisar el reflujo a 320 CSS px, foco tras consultas, etiquetas y errores vinculados, estados anunciados y equivalencia textual de indicadores. Cubrir carga, vacío, no aplicable y degradación visible. Confirmar que una revocación entre consulta y descarga limpia la pantalla y los datos mantenidos por la interfaz. Ejecutar Playwright y axe y completar revisión humana de teclado y lectura de estados. Archivar las evidencias con los IDs de aceptación correspondientes.
