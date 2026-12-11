from __future__ import annotations

import asyncio
from datetime import UTC, datetime

from app.normalizer import (
    ProviderLookupResult,
    ProviderResponseError,
    normalize_apiperu_pe_payload,
    validate_synthetic_dni,
)

_FIXTURE_IDENTITIES: dict[str, tuple[str, str, str]] = {
    "91000001": ("ANA MARIA", "QUISPE", "HUAMAN"),
    "91000002": ("CARLOS ALBERTO", "MENDOZA", "RUIZ"),
    "91000003": ("LUCIA FERNANDA", "TORRES", "SALAZAR"),
    "91000004": ("JOSE LUIS", "PAREDES", "CASTILLO"),
    "91000005": ("MARIA ELENA", "ROJAS", "CHAVEZ"),
}


class StubDniProvider:
    """Deterministic synthetic provider for local dev, CI, and demo (OBS-011-11, OBS-011-18)."""

    async def lookup(self, raw_dni: str) -> ProviderLookupResult:
        dni = validate_synthetic_dni(raw_dni)
        observed_at = datetime.now(tz=UTC).isoformat().replace("+00:00", "Z")
        dni_num = int(dni)

        # Simulated controlled failure range 91999950..91999999
        if 91999950 <= dni_num <= 91999999:
            if dni == "91999950":
                # Simulated provider hang exceeding Express 3.5s / FastAPI 3.0s deadline
                await asyncio.sleep(4.2)
                raise ProviderResponseError(
                    status_code=504,
                    code="PROVIDER_TIMEOUT",
                    message="Tiempo de espera excedido en el proveedor.",
                )
            if dni == "91999951":
                raise ProviderResponseError(
                    status_code=503,
                    code="PROVIDER_UNAVAILABLE",
                    message="Proveedor sintético temporalmente indisponible.",
                )
            if dni == "91999952":
                raise ProviderResponseError(
                    status_code=429,
                    code="PROVIDER_QUOTA_EXCEEDED",
                    message="Cuota reportada por el proveedor agotada.",
                    retry_after=60,
                )
            if dni == "91999953":
                raise ProviderResponseError(
                    status_code=502,
                    code="PROVIDER_INVALID_RESPONSE",
                    message="Respuesta inválida del proveedor.",
                )
            if dni == "91999954":
                # Deterministic 450ms delay for causal concurrency/revocation/pg_stat_activity tests
                await asyncio.sleep(0.45)
                payload = {
                    "success": True,
                    "data": {
                        "numero": dni,
                        "nombre_completo": "ELENA SOFIA VARGAS PONCE",
                        "nombres": "ELENA SOFIA",
                        "apellido_paterno": "VARGAS",
                        "apellido_materno": "PONCE",
                    },
                }
                return ProviderLookupResult(
                    status="MATCHED",
                    operational_mode="stub",
                    observed_at=observed_at,
                    normalized_identity=normalize_apiperu_pe_payload(payload, expected_dni=dni),
                )
            raise ProviderResponseError(
                status_code=503,
                code="PROVIDER_UNAVAILABLE",
                message="Fallo simulado del proveedor sintético.",
            )

        # Deterministic NOT_FOUND range 91999901..91999949
        if 91999901 <= dni_num <= 91999949:
            return ProviderLookupResult(
                status="NOT_FOUND",
                operational_mode="stub",
                observed_at=observed_at,
                normalized_identity=None,
            )

        # Deterministic MATCHED range 91000001..91000099 (and general synthetic fixtures)
        if 91000001 <= dni_num <= 91000099:
            if dni in _FIXTURE_IDENTITIES:
                given, pat, mat = _FIXTURE_IDENTITIES[dni]
            else:
                suffix = dni[-2:]
                given = f"PACIENTE SINTETICO {suffix}"
                pat = "AYACUCHO"
                mat = "PRUEBA"
            full_name = f"{given} {pat} {mat}"
            payload = {
                "success": True,
                "data": {
                    "numero": dni,
                    "nombre_completo": full_name,
                    "nombres": given,
                    "apellido_paterno": pat,
                    "apellido_materno": mat,
                },
            }
            return ProviderLookupResult(
                status="MATCHED",
                operational_mode="stub",
                observed_at=observed_at,
                normalized_identity=normalize_apiperu_pe_payload(payload, expected_dni=dni),
            )

        return ProviderLookupResult(
            status="NOT_FOUND",
            operational_mode="stub",
            observed_at=observed_at,
            normalized_identity=None,
        )
