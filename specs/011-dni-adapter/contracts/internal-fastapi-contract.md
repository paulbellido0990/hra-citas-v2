# Internal Express ↔ FastAPI, Security, Provenance & UI Contract: SPEC-011

**Branch**: `011-dni-adapter` | **Date**: 2026-12-09 | **Spec**: [spec.md](../spec.md)

---

## 1. Contrato Interno Express → FastAPI (`services/dni-adapter`)

- **Transporte y aislamiento**: HTTP interno exclusivamente sobre red Docker interna (`data_net`, `internal: true`), puerto contenedor `8000` (cero puertos publicados al host, cero rutas en NGINX, cero credenciales PostgreSQL/Redis).
- **Endpoint interno**: `POST /internal/v1/dni/lookup` y `GET /internal/v1/health` (sin exponer secretos ni datos).
- **Autenticación servicio-a-servicio (obligatoria en `POST /internal/v1/dni/lookup`)**:
  - `X-Hra-Internal-Ts`: época Unix en segundos (ventana permitida `±30 s`, rechazo `401` fuera de ventana).
  - `X-Hra-Internal-Nonce`: UUID v4 por solicitud.
  - `X-Correlation-Id`: UUID/correlación propagada desde Express.
  - `X-Hra-Internal-Signature`: `HMAC-SHA256(DNI_ADAPTER_INTERNAL_SECRET, "HRA_DNI_INTERNAL_V1\nPOST\n/internal/v1/dni/lookup\n<ts>\n<nonce>\n<correlationId>\n<sha256_hex(rawBody)>")` comparado en tiempo constante (`hmac.compare_digest`).
- **Payload interno de solicitud**: `{"dni": "<8 dígitos>"}` (sin datos del actor ni sesión; FastAPI no toma decisiones de autorización).
- **Payload interno de respuesta (`200 OK`)**:
  ```json
  {
    "status": "MATCHED | NOT_FOUND",
    "operationalMode": "stub | sandbox | live",
    "observedAt": "2026-12-09T16:40:00Z",
    "normalizedIdentity": {
      "fullName": "APELLIDO1 APELLIDO2 NOMBRES",
      "givenNames": "NOMBRES",
      "paternalSurname": "APELLIDO1",
      "maternalSurname": "APELLIDO2"
    }
  }
  ```
  *(Cuando `status = NOT_FOUND`, `normalizedIdentity` se omite. Nunca se incluye `rawPayload`, `token` ni campos excedentes.)*

---

## 2. Mapeo Defensivo de Respuestas de API Perú (`ApiPeruDniClient`)

| Respuesta Proveedor | Condición de Verificación | Clasificación Interna FastAPI | Respuesta Pública Express |
|---|---|---|---|
| `200` + JSON válido `success=true` | `data.numero === dniSolicitado` y nombre no vacío | `200 status=MATCHED` (solo campos normalizados) | `200 status=MATCHED` + `ProvenanceReceipt` (`no-store`) |
| `200` + `data.numero !== dniSolicitado` o faltan campos | Inconsistencia de documento o esquema | `502 PROVIDER_INVALID_RESPONSE` | `502 DNI_ADAPTER_INVALID_RESPONSE` (continuidad manual) |
| `404` + JSON válido `success=false` y `code="document_not_found"` | Ausencia inequívoca de coincidencia | `200 status=NOT_FOUND` | `200 status=NOT_FOUND` (continuidad manual) |
| `404` HTML / vacío / sin `code="document_not_found"` / mención de ruta o token | Ambigüedad de auth/ruta (hallazgo arquitecto) | `502 PROVIDER_AUTH_OR_CONFIG_ERROR` | `502 DNI_ADAPTER_INVALID_RESPONSE` (nunca `NOT_FOUND`) |
| `401` / `403` | Token inválido, cuenta sin verificar o plan no autorizado | `502 PROVIDER_AUTH_OR_CONFIG_ERROR` | `502 DNI_ADAPTER_INVALID_RESPONSE` |
| `429` | Cuota reportada por el proveedor | `429 PROVIDER_QUOTA_EXCEEDED` | `429 DNI_PROVIDER_QUOTA_EXCEEDED` (diferenciado de cuota global y abuso) |
| `5xx` / error de red / DNS | Proveedor caído | `503 PROVIDER_UNAVAILABLE` | `503 DNI_ADAPTER_UNAVAILABLE` |
| Timeout (`connect > 1.5s` o `read > 2.5s` o total `> 3.0s`) | Latencia excesiva (0 reintentos) | `504 PROVIDER_TIMEOUT` | `504 DNI_ADAPTER_TIMEOUT` |

---

## 3. Integración de `provenanceReceipt` en `RF-009` y `RF-013` (Aditiva y Opcional)

- En `POST /api/v1/admin/hospital-records` (`RF-009`) y `PATCH /api/v1/admin/hospital-records/:id` (`RF-013`), se admite el campo opcional `provenanceReceipt?: string`.
- **Si se omite**: comportamiento 100% idéntico a `SPEC-006` (`dataSource = MANUAL_HRA`).
- **Si se envía**: Express valida HMAC (`DNI_PROVENANCE_SEAL_KEY`), `actorAccountId`, `sessionId`, `now <= expiresAt` (`<= 5 min`), `dniHash` del registro y `nameHash` del `fullName` enviado, e inserta `receipt_jti` en `dni_provenance_consumptions` dentro de la misma transacción ACID.
  - Si el recibo es inválido, expirado, de otro actor/sesión/DNI o ya consumido → rechazo `400 VALIDATION_ERROR` (`PROVENANCE_RECEIPT_INVALID`).
  - Si el recibo es válido pero el operador editó manualmente `fullName` (no coincide `nameHash`) → se rechaza atribución externa falsa o se exige confirmar como `MANUAL_HRA` sin recibo externo.
  - Cualquier campo `dataSource` o `observedAt` enviado directamente por el cliente sigue siendo ignorado/rechazado (`additionalProperties: false`).

---

## 4. Configuración Externalizada Fail-Closed (Nuevas Variables)

| Variable | Servicio | Regla de Validación Fail-Closed |
|---|---|---|
| `DNI_ADAPTER_MODE` | Express + FastAPI | Enum `stub \| sandbox \| live`; por defecto `stub`. En `NODE_ENV=test\|development` o `SYNTHETIC_DATA_ONLY=true`, cualquier valor distinto de `stub` falla al arranque. |
| `DNI_ADAPTER_BASE_URL` | Express | URL interna válida (ej. `http://dni-adapter:8000`); obligatoria cuando el módulo esté habilitado. |
| `DNI_ADAPTER_INTERNAL_SECRET` | Express + FastAPI | Mínimo 32 caracteres, sin placeholders (`replace_with`, etc.), distinto de otros secretos. |
| `DNI_PROVENANCE_SEAL_KEY` | Express | Exactamente 64 caracteres hex en minúscula (32 bytes), distinto de `REPORT_SEAL_KEY`. |
| `DNI_ADAPTER_DAILY_QUOTA` | Express | Entero `>= 1` y `<= 10000`, por defecto `100` (corte UTC). |
| `DNI_ADAPTER_MAX_CONCURRENCY` | Express | Entero `1..16`, por defecto `8` por réplica. |
| `DNI_ADAPTER_TIMEOUT_MS` | Express | Entero `500..5000`, por defecto `3500`. |
| `APIPERU_BASE_URL` / `APIPERU_TOKEN` | Solo FastAPI | Prohibidos en modo `stub` para llamadas externas; requeridos únicamente si `DNI_ADAPTER_MODE=sandbox\|live` (deshabilitados hasta autorización independiente). |

---

## 5. Contrato de UI Administrativa y Accesibilidad (`WCAG 2.2 AA`)

- **Estados explícitos anunciados mediante región accesible (`role="status"` / `aria-live="polite"` o `role="alert"`)**:
  1. `IDLE` (formulario puntual: DNI sintético, selector de finalidad controlada, casilla de constancia explícita sintética puntual, botón "Consultar DNI sintético" y acceso directo "Continuar con registro manual").
  2. `LOADING` (botón deshabilitado con estado accesible, sin bloquear navegación manual).
  3. `MATCHED` (muestra proyección mínima normalizada, procedencia, hora de consulta, contador/aviso de vigencia `<= 5 min`, rótulo textual de modo `stub` y aviso explícito de no equivalencia con RENIEC/autenticación/SIS; botón explícito "Usar como borrador en formulario manual" — nunca guarda automáticamente).
  4. `NOT_FOUND` / `DEGRADED_ERROR` / `ABUSE_BLOCKED` / `GLOBAL_QUOTA_EXCEEDED` / `PROVIDER_QUOTA_EXCEEDED` (mensajes diferenciados en español claro + acción inmediata para registro/corrección manual).
  5. `INVALIDATED` (limpieza automática del estado en memoria React al vencer `5 min`, editar el campo DNI, revocarse autorización o cerrar sesión; cero uso de `localStorage`/`sessionStorage`/query params).
- **Accesibilidad**: `0` infracciones automatizadas WCAG 2.2 AA aplicables, operación 100% por teclado, contraste AA y reflujo sin desplazamiento horizontal en escritorio, `360 CSS px` y `320 CSS px`.
