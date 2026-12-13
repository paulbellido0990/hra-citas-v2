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
    mode: Literal["stub", "live"] = "stub"
    internal_secret: str = ""
    live_authorized: bool = False
    apiperu_token: str | None = None
    apiperu_base_url: str = "https://api.apiperu.dev"
    apiperu_dni_path: str = "/dni"
    max_body_bytes: int = MAX_BODY_BYTES
    replay_max_entries: int = MAX_REPLAY_ENTRIES
    startup_quarantine_seconds: float = STARTUP_QUARANTINE_SECONDS

    def __post_init__(self) -> None:
        if self.mode not in ("stub", "live"):
            raise ValueError(
                "DNI_ADAPTER_MODE solo admite 'stub' en la versión entregable de SPEC-011; "
                "'sandbox' y 'live' están prohibidos en todos los entornos ejecutables."
            )
        if self.mode == "live" and not self.live_authorized:
            raise ValueError(
                "DNI_ADAPTER_MODE solo admite 'stub' en la versión entregable de SPEC-011; "
                "'sandbox' y 'live' están prohibidos en todos los entornos ejecutables."
            )
        if self.mode == "live" and (
            not self.apiperu_token
            or len(self.apiperu_token) < 16
            or PLACEHOLDER_RE.search(self.apiperu_token)
        ):
            raise ValueError(
                "APIPERU_API_TOKEN debe tener >= 16 caracteres y no usar placeholders en modo live."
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
    secret = source.get("DNI_ADAPTER_INTERNAL_SECRET", "").strip()
    live_authorized = source.get("DNI_ADAPTER_LIVE_AUTHORIZED", "").strip().lower() == "true"

    if raw_mode == "live" and live_authorized:
        token = source.get("APIPERU_API_TOKEN", "").strip()
        base_url = (
            source.get("APIPERU_BASE_URL", "https://api.apiperu.dev").strip()
            or "https://api.apiperu.dev"
        )
        dni_path = source.get("APIPERU_DNI_PATH", "/dni").strip() or "/dni"
        return DniAdapterSettings(
            mode="live",
            internal_secret=secret,
            live_authorized=True,
            apiperu_token=token,
            apiperu_base_url=base_url,
            apiperu_dni_path=dni_path,
            max_body_bytes=MAX_BODY_BYTES,
            replay_max_entries=MAX_REPLAY_ENTRIES,
            startup_quarantine_seconds=STARTUP_QUARANTINE_SECONDS,
        )

    if raw_mode != "stub":
        raise ValueError(
            "DNI_ADAPTER_MODE solo admite 'stub' en la versión entregable de SPEC-011; "
            "'sandbox' y 'live' están prohibidos en todos los entornos ejecutables."
        )
    # Startup quarantine is fixed at 65.0s and cannot be bypassed via environment variables.
    return DniAdapterSettings(
        mode="stub",
        internal_secret=secret,
        max_body_bytes=MAX_BODY_BYTES,
        replay_max_entries=MAX_REPLAY_ENTRIES,
        startup_quarantine_seconds=STARTUP_QUARANTINE_SECONDS,
    )
