from __future__ import annotations

import os
import re
from dataclasses import dataclass
from typing import Literal

PLACEHOLDER_RE = re.compile(r"(replace_with|change_me|example|placeholder)", re.IGNORECASE)

MAX_REPLAY_ENTRIES = 10_000
STARTUP_QUARANTINE_SECONDS = 65.0
MAX_BODY_BYTES = 16 * 1024
MAX_WALL_CLOCK_DRIFT_MS = 2_000
MIN_BUDGET_MS = 1_500
MAX_BUDGET_MS = 10_000
MIN_SDK_DISPATCH_MS = 1_000
MAX_SDK_TIMEOUT_MS = 8_000
DEFAULT_GEMINI_MODEL_ID = "gemini-3.1-flash-lite"


@dataclass(frozen=True)
class AiAssistantSettings:
    mode: Literal["stub", "gemini"]
    internal_secret: str
    gemini_api_key: str | None = None
    gemini_model_id: str = DEFAULT_GEMINI_MODEL_ID
    allow_gemini_in_test_transport: bool = False

    def __post_init__(self) -> None:
        if self.mode not in ("stub", "gemini"):
            raise ValueError("AI_ASSISTANT_MODE inválido; solo se permite 'stub' en entregable.")
        if self.mode == "gemini" and not self.allow_gemini_in_test_transport:
            raise ValueError(
                "AI_ASSISTANT_MODE=gemini está deshabilitado en entornos entregables "
                "hasta completar Gate B1 (T050)."
            )
        if len(self.internal_secret) < 32 or PLACEHOLDER_RE.search(self.internal_secret):
            raise ValueError(
                "AI_ASSISTANT_INTERNAL_SECRET requiere al menos 32 caracteres no marcadores."
            )
        if self.mode == "gemini" and (
            not self.gemini_api_key
            or len(self.gemini_api_key) < 16
            or PLACEHOLDER_RE.search(self.gemini_api_key)
        ):
            raise ValueError("GEMINI_API_KEY inválida para transporte de prueba.")


def load_settings_from_env() -> AiAssistantSettings:
    raw_mode = os.environ.get("AI_ASSISTANT_MODE", "stub").strip().lower()
    secret = os.environ.get("AI_ASSISTANT_INTERNAL_SECRET", "").strip()
    if raw_mode == "gemini":
        authorized = os.environ.get("AI_ASSISTANT_GEMINI_AUTHORIZED", "").strip().lower() == "true"
        if not authorized:
            raise ValueError(
                "AI_ASSISTANT_MODE debe ser 'stub' en entornos entregables "
                "(modo 'gemini' bloqueado hasta Gate B1 T050)."
            )
        gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
        model_id = (
            os.environ.get("AI_ASSISTANT_GEMINI_MODEL", "gemini-2.5-flash-lite").strip()
            or "gemini-2.5-flash-lite"
        )
        return AiAssistantSettings(
            mode="gemini",
            internal_secret=secret,
            gemini_api_key=gemini_key,
            gemini_model_id=model_id,
            allow_gemini_in_test_transport=True,
        )
    if raw_mode != "stub":
        raise ValueError(
            "AI_ASSISTANT_MODE debe ser 'stub' en entornos entregables "
            "(modo 'gemini' bloqueado hasta Gate B1 T050)."
        )
    return AiAssistantSettings(mode="stub", internal_secret=secret)
