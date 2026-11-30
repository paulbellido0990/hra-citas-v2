# Quickstart — Validación de SPEC-006 (Portal integral del paciente del HRA y acceso asistido)

[Especificación](spec.md) · [Plan](plan.md) · [Investigación](research.md) · [Modelo de datos](data-model.md) · [Contrato OpenAPI](contracts/patient-portal-openapi.yaml)

## 1. Preparación del entorno de prueba (al implementar)

1. Usar Windows/PowerShell con Node.js 24, `npm` del repositorio, PostgreSQL 16 local (destino TEST aislado en loopback `127.0.0.1`), Mailpit local para regresión de `SPEC-001` y Chromium/Playwright. Nunca apuntar a datos de desarrollo ni introducir datos personales reales.
2. Preparar base TEST efímera aislada y verificar ambos caminos de migración:
   - **Camino limpio**: `npm ci`, `npm run db:generate`, `prisma migrate deploy` (`0001`–`0017`), doble `npm run db:seed:synthetic` verificando idempotencia sin sobrescritura.
   - **Camino upgrade**: restaurar esquema y filas pobladas de `SPEC-001`–`SPEC-005` (`0001`–`0015`, incluyendo registros sembrados `HRA-SYN-0001`..`0003` y un registro sintético adicional previo a `SPEC-006`), aplicar `0016`–`0017` y comprobar clasificación honesta (`DEMO_SEED` para la semilla base y `LEGACY_PRE_SPEC006` para filas previas adicionales, nunca `MANUAL_HRA`), además de preservación exacta de checksums de `0001`–`0015`.
3. Actores sintéticos de prueba:
   - Dos titulares `PACIENTE` verificados y vinculados (`pacienteA`, `pacienteB`, uno SIS elegible y otro particular/sin SIS).
   - Un titular `PACIENTE` verificado **sin vínculo hospitalario**.
   - Personal `ADMISION_HRA` con MFA verificado y permisos/concesiones individuales `create_manual`, `lookup` y `correct`, más una cuenta `ADMISION_HRA` sin concesiones individuales y una cuenta `ADMIN_SEGURIDAD` con MFA para fiscalización de auditoría.

## 2. Matriz de recorridos de validación (`A`–`F`)

| Recorrido | Escenario y acciones clave | Resultado esperado y trazabilidad |
| --- | --- | --- |
| **A. Portal propio, vínculo y ausencia de vínculo** | `pacienteA` accede a `/mi-portal` sin escribir UUID; comprobar perfil, DNI enmascarado, origen/momento, cobertura SIS derivada de `appointment_demo_eligibility` y resumen de citas/referencias. Repetir con titular verificado sin vínculo y comprobar modo limitado + guía de Admisión. Intentar leer datos de `pacienteB` o usar sesión expirada/revocada. | Proyección automática propia, cero acceso a terceros, cero autovinculación, estados vacíos y recuperación de sesión claros. `AC-001`–`004`, `FR-001`–`003`, `FR-008`, `SC-001`, `SC-004`, `E2E-006-01`. |
| **B. Trámites integrados del portal y D4 `E2E-01`–`03`** | Desde `/mi-portal`, recorrer: (1) consulta de especialidades activas y navegación accesible (`E2E-01`); (2) reserva de cupo habilitado por paciente SIS ficticio verificando coherencia con la autoridad única SIS y ticket confirmado (`E2E-02`); (3) reserva en modalidad particular con condición de prueba marcada y estado coherente (`E2E-03`); (4) historial de citas (`RF-034`), tickets, afectaciones y seguimiento propio de referencias diferenciando aceptación de cita confirmada. | Reutilización íntegra de `SPEC-002`–`005` sin motores duplicados, estados comprensibles y pruebas acumuladas intactas. `AC-005`–`008`, `FR-001`, `FR-012`, `SC-002`, `E2E-01`–`03`. |
| **C. Alta manual, procedencia y corrección controlada** | `ADMISION_HRA` (MFA + concesión) crea paciente sintético vía `POST /admin/hospital-records` con `Idempotency-Key` (reintento equivalente + conflicto payload + carrera concurrente por mismo DNI/código). Corrige `fullName` y `sisCoverageStatus` vía `PATCH` con `expectedVersion` y `reasonCode`. Intenta modificar `syntheticDni` o `hraHistoryCode` vía HTTP y SQL directo; verifica `PARTICULAR`/`REFERRED` y citas/tickets/referencias históricas intactas; verifica efecto inmediato en `demo-eligibility.ts` al cambiar SIS. | Un único registro `MANUAL_HRA`, cero cuentas digitales creadas automáticamente, triggers SQL bloquean mutación de DNI/código/DELETE y modificación de `hospital_record_corrections`, `409 VERSION_CONFLICT` en edición obsoleta, cero efectos secundarios sobre `PARTICULAR`/trámites consolidados y coherencia 100 % con reserva SIS. `AC-009`–`012`, `FR-004`–`005`, `FR-007`–`008`, `SC-003`, `SC-006`, `E2E-006-03`. |
| **D. Búsqueda puntual protegida y anti-abuso compartido (`RF-012`)** | Probar `POST /admin/hospital-records/lookup` con coincidencia exacta por `SYNTHETIC_DNI` y `HRA_HISTORY_CODE`. Alternar ambos criterios hasta cruzar el umbral compartido del actor y comprobar `429 ABUSE_LIMIT_TRIGGERED` + `Retry-After` + auditoría `BLOCKED`. Verificar rechazo `401`/`403` para anónimo, `PACIENTE`, `ADMISION_HRA` sin MFA o sin concesión, y ausencia de listados masivos/prefijos y de DNI/nombres en URLs, logs Pino y `security_audit_logs`. | Cuota compartida efectiva sin evasión DNI↔código HRA, cero directorios abiertos, cero filtración de PII en logs/URLs/auditoría. `AC-013`, `FR-006`, `FR-013`, `NFR-001`, `SC-004`, `E2E-006-03`. |
| **E. Consentimiento opt-in independiente y acceso asistido acotado** | Verificar opt-in en `false` por defecto sobre correo verificado (`SPEC-001`). Otorgar y revocar vía `PUT /patient-portal/notification-consent` con `expectedVersion` e `Idempotency-Key`, verificando `deliveryActive=false`, historial append-only y auditoría. Comprobar `403` cuando `ADMISION_HRA` o `ADMIN_SEGURIDAD` intenta alterarlo. Confirmar que revocar opt-in no afecta sesiones, citas ni conformidades `AssistanceGrant` (`SPEC-004`/`005`) y viceversa; validar acceso asistido solo con conformidad vigente. | Separación total entre contacto verificado, consentimiento opt-in y conformidad asistida; atribución diferenciada en auditoría; cero envíos de correo administrativo. `AC-014`–`019`, `FR-009`–`011`, `SC-004`–`005`, `E2E-006-02`, `E2E-006-04`. |
| **F. Accesibilidad WCAG 2.2 AA, `SC-001` y no regresión acumulada** | Ejecutar Playwright + `@axe-core/playwright` en `/mi-portal` y `/admin/pacientes` (escritorio, 360 CSS px y reflujo a 320 CSS px), medir `SC-001`, validar contratos Ajv 2020 (93 operaciones = 85 previas + 8 nuevas + auditoría extendida) y correr la regresión completa de `SPEC-001`–`005`. | `0` violaciones WCAG 2.2 AA, reflujo verificado a 320 CSS px, `0` regresiones en 85 operaciones previas y `verify-spec001.ps1` en código `0`. `AC-020`–`021`, `NFR-004`–`006`, `SC-001`, `SC-006`–`007`. |

## 3. Pruebas técnicas obligatorias (TDD RED/GREEN)

- **Unitarias**: normalización y validación estricta de `syntheticDni` (`^9\d{7}$`), `hraHistoryCode` (`^HRA-SYN-\d{4,}$`), enmascarado `****NNNN`, mapeo determinista de `DemoEligibility` → `SisCoverageDisplayStatus`, catálogo cerrado de motivos de corrección y sanitización de logs (`fullName`/`dni`).
- **Contractuales OpenAPI 3.1.1 (Ajv 2020)**: las 8 operaciones de [patient-portal-openapi.yaml](contracts/patient-portal-openapi.yaml) (2xx + 400/401/403/404/409/429 + cabeceras `X-Correlation-Id`, `Cache-Control: no-store`, `Retry-After`) más validación cruzada de las 5 nuevas `AuditAction` reales en `GET /api/v1/admin/audit-logs` contra `auth-openapi.yaml`.
- **Integración PostgreSQL real**:
  - Migración limpia + migración sobre base poblada (`DEMO_SEED` vs `LEGACY_PRE_SPEC006`).
  - Concurrencia real: doble alta simultánea del mismo DNI/código HRA, dos correcciones concurrentes con el mismo `expectedVersion` (`409 VERSION_CONFLICT`), dos cambios concurrentes de consentimiento opt-in, y revocación de permiso/concesión mientras espera lock antes de replay idempotente.
  - Rollback real de mutación + auditoría `SUCCESS` cuando falla auditoría, con evidencia `FAILED`/`DENIED` independiente.
  - Coherencia física `OBS-006-02`: cambiar cobertura SIS en `/admin/hospital-records/:id` altera inmediatamente `assertDemoEligibility` para modalidad `SIS` y mantiene intactos `PARTICULAR`, `REFERRED`, citas, tickets y referencias previas.
  - Inmutabilidad física SQL: `UPDATE` directo de `synthetic_dni`/`hra_history_code` y `DELETE` sobre `hospital_records`, `hospital_record_corrections` y `patient_notification_consent_events` fallan por trigger PostgreSQL.
- **Regresión acumulada**: ejecutar `npm run lint`, `npm run typecheck`, `npm run build`, `npm test`, `npm run test:e2e`, `powershell -NoProfile -File scripts/dev/verify-spec001.ps1` y `git diff --check`.

## 4. Método reproducible para evaluar `SC-001` (< 15 segundos)

1. **Medición técnica automatizada (separada de la interacción humana)**:
   - En pruebas automatizadas sobre PostgreSQL TEST aislado, registrar por separado:
     - `T_http_summary`: duración de `GET /api/v1/patient-portal/summary` (objetivo p95 < 500 ms).
     - `T_portal_ready`: tiempo desde `page.goto('/mi-portal')` con sesión activa hasta que son visibles el nombre sintético, código HRA, cobertura SIS, procedencia/momento y resumen de trámites (objetivo < 2 000 ms).
2. **Medición humana (`T_humano_SC001 < 15 s`)**:
   - Incluida dentro de la **única revisión humana compacta** al cierre de Implement: con una cuenta `PACIENTE` sintética ya autenticada, cronometrar desde la activación por teclado del enlace «Mi portal» hasta que el evaluador confirma perfil vinculado, estado SIS simulado, origen/momento y resumen de citas/referencias sin ingresar ningún UUID. Reportar `T_http_summary`, `T_portal_ready` y `T_humano_SC001` en campos separados.

## 5. Revisión humana compacta única al cierre de Implement

Se conserva una sola sesión humana compacta al concluir la implementación (sin duplicar revisiones por incremento):

- **Escritorio y 360 CSS px**: recorridos esenciales de `/mi-portal` (vinculado, sin vínculo, consentimiento opt-in, navegación a trámites) y `/admin/pacientes` (alta, búsqueda puntual, corrección) operados por teclado y Narrador de Windows, verificando foco visible, nombres accesibles, anuncios `aria-live`/`role="alert"`, contraste, estados vacíos y cronometraje humano de `SC-001`.
- **Reflujo a 320 CSS px**: comprobación específica del criterio WCAG 2.2 AA 1.4.10 sobre `/mi-portal` y `/admin/pacientes` (sin pérdida de contenido ni desplazamiento horizontal innecesario), complementando las pruebas automatizadas de Playwright + `@axe-core/playwright`.
