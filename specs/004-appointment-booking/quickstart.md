# Quickstart — Validación prevista de SPEC-004

[Especificación](spec.md) · [Plan](plan.md) · [Contrato](contracts/appointments-openapi.yaml)

## Preparación aislada

- Crear base TEST nueva con guardas de destino local, identidad y prefijo.
  Aplicar en orden las cuatro migraciones integradas y las futuras migraciones
  aditivas. Repetir sobre una copia sintética poblada de SPEC-001–003 y
  comparar filas, privilegios, UUID de cupos, checksums y resultados
  de la doble siembra. No apunte comandos a desarrollo.
- Crear pacientes distintos, titular de referencia para negativo, Admisión
  con y sin permiso y MFA y ADMIN_SEGURIDAD. Cargar condiciones sintéticas
  favorables, vencidas, ausentes y desfavorables por modalidad. Crear agenda
  única elegible y distintos cupos cuando corresponda. Reusar login y
  sesión reales. No persistir cookies, credenciales ni datos privados en evidencias.

## Escenarios de aceptación

| Escenario | Comprobación | Evidencia prevista |
| --- | --- | --- |
| A. Reserva y modalidades | Reserva propia, SIS y particular. Ausente/vencido, referido deshabilitado, falta de vínculo y cancelación de permiso antes de confirmar. Ticket consistente y consulta posterior sin el cupo. | AC-001–AC-008, SC-001–SC-003 |
| B. Trámite asistido y privacidad | Emisión propia, aceptación por destinatario con MFA, negativa con otro actor o trámite ajeno, retiro, vencimiento, destino distinto y replay autorizado. Historia y ticket propios, denegación uniforme de acceso ajeno. | AC-006, AC-009–AC-012, AC-018, SC-006 |
| C. Ciclo de vida | Cancelar y mover antes del inicio, rechazo desde el inicio, pérdida de destino y fallo de auditoría. Comprobar identidad, historial, ocupación, ticket y reoferta condicionada. | AC-013–AC-016, SC-004 |
| D. Afectación y resultados | Forzar ambos órdenes de reserva frente a bloqueo/retiro/cambio. Vencer política sin escritura, renovar antes del barrido, reiniciar y comprobar deduplicación. Atención desde inicio y no asistencia desde fin, negativas y carrera. | AC-017–AC-023, SC-005 |
| E. Concurrencia, integridad y regresión | Carreras por especialidad/fecha, solapamientos, cambio de destino, retiro de permisos, 100 solicitudes HTTP/k6, contraste SQL, 49 operaciones previas y nuevas. | P05, SC-002, SC-006, SC-008 |
| F. Accesibilidad | Recorrer A–D por teclado donde correspondan acciones de UI. Revisar inicio, vacío, conflicto, error, éxito, ticket e incidencia con axe-core y manualmente con lector, foco, contraste y reflujo a 320 CSS px y escritorio. | AC-024–AC-026, SC-007 |

## Precisiones H01–H04

- Probar inicio y fin exactos, instantes inmediatamente anteriores y
  posteriores, cita atendible fuera de la oferta, y causas activas.
- Restaurar la condición del cupo sin cerrar la incidencia. Resolver
  manualmente con conformidad específica y verificar identidad persistida.
  Rechazar versión desactualizada, incidencia de más o de menos, causa
  activa, fecha de inicio alcanzada y autorización retirada o consumida.
- Desde la vista de Admisión seleccionar una cita permitida, registrar
  atención o no asistencia y comprobar ausencia de agendas ajenas.
- Forzar ambos órdenes de llegada con la barrera SQL. Verificar revocación
  antes de resolver, rollback con conformidad sin consumir, y cero deadlocks.

## Contienda física de 100 solicitudes

1. Aprovisionar 100 pacientes y 100 registros/vínculos distintos, modalidad
   elegible para cada uno, sin citas activas y sobre un único cupo válido.
   Abrir sesiones reales y obtener pares independientes de cookie/CSRF antes
   de arrancar la carrera. Usar una clave de idempotencia única por paciente.
2. Tomar el bloqueo HRA desde un cliente de control. Desde un proceso separado,
   k6 lanza un solo lote HTTP con 100 solicitudes. Configurar `batch=100` y
   `batchPerHost=100`, con timeout TEST y admisión del servidor/pool
   documentados. Usar cookie jar independiente por solicitud. Registrar plazos
   para espera del pool, adquisición e interacción Prisma, HTTP y barrera.
   Una cola de admisión de 100 solicitudes no requiere 100 conexiones SQL.
   Un contenedor o binario aislado ejecuta k6 con versión/digest
   registrados. La API y PostgreSQL son reales.
3. Acreditar llegada de las 100 operaciones únicas antes de liberar la barrera
   mediante trazas de entrada sintéticas y espera de al menos dos transacciones
   en `pg_blocking_pids`. Registrar tamaño de pool, tiempo de espera y
   parámetros del entorno. Si falta una solicitud, falla un fixture o no se
   observa contienda física, invalidar la corrida. No sustituir solicitudes
   perdidas ni efectuar reintentos en el lote.
4. Exigir exactamente un 201, 99 respuestas 409 con código `SLOT_UNAVAILABLE`
   y cero errores inesperados. Comparar el ganador con una única ocupación,
   cita confirmada, asignación y ticket vigente, con auditoría de éxito.
   Verificar que los 99 cuerpos pasan el esquema, no contienen datos del
   ganador y no se generaron efectos secundarios duplicados.
5. Verificar oferta y total por HTTP tras el commit. Registrar resultados
   agregados, p95 medido, SQL sanitizado y SHA de la revisión. Separar tiempo
   de barrera y ejecución normal. Cerrar el destino TEST conforme al arnés.

## Verificación de cierre futura

Ejecutar pruebas RED/GREEN por incremento y finalmente lint, tipos, build,
pruebas backend y E2E, `scripts/dev/verify-spec001.ps1`, SPEC-002 A–E,
SPEC-003 A–F, pruebas físicas y k6. Comparar códigos, cabeceras, cuerpos,
estados y regresión de 18 + 14 + 17 operaciones existentes. Registrar ambiente,
browser y lector con sus versiones, dimensiones, hallazgos y remedios. La
revisión humana es una condición de SC-007 y queda pendiente hasta realizarla.
Todas las pruebas de esta guía están previstas.

Comandos previstos una vez implementado el arnés. El archivo de escenario solo
acepta el perfil TEST acreditado y se ejecuta dentro de la red aislada.

```powershell
npm run test --workspace apps/api
npm run test:e2e
powershell -NoProfile -File scripts/dev/verify-spec001.ps1
k6 run apps/api/tests/load/appointment-single-slot.k6.js
git diff --check
```
