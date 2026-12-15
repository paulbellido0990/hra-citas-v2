from __future__ import annotations

import re
from typing import Any, Literal, Protocol

from pydantic import BaseModel, ConfigDict, Field, field_validator

ALLOWED_TOOL_NAMES = frozenset(
    {
        "get_help_article",
        "search_specialties",
        "search_available_slots",
        "get_my_appointments",
        "get_my_referrals",
        "draft_appointment",
    }
)
FORBIDDEN_TOOL_NAMES = frozenset({"confirm_appointment", "cancel_my_appointment"})

TERM_RE = re.compile(r"^[a-z0-9_-]{1,32}$")
SPECIALTY_CODE_RE = re.compile(r"^[A-Z0-9_-]{2,32}$")
DATE_ISO_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
OPAQUE_HANDLE_RE = re.compile(r"^(slot|appt|ref)_[0-9a-f]{8}$")
SLOT_HANDLE_RE = re.compile(r"^slot_[0-9a-f]{8}$")
DIGITS_7_9_RE = re.compile(r"^\d{7,9}$")

AdministrativeTopic = Literal[
    "SLOTS",
    "SPECIALTIES",
    "APPOINTMENTS",
    "REFERRALS",
    "BOOKING_DRAFT",
    "FAQ",
    "GENERAL_ADMIN",
]
Modality = Literal["SIS", "PARTICULAR", "REFERRED"]
FaqCategory = Literal["CITAS", "REFERENCIAS", "PORTAL", "HORARIOS", "EMERGENCIAS"]
DispatchStatus = Literal[
    "NOT_DISPATCHED",
    "TERMINAL_PROVIDER_RESPONSE",
    "DISPATCH_UNCERTAIN",
]


class ValidatedParams(BaseModel):
    model_config = ConfigDict(extra="forbid")

    specialtyCode: str | None = None
    fromDate: str | None = None
    toDate: str | None = None
    modality: Modality | None = None
    faqCategory: FaqCategory | None = None
    opaqueHandle: str | None = None

    @field_validator("specialtyCode")
    @classmethod
    def check_specialty(cls, v: str | None) -> str | None:
        if v is not None and not SPECIALTY_CODE_RE.match(v):
            raise ValueError("specialtyCode inválido")
        return v

    @field_validator("fromDate", "toDate")
    @classmethod
    def check_date(cls, v: str | None) -> str | None:
        if v is not None and not DATE_ISO_RE.match(v):
            raise ValueError("fecha ISO YYYY-MM-DD inválida")
        return v

    @field_validator("opaqueHandle")
    @classmethod
    def check_handle(cls, v: str | None) -> str | None:
        if v is not None and not OPAQUE_HANDLE_RE.match(v):
            raise ValueError("opaqueHandle inválido")
        return v


class ReconstructedQuery(BaseModel):
    model_config = ConfigDict(extra="forbid")

    administrativeTopic: AdministrativeTopic
    normalizedTerms: list[str] = Field(default_factory=list, max_length=24)
    validatedParams: ValidatedParams = Field(default_factory=ValidatedParams)

    @field_validator("normalizedTerms")
    @classmethod
    def check_terms(cls, terms: list[str]) -> list[str]:
        for t in terms:
            if not TERM_RE.match(t) or DIGITS_7_9_RE.match(t):
                raise ValueError("normalizedTerms contiene término no permitido")
        return terms


class InternalTurnRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    locale: Literal["es", "qu"] = "es"
    reconstructedQuery: ReconstructedQuery
    allowedOpaqueHandles: list[str] = Field(default_factory=list, max_length=8)
    allowedTools: list[str] = Field(min_length=1, max_length=6)

    @field_validator("allowedOpaqueHandles")
    @classmethod
    def check_handles(cls, handles: list[str]) -> list[str]:
        for h in handles:
            if not OPAQUE_HANDLE_RE.match(h):
                raise ValueError("allowedOpaqueHandles contiene token inválido")
        return handles

    @field_validator("allowedTools")
    @classmethod
    def check_tools(cls, tools: list[str]) -> list[str]:
        for tool in tools:
            if tool in FORBIDDEN_TOOL_NAMES or tool not in ALLOWED_TOOL_NAMES:
                raise ValueError(f"Herramienta no permitida en contrato interno: {tool}")
        return tools


class ProposedToolCall(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Literal[
        "get_help_article",
        "search_specialties",
        "search_available_slots",
        "get_my_appointments",
        "get_my_referrals",
        "draft_appointment",
    ]
    arguments: dict[str, Any] = Field(default_factory=dict)


class UsageMetrics(BaseModel):
    model_config = ConfigDict(extra="forbid")

    promptTokens: int = Field(ge=0)
    outputTokens: int = Field(ge=0)
    thoughtsTokens: int = Field(ge=0)
    totalTokens: int = Field(ge=0)
    usageEstimated: bool = False


class InternalTurnResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dispatchStatus: DispatchStatus
    operationalMode: Literal["stub", "gemini"]
    modelId: str
    intentCode: Literal[
        "FAQ_HELP",
        "SEARCH_SPECIALTIES",
        "SEARCH_SLOTS",
        "MY_APPOINTMENTS",
        "MY_REFERRALS",
        "DRAFT_BOOKING",
        "UNKNOWN",
    ]
    proposedToolCall: ProposedToolCall | None = None
    assistantText: str | None = Field(default=None, max_length=1500)
    finishReason: Literal["STOP", "MAX_TOKENS", "SAFETY"] = "STOP"
    usage: UsageMetrics


class AdapterError(Exception):
    def __init__(
        self,
        *,
        status_code: int,
        code: str,
        message: str,
        dispatch_status: DispatchStatus,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.dispatch_status = dispatch_status


class ModelAdapter(Protocol):
    async def generate_turn(
        self,
        req: InternalTurnRequest,
        *,
        effective_timeout_ms: int,
    ) -> InternalTurnResponse: ...


def validate_proposed_tool_call(
    *,
    name: str,
    arguments: dict[str, Any],
    allowed_tools: list[str],
    allowed_opaque_handles: list[str],
) -> ProposedToolCall:
    """Strictly validate tool name and arguments against internal contract schemas."""
    if name in FORBIDDEN_TOOL_NAMES or name not in ALLOWED_TOOL_NAMES or name not in allowed_tools:
        raise AdapterError(
            status_code=502,
            code="PROVIDER_UNKNOWN_TOOL",
            message="El proveedor propuso una herramienta no autorizada.",
            dispatch_status="TERMINAL_PROVIDER_RESPONSE",
        )

    if not isinstance(arguments, dict):
        raise AdapterError(
            status_code=502,
            code="PROVIDER_INVALID_RESPONSE",
            message="Argumentos de herramienta inválidos.",
            dispatch_status="TERMINAL_PROVIDER_RESPONSE",
        )

    keys = set(arguments.keys())
    if name == "get_help_article":
        if not keys <= {"category", "terms", "locale"}:
            raise AdapterError(
                status_code=502,
                code="PROVIDER_INVALID_RESPONSE",
                message="Parámetros adicionales no permitidos en get_help_article.",
                dispatch_status="TERMINAL_PROVIDER_RESPONSE",
            )
        terms = arguments.get("terms")
        if not isinstance(terms, list) or not (1 <= len(terms) <= 8):
            raise AdapterError(
                status_code=502,
                code="PROVIDER_INVALID_RESPONSE",
                message="get_help_article requiere 1..8 términos.",
                dispatch_status="TERMINAL_PROVIDER_RESPONSE",
            )
        if not all(isinstance(t, str) and TERM_RE.match(t) for t in terms):
            raise AdapterError(
                status_code=502,
                code="PROVIDER_INVALID_RESPONSE",
                message="Término inválido en get_help_article.",
                dispatch_status="TERMINAL_PROVIDER_RESPONSE",
            )
    elif name == "search_specialties":
        if not keys <= {"queryTerm"}:
            raise AdapterError(
                status_code=502,
                code="PROVIDER_INVALID_RESPONSE",
                message="Parámetros adicionales no permitidos en search_specialties.",
                dispatch_status="TERMINAL_PROVIDER_RESPONSE",
            )
        qt = arguments.get("queryTerm")
        if qt is not None and (not isinstance(qt, str) or not TERM_RE.match(qt)):
            raise AdapterError(
                status_code=502,
                code="PROVIDER_INVALID_RESPONSE",
                message="queryTerm inválido en search_specialties.",
                dispatch_status="TERMINAL_PROVIDER_RESPONSE",
            )
    elif name == "search_available_slots":
        if not keys <= {"specialtyCode", "fromDate", "toDate", "modality"}:
            raise AdapterError(
                status_code=502,
                code="PROVIDER_INVALID_RESPONSE",
                message="Parámetros adicionales no permitidos en search_available_slots.",
                dispatch_status="TERMINAL_PROVIDER_RESPONSE",
            )
        sc = arguments.get("specialtyCode")
        fd = arguments.get("fromDate")
        if (
            not isinstance(sc, str)
            or not SPECIALTY_CODE_RE.match(sc)
            or not isinstance(fd, str)
            or not DATE_ISO_RE.match(fd)
        ):
            raise AdapterError(
                status_code=502,
                code="PROVIDER_INVALID_RESPONSE",
                message="specialtyCode o fromDate inválidos en search_available_slots.",
                dispatch_status="TERMINAL_PROVIDER_RESPONSE",
            )
        mod = arguments.get("modality")
        if mod is not None and mod not in ("SIS", "PARTICULAR", "REFERRED"):
            raise AdapterError(
                status_code=502,
                code="PROVIDER_INVALID_RESPONSE",
                message="modality inválida en search_available_slots.",
                dispatch_status="TERMINAL_PROVIDER_RESPONSE",
            )
    elif name in ("get_my_appointments", "get_my_referrals"):
        if not keys <= {"statusFilter", "limit"}:
            raise AdapterError(
                status_code=502,
                code="PROVIDER_INVALID_RESPONSE",
                message=f"Parámetros adicionales no permitidos en {name}.",
                dispatch_status="TERMINAL_PROVIDER_RESPONSE",
            )
        lim = arguments.get("limit")
        if lim is not None and (
            not isinstance(lim, int) or isinstance(lim, bool) or not (1 <= lim <= 10)
        ):
            raise AdapterError(
                status_code=502,
                code="PROVIDER_INVALID_RESPONSE",
                message=f"limit inválido en {name}.",
                dispatch_status="TERMINAL_PROVIDER_RESPONSE",
            )
    elif name == "draft_appointment":
        if keys != {"slotOpaqueHandle", "modality"}:
            raise AdapterError(
                status_code=502,
                code="PROVIDER_INVALID_RESPONSE",
                message="draft_appointment requiere exactamente slotOpaqueHandle y modality.",
                dispatch_status="TERMINAL_PROVIDER_RESPONSE",
            )
        handle = arguments.get("slotOpaqueHandle")
        mod = arguments.get("modality")
        if (
            not isinstance(handle, str)
            or not SLOT_HANDLE_RE.match(handle)
            or handle not in allowed_opaque_handles
            or mod not in ("SIS", "PARTICULAR", "REFERRED")
        ):
            raise AdapterError(
                status_code=502,
                code="PROVIDER_INVALID_RESPONSE",
                message="slotOpaqueHandle no autorizado o modality inválida en draft_appointment.",
                dispatch_status="TERMINAL_PROVIDER_RESPONSE",
            )

    return ProposedToolCall(name=name, arguments=arguments)  # type: ignore[arg-type]
