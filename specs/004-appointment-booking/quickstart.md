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

## Verificación de cierre

Ejecutar pruebas RED/GREEN por incremento y finalmente lint, tipos, build,
pruebas backend y E2E, `scripts/dev/verify-spec001.ps1`, SPEC-002 A–E,
SPEC-003 A–F, pruebas físicas y k6. Comparar códigos, cabeceras, cuerpos,
estados y regresión de 18 + 14 + 17 operaciones existentes. Registrar ambiente,
browser y lector con sus versiones, dimensiones, hallazgos y remedios. La
revisión humana es una condición de SC-007.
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
  concurrente de P05. La medición normal de RNF-009 se registró en el corte posterior.
  D4 §§13.2–13.3 mantiene la meta p95 inferior a 1.500 ms para el perfil documentado.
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
elimina su base desechable y sus credenciales al cerrar.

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
navegador.

### Evidencia humana complementaria

| Dato | Resultado informado por el revisor |
| --- | --- |
| Navegador | Google Chrome oficial 158.0.8127.37, Stable, 64 bits. |
| Sistema y lector | Windows 11 Home Single Language 25H2, compilación 26200.9974. Narrador con FileVersion y ProductVersion 10.0.26100.9949. |
| Escritorio | 1365 × 911 CSS px, DPR 1. |
| Emulación móvil | 320 × 720 CSS px, DPR 2. |
| Reflujo observado | En las páginas medidas, `clientWidth` y `scrollWidth` coincidieron y `horizontalOverflow` fue `false`. |
| Disponibilidad | Búsqueda vacía el 03/12/2026 y ocho cupos el 02/12/2026. |
| Teclado y lector | Navegación por teclado, foco visible, lectura de etiquetas, anuncio de carga y anuncio automático de búsqueda vacía. El revisor confirmó el funcionamiento general del Narrador y el foco. |
| Contraste manual | «Consultar disponibilidad», 9,46:1 en Chrome DevTools. Texto `#FFFFFF` de 16 px y fondo `oklch(0.391 0.09 240.876)`. Control de 208,94 × 44 CSS px, nombre accesible «Consultar disponibilidad», rol `button` y enfocable por teclado según DevTools. |

**OBS-001.** Alineación visual mejorable de la casilla de confirmación de
cancelación en pantallas móviles estrechas. La revisión la clasifica como
menor y no bloqueante. El código de interfaz queda fuera de esta observación.

La evidencia de T027 aporta por separado teclado y reflujo automatizados,
axe-core y las mediciones automatizadas de contraste descritas arriba.
La evidencia acumulada de etiquetas, teclado, foco visible, lectura de
ticket, contraste y reflujo respalda AC-024 y AC-026 en los recorridos
revisados.

**Aprobación humana final.** El revisor comunicó expresamente la
aprobación de la comprobación complementaria de COM-062 que quedaba
pendiente en AC-025. Su aprobación abarca la comprobación de los anuncios
del Narrador y del foco útil en los estados de validación, confirmación,
conflicto y cambio de estado, en el contexto de los dos tamaños de la
revisión. La evidencia recibida es un dictamen global. Las transcripciones,
las ubicaciones concretas del foco y los resultados individuales de esa
comprobación no se informaron.

La revisión manual documentada y la verificación automatizada de T027
satisfacen AC-024–AC-026 en los recorridos de aceptación. **T028 y SC-007
quedan acreditados**, con OBS-001 menor.

COM-062 identifica esta intervención local de SPEC-004. En el Anexo A de
D3 y D4, COM-062 identifica una intervención de referencias. Se preserva
la numeración maestra y los commits previos.

## RNF-009 — Línea base de reserva sin barrera

Fuente: D4 edición 1.1, §13.2 y §13.3 y fila RNF-009, más el plan de
SPEC-004. Para una medición normal se aplica **p95 < 1.500 ms** y
**errores inesperados < 1 %**. El escenario medido es la línea base local
de D4. La carga moderada, alta y de estrés pertenece a otros perfiles.

- **Operación medida:** `POST /api/v1/appointments`, reserva propia SIS
  sintética. La preparación por API genera 1.619 cupos válidos y distintos
  en tres consultorios, con 100 pacientes vinculados y elegibles. Los
  participantes rotan por fecha, sin duplicar especialidad o solapar citas.
- **Carga:** 30 s de calentamiento con 1 VU, 5 s de separación y 180 s con
  10 VU. Cada VU espera 1,25 s entre solicitudes. El cálculo de percentiles
  toma solo la fase de 180 s. Se guardan los conflictos aparte y el perfil
  de cupos suficientes exige cero conflictos. No se usan barreras
  artificiales ni reintentos. El acceso a PostgreSQL conserva los bloqueos
  de negocio.
- **Entorno:** Windows 11 26200, Intel i7-12650H (16 procesadores lógicos),
  16 GB de RAM, Node 24.22.3, npm 11.19.1, una API Express en loopback,
  PostgreSQL 16.16 en Docker con puerto local 5433 y base desechable,
  k6 2.3.0 para Windows amd64. Se usan el pool normal y las migraciones de
  la rama, sin caché añadida. Muestra puntual del contenedor PostgreSQL:
  15,79 % CPU y 208,5 MiB. Esa muestra no caracteriza la saturación máxima.
- **Primera ejecución:** 1.372 confirmaciones medidas en 180 s
  (7,62/s), 23 confirmaciones de calentamiento, cero 409 y cero fallos
  inesperados (0 %). p50 56,14 ms, p95 111,64 ms y p99 227,88 ms.
  Las 1.395 confirmaciones correspondieron a 1.395 ocupaciones,
  asignaciones, tickets, recibos y auditorías de éxito. k6 y el oráculo SQL
  terminaron con código 0.
- **Repetición con el arnés publicado (`aa3df05`):** 1.370 confirmaciones
  medidas (7,61/s), 23 de calentamiento, cero 409 y 0 % de errores
  inesperados. p50 56,10 ms, p95 110,66 ms y p99 234,84 ms.
  El oráculo SQL corroboró los cinco conteos de 1.393 y ambos
  procesos terminaron con código 0. **RNF-009 conforme en la línea base
  local de D4**. El resultado no se extrapola a producción ni a otros
  niveles de carga.
- **Contienda P05 revalidada aparte:** 100 ingresos distintos antes de
  liberar la barrera y 2 esperas observadas, con 478 ms hasta liberarla.
  Resultado 1 confirmación y 99 `SLOT_UNAVAILABLE`; cero duplicados,
  filtraciones y errores inesperados. El oráculo confirmó la desaparición
  del cupo de las filas y del total de oferta. El p95 de 3,32 s de esa
  ejecución corresponde a contención inducida, igual que el p95 histórico
  de 4,92 s.

```powershell
# HRA_K6_BINARY debe apuntar al ejecutable local de k6 2.3.0.
node --import tsx apps/api/tests/integration/appointments-load-oracle.ts --normal
# P05, por separado
node --import tsx apps/api/tests/integration/appointments-load-oracle.ts
```

El artefacto Windows amd64 de k6 utilizado tiene SHA-256
`112276d495e5741c968e2bc09ea6196099c1275bd6db9ee0875d173c7148ce43`.

## Contraste de cierre para revisión externa

| Criterio | Evidencia del corte |
| --- | --- |
| SC-001 | Oráculo SQL e integración de reserva y rollback. Cada confirmación persistió un ticket y la auditoría fallida dejó el cupo libre. |
| SC-002 | k6 P05 y oráculo SQL, ausencia del ganador en filas y total, GiST y restricciones de ocupación. |
| SC-003 | Reservas SIS y particular, modalidad referida fuera del contrato, condición ausente, desfavorable y vencida en el límite exacto. |
| SC-004 | Integración de reprogramación y cancelación, destino único, versión, rollback, motivo y tickets históricos. |
| SC-005 | Carreras de afectación y barrido histórico, H01–H07 y una sola transición al competir atención y no asistencia. |
| SC-006 | Autorización por objeto y permiso antes de replay, MFA, CSRF, rollback con auditoría independiente y consumo único de conformidad. |
| SC-007 | Revisión automatizada de T027 y aprobación humana final de COM-062 para AC-024–AC-026 en escritorio y a 320 CSS px. OBS-001 menor. |
| SC-008 | PostgreSQL TEST efímero, fixtures sintéticos y recorridos sin proveedores externos obligatorios. |

El contraste mantiene 18 FR, 26 AC, 8 SC, 31 tareas sin ciclos de
dependencia y 87 referencias de campos del modelo. Se conservan los
contratos aprobados, con 18 operaciones de autenticación, 14 de
catálogos, 17 de programación y 14 de citas. La evidencia HTTP de citas
vincula cada operación a una aserción del contrato en pruebas de
integración. P01–P04 y H01–H07 se respaldan con las pruebas de reserva
asistida, concurrencia, elegibilidad, afectaciones, barrido y resultados.
P05 y H08 se respaldan con las dos campañas diferenciadas de k6.

### Regresión final de T031

Con Node 24.22.3, npm 11.19.1, PostgreSQL TEST local en 5433, Mailpit y
Chromium, `scripts/dev/verify-spec001.ps1` terminó con código 0. Pasaron
lint, typecheck, build, 152/152 pruebas backend en 45 archivos, 15/15 E2E
y `git diff --check`. El primer intento agotó los 30 s de una carrera de
SPEC-003. La ejecución integral satisfactoria limitó Vitest a tres
procesos con `VITEST_MAX_WORKERS=3`, conservando el plazo, las aserciones
y el inventario de pruebas.

- **No regresión.** SPEC-001 A–F y SPEC-003 A–F pasaron las comprobaciones
  automatizadas del verificador. SPEC-002 A–E se revalidó mediante las
  suites de catálogos, contrato y navegador. Se verificaron 63 operaciones
  HTTP acumuladas, con 18 de autenticación, 14 de catálogos, 17 de
  programación y 14 de citas.
- **SPEC-004 A–D.** Pasaron las pruebas de reserva y elegibilidad,
  conformidad y privacidad, cancelación y reprogramación, afectaciones,
  resultados, autorización antes de replay y rollback.
- **Escenario E.** Pasaron las pruebas físicas, de concurrencia, migración
  limpia, actualización sobre SPEC-003 poblada, checksums y doble siembra.
  Se reutilizó la evidencia k6 de P05 y de RNF-009. El código ejecutado y
  los arneses permanecen idénticos a la revisión acreditada.
- **Escenario F.** Chromium revalidó teclado, axe-core, reflujo y contraste.
  La aprobación humana final de COM-062 acredita la parte manual.
- **Convergencia.** Se contrastaron los siete principios de la Constitución
  con el plan, los contratos y la evidencia de implementación. Los 18 FR
  y 8 SC tienen tareas asociadas. Se conservaron 26 AC, 87 referencias
  exactas de campos y 31 tareas con dependencias resueltas y sin ciclos.

**Resultado:** T028 y T031 completadas, 31/31 tareas y 8/8 criterios de
éxito acreditados en el alcance de la DEMO HRA.

### Riesgo residual de dependencias

`npm audit --omit=dev` devolvió código 1 y tres entradas de severidad
alta en la cadena `prisma@7.10.1` → `@prisma/config@7.10.1` →
`effect@3.20.0`. Corresponden a un único aviso
[GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw)
por riesgo de denegación de servicio al procesar entradas no confiables
con los esquemas `Schema.TemplateLiteral` afectados. La revisión de
la aplicación no encontró importaciones directas de Effect ni usos de
ese esquema. El import de `prisma/config` está en la configuración de
la CLI, fuera de los manejadores HTTP, donde las solicitudes de citas
se validan con Zod. No se identificó un camino HTTP al esquema afectado
en la revisión estática. La exposición transitiva queda sin demostrar.
El riesgo de disponibilidad permanece abierto y se considera no
bloqueante para integrar la DEMO sintética. La configuración de Prisma
se mantiene bajo control del repositorio y los procesos de mantenimiento
operan con entradas confiables. La corrección de referencia es Effect
3.22.1 o posterior mediante una versión compatible de Prisma. La
alternativa que devuelve npm degradaría Prisma a 6.12.0. Se conserva el
lockfile.
