from __future__ import annotations

import asyncio
import json
import os
import time

import httpx
from google import genai
from google.genai import errors as genai_errors
from google.genai import types

from app.config import DEFAULT_GEMINI_MODEL_ID, MAX_SDK_TIMEOUT_MS
from app.model_adapter import (
    AdapterError,
    InternalTurnRequest,
    InternalTurnResponse,
    UsageMetrics,
    validate_proposed_tool_call,
)

SYSTEM_INSTRUCTION = (
    "Eres el Asistente Virtual Administrativo del Hospital Regional de Ayacucho (HRA). "
    "Responde únicamente sobre procedimientos administrativos, especialidades, cupos, "
    "citas propias, referencias y borradores sin reserva. "
    "Nunca emitas diagnósticos, prescripciones ni consejos clínicos. "
    "Nunca ejecutes confirmaciones ni cancelaciones definitivas. "
    "Propón como máximo una herramienta autorizada por turno."
)

TOOL_DECLARATIONS: list[types.FunctionDeclaration] = [
    types.FunctionDeclaration(
        name="get_help_article",
        description="Consulta artículos curados de FAQ administrativa del prototipo HRA.",
        parameters=types.Schema(
            type=types.Type.OBJECT,
            properties={
                "category": types.Schema(
                    type=types.Type.STRING,
                    enum=["CITAS", "REFERENCIAS", "PORTAL", "HORARIOS", "EMERGENCIAS"],
                ),
                "terms": types.Schema(
                    type=types.Type.ARRAY,
                    items=types.Schema(type=types.Type.STRING),
                ),
                "locale": types.Schema(type=types.Type.STRING, enum=["es", "qu"]),
            },
            required=["terms"],
        ),
    ),
    types.FunctionDeclaration(
        name="search_specialties",
        description="Consulta especialidades médicas activas registradas en Express.",
        parameters=types.Schema(
            type=types.Type.OBJECT,
            properties={"queryTerm": types.Schema(type=types.Type.STRING)},
        ),
    ),
    types.FunctionDeclaration(
        name="search_available_slots",
        description="Consulta cupos disponibles autoritativos por especialidad y fecha.",
        parameters=types.Schema(
            type=types.Type.OBJECT,
            properties={
                "specialtyCode": types.Schema(type=types.Type.STRING),
                "fromDate": types.Schema(type=types.Type.STRING),
                "toDate": types.Schema(type=types.Type.STRING),
                "modality": types.Schema(
                    type=types.Type.STRING,
                    enum=["SIS", "PARTICULAR", "REFERRED"],
                ),
            },
            required=["specialtyCode", "fromDate"],
        ),
    ),
    types.FunctionDeclaration(
        name="get_my_appointments",
        description="Consulta citas propias del usuario autenticado.",
        parameters=types.Schema(
            type=types.Type.OBJECT,
            properties={
                "statusFilter": types.Schema(type=types.Type.STRING, enum=["UPCOMING", "ALL"]),
                "limit": types.Schema(type=types.Type.INTEGER),
            },
        ),
    ),
    types.FunctionDeclaration(
        name="get_my_referrals",
        description="Consulta referencias recibidas propias del usuario autenticado.",
        parameters=types.Schema(
            type=types.Type.OBJECT,
            properties={
                "statusFilter": types.Schema(type=types.Type.STRING, enum=["ACTIVE", "ALL"]),
                "limit": types.Schema(type=types.Type.INTEGER),
            },
        ),
    ),
    types.FunctionDeclaration(
        name="draft_appointment",
        description="Prepara borrador de cita sin reservar cupo usando un handle opaco.",
        parameters=types.Schema(
            type=types.Type.OBJECT,
            properties={
                "slotOpaqueHandle": types.Schema(type=types.Type.STRING),
                "modality": types.Schema(
                    type=types.Type.STRING,
                    enum=["SIS", "PARTICULAR", "REFERRED"],
                ),
            },
            required=["slotOpaqueHandle", "modality"],
        ),
    ),
]

TOOL_TO_INTENT: dict[str, str] = {
    "get_help_article": "FAQ_HELP",
    "search_specialties": "SEARCH_SPECIALTIES",
    "search_available_slots": "SEARCH_SLOTS",
    "get_my_appointments": "MY_APPOINTMENTS",
    "get_my_referrals": "MY_REFERRALS",
    "draft_appointment": "DRAFT_BOOKING",
}


class GeminiModelAdapter:
    """Replaceable Gemini API adapter using google-genai with strict timeout and 0 retries."""

    def __init__(
        self,
        *,
        api_key: str,
        model_id: str = DEFAULT_GEMINI_MODEL_ID,
        httpx_async_transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._api_key = api_key
        self._model_id = model_id
        self._httpx_async_transport = httpx_async_transport

    def build_http_options(self, effective_timeout_ms: int) -> types.HttpOptions:
        clamped_ms = max(1_000, min(MAX_SDK_TIMEOUT_MS, int(effective_timeout_ms)))
        proxy_url = (
            os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy") or ""
        ).strip() or None
        transport = self._httpx_async_transport or httpx.AsyncHTTPTransport(
            retries=0,
            proxy=proxy_url,
        )
        return types.HttpOptions(
            timeout=clamped_ms,
            retry_options=types.HttpRetryOptions(attempts=1),
            client_args={
                "transport": httpx.HTTPTransport(retries=0, proxy=proxy_url),
                "follow_redirects": False,
            },
            async_client_args={"transport": transport, "follow_redirects": False},
        )

    def build_generate_config(self, allowed_tools: list[str]) -> types.GenerateContentConfig:
        decls = [d for d in TOOL_DECLARATIONS if d.name in allowed_tools]
        thinking_cfg = (
            types.ThinkingConfig(thinking_budget=0)
            if "gemini-2.5" in self._model_id
            else types.ThinkingConfig(thinking_level="minimal")
        )
        return types.GenerateContentConfig(
            system_instruction=SYSTEM_INSTRUCTION,
            temperature=0.0,
            candidate_count=1,
            max_output_tokens=1024,
            thinking_config=thinking_cfg,
            automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True),
            tools=[types.Tool(function_declarations=decls)] if decls else None,
        )

    async def generate_turn(
        self,
        req: InternalTurnRequest,
        *,
        effective_timeout_ms: int,
    ) -> InternalTurnResponse:
        started = time.monotonic()
        http_options = self.build_http_options(effective_timeout_ms)
        config = self.build_generate_config(req.allowedTools)
        client = genai.Client(api_key=self._api_key, http_options=http_options)
        prompt_payload = json.dumps(
            req.reconstructedQuery.model_dump(exclude_none=True),
            ensure_ascii=False,
            separators=(",", ":"),
        )

        try:
            async with asyncio.timeout(
                max(
                    0,
                    min(MAX_SDK_TIMEOUT_MS, effective_timeout_ms) / 1000
                    - (time.monotonic() - started),
                )
            ):
                response = await client.aio.models.generate_content(
                    model=self._model_id,
                    contents=prompt_payload,
                    config=config,
                )
        except (TimeoutError, httpx.TimeoutException, httpx.TransportError) as exc:
            raise AdapterError(
                status_code=504,
                code="PROVIDER_TIMEOUT",
                message="Tiempo de espera agotado o fallo de transporte hacia el proveedor.",
                dispatch_status="DISPATCH_UNCERTAIN",
            ) from exc
        except genai_errors.APIError as exc:
            code_num = getattr(exc, "code", None)
            if code_num == 429:
                raise AdapterError(
                    status_code=429,
                    code="PROVIDER_QUOTA_EXCEEDED",
                    message="Cuota del proveedor alcanzada.",
                    dispatch_status="TERMINAL_PROVIDER_RESPONSE",
                ) from exc
            if code_num in (401, 403):
                raise AdapterError(
                    status_code=502,
                    code="PROVIDER_AUTH_ERROR",
                    message="Error de autenticación con el proveedor.",
                    dispatch_status="TERMINAL_PROVIDER_RESPONSE",
                ) from exc
            if code_num == 503:
                raise AdapterError(
                    status_code=503,
                    code="PROVIDER_UNAVAILABLE",
                    message="Proveedor temporalmente no disponible.",
                    dispatch_status="TERMINAL_PROVIDER_RESPONSE",
                ) from exc
            raise AdapterError(
                status_code=502,
                code="PROVIDER_INVALID_RESPONSE",
                message="Respuesta de error del proveedor.",
                dispatch_status="TERMINAL_PROVIDER_RESPONSE",
            ) from exc

        finally:
            await client.aio.aclose()
            client.close()

        candidates = getattr(response, "candidates", None) or []
        if len(candidates) != 1:
            raise AdapterError(
                status_code=502,
                code="PROVIDER_INVALID_RESPONSE",
                message="El proveedor no devolvió candidatos válidos.",
                dispatch_status="TERMINAL_PROVIDER_RESPONSE",
            )

        candidate = candidates[0]
        raw_finish = str(getattr(candidate, "finish_reason", "STOP") or "STOP").upper()
        if raw_finish not in ("STOP", "FINISHREASON.STOP"):
            raise AdapterError(
                status_code=502,
                code="PROVIDER_INVALID_RESPONSE",
                message="Salida truncada del proveedor (MAX_TOKENS).",
                dispatch_status="TERMINAL_PROVIDER_RESPONSE",
            )
        finish_reason = "STOP"

        content = getattr(candidate, "content", None)
        parts = getattr(content, "parts", None) or []
        function_calls = [
            getattr(part, "function_call", None)
            for part in parts
            if getattr(part, "function_call", None) is not None
        ]
        if len(function_calls) > 1:
            raise AdapterError(
                status_code=502,
                code="PROVIDER_MULTIPLE_TOOL_CALLS",
                message="El proveedor propuso múltiples herramientas en un mismo turno.",
                dispatch_status="TERMINAL_PROVIDER_RESPONSE",
            )

        proposed_call = None
        intent_code = "UNKNOWN"
        if len(function_calls) == 1:
            fc = function_calls[0]
            fc_name = str(getattr(fc, "name", "") or "")
            fc_args = dict(getattr(fc, "args", None) or {})
            proposed_call = validate_proposed_tool_call(
                name=fc_name,
                arguments=fc_args,
                allowed_tools=req.allowedTools,
                allowed_opaque_handles=req.allowedOpaqueHandles,
            )
            intent_code = TOOL_TO_INTENT.get(proposed_call.name, "UNKNOWN")

        text_parts = [
            str(getattr(part, "text", "")) for part in parts if getattr(part, "text", None)
        ]
        assistant_text = "\n".join(text_parts).strip()[:1500] or None

        usage_meta = getattr(response, "usage_metadata", None)
        if usage_meta is not None:
            prompt_t = int(getattr(usage_meta, "prompt_token_count", 0) or 0)
            output_t = int(getattr(usage_meta, "candidates_token_count", 0) or 0)
            thoughts_t = int(getattr(usage_meta, "thoughts_token_count", 0) or 0)
            total_t = int(
                getattr(usage_meta, "total_token_count", prompt_t + output_t + thoughts_t)
                or (prompt_t + output_t + thoughts_t)
            )
            usage = UsageMetrics(
                promptTokens=prompt_t,
                outputTokens=output_t,
                thoughtsTokens=thoughts_t,
                totalTokens=total_t,
                usageEstimated=False,
            )
        else:
            usage = UsageMetrics(
                promptTokens=0,
                outputTokens=0,
                thoughtsTokens=0,
                totalTokens=0,
                usageEstimated=True,
            )

        return InternalTurnResponse(
            dispatchStatus="TERMINAL_PROVIDER_RESPONSE",
            operationalMode="gemini",
            modelId=self._model_id,
            intentCode=intent_code,  # type: ignore[arg-type]
            proposedToolCall=proposed_call,
            assistantText=assistant_text,
            finishReason=finish_reason,  # type: ignore[arg-type]
            usage=usage,
        )
