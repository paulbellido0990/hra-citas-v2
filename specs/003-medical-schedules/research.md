# Research — SPEC-003

## D-01. Plataforma y adopción incremental

**Decisión.** Ampliar el monolito Express/TypeScript, React/Vite y Prisma/PostgreSQL
del repositorio. Reutilizar Zod, Vitest, Supertest, Playwright, axe-core y Ajv. SQL
versionado complementará Prisma para restricciones no expresables en su esquema.

**Razón y alternativas.** PostgreSQL ya es la autoridad de escritura. Incorporar
Redis, FastAPI o un servicio de coordinación añadiría otro componente al camino
crítico. Mantener intactos los historiales de migración y los contratos previos.

## D-02. Exclusiones y escritura concurrente

**Decisión.** Usar dos restricciones de exclusión GiST, una por médico y otra
por consultorio, sobre asignaciones que conservan ocupación. Comparar igualdad
de UUID y solapamiento de `tstzrange` con límites `[)`. Usar `btree_gist`, extensión
suministrada por PostgreSQL y sin paquete adicional de aplicación. Verificar su
disponibilidad y privilegio de instalación en local y CI antes de implementar.

**Razón y alternativas.** Un chequeo previo de disponibilidad por sí solo deja
una carrera con otra escritura. Las exclusiones son el respaldo físico y
el protocolo compartido de [data-model.md](data-model.md) protege invariantes
entre tablas y la captura de suspensiones. Para la DEMO, un único bloqueo del
establecimiento simplifica la coordinación, incluso para filas que aún no existen.
Bloqueos más granulares y reintentos generales de serialización quedan fuera.
[Tipos de rango](https://www.postgresql.org/docs/16/rangetypes.html) ·
[btree_gist](https://www.postgresql.org/docs/16/btree-gist.html) ·
[Bloqueos explícitos](https://www.postgresql.org/docs/16/explicit-locking.html)

## D-03. Fecha, duración y capacidad

**Decisión.** Usar fecha civil y horas locales en formularios, y guardar el
intervalo efectivo como instantes UTC con la zona de su revisión. En la DEMO
`America/Lima` es el único valor habilitado. Convertir y comprobar las horas en
el servidor con reglas IANA disponibles en el runtime. No aceptar offsets de
usuario para una agenda. Usar días de calendario para el horizonte, con la fecha
local vigente incluida y la fecha local + 30 excluida en el valor inicial. Exigir
inicio de cupo estrictamente posterior al instante de decisión.

**Razón y alternativas.** Un horizonte de 720 horas puede cortar una fecha local.
Las reglas semanales son configuración, y una excepción aprobada para una fecha
prevalece sobre esa configuración. Una excepción abierta habilita únicamente sus
tramos y conserva la exigencia de disponibilidad médica. Generar N cupos completos
contiguos desde el inicio autorizado, según duración y límite de la revisión.
La capacidad cero permite preparar y publicar sin oferta. Confinar todo tramo a
su fecha y turno. Un cambio de configuración no cambia los instantes de registros
ya publicados. Si deja cupos inelegibles, los suprime en la misma transacción y
exige revisión expresa para reanudarlos.

## D-04. Identidad, ocupación y oferta

**Decisión.** Separar agenda estable, versión de negocio y cupo estable. Una
edición sobre agenda retirada produce nueva revisión. Conservar el UUID del cupo
solo cuando se conserva la misma asignación e intervalo exacto. Retener los cupos
reemplazados y sus referencias históricas. Una versión usa un conjunto explícito
de cupos y el mismo UUID nunca se reasigna a otra prestación.

**Razón y alternativas.** El ordinal cambia al redimensionar capacidad. La identidad
de agenda y el UUID del cupo constituyen la referencia futura de SPEC-004, que
deberá verificar elegibilidad al reservar en su propio incremento. Un bloqueo
suprime solo los cupos afectados y conserva ocupación. El retiro expreso libera
ocupación, conservando historia. Republicar reclama ocupación con las mismas
garantías de una preparación nueva. Condiciones incompatibles o inciertas impiden
ofrecer incluso si se conserva la identidad.

## D-05. Autorización, reintentos y auditoría

**Decisión.** Mantener RBAC existente y añadir pares explícitos por acción según
COM-033. Usar la sesión revocable y CSRF existentes. Revalidar sesión, MFA y
permiso dentro de la transacción, antes de devolver un replay. Usar versión
esperada en mutaciones de recursos existentes, además de idempotencia opcional.

**Razón y alternativas.** La versión controla actualizaciones obsoletas. La clave
controla reenvíos equivalentes bajo los límites de SPEC-001. Usar el repositorio
de auditoría con acciones aditivas y metadatos tipados y permitidos. Para motivos,
emplear código administrativo permitido, sin texto libre en auditoría. Mantener
el contrato de auditoría heredado mediante ampliación aditiva antes de emitir
acciones nuevas, conservando los campos y comportamientos anteriores.

## D-06. Contrato y accesibilidad

**Decisión.** Definir OpenAPI 3.1.1 y una sola proyección de oferta para los tres
roles. La lista y su total se calculan sobre una misma instantánea y el cursor se
limita a filtros y orden vigentes. Verificar teclado, foco, estados anunciados,
contraste, lector de pantalla y reflujo en las vistas existentes de aceptación.

**Razón y alternativas.** No exponer configuraciones ni motivos internos en consultas
generales. Las pruebas automatizadas son complementarias a la revisión manual.
[OpenAPI 3.1.1](https://spec.openapis.org/oas/v3.1.1.html)
