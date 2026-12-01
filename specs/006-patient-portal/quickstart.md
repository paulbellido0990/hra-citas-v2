# Quickstart — Validación de SPEC-006 (Portal integral del paciente del HRA y acceso asistido)

[Especificación](spec.md) · [Plan](plan.md) · [Investigación](research.md) · [Modelo de datos](data-model.md) · [Contrato OpenAPI](contracts/patient-portal-openapi.yaml)

## 1. Preparación del entorno de prueba (al implementar)

1. Usar Windows/PowerShell con Node.js 24, `npm` del repositorio, PostgreSQL 16 local (destino TEST aislado en loopback `127.0.0.1`), Mailpit local para regresión de `SPEC-001` y Chromium/Playwright. No apuntar a datos de desarrollo ni cargar datos reales.
2. Verificar ambos caminos de migración y siembra sobre base TEST aislada:
   - **Camino limpio**: `npm ci`, `npm run db:generate`, `prisma migrate deploy` (`0001`–`0017`), doble `npm run db:seed:synthetic`.
   - **Camino upgrade poblado y cortes históricos (`OBS-006-05`, `F-01`, `F-03`)**: comprobar `seedSyntheticData` consciente de esquema sobre cortes `0001`–`0002` (`historicalCatalogsOnly: true`, excluyendo permisos de `SPEC-006` y preservando `hospital_record:read_own_linked`/`link_account`), `0001`–`0004`, `0001`–`0010` (`referrals-foundation.test.ts` con `select: { id: true }`) y base integrada `0001`–`0015` poblada con semilla base (`HRA-SYN-0001`..`0003`) + registro sintético previo no sembrado + par mixto (DNI coincidente y código distinto) + fixtures heredadas (`HRA-SYN-PAGE-*`, `HRA-SYN-K6-*`, `HRA-SYN-999` con `is_synthetic = false`); aplicar `0016`–`0017`, comprobar checksums intactos de `0001`–`0015`, 0 `digital_accounts` y 0 `hospital_record_scopes` en semilla global, `DEMO_SEED` únicamente en los 3 pares exactos y `LEGACY_PRE_SPEC006` con `created_by_account_id = NULL` en el resto.
   - **Regresión de siembra no destructiva y concesiones revocadas (`OBS-006-05`, `F-03`)**: corregir `fullName` y cobertura SIS en un registro sembrado (`HRA-SYN-0001`), revocar una concesión en `hospital_record_scopes` (`revoked_at IS NOT NULL`), ejecutar `seedSyntheticData` dos veces seguidas y repetir `grantHospitalRecordScope` en la fixture TEST, comprobando que permanecen intactos `fullName` corregido, cobertura SIS, `data_source = 'DEMO_SEED'`, `last_correction_source = 'MANUAL_HRA'`, `version`, vínculo, historial de correcciones, auditoría y `revoked_at IS NOT NULL`.
3. Actores sintéticos: dos titulares `PACIENTE` vinculados (`pacienteA` SIS elegible, `pacienteB` particular/sin SIS), un `PACIENTE` verificado sin vínculo, `ADMISION_HRA` con MFA y concesiones `create_manual`/`lookup`/`correct`, `ADMISION_HRA` sin concesiones y `ADMIN_SEGURIDAD` con MFA.

## 2. Matriz de recorridos de validación (`A`–`F`)

| Recorrido | Escenario y acciones clave | Resultado esperado y trazabilidad |
| --- | --- | --- |
| **A. Portal propio, autorización, vínculo y conciliación (`OBS-006-04`)** | `pacienteA` accede a `/mi-portal` sin UUID; verificar perfil, DNI enmascarado, `dataSource` + `lastCorrectionSource`, cobertura SIS derivada y resumen en transacción `REPEATABLE READ`. Probar cuenta verificada sin vínculo, roles laborales (`ADMISION_HRA`/`ADMIN_SEGURIDAD` → `403`), permiso individual revocado (`appointment:read_own` o `referral:read_own` → `403`), titular ajeno, sesión expirada y referencia con intento `PENDING` o evidencia incompatible (`inspectReferralScheduling`). | Proyección automática propia, `PENDING_VERIFICATION` con `appointmentId=null`/`ticketId=null` y `pendingVerificationReferralsCount` coherente, cero ampliación de permisos y cero autovinculación. `AC-001`–`004`, `FR-001`–`003`, `FR-008`, `SC-001`, `SC-004`, `E2E-006-01`. |
| **B. Trámites integrados y escenarios D4 `E2E-01`–`03`** | Desde `/mi-portal`: `E2E-01` (login y consulta accesible de especialidades activas); `E2E-02` (reserva de cupo habilitado por paciente SIS ficticio con ticket y estado confirmado); `E2E-03` (reserva particular con condición de prueba marcada y estado coherente); historial de citas (`RF-034`), tickets, afectaciones y seguimiento propio de referencias. | Reutilización íntegra de `SPEC-002`–`005` sin motores duplicados y pruebas acumuladas intactas. `AC-005`–`008`, `FR-001`, `FR-012`, `SC-002`, `E2E-01`–`03`. |
| **C. Alta manual, corrección controlada y carreras SIS (`OBS-006-05`, `OBS-006-06`, `F-06`, `F-09`)** | Alta manual con `Idempotency-Key` obligatoria mediante primitivas transaccionales (`400 INVALID_IDEMPOTENCY_KEY` si falta/inválida, replay con `Idempotency-Replayed: true`, conflicto + carrera concurrente por mismo DNI/código). Corrección controlada (`fullName` y/o `sisCoverageStatus`) con `expectedVersion`, `reasonCode` e `Idempotency-Key` obligatoria: probar no-op (`400 NO_EFFECTIVE_CHANGE`), versión obsoleta (`409 VERSION_CONFLICT`), reloj coincidente `valid_from = now` (`409 COVERAGE_PERIOD_CONFLICT`), período futuro (`409 COVERAGE_PERIOD_CONFLICT`), fila negativa `is_synthetic = false` (`404` tras autorización sin mutación), mutación de DNI/código rechazada por HTTP y trigger SQL, y las **dos intercalaciones deterministas** entre reserva SIS y cambio de cobertura SIS. | Un único registro `MANUAL_HRA`, cero cuentas digitales automáticas, `PARTICULAR`/`REFERRED` y citas/tickets/referencias consolidadas intactas, cero deadlocks con `appointment-transaction.ts` y cero actualizaciones in-place o borrados físicos en `DemoEligibility` (`appointment_demo_eligibility`). `AC-009`–`012`, `FR-004`–`005`, `FR-007`–`008`, `SC-003`, `SC-006`, `E2E-006-03`. |
| **D. Búsqueda puntual, cuota compartida y privacidad (`OBS-006-07`, `F-05`, `F-06`, `F-10`)** | Probar `POST /admin/hospital-records/lookup` (`SYNTHETIC_DNI` y `HRA_HISTORY_CODE`), `GET /admin/hospital-records/{recordId}` y `GET /admin/hospital-records/{recordId}/corrections`, incluyendo fila negativa heredada `is_synthetic = false` (`404` tras autorización sin proyección). Alternar criterios + `GET /{recordId}` + misses `404` hasta disparar `429` + `Retry-After` (un único evento `ABUSE_LIMIT_TRIGGERED` sin duplicados), confirmando persistencia de cuota fuera de rollback. Probar cursores HMAC cruzados (otro actor/registro/ámbito → `400`). Aplicar regresión de privacidad de `SPEC-005` comprobando normalización `req.path` en `createHttpLogger` para `/api/v1/(?:admin/)?hospital-records`, redacción exacta de `value` (sin sobrerredactar claves no sensibles) y cero DNI, `value`, `fullName`, `previous/newFullName` o segmentos inválidos de URL en Pino, respuestas de error y `security_audit_logs`. | Cuota compartida sin evasión ni duplicados de abuso, auditoría exacta de `200`/`404`/`401`/`403`/`429`, cero directorios abiertos y cero filtración PII. `AC-013`, `FR-006`, `FR-013`, `NFR-001`, `SC-004`, `E2E-006-03`. |
| **E. Consentimiento opt-in y acceso asistido acotado (`OBS-006-08`)** | Verificar opt-in `false` por defecto sobre correo verificado (`SPEC-001`), `deliveryActive=false` y rechazo de `consentVersion` arbitraria (`optin-v99` → `400`). Probar `PUT` con `Idempotency-Key` obligatoria: otorgar, otorgamiento repetido (sin duplicar evento/versión), revocar, revocación repetida (sin duplicar evento/versión), replay equivalente (`Idempotency-Replayed: true`), `expectedVersion` obsoleta (`409`) y `403` para `ADMISION_HRA`/`ADMIN_SEGURIDAD`. Confirmar independencia total respecto a sesiones y `AssistanceGrant` (`SPEC-004`/`005`). | Separación estricta contacto verificado / opt-in / conformidad asistida; cero envíos de correo; frontera de revalidación lista para `SPEC-007`. `AC-014`–`019`, `FR-009`–`011`, `SC-004`–`005`, `E2E-006-02`, `E2E-006-04`. |
| **F. Accesibilidad WCAG 2.2 AA, `SC-001` y regresión acumulada** | Ejecutar Playwright + `@axe-core/playwright` en `/mi-portal` y `/admin/pacientes` (escritorio, 360 CSS px y reflujo 320 CSS px), contratos Ajv 2020 (93 operaciones = 85 previas + 8 nuevas + auditoría) y regresión completa de `SPEC-001`–`005` (`197` backend + `21` E2E base + nuevas de `SPEC-006`, `verify-spec001.ps1`). | `0` violaciones WCAG 2.2 AA, reflujo 320 CSS px aprobado, `0` regresiones y evidencia separada para `SC-001`. `AC-020`–`021`, `NFR-004`–`006`, `SC-001`, `SC-006`–`007`. |

## 3. Método reproducible planificado para `SC-001` (< 15 segundos)

*(Diseño de evaluación para Implement; ningún valor siguiente constituye un resultado ya ejecutado.)*

1. **Componente técnica automatizada (latencia HTTP y renderizado)**:
   - Muestra planificada: `N = 20` ejecuciones secuenciales autenticadas sobre PostgreSQL TEST local con `pacienteA` vinculado (citas + referencias + cobertura SIS pobladas) sin barrera artificial.
   - Métricas registradas por separado: `T_http_summary` (`GET /api/v1/patient-portal/summary`, objetivo p95 < 500 ms) y `T_portal_ready` (desde navegación autenticada a `/mi-portal` hasta visibilidad completa de perfil, SIS, origen/momento y resumen, objetivo < 2 000 ms).
2. **Componente humana (`T_humano_SC001 < 15 s`)**:
   - Muestra planificada: 2 recorridos humanos cronometrados externamente (escritorio y 360 CSS px) en la única revisión humana compacta al cierre de Implement, desde sesión iniciada activando «Mi portal» por teclado hasta leer/confirmar perfil vinculado, estado SIS, procedencia y resumen de trámites sin ingresar ningún UUID. Se reportan `T_http_summary`, `T_portal_ready` y `T_humano_SC001` por separado.

## 4. Revisión humana compacta única al cierre de Implement

Se reserva para la fase final tras aprobar todas las suites automatizadas:
- **Escritorio y 360 CSS px**: recorridos esenciales de `/mi-portal` y `/admin/pacientes` con teclado y Narrador de Windows (navegador, versión, viewport, operador sintético, foco visible, etiquetas, anuncios `aria-live`/`role="alert"`, contraste y tiempos humanos de `SC-001`).
- **Reflujo a 320 CSS px**: comprobación específica del criterio WCAG 2.2 AA 1.4.10 sobre `/mi-portal` y `/admin/pacientes` sin desplazamiento horizontal innecesario ni pérdida de funcionalidad.
- Si falta esta revisión humana, `SC-001` (componente humano) y `SC-007` permanecen abiertos hasta consignar evidencia real.

## 5. Evidencia consolidada ejecutada (Implementación, Remediaciones y Revisión Humana Parcial `T046`)

*Estado al `2026-12-01` (`America/Lima`) sobre la rama `006-patient-portal` (`HEAD` ejecutable verificado: `b6b0ef36de0762352cef9f7a239706e70bbb3b7f`; `main` intacta en `4f0b9f4a22f794febaed38ce5c5c0d2242878b39`). Se consignan exclusivamente resultados reales verificados y sanitizados.*

### 5.1 Verificación automatizada acumulada (`T001`–`T045`, `OBS-006-13`–`19` y `OBS-006-21`)

| Dimensión | Evidencia real verificada | Estado |
| --- | --- | --- |
| Migraciones y esquema | `17` migraciones (`0001`–`0017`, incorporando `0016_patient_portal_audit_actions` y `0017_patient_portal_records_and_consent`); checksums `0001`–`0015` intactos. | Verificado |
| Instalación limpia y cortes históricos | Base limpia (`T043`): `0 digital_accounts`, `0 hospital_record_scopes`, `3 hospital_records` sembrados (`HRA-SYN-0001`..`0003`), `17` migraciones. Cortes históricos `0001`–`0002`, `0001`–`0004`, `0001`–`0010` y upgrade `0001`–`0015` → `0017` con siembra no destructiva verificados en `patient-portal-persistence.test.ts`. | Verificado |
| Contratos OpenAPI y checklist | `93` operaciones OpenAPI acumuladas (`18 + 14 + 17 + 14 + 22 + 8`) validadas con Ajv 2020; `specs/006-patient-portal/checklists/requirements.md` permanece `16/16`. | Verificado |
| Pruebas backend y E2E | `77` archivos / `232` pruebas backend (`apps/api`) y `29` pruebas Playwright E2E (`apps/web`, incluyendo `E2E-01`–`03` D4 y `E2E-006-01`–`04`) en verde en local (`verify-spec001.ps1`, salida `0`) y en CI ejecutable. | Verificado |
| Accesibilidad automatizada (`WCAG 2.2 AA`) | `@axe-core/playwright` en `/mi-portal` y `/admin/pacientes` con `0` violaciones en escritorio (`1280×800`), móvil (`360×800`) y comprobación de reflujo a `320 CSS px` (criterio 1.4.10). | Verificado |
| Integración continua (GitHub Actions) | Ejecución `46580322779` (`6eb46d0`, suite completa tras `OBS-006-13`–`19`): `SUCCESS` (`77/77` archivos / `232/232` backend, `29/29` E2E). Ejecución `46678203888` (`b6b0ef3`, tras `OBS-006-21`): `SUCCESS` (`Workspace lint, typecheck, build, test & compose`). | Verificado |
| Disciplina de alcance (`T045`) | `0` dependencias nuevas en `package-lock.json`, `0` variables `.env` nuevas obligatorias, `0` código o invocaciones de `SPEC-007`–`012`. | Verificado |

### 5.2 Métricas separadas medidas (`SC-001` técnico, `OBS-006-19` y no regresión de reservas)

- **`T_http_summary` (`GET /api/v1/patient-portal/summary`, `N = 20`)**:
  - Local (Windows/PostgreSQL TEST): `p50 = 81.2 ms`, `p95 = 111.1 ms`, `max = 123.7 ms` (objetivo de diseño `< 500 ms`).
  - CI GitHub Actions (`46580322779`): `p50 = 40.5 ms`, `p95 = 55.5 ms`, `max = 63.3 ms`.
- **`T_portal_ready` (renderizado completo de `/mi-portal`, `N = 20`)**:
  - Local (Playwright/Chromium): `p50 = 337.12 ms`, `p95 = 383.77 ms`, `max = 387.57 ms` (objetivo de diseño `< 2 000 ms`).
  - CI GitHub Actions (`46580322779`): `p50 = 321.3 ms`, `p95 = 340.78 ms`, `max = 372.51 ms`.
- **Pre-filtrado en lote de referencias (`OBS-006-19`, paciente con `50` referencias, `N = 10`)**:
  - Local: reducción de `p50` desde `205.43 ms` a `58.59 ms` (`p95 = 77.05 ms`).
  - CI GitHub Actions (`46580322779`): `p50 = 83.95 ms`, `p95 = 104.55 ms`.
- **No regresión de reserva (`SPEC-004`/`005`)**:
  - `k6` no se encuentra instalado en el entorno local. Como verificación complementaria aislada en Node/Supertest sobre PostgreSQL TEST local: flujo normal (`N = 20`) `p50 = 52.91 ms`, `p95 = 65.25 ms`, `max = 66.74 ms`; contención de `10` solicitudes simultáneas sobre un mismo cupo: `1` ganadora (`201`), `9` conflictos (`409`), `0` errores inesperados, `p95 = 585.65 ms`.
- **`T_humano_SC001` (`< 15 s`)**: **No medido numéricamente** (ver secciones `5.3` y `5.6`). No se declara acreditado el umbral humano `SC-001 < 15 s` sin cronometraje externo real; `SC-001` (componente humano) se conserva como **parcialmente acreditado** bajo la excepción puntual aprobada.

### 5.3 Evidencia humana parcial registrada en `T046` (Google Chrome, `2026-12-01`)

Durante la revisión humana interactiva sobre el laboratorio local aislado de `SPEC-006` usando **Google Chrome** (sin credenciales persistidas; el laboratorio temporal y su directorio fueron detenidos y eliminados tras la sesión, puerto `5276` cerrado), el revisor humano confirmó funcionamiento cualitativo satisfactorio en los siguientes recorridos:

- **Portal propio del paciente (`/mi-portal`)**: validados `PACIENTE_A` (vinculado), `PACIENTE_B` (vinculado) y `PACIENTE_SIN_VINCULO` (modo limitado con orientación administrativa y sin autovinculación), así como la consulta de disponibilidad.
- **Autenticación privilegiada con MFA (`ADMISION_HRA`)**: flujo completo validado en navegador real tras la corrección de `OBS-006-21` (`Login ADMISION_HRA → MFA_PENDING → Verificar segundo factor → TOTP → MFA_VERIFIED → /admin/pacientes`).
- **Alta manual sintética (`RF-009`)**: registro satisfactorio del expediente sintético `HRA-SYN-0010`.
- **Consulta puntual protegida (`RF-012`)**: búsqueda puntual satisfactoria de `HRA-SYN-0001`.
- **Corrección controlada (`RF-013`, `RF-014`)**: corrección de nombre sintético y cobertura SIS sobre `HRA-SYN-0001` con incremento de versión `1 → 2`, historial de correcciones conservado y actualización reflejada en el portal del paciente.
- **Consentimiento opt-in de notificaciones (`RF-015`)**: otorgamiento y revocación expresos por el titular con progresión de revisiones `0 → 1 → 2`.
- **Accesibilidad, vista móvil y fluidez**: accesibilidad, adaptación móvil y rapidez percibida conformes según evaluación cualitativa del revisor humano.

**Vacíos explícitos de evidencia humana (cubiertos únicamente para el cierre administrativo por la excepción puntual de la sección `5.6`, sin declararlos cumplidos)**:

1. No se registraron **tiempos humanos numéricos cronometrados externamente** (`T_humano_SC001 < 15 s` no medido ni declarado cumplido).
2. No se consignó la **versión exacta de Google Chrome** empleada.
3. No se consignaron las **dimensiones exactas de todos los viewports revisados** (`1280×800`, `360×800` y reflujo `320 CSS px`) ni un registro completo de recorridos con **Narrador de Windows** (no se afirma certificación integral WCAG).

### 5.4 Registro de observaciones humanas y técnicas (`OBS-006-20`–`OBS-006-22`)

| ID | Descripción | Estado | Disposición |
| --- | --- | --- | --- |
| `OBS-006-20` | Sustituir posteriormente el identificador técnico del médico por un selector descriptivo legible en los flujos de consulta/reserva. | Abierta (mejora posterior no bloqueante) | Registrada para mejora de usabilidad posterior; no invalida criterios de aceptación de `SPEC-006`. |
| `OBS-006-21` | Desfase entre `logicalStart` fijo (`2026-12-01T12:00:00Z`) en el laboratorio manual y el reloj real del navegador, que hacía expirar la cookie MFA antes de completar el segundo factor. | **Resuelta y validada humanamente** | Corregida en `apps/api/tests/integration/patient-portal-manual-lab.ts` con reloj real y fechas relativas `America/Lima` (commit `b6b0ef3`, CI `46678203888`) sin relajar MFA ni TTLs de producción; validada en Google Chrome por el usuario. |
| `OBS-006-22` | Traducir etiquetas técnicas del historial de correcciones (`fullName`, `sisCoverageStatus`, códigos internos) a español comprensible y mejorar la coherencia del motivo administrativo mostrado. | Abierta (mejora posterior no bloqueante) | Registrada para mejora de usabilidad posterior; no invalida criterios de aceptación de `SPEC-006`. |

### 5.5 Riesgos residuales preservados

- **Seguridad de dependencias (heredado)**: aviso `GHSA-7589-6fvf-x4pw` en cadena transitiva `Prisma → Effect` (monitoreado en dependencia upstream).
- **Rendimiento bajo contención extrema y herramienta `k6` (heredado de `SPEC-005`)**: se preservan `p95 = 12 301,73 ms` bajo contención extrema de `SPEC-005`, `OBS-005-12`–`15` y la ausencia local de `k6`.
- **Escalabilidad horizontal diferida (`OBS-006-19` → `SPEC-009`)**: el pre-filtrado en lote elimina N+1 dentro del monolito actual, pero `SPEC-006` no acredita 500 usuarios simultáneos; la caché compartida Redis y réplicas quedan diferidas a `SPEC-009`.
- **Infraestructura CI (heredado)**: aviso de deprecación de Node.js 20 en `actions/checkout@v4` en GitHub Actions.
- **Trazabilidad documental histórica (heredado)**: los archivos originales DOCX de `D1`–`D5` y el registro histórico `U-COM-001` no están presentes localmente en el repositorio; se mantiene trazabilidad sobre las fuentes ratificadas de `SPEC-001`–`005` y citas verificadas en auditoría externa.
- **Criterios humanos parcialmente acreditados bajo excepción puntual (`SC-001` humano y `SC-007`)**: persisten sin medición/registro cuantitativo los 2 tiempos humanos numéricos de `SC-001` (`T_humano_SC001 < 15 s`), la versión exacta de Google Chrome y el registro detallado de viewports (`1280×800`, `360×800`, reflujo `320 CSS px`) y Narrador de Windows. El cierre administrativo de `T046`–`T048` se realiza por excepción puntual aprobada (sección `5.6`) sin declarar cumplidos dichos criterios humanos no medidos ni afirmar certificación integral WCAG.
- **Mejoras de usabilidad diferidas**: `OBS-006-20` y `OBS-006-22`.

### 5.6 Excepción puntual documentada para el cierre administrativo de `SPEC-006` (Constitución v1.0.0 — Gobernanza)

- **Base constitucional**: Sección *Gobernanza* de `.specify/memory/constitution.md` (v1.0.0): *«toda complejidad adicional o excepción puntual DEBE justificarse por escrito, acotarse en alcance y aprobarse antes de su adopción»*. Esta excepción no modifica la Constitución ni los criterios originales de aceptación de [spec.md](spec.md).
- **Autorización humana expresa (`2026-12-01`, `America/Lima`)**:
  > «Autorizo expresamente una excepción puntual documentada para el cierre administrativo de SPEC-006 con la evidencia existente, sin declarar cumplidos los criterios humanos no medidos».
- **Alcance estrictamente acotado (limitado exclusivamente a)**:
  1. Ausencia de cronometraje humano numérico de `SC-001`.
  2. Ausencia de versión exacta del navegador utilizado (Google Chrome).
  3. Registro incompleto de dimensiones de viewports y recorridos con Narrador de Windows.
- **Justificación verificada**:
  - Revisión funcional humana satisfactoria en Google Chrome (portal de pacientes A, B y sin vinculación, consulta de disponibilidad, MFA de `ADMISION_HRA` tras `OBS-006-21`, alta manual `HRA-SYN-0010`, búsqueda protegida `HRA-SYN-0001`, corrección `1 → 2` con historial y reflejo en portal, y consentimiento opt-in `0 → 1 → 2`).
  - Conformidad cualitativa de accesibilidad, adaptación móvil y rapidez percibida.
  - Verificación técnica automatizada completa: `77/77` archivos y `232/232` pruebas backend, `29/29` pruebas Playwright E2E, verificación automatizada de accesibilidad `@axe-core/playwright` (`0` violaciones en escritorio `1280×800`, `360×800` y reflujo `320 CSS px`), `93` operaciones OpenAPI, `17` migraciones (`0001`–`0017`), checklist `requirements.md` `16/16`, `0` brechas de código en `/speckit-converge` y última CI ejecutable satisfactoria (`46678203888` en `b6b0ef3`; suite completa previa `46580322779` en `6eb46d0`; CI documental previa `46688137036` en `27b3e7e`).
- **Limitaciones y distinción de estado al cierre (`48/48` tareas administrativamente cerradas)**:
  - **Cumplimiento demostrado (`45/45`)**: `T001`–`T045` ejecutadas y verificadas con evidencia automatizada reproducible (`FR-001`–`FR-014`, `NFR-001`–`NFR-003`, `NFR-005`–`NFR-006`, `SC-002`–`SC-006` y componentes técnicos de `SC-001` y `SC-007`).
  - **Cierre administrativo por excepción puntual aprobada (`2/2`)**: `T046` y `T047`, manteniendo explícitamente **parcialmente acreditados** el componente humano de `SC-001` (`T_humano_SC001 < 15 s` sin medición numérica) y `SC-007` (sin afirmación de certificación integral WCAG ni registro completo con Narrador de Windows).
  - **Consolidación de convergencia (`1/1`)**: `T048`, ejecutada mediante `/speckit-converge` con `0` brechas de código y constancia de la excepción documental aprobada.
