<div align="center">

<img src="apps/web/public/art/hospital-3d.png" alt="HRA Citas V2 — Ilustración arquitectónica Aura 3D" width="210" />

# HRA Citas V2

**Plataforma web de gestión administrativa de citas y referencias recibidas del Hospital Regional de Ayacucho (HRA)**

_Monolito modular de autoridad única · Seguridad por diseño · Accesibilidad WCAG 2.2 AA · Diseño Aura 3D V2_

[![Producción](https://img.shields.io/badge/Producci%C3%B3n-hracitas.app-075B56?style=for-the-badge&logo=cloudflare&logoColor=white)](https://hracitas.app)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](#stack-tecnol%C3%B3gico)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](#stack-tecnol%C3%B3gico)
[![React](https://img.shields.io/badge/React-19-087F78?style=for-the-badge&logo=react&logoColor=white)](#stack-tecnol%C3%B3gico)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?style=for-the-badge&logo=postgresql&logoColor=white)](#arquitectura-del-sistema)
[![Redis](https://img.shields.io/badge/Redis-8.12-DC382D?style=for-the-badge&logo=redis&logoColor=white)](#arquitectura-del-sistema)
[![FastAPI](https://img.shields.io/badge/FastAPI-Sidecars-009688?style=for-the-badge&logo=fastapi&logoColor=white)](#arquitectura-del-sistema)
[![WCAG 2.2 AA](https://img.shields.io/badge/Accesibilidad-WCAG%202.2%20AA-00A884?style=for-the-badge)](#experiencia-de-usuario-aura-3d-v2)

<br />

[Arquitectura](#-arquitectura-del-sistema) •
[Módulos y Specs](#-m%C3%B3dulos-de-dominio-y-trazabilidad-sdd) •
[Seguridad y LPDP](#-seguridad-privacidad-e-integridad-transaccional) •
[Infraestructura Cloud](#-infraestructura-de-producci%C3%B3n) •
[Inicio Rápido](#-inicio-r%C3%A1pido-local) •
[Gobernanza](#-gobernanza-y-fuentes-de-autoridad)

</div>

---

## Visión general

**HRA Citas V2** es una plataforma administrativa construida bajo **Desarrollo Guiado por Especificaciones (SDD)** para digitalizar y ordenar el ciclo operativo de atención del **Hospital Regional de Ayacucho**:

- **Pacientes:** registro con verificación por correo, consulta informativa opcional por DNI bajo consentimiento informado (**Ley N.° 29733**), exploración de disponibilidad médica, reserva idempotente de citas con emisión de ticket, seguimiento de referencias recibidas y orientación mediante asistente conversacional por texto y voz.
- **Admisión HRA (`ADMISION_HRA`):** gestión de registros hospitalarios, consulta puntual auditada de DNI, programación de turnos y cupos, recepción/conformidad de referencias, citas asistidas y trazabilidad de notificaciones.
- **Seguridad y Gobierno (`ADMIN_SEGURIDAD`):** control de cuentas, roles y accesos, restablecimiento controlado de MFA, administración de catálogos institucionales, bitácora de auditoría, reportes operativos y diagnóstico técnico del sistema.

> **Frontera clínica y ética:** Toda automatización y el asistente de IA operan estrictamente como **asistencia administrativa** (orientación de flujos, trámites y métricas operativas). El sistema no realiza diagnósticos, triaje clínico ni prescripciones médicas.

---

## Arquitectura del sistema

El sistema adopta una arquitectura de **Monolito Modular con Autoridad Única**, evolucionado progresivamente con réplicas sin estado, caché distribuida y adaptadores auxiliares aislados:

- **Autoridad única (`@hra/api` — Express 5):** centraliza toda regla de negocio, autenticación, RBAC/MFA, auditoría e integridad transaccional ACID.
- **Única fuente de verdad (`PostgreSQL 16` + `Prisma 7`):** 31 migraciones versionadas con restricciones a nivel de esquema, bloqueos transaccionales e idempotencia ante concurrencia.
- **Aislamiento estricto de sidecars (`FastAPI`):** ni `dni-adapter` ni `ai-assistant` poseen credenciales ni acceso a PostgreSQL; se comunican únicamente con Express mediante autenticación interna autenticada y redes Docker segmentadas.
- **Egreso controlado (`egress-proxy` — Squid):** las salidas hacia APIs externas (`apiperu.pe`, Gemini) se gobiernan con listas blancas explícitas.

```mermaid
flowchart TB
  subgraph Edge["Borde y Seguridad Perimetral (Cloudflare)"]
    User["Paciente / Admisión / Seguridad<br/>https://hracitas.app"]
    CF["Cloudflare DNS · WAF · SSL<br/>Turnstile Anti-Bot · Email Routing"]
    User --> CF
  end

  subgraph AWS["AWS EC2 (us-east-1 · Terraform IaC · Docker Compose)"]
    Tunnel["cloudflared<br/>Zero-Trust Tunnel"]
    Nginx["Nginx 1.27<br/>SPA Aura 3D V2 + Balanceador HTTP"]

    subgraph StatelessAPI["Monolito Modular sin Estado (Autoridad Única)"]
      API1["api-1 · Express 5 + Prisma 7"]
      API2["api-2 · Express 5 + Prisma 7"]
    end

    subgraph Data["Persistencia y Caché Compartida"]
      PG[("PostgreSQL 16<br/>Fuente única de verdad ACID")]
      Redis[("Redis 8.12<br/>Caché · Cuotas Lua · Rate Limit")]
    end

    subgraph Sidecars["Sidecars Auxiliares Aislados (Sin acceso a BD)"]
      DNI["dni-adapter · FastAPI"]
      AI["ai-assistant · FastAPI"]
      Proxy["egress-proxy · Squid Allowlist"]
    end

    CF --> Tunnel --> Nginx
    Nginx --> API1
    Nginx --> API2
    API1 --> PG
    API2 --> PG
    API1 --> Redis
    API2 --> Redis
    API1 --> DNI
    API2 --> DNI
    API1 --> AI
    API2 --> AI
    DNI --> Proxy
    AI --> Proxy
  end

  subgraph External["Servicios Externos Autorizados"]
    Brevo["Brevo SMTP<br/>Verificación, recuperación y avisos"]
    ApiPeru["apiperu.pe<br/>Consulta puntual DNI (LPDP)"]
    Gemini["Google Gemini API<br/>Asistente por rol (texto y voz)"]
  end

  API1 -.-> Brevo
  API2 -.-> Brevo
  Proxy -.-> ApiPeru
  Proxy -.-> Gemini
```

---

## Stack tecnológico

| Capa                        | Tecnologías y versiones verificadas                                                                              | Propósito arquitectónico                                                                                                   |
| :-------------------------- | :--------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------- |
| **Frontend (`@hra/web`)**   | React 19 · React Router 8 · Vite 6 · Tailwind CSS 4 · TypeScript 5.8                                             | SPA responsiva **Aura 3D V2**, contraste WCAG 2.2 AA, soporte de voz Web Speech API y mascota interactiva de acceso        |
| **Core API (`@hra/api`)**   | Node.js ≥ 24 · Express 5.1 · Prisma 7 · Zod 4 · Argon2 · `otpauth` · `csrf-csrf` · Helmet 8 · Pino 9             | Monolito modular de autoridad única con 12 módulos de dominio, RBAC/MFA, auditoría e idempotencia ACID                     |
| **Persistencia y Caché**    | PostgreSQL 16 (31 migraciones) · Redis 8.12 (`@redis/client` 6.4 + scripts Lua)                                  | Integridad relacional ACID, prevención de doble reserva, cuotas diarias atómicas y control anti-abuso                      |
| **Sidecars Python**         | FastAPI · Uvicorn · HTTPX · Pydantic (`services/dni-adapter`, `services/ai-assistant`)                           | Aislamiento de integraciones externas (`apiperu.pe` y Gemini) con verificación de firma interna y cero acceso a PostgreSQL |
| **Borde e Infraestructura** | Cloudflare (DNS, Tunnel, Turnstile, Email Routing) · AWS EC2 + SSM · Terraform · Nginx 1.27 · Squid · Brevo SMTP | Cero puertos públicos expuestos en EC2 (tráfico vía `cloudflared`), IaC reproducible y despliegue automatizado             |
| **Calidad y Verificación**  | Vitest 5 · Supertest · Playwright 1.52 · `@axe-core/playwright` · ESLint 9 · Prettier 3 · GitHub Actions         | Pruebas unitarias, integración, contrato OpenAPI, topología, E2E y auditoría automatizada WCAG 2.2 AA                      |

---

## Módulos de dominio y trazabilidad SDD

Cada capacidad vertical nació de una especificación verificada en [`specs/`](specs/) y se implementa en módulos desacoplados dentro de [`apps/api/src/modules/`](apps/api/src/modules/):

| Spec                                                              | Capacidad vertical                                                                                 | Módulo(s) principales                      | Estado       |
| :---------------------------------------------------------------- | :------------------------------------------------------------------------------------------------- | :----------------------------------------- | :----------- |
| [`001-auth-roles`](specs/001-auth-roles/)                         | Registro, verificación de contacto, sesiones, recuperación, RBAC y MFA TOTP                        | `auth`, `access-control`                   | Implementado |
| [`002-hra-catalogs`](specs/002-hra-catalogs/)                     | Establecimiento HRA, especialidades, consultorios y profesionales                                  | `catalogs`                                 | Implementado |
| [`003-medical-schedules`](specs/003-medical-schedules/)           | Programación médica, generación de cupos, excepciones y política horaria                           | `medical-schedules`                        | Implementado |
| [`004-appointment-booking`](specs/004-appointment-booking/)       | Disponibilidad, reserva ACID idempotente, reprogramación, cancelación y tickets                    | `appointments`                             | Implementado |
| [`005-hospital-referrals`](specs/005-hospital-referrals/)         | Recepción, conformidad y programación priorizada de referencias recibidas                          | `referrals`, `hospital-records`            | Implementado |
| [`006-patient-portal`](specs/006-patient-portal/)                 | Portal consolidado del paciente, registro vinculado y preferencias                                 | `patient-portal`                           | Implementado |
| [`007-notifications`](specs/007-notifications/)                   | Opt-in granular, colas de despacho, reintentos y entrega real por Brevo SMTP                       | `notifications`                            | Implementado |
| [`008-reports-audit`](specs/008-reports-audit/)                   | Reportes operativos por rol, bitácora inmutable y diagnóstico técnico                              | `reports`, `audit`                         | Implementado |
| [`009-cache-and-scaling`](specs/009-cache-and-scaling/)           | Caché compartida en Redis, invalidación controlada y cuotas atómicas en Lua                        | `shared/cache`                             | Implementado |
| [`010-nginx-balancing-deploy`](specs/010-nginx-balancing-deploy/) | Réplicas `api-1`/`api-2`, Nginx reverse proxy/LB, TLS y healthchecks                               | `docker/`, `infra/terraform/`              | Implementado |
| [`011-dni-adapter`](specs/011-dni-adapter/)                       | Adaptador aislado FastAPI para consulta puntual de DNI (`apiperu.pe`) bajo LPDP                    | `services/dni-adapter`, `hospital-records` | Implementado |
| [`012-ai-chatbot`](specs/012-ai-chatbot/)                         | Asistente conversacional por rol (Gemini + voz/audio), aislamiento y cuota diaria                  | `services/ai-assistant`, `chatbot`         | Implementado |
| [`013-serenidad-frontend`](specs/013-serenidad-frontend/)         | Experiencia web integral, accesibilidad WCAG 2.2 AA, rediseño **Aura 3D V2** y mascota interactiva | `apps/web/`                                | Implementado |

---

## Experiencia de usuario · Aura 3D V2

La interfaz de `@hra/web` implementa el sistema de diseño **Aura 3D V2** con foco en claridad clínica, baja carga cognitiva y cumplimiento verificable de **WCAG 2.2 nivel AA**:

- **Paleta institucional:** marfil cálido (`#F7F6F2`), superficies puras elevadas (`#FFFFFF`), petróleo profundo (`#075B56` / `#087F78`), esmeralda (`#00A884`), menta luminosa (`#A4FFD1`) y bosque oscuro (`#073B35`).
- **Tipografía autoalojada:** `Manrope` (titulares editoriales) e `Inter` (lectura clínica y formularios `>= 16px`), servidas localmente sin dependencias externas en tiempo de ejecución.
- **Microinteracciones accesibles:** efecto _tilt_ 3D con reflejo especular sobre el pabellón arquitectónico, paneles glassmórficos y **mascota interactiva (`HraAuthMascot`)** en `/login` y `/register` que sigue el puntero y el texto del correo, cubre sus ojos al enfocar la contraseña y espía al activar _Mostrar contraseña_.
- **Inclusión garantizada:** objetivos táctiles mínimos de `44×44 px`, contraste `>= 4.5:1`, navegación completa por teclado, reflow sin desbordamiento desde `320 px` y soporte nativo para `prefers-reduced-motion: reduce`.

---

## Seguridad, privacidad e integridad transaccional

| Dimensión                             | Controles implementados                                                                                                                                                  |
| :------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Autenticación y Sesiones**          | Hash `Argon2id`, cookies `HttpOnly`/`Secure`/`SameSite`, protección CSRF (`csrf-csrf`) y **Cloudflare Turnstile** en registro y consultas sensibles                      |
| **RBAC + MFA Obligatorio**            | Aislamiento por roles (`PACIENTE`, `ADMISION_HRA`, `ADMIN_SEGURIDAD`) con verificación **TOTP MFA obligatoria** para toda operación administrativa                       |
| **Integridad ACID e Idempotencia**    | Transacciones PostgreSQL con bloqueo de cupos, validación de `Idempotency-Key` en mutaciones críticas y prevención de doble reserva bajo concurrencia                    |
| **Privacidad (Ley N.° 29733 — LPDP)** | Consentimiento informado explícito para consulta puntual por DNI, minimización de datos, enmascaramiento en logs (Pino) y cero exposición de secretos en el repositorio  |
| **Aislamiento del Asistente IA**      | Contexto y herramientas estrictamente segregadas por rol (Paciente / Admisión / Seguridad), cuotas diarias atómicas en Redis (`200` turnos/día) y bloqueo de uso clínico |

---

## Infraestructura de producción

El entorno productivo en **[https://hracitas.app](https://hracitas.app)** opera con arquitectura híbrida **Cloudflare + AWS** de bajo costo y cero puertos entrantes públicos:

- **Cloudflare:** DNS autoritativo, SSL/TLS Full, WAF, **Turnstile**, **Email Routing** (`soporte@hracitas.app`) y **Cloudflare Tunnel (`cloudflared`)** hacia el origen.
- **AWS (us-east-1):** instancia EC2 aprovisionada con **Terraform** ([`infra/terraform/`](infra/terraform/)), administrada sin SSH abierto mediante **AWS Systems Manager (SSM)**, ejecutando el stack completo de **9 contenedores saludables** (`nginx`, `api-1`, `api-2`, `postgres`, `redis`, `dni-adapter`, `ai-assistant`, `egress-proxy`, `cloudflared`).
- **Servicios integrados:** **Brevo SMTP** (correo transaccional HTML/texto), **apiperu.pe** (consulta puntual DNI vía `egress-proxy`) y **Google Gemini** (`gemini-3.5-flash-lite` vía `ai-assistant`).
- **Plantillas de configuración (sin secretos):**
  - Variables de despliegue: [`docker/.env.deploy.example`](docker/.env.deploy.example)
  - Variables de Terraform: [`infra/terraform/terraform.tfvars.example`](infra/terraform/terraform.tfvars.example)

---

## Estructura del repositorio

```text
hra-citas-v2/
├── apps/
│   ├── api/                  # Monolito modular Express 5 + Prisma 7 (12 módulos + 31 migraciones)
│   └── web/                  # SPA React 19 + Vite 6 + Tailwind 4 (Sistema Aura 3D V2 + Playwright)
├── services/
│   ├── dni-adapter/          # Sidecar FastAPI aislado para consulta puntual DNI (apiperu.pe / stub)
│   └── ai-assistant/         # Sidecar FastAPI aislado para asistente administrativo Gemini
├── docker/                   # Compose modular (deploy, tls, cloudflare, external-apis), Nginx y Squid
├── infra/
│   └── terraform/            # Infraestructura como código AWS EC2 + IAM/SSM + Security Groups
├── scripts/
│   └── deploy/               # Automatización de provisión Terraform e integraciones en vivo
├── specs/                    # Especificaciones, planes, contratos y tareas SDD (001–013)
├── .specify/
│   └── memory/
│       └── constitution.md   # Constitución técnica y principios no negociables del proyecto
└── AGENTS.md                 # Guía operativa de desarrollo, ramas, commits y verificación
```

---

## Inicio rápido local

### Prerrequisitos

- **Node.js `>= 24.0.0`** y **npm `>= 10.0.0`**
- **Docker** y **Docker Compose** (para PostgreSQL 16, Redis 8 y sidecars locales)

### 1. Instalar dependencias

```bash
npm ci
```

### 2. Configurar entorno y levantar servicios base

Crea tus archivos `.env` locales a partir de las plantillas (nunca versiones credenciales reales):

```bash
cp docker/.env.deploy.example docker/.env.deploy
```

Levanta PostgreSQL y Redis, aplica migraciones y carga datos sintéticos para desarrollo:

```bash
npm run db:generate
npm run db:migrate
npm run db:seed:synthetic
```

### 3. Ejecutar en modo desarrollo

```bash
# Terminal 1 — API Express (autoridad única)
npm run dev --workspace @hra/api

# Terminal 2 — Frontend React + Vite (http://127.0.0.1:5173)
npm run dev --workspace @hra/web
```

### 4. Comandos de calidad y verificación

```bash
npm run lint          # ESLint + Prettier check en todo el repositorio
npm run typecheck     # Prisma generate + tsc --noEmit en API y Web
npm run build         # Compilación de producción de @hra/api y @hra/web
npm test              # Suite de pruebas unitarias, contrato e integración (Vitest)
npm run test:e2e      # Suite E2E y auditoría WCAG 2.2 AA (Playwright + Axe)
```

---

## Gobernanza y fuentes de autoridad

Este README resume la arquitectura y operación del proyecto sin duplicar reglas normativas. Las fuentes de autoridad vigentes del repositorio son:

1. **Constitución del proyecto:** [`.specify/memory/constitution.md`](.specify/memory/constitution.md) — principios arquitectónicos, alcance HRA, seguridad y estándares de calidad.
2. **Guía operativa de desarrollo:** [`AGENTS.md`](AGENTS.md) — disciplina de ramas, Conventional Commits atómicos y protocolo de verificación.
3. **Especificaciones y contratos SDD:** [`specs/`](specs/) — especificaciones funcionales, planes técnicos, modelos de datos y contratos OpenAPI/UI de cada incremento (`001`–`013`).

---

<div align="center">

<sub>Hospital Regional de Ayacucho · Plataforma administrativa de citas · <strong>HRA Citas V2</strong></sub>

</div>
