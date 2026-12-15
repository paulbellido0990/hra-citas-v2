from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Literal

SYNTHETIC_DNI_RE = re.compile(r"^9[0-9]{7}$")
PERUVIAN_DNI_RE = re.compile(r"^[0-9]{8}$")
WHITESPACE_RE = re.compile(r"\s+")


class DniValidationError(ValueError):
    def __init__(
        self, message: str = "El DNI sintético debe tener 8 dígitos e iniciar en 9."
    ) -> None:
        super().__init__(message)


class ProviderResponseError(Exception):
    def __init__(
        self,
        *,
        status_code: int,
        code: str,
        message: str,
        retry_after: int | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.retry_after = retry_after


@dataclass(frozen=True)
class ProviderLookupResult:
    status: Literal["MATCHED", "NOT_FOUND"]
    operational_mode: Literal["stub", "sandbox", "live"]
    observed_at: str
    normalized_identity: dict[str, str] | None = None


def validate_synthetic_dni(raw_dni: Any) -> str:
    if not isinstance(raw_dni, str):
        raise DniValidationError()
    trimmed = raw_dni.strip()
    if not SYNTHETIC_DNI_RE.match(trimmed):
        raise DniValidationError()
    return trimmed


def validate_dni(raw_dni: Any, *, allow_real_dni: bool = False) -> str:
    if not allow_real_dni:
        return validate_synthetic_dni(raw_dni)
    if not isinstance(raw_dni, str):
        raise DniValidationError("El DNI debe contener exactamente 8 dígitos numéricos.")
    trimmed = raw_dni.strip()
    if not PERUVIAN_DNI_RE.match(trimmed):
        raise DniValidationError("El DNI debe contener exactamente 8 dígitos numéricos.")
    return trimmed


def _clean_text(value: Any, max_len: int) -> str | None:
    if not isinstance(value, str):
        return None
    cleaned = WHITESPACE_RE.sub(" ", value).strip()
    if not cleaned:
        return None
    return cleaned[:max_len]


def normalize_apiperu_pe_payload(payload: Any, *, expected_dni: str) -> dict[str, str]:
    """Validates and normalizes apiperu.pe POST /dni payload (OBS-011-05, OBS-011-13)."""
    if not isinstance(payload, dict) or payload.get("success") is not True:
        raise ProviderResponseError(
            status_code=502,
            code="PROVIDER_INVALID_RESPONSE",
            message="Respuesta del proveedor sin bandera success=true.",
        )

    data = payload.get("data")
    if not isinstance(data, dict):
        raise ProviderResponseError(
            status_code=502,
            code="PROVIDER_INVALID_RESPONSE",
            message="Respuesta del proveedor sin objeto data.",
        )

    # OBS-011-13: Strictly require data.numero === expected_dni; do not accept unverified data.dni.
    numero = data.get("numero")
    if not isinstance(numero, str) or numero.strip() != expected_dni:
        raise ProviderResponseError(
            status_code=502,
            code="PROVIDER_INVALID_RESPONSE",
            message="El número de documento devuelto no coincide con el DNI solicitado.",
        )

    given_names = _clean_text(data.get("nombres"), 80)
    paternal = _clean_text(data.get("apellido_paterno"), 60)
    maternal = _clean_text(data.get("apellido_materno"), 60)
    full_name = _clean_text(data.get("nombre_completo"), 160)

    if not full_name:
        parts = [p for p in (given_names, paternal, maternal) if p]
        full_name = _clean_text(" ".join(parts), 160)

    if not full_name or len(full_name) < 3 or len(full_name) > 160:
        raise ProviderResponseError(
            status_code=502,
            code="PROVIDER_INVALID_RESPONSE",
            message="Nombre normalizado inválido o incompleto.",
        )

    result: dict[str, str] = {"fullName": full_name}
    if given_names:
        result["givenNames"] = given_names
    if paternal:
        result["paternalSurname"] = paternal
    if maternal:
        result["maternalSurname"] = maternal
    return result
