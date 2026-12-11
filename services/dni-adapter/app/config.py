from __future__ import annotations

import os
import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Literal

PLACEHOLDER_RE = re.compile(r"(replace_with|change_me|example|placeholder)", re.IGNORECASE)

STARTUP_QUARANTINE_SECONDS = 65.0
MAX_BODY_BYTES = 1024
MAX_REPLAY_ENTRIES = 4096


@dataclass(frozen=True)
class DniAdapterSettings:
    mode: Literal["stub"] = "stub"
    internal_secret: str = ""
    max_body_bytes: int = MAX_BODY_BYTES
    replay_max_entries: int = MAX_REPLAY_ENTRIES
    startup_quarantine_seconds: float = STARTUP_QUARANTINE_SECONDS

    def __post_init__(self) -> None:
        if self.mode != "stub":
            raise ValueError(
                "DNI_ADAPTER_MODE solo admite 'stub' en la versión entregable de SPEC-011; "
                "'sandbox' y 'live' están prohibidos en todos los entornos ejecutables."
            )
        if len(self.internal_secret) < 32 or PLACEHOLDER_RE.search(self.internal_secret):
            raise ValueError(
                "DNI_ADAPTER_INTERNAL_SECRET debe tener >= 32 caracteres y no usar placeholders."
            )
        if self.max_body_bytes < 64 or self.max_body_bytes > MAX_BODY_BYTES:
            raise ValueError("max_body_bytes debe permanecer entre 64 y 1024 bytes.")
        if self.replay_max_entries < 1 or self.replay_max_entries > MAX_REPLAY_ENTRIES:
            raise ValueError("replay_max_entries debe permanecer entre 1 y 4096.")
        if self.startup_quarantine_seconds < STARTUP_QUARANTINE_SECONDS:
            raise ValueError(
                "startup_quarantine_seconds no puede reducirse por debajo de 65 segundos."
            )


def load_settings(env: Mapping[str, str] | None = None) -> DniAdapterSettings:
    source = env if env is not None else os.environ
    raw_mode = source.get("DNI_ADAPTER_MODE", "stub").strip().lower()
    if raw_mode != "stub":
        raise ValueError(
            "DNI_ADAPTER_MODE solo admite 'stub' en la versión entregable de SPEC-011; "
            "'sandbox' y 'live' están prohibidos en todos los entornos ejecutables."
        )
    secret = source.get("DNI_ADAPTER_INTERNAL_SECRET", "").strip()
    # Startup quarantine is fixed at 65.0s and cannot be bypassed via environment variables.
    return DniAdapterSettings(
        mode="stub",
        internal_secret=secret,
        max_body_bytes=MAX_BODY_BYTES,
        replay_max_entries=MAX_REPLAY_ENTRIES,
        startup_quarantine_seconds=STARTUP_QUARANTINE_SECONDS,
    )
