# Research — Decisiones técnicas de SPEC-004

| Decisión | Diseño elegido y fundamento | Alternativa descartada |
| --- | --- | --- |
| D-01 · Autoridad asistida (P01) | El titular autenticado emite una autorización para un empleado concreto y una intención concreta. La prueba reutiliza cuentas y vínculos de SPEC-001. El empleado comparte su identificador por un canal del trámite DEMO. Sin directorio de pacientes ni poder general de búsqueda. | Buscar beneficiarios por UUID/DNI o aceptar declaración de Admisión. |
| D-02 · Conformidad (P02) | Un mismo artefacto expresa permiso para reservar o conformidad con una reprogramación. La pantalla confirma modalidad, destino y, si aplica, cita/versión/origen. Vigencia técnica inicial de 15 minutos medida por el servidor. Revocable hasta su consumo. Guardar metadatos protegidos; el identificador solo se presenta al empleado destinatario y nunca se acepta como credencial autónoma. | Código transferible, consentimiento genérico, autorización de duración indefinida. |
| D-03 · Reloj y afectación (P03) | Evaluar intervalo vigente en cada consulta/confirmación y ejecutar conciliación periódica dentro del API, con primera ejecución al arrancar y período técnico inicial de 30 s. Coordinar por PostgreSQL y procesar por lotes. Derivar el primer instante del vacío a partir de revisiones históricas; distinguir renovación continua y cambio de compatibilidad. | Temporizador en el navegador, evento solo ante una escritura, proceso externo obligatorio. |
| D-04 · Modalidad (P04) | Cargar fixtures reproducibles fuera de la superficie HTTP, solo sobre una base TEST/DEMO acreditada y con referencia de lote. Matriz SIS y particular favorable, desfavorable, ausente, vencida y coexistencia. Vincular al registro existente y validar período al finalizar. Particular registra comprensión de la DEMO; ninguna solicitud cambia la condición. | Identidad inferida del DNI, banderas del payload, deuda o cobro simulados como requisito. |
| D-05 · Carrera (P05) | Fixtures independientes y k6 en paralelo con límite explícito de 100 en total y por host. Barrera física observada, clasificación por código de negocio, contraste final con SQL y privacidad. | Cien replays de una clave, fallos de sesión considerados conflictos de cupo, resultados sin SQL. |
| D-06 · Invariantes | Ocupación activa separada de historia, índice único de cupo y paciente/especialidad/fecha, exclusión GiST por paciente e intervalo. Usar FKs compuestas para identidad de asignación y metadatos copiados del cupo. | Preconsulta sin protección física o CHECK dependiente de otras filas. |
| D-07 · Coordinación | Reutilizar el orden de SPEC-001 y bloqueo singleton de SPEC-003. Medir cola, latencia, tiempos de adquisición e intercalaciones. Pruebas físicas con roles/conexiones distintos. | Bloqueos independientes en catálogos/citas o dependencia de memoria de una réplica. |
| D-08 · Contratos y datos | OpenAPI 3.1.1, aditivo. Los 49 endpoints integrados se validan en HTTP y sus esquemas previos se preservan. Los nuevos errores son estables y minimizados. | Remodelar autorización, catálogo o rutas de programación. |

H01 separa tiempo de confirmación y condición atendible. H02 autoriza una
conformidad específica para mantener el cupo original, distinta de moverlo.
H03 emplea el ámbito de agenda existente para el listado de resultados,
sin concesiones genéricas. H04 contrasta el orden con
`idempotency.middleware.ts`, `transactional-authz.ts`,
`catalogs.routes.ts` y `scheduling-transaction.ts`.

La ventana de la autorización y la cadencia del barrido son parámetros
técnicos de DEMO. No alteran el corte ordinario de cancelación y
reprogramación ni la decisión de atención. La concesión institucional,
representación, modalidades reales y notificaciones siguen fuera.

## Fuentes técnicas

- [PostgreSQL 16 — Restricciones](https://www.postgresql.org/docs/16/ddl-constraints.html)
- [PostgreSQL 16 — Bloqueos](https://www.postgresql.org/docs/16/explicit-locking.html)
- [k6 — Lotes HTTP en paralelo](https://grafana.com/docs/k6/latest/javascript-api/k6-http/batch/)
- [OpenAPI 3.1.1](https://spec.openapis.org/oas/v3.1.1.html)
- D4 edición 1.1, §2.4, §4.5, §5.3, §9 y anexo A; [SPEC-003 técnico](../003-medical-schedules/plan.md).
