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
Los escenarios describen las comprobaciones requeridas; los resultados de este corte se registran abajo.

El oráculo inicia el API y una base TEST efímera, genera los participantes sintéticos y cierra sus recursos al terminar. Definir `HRA_K6_BINARY` con la ruta al ejecutable oficial de k6.

```powershell
npm run test --workspace apps/api
npm run test:e2e
powershell -NoProfile -File scripts/dev/verify-spec001.ps1
node --import tsx apps/api/tests/integration/appointments-load-oracle.ts
git diff --check
```


## Evidencia automatizada de implementación

Laboratorio del 29 de noviembre de 2026, hora de Lima. PostgreSQL local en
5433 con bases efímeras `hra_test_appointments_*`, datos sintéticos y
conexiones independientes. Las migraciones históricas 0001–0004 conservaron
sus checksums. Se probaron despliegue limpio, actualización con datos
existentes, doble semilla y las restricciones SQL de cupo, día, solapamiento
e historial. Las regresiones comprobaron el recibo después de 25 horas,
el rollback ante fallo de auditoría y el retiro del permiso durante un
replay bloqueado en PostgreSQL.

| Precisión | Evidencia automatizada |
| --- | --- |
| H01 | La atención se rechaza 1 ms antes del inicio y se admite al inicio. La ausencia se rechaza 1 ms antes del fin y se admite al fin. |
| H02 | Causa activa, otro titular, permiso retirado, fallo de auditoría y límite de inicio. Dos solicitudes con claves distintas producen un solo cambio. El mismo resultado se puede recuperar con la clave original. Se conservan asignación, ocupación y ticket. |
| H03 | Listado por agenda de ámbito explícito con MFA, proyección mínima y paginación. Se verifica la denegación de permisos sobre citas ajenas. |
| H04 | Barrera SQL en el singleton HRA con ambas intercalaciones reserva/bloqueo. Revocación mientras el replay espera el lock de idempotencia. Verificación de rollback con auditoría independiente. |

La campaña de k6 2.3.0 utilizó 100 cuentas sintéticas distintas y un solo
cupo. Resultado HTTP: una confirmación, 99 conflictos `SLOT_UNAVAILABLE`,
cero filtraciones de campos y cero errores inesperados. El oráculo SQL
encontró exactamente una asignación, ocupación, ticket, recibo y evento de
auditoría de éxito. Se observaron diez transacciones en la cadena de espera
y 662 ms hasta liberar la barrera. El percentil 95 HTTP observado fue 4.92 s.
La primera campaña falló los umbrales. La observación inicial contaba solo
esperas directas y mantuvo el bloqueo artificial durante cinco segundos.
La campaña aprobada observó la cadena completa de PostgreSQL.

Playwright verificó el flujo propio de la oferta al ticket, reprogramación y
cancelación. También verificó la conformidad expresa para conservar el cupo
original y el trámite en Admisión. Las pruebas incluyeron teclado, axe-core y
reflujo a 320 px. Se ejercitaron por HTTP las 14 operaciones de citas y las
49 operaciones contractuales anteriores.

En este corte anterior quedaron pendientes la revisión humana y parte de la cobertura del barrido. Se mantiene el riesgo transitivo de Effect
via `@prisma/config` y `prisma`. Tanto la auditoría completa de npm como la
auditoría con `--omit=dev` devolvieron tres hallazgos de severidad alta en
esa cadena. No se cambiaron versiones.

## COM-058 y siguientes

- H05–H07. La conciliación empieza al arrancar y se programa cada 30 s.
  Las pruebas usan dos réplicas, conexiones independientes y la fila HRA.
  Comprueban cierre con una conciliación en curso, renovación continua y
  tardía, inicio exacto, un lote de 51 citas, retroceso completo tras fallo
  de auditoría y reanudación durable entre páginas. Una cita cancelada o
  reprogramada después del vencimiento conserva la afectación de la
  asignación original, con fecha efectiva, detección, resolución histórica
  y correlación de auditoría.
- H08. El p95 de **4,92 s** del corte anterior incluye una espera inducida
  mediante barrera PostgreSQL. La campaña certifica el comportamiento
  concurrente de P05. La medición normal de RNF-009 sigue pendiente.
  D4 §9 mantiene la meta p95 inferior a 1.500 ms para el perfil documentado.
  La repetición obtuvo 1 confirmación, 99 conflictos, cero duplicados,
  filtraciones o errores inesperados, 3 transacciones observadas en espera
  y 592 ms hasta liberar la barrera. El p95 de 3,36 s de esta repetición
  también corresponde a contención inducida.
- La carrera de edición sobre la agenda publicada conserva
  `WITHDRAW_FIRST` en ambos órdenes. Retirar, editar y republicar
  tampoco cierra una afectación anterior ni restaura el cupo eliminado.
- Las pruebas automatizadas de accesibilidad registraron 17,83:1 en
  encabezado y confirmación, 5,93:1 en foco y 8,36:1 en el error de trámite.
  Axe detectó controles de destino pequeños. Se ampliaron las casillas a
  24 CSS px y los enlaces de acción a 44 CSS px, con nueva ejecución verde.

### Laboratorio manual F

Desde la raíz del repositorio, con Node del proyecto y PostgreSQL TEST
local en 5433, ejecutar en una terminal interactiva:

```powershell
node --import tsx apps/api/tests/integration/appointments-manual-lab.ts
```

Abre `http://127.0.0.1:5274/login`. La terminal indica la ruta de
`cuentas-sinteticas.txt`. El laboratorio comienza el **01/12/2026 a las
09:00, hora de Lima**, y avanza durante la sesión. Usa perfiles de navegador
separados para PACIENTE A, PACIENTE B y ADMISION_HRA. Para el segundo factor
de Admisión elige **Verificar segundo factor** en la pantalla posterior al inicio.
Escribe `mfa` en la terminal y usa el código en **Verificar
segundo factor**. En otra terminal puedes generar un código con:

```powershell
node --import tsx apps/api/tests/integration/appointments-manual-lab.ts --otp "<directorio temporal impreso>"
```

1. Como **PACIENTE A**, entra a **Disponibilidad**, filtra por **02/12/2026**
   y reserva uno de los cupos libres. En **Mis citas**, consulta el ticket,
   cambia la cita a otro cupo disponible de ese día y cancélala. Comprueba
   el ticket previo y el aviso de confirmación. Luego utiliza otro cupo
   para recorrer **Solicitar reserva asistida** y comparte únicamente la
   referencia generada con Admisión.
2. Como **Admisión**, en **Citas de Admisión**, copia la referencia de tu
   cuenta para que PACIENTE A emita la conformidad. Pega la referencia
   generada por el titular en **Consultar trámite asignado** y confirma.
   Prueba también una referencia inexistente y escucha el aviso de error.
3. Con **PACIENTE B**, revisa la cita afectada del **02/12 a las 08:00** y
   abre su ticket. Desde **Programación médica**, Admisión debe levantar
   el bloqueo de ese intervalo en **Bloqueos y excepciones**, indicando
   un motivo. El paciente debe seguir viendo la afectación hasta
   autorizar **Conservar el cupo original si vuelve a ser atendible**.
   Completa el trámite en Admisión y comprueba el mismo ticket vigente.
4. En **Citas de Admisión → Consultar mi ámbito**, usa las dos citas
   sintéticas del **01/12**, a las **08:00** y **08:20**. Registra
   **Atendida** en la primera y **No asistió** en la segunda. Confirma
   cada resultado y verifica el anuncio y el cambio en el listado.
5. Repite los recorridos con Tab, Mayús+Tab, Enter y Espacio, a **320 CSS
   px** y en escritorio. Registra navegador, versión, lector, tamaño,
   orden de foco, nombre de controles, anuncios de éxito y error, y
   cualquier desbordamiento. Evita capturas que incluyan credenciales.

Escribe `salir` para retirar los recursos propios, o usa el mismo
comando con `--stop "<directorio temporal impreso>"`. El laboratorio
elimina su base desechable y sus credenciales al cerrar. T028, T031 y
SC-007 continúan pendientes hasta documentar la sesión humana.

## COM-062 — Revisión humana del escenario F

Evidencia aportada por el revisor humano para el laboratorio TEST sintético
preparado en `a62f978`. Dictamen **APROBADO CON OBSERVACIÓN MENOR**.
El revisor informó **13/13 comprobaciones funcionales** y **5/5
comprobaciones visuales móviles**. Confirmó directamente la navegación
mediante teclado y el Narrador de Windows.

| Cuenta sintética | Fecha y hora de Lima | Estado final observado |
| --- | --- | --- |
| Paciente A | 02/12/2026 09:00 | Confirmada |
| Paciente A | 02/12/2026 08:40 | Cancelada |
| Paciente A | 01/12/2026 08:00 | Atendida |
| Paciente B | 02/12/2026 08:00 | Confirmada |
| Paciente B | 01/12/2026 08:20 | No asistió |

El revisor confirmó que la cita recuperada del Paciente B conservó su
ticket vigente, que los tickets históricos estuvieron disponibles, que el
cupo cancelado del Paciente A se liberó y que el ámbito de Admisión quedó
sin citas pendientes. El trámite con conformidad mostró «Trámite
confirmado».

En móvil revisó Mis citas, cancelación y reprogramación, tickets históricos
y vigentes, disponibilidad y el panel de Admisión. La resolución objetivo
fue 320 × 720 px. El revisor no observó superposiciones ni desbordamiento
horizontal visible. Algunas capturas carecen de las dimensiones del
navegador. La evidencia no identifica navegador y versión, versión del
Narrador, tamaño de escritorio ni una comprobación manual de contraste,
orden y retorno del foco y anuncios de todos los estados de AC-025 por
recorrido y tamaño.

**OBS-001.** Alineación visual mejorable de la casilla de confirmación de
cancelación en pantallas móviles estrechas. La revisión la clasifica como
menor y no bloqueante. El código de interfaz queda fuera de esta observación.

La evidencia humana complementa los resultados de Chromium, axe-core y
contraste automatizado de este quickstart. T028 y SC-007 permanecen
pendientes de los datos y comprobaciones manuales faltantes. T031 conserva
su dependencia de T028. Los resultados comunicados aplican al escenario
observado y no constituyen certificación integral WCAG 2.2 AA.

COM-062 identifica esta intervención local de SPEC-004. En el Anexo A de
D3 y D4, COM-062 identifica una intervención de referencias. Se preserva
la numeración maestra y los commits previos.
