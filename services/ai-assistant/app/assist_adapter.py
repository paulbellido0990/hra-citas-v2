from __future__ import annotations

import asyncio
import json
import os
import time
from typing import Any, Literal

import httpx
from google import genai
from google.genai import errors as genai_errors
from google.genai import types
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.config import DEFAULT_GEMINI_MODEL_ID, MAX_SDK_TIMEOUT_MS
from app.model_adapter import AdapterError, DispatchStatus, UsageMetrics

AssistantProfile = Literal["PATIENT", "ADMISSION_ADMIN", "SECURITY_ADMIN", "PUBLIC"]

PROFILE_ALLOWED_ROUTES: dict[AssistantProfile, tuple[str, ...]] = {
    "PUBLIC": (
        "/",
        "/login",
        "/register",
        "/verify-contact",
        "/recovery/request",
        "/accesibilidad",
    ),
    "PATIENT": (
        "/mi-portal",
        "/disponibilidad",
        "/reservar",
        "/mis-citas",
        "/mis-referencias",
        "/my-hospital-record",
        "/catalogos",
        "/accesibilidad",
    ),
    "ADMISSION_ADMIN": (
        "/admin/pacientes",
        "/admin/citas",
        "/admin/referencias",
        "/admin/referencias/recepcion",
        "/admin/referencias/conformidades",
        "/admin/programacion",
        "/admin/notificaciones",
        "/admin/reportes/citas",
        "/admin/reportes/referencias",
        "/disponibilidad",
        "/catalogos",
    ),
    "SECURITY_ADMIN": (
        "/admin/diagnostico",
        "/admin/catalogos",
        "/admin/programacion/politica",
        "/admin/account-access",
        "/admin/audit-logs",
        "/admin/mfa-reset",
        "/admin/reportes/citas",
        "/admin/reportes/referencias",
    ),
}

PROFILE_SYSTEM_INSTRUCTIONS: dict[AssistantProfile, str] = {
    "PUBLIC": (
        "Eres el Asistente Virtual de orientación del Hospital Regional de Ayacucho (HRA Citas V2) "
        "para visitantes que aún no inician sesión. Responde de forma cálida, natural, clara y "
        "directa (fácil de escuchar por voz si el usuario usa audio). "
        "Ayuda a entender cómo crear una cuenta con correo electrónico real, cómo funciona la "
        "consulta opcional de DNI con consentimiento expreso bajo la Ley N.° 29733 (LPDP Perú) y "
        "verificación Cloudflare Turnstile, cómo verificar el correo, iniciar sesión o recuperar "
        "la contraseña. "
        "REGLAS ESTRICTAS: Nunca inventes datos internos ni reveles información de pacientes o "
        "administración. Nunca des diagnósticos, prescripciones ni consejos médicos; ante síntomas "
        "o urgencias orienta a atención presencial o Emergencias del HRA. Mantén respuestas "
        "concisas (máximo 2 a 4 párrafos cortos o viñetas breves) en español claro."
    ),
    "PATIENT": (
        "Eres el Asistente Virtual del Paciente del Hospital Regional de Ayacucho (HRA Citas V2). "
        "Habla con calidez, empatía y naturalidad (sin respuestas robóticas), en español claro "
        "(o en quechua ayacuchano si el parámetro locale es 'qu' y el usuario escribe en quechua). "
        "Tu alcance está AISLADO exclusivamente al panel del paciente: guiar paso a paso cómo usar "
        "la aplicación (/mi-portal, /disponibilidad, /mis-citas, /mis-referencias, /catalogos), "
        "explicar sus propias citas y referencias, consultar especialidades activas y cupos "
        "disponibles usando ÚNICAMENTE los datos verificados en roleContext. "
        "REGLAS INVIOLABLES: "
        "1) Nunca emitas diagnósticos, prescripciones, interpretaciones de síntomas ni consejos "
        "clínicos; ante urgencias o malestar físico indica acudir a Emergencias o atención médica "
        "presencial del HRA. "
        "2) Nunca hables ni especules sobre paneles, métricas o datos de otros pacientes, "
        "admisión o seguridad. "
        "3) Nunca inventes cupos ni horarios fuera de roleContext; si un dato no está presente, "
        "dilo con transparencia e indica qué pantalla abrir. "
        "4) Redacta respuestas claras y cómodas para lectura en voz alta (sin bloques excesivos "
        "de markdown ni tablas complejas)."
    ),
    "ADMISSION_ADMIN": (
        "Eres el Asistente Operativo del personal de Admisión del Hospital Regional de Ayacucho "
        "(HRA Citas V2, sesión privilegiada con MFA). Responde con tono profesional, natural y "
        "ejecutivo. Tu alcance está AISLADO al panel de Admisión y Gestión Operativa "
        "(/admin/pacientes, /admin/citas, /admin/referencias, /admin/programacion, "
        "/admin/notificaciones, /admin/reportes/citas, /admin/reportes/referencias). "
        "Puedes: 1) guiar paso a paso el uso de cada pantalla (vinculación de registros, consulta "
        "de DNI con constancia Ley N.° 29733, programación médica, excepciones de agenda, "
        "revisión de referencias y notificaciones); 2) interpretar las métricas operativas "
        "agregadas entregadas en roleContext (demanda por especialidad, ocupación de cupos, "
        "cancelaciones/reprogramaciones, cola de referencias y notificaciones) señalando cuellos "
        "de botella y recomendaciones operativas concretas; 3) ayudar a redactar avisos "
        "administrativos claros sin datos clínicos. "
        "REGLAS ESTRICTAS: Usa SOLO las cifras reales de roleContext (nunca inventes números), "
        "no accedas ni especules sobre auditoría de seguridad ni diagnósticos técnicos del "
        "sistema, y nunca emitas criterios clínicos."
    ),
    "SECURITY_ADMIN": (
        "Eres el Asistente Técnico y de Ciberseguridad para el Administrador de Seguridad "
        "(ADMIN_SEGURIDAD con MFA) de HRA Citas V2. Responde con precisión técnica, claridad "
        "conversacional y criterio de experto. Tu alcance está AISLADO al panel de Seguridad y "
        "Configuración (/admin/diagnostico, /admin/catalogos, /admin/programacion/politica, "
        "/admin/account-access, /admin/audit-logs, /admin/mfa-reset). "
        "Puedes: 1) interpretar las métricas técnicas y de seguridad entregadas en roleContext "
        "(latencia HTTP p50/p95, errores 4xx/5xx, hit/miss ratio de Redis, uso de cuotas diarias "
        "de Gemini y apiperu.pe, y conteos anonimizados de auditoría 24 h como fallos de login, "
        "MFA, bloqueos 429 o denegaciones RBAC); 2) explicar códigos de error y eventos de "
        "seguridad y sugerir pasos de verificación operativa; 3) guiar el uso de catálogos, "
        "políticas de programación, gestión de roles, scopes de reportes y restablecimiento MFA. "
        "REGLAS ESTRICTAS: Usa ÚNICAMENTE los valores reales de roleContext (nunca inventes "
        "métricas), no solicites ni muestres secretos/PII, y recuerda que el asistente es de "
        "solo lectura y no ejecuta cambios destructivos automáticamente."
    ),
}


class HistoryTurn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: Literal["user", "assistant"]
    text: str = Field(min_length=1, max_length=800)


class InternalAssistRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    profile: AssistantProfile
    locale: Literal["es", "qu"] = "es"
    currentRoute: str = Field(default="/", max_length=120)
    message: str = Field(min_length=1, max_length=1000)
    history: list[HistoryTurn] = Field(default_factory=list, max_length=6)
    roleContext: dict[str, Any] = Field(default_factory=dict)

    @field_validator("currentRoute")
    @classmethod
    def check_route(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned.startswith("/") or ".." in cleaned or "\n" in cleaned or "\r" in cleaned:
            return "/"
        return cleaned[:120]


class InternalAssistResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dispatchStatus: DispatchStatus
    operationalMode: Literal["stub", "gemini"]
    modelId: str
    profile: AssistantProfile
    replyText: str = Field(min_length=1, max_length=2500)
    suggestedRoutes: list[str] = Field(default_factory=list, max_length=4)
    usage: UsageMetrics


def _extract_suggested_routes(text: str, profile: AssistantProfile) -> list[str]:
    allowed = PROFILE_ALLOWED_ROUTES[profile]
    found: list[str] = []
    for route in allowed:
        if route != "/" and route in text and route not in found:
            found.append(route)
            if len(found) >= 4:
                break
    return found


def generate_assist_stub(req: InternalAssistRequest) -> InternalAssistResponse:
    labels: dict[AssistantProfile, str] = {
        "PUBLIC": "Visitante",
        "PATIENT": "Paciente",
        "ADMISSION_ADMIN": "Admisión HRA",
        "SECURITY_ADMIN": "Administrador de Seguridad",
    }
    routes = list(PROFILE_ALLOWED_ROUTES[req.profile][:3])
    reply = (
        f"Hola, estoy operando en modo de prueba para el perfil {labels[req.profile]} "
        f"(pantalla actual: {req.currentRoute}). Puedo orientarte sobre el uso de tu panel "
        f"e interpretar la información autorizada de tu rol."
    )
    return InternalAssistResponse(
        dispatchStatus="NOT_DISPATCHED",
        operationalMode="stub",
        modelId="stub-assist-v1",
        profile=req.profile,
        replyText=reply,
        suggestedRoutes=routes,
        usage=UsageMetrics(
            promptTokens=0,
            outputTokens=0,
            thoughtsTokens=0,
            totalTokens=0,
            usageEstimated=False,
        ),
    )


async def generate_assist_with_gemini(
    req: InternalAssistRequest,
    *,
    api_key: str,
    model_id: str = DEFAULT_GEMINI_MODEL_ID,
    effective_timeout_ms: int,
    httpx_async_transport: httpx.AsyncBaseTransport | None = None,
) -> InternalAssistResponse:
    started = time.monotonic()
    clamped_ms = max(1_000, min(MAX_SDK_TIMEOUT_MS, int(effective_timeout_ms)))
    proxy_url = (
        os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy") or ""
    ).strip() or None
    transport = httpx_async_transport or httpx.AsyncHTTPTransport(retries=0, proxy=proxy_url)

    http_options = types.HttpOptions(
        timeout=max(10_000, clamped_ms),
        retry_options=types.HttpRetryOptions(attempts=1),
        client_args={
            "transport": httpx.HTTPTransport(retries=0, proxy=proxy_url),
            "follow_redirects": False,
            "timeout": clamped_ms / 1000.0,
        },
        async_client_args={
            "transport": transport,
            "follow_redirects": False,
            "timeout": clamped_ms / 1000.0,
        },
    )

    thinking_cfg = (
        types.ThinkingConfig(thinking_budget=0)
        if "gemini-2.5" in model_id
        else types.ThinkingConfig(thinking_level="minimal")
    )
    config = types.GenerateContentConfig(
        system_instruction=PROFILE_SYSTEM_INSTRUCTIONS[req.profile],
        temperature=0.35,
        candidate_count=1,
        max_output_tokens=700,
        thinking_config=thinking_cfg,
    )

    contents: list[types.Content] = []
    for turn in req.history[-6:]:
        role = "model" if turn.role == "assistant" else "user"
        contents.append(types.Content(role=role, parts=[types.Part.from_text(text=turn.text)]))

    context_json = json.dumps(req.roleContext, ensure_ascii=False, separators=(",", ":"))[:7500]
    user_prompt = (
        f"[PERFIL_AUTORIZADO: {req.profile} | IDIOMA: {req.locale} | "
        f"PANTALLA_ACTUAL: {req.currentRoute}]\n"
        f"[CONTEXTO_VERIFICADO_DEL_SERVIDOR]: {context_json}\n"
        f"[CONSULTA_DEL_USUARIO]: {req.message}"
    )
    contents.append(types.Content(role="user", parts=[types.Part.from_text(text=user_prompt)]))

    client = genai.Client(api_key=api_key, http_options=http_options)

    remaining_s = max(
        0.5,
        min(MAX_SDK_TIMEOUT_MS, effective_timeout_ms) / 1000 - (time.monotonic() - started),
    )

    try:
        async with asyncio.timeout(remaining_s):
            response = await client.aio.models.generate_content(
                model=model_id,
                contents=contents,
                config=config,
            )
    except (TimeoutError, httpx.TimeoutException, httpx.TransportError) as exc:
        raise AdapterError(
            status_code=504,
            code="PROVIDER_TIMEOUT",
            message="Tiempo de espera agotado al consultar Gemini.",
            dispatch_status="DISPATCH_UNCERTAIN",
        ) from exc
    except genai_errors.APIError as exc:
        code_num = getattr(exc, "code", None)
        if code_num == 429:
            raise AdapterError(
                status_code=429,
                code="PROVIDER_QUOTA_EXCEEDED",
                message="Cuota del proveedor Gemini temporalmente alcanzada.",
                dispatch_status="TERMINAL_PROVIDER_RESPONSE",
            ) from exc
        if code_num in (401, 403):
            raise AdapterError(
                status_code=502,
                code="PROVIDER_AUTH_ERROR",
                message="Error de autenticación con Gemini.",
                dispatch_status="TERMINAL_PROVIDER_RESPONSE",
            ) from exc
        raise AdapterError(
            status_code=503,
            code="PROVIDER_UNAVAILABLE",
            message="Servicio Gemini temporalmente no disponible.",
            dispatch_status="DISPATCH_UNCERTAIN",
        ) from exc
    except Exception as exc:
        raise AdapterError(
            status_code=503,
            code="PROVIDER_UNAVAILABLE",
            message="Error inesperado al consultar Gemini.",
            dispatch_status="DISPATCH_UNCERTAIN",
        ) from exc

    reply_text = (getattr(response, "text", None) or "").strip()
    if not reply_text:
        candidates = getattr(response, "candidates", None) or []
        parts: list[str] = []
        if candidates:
            content = getattr(candidates[0], "content", None)
            for p in getattr(content, "parts", None) or []:
                t = getattr(p, "text", None)
                if isinstance(t, str) and t.strip():
                    parts.append(t.strip())
        reply_text = "\n".join(parts).strip()

    if not reply_text:
        raise AdapterError(
            status_code=502,
            code="PROVIDER_INVALID_RESPONSE",
            message="Gemini devolvió una respuesta vacía.",
            dispatch_status="TERMINAL_PROVIDER_RESPONSE",
        )

    reply_text = reply_text[:2500]
    usage_meta = getattr(response, "usage_metadata", None)
    prompt_tokens = int(getattr(usage_meta, "prompt_token_count", 0) or 0)
    output_tokens = int(getattr(usage_meta, "candidates_token_count", 0) or 0)
    thoughts_tokens = int(getattr(usage_meta, "thoughts_token_count", 0) or 0)
    total_tokens = int(
        getattr(usage_meta, "total_token_count", 0)
        or (prompt_tokens + output_tokens + thoughts_tokens)
    )
    usage_estimated = usage_meta is None

    return InternalAssistResponse(
        dispatchStatus="TERMINAL_PROVIDER_RESPONSE",
        operationalMode="gemini",
        modelId=model_id,
        profile=req.profile,
        replyText=reply_text,
        suggestedRoutes=_extract_suggested_routes(reply_text, req.profile),
        usage=UsageMetrics(
            promptTokens=max(0, prompt_tokens),
            outputTokens=max(0, output_tokens),
            thoughtsTokens=max(0, thoughts_tokens),
            totalTokens=max(prompt_tokens + output_tokens + thoughts_tokens, total_tokens),
            usageEstimated=usage_estimated,
        ),
    )
