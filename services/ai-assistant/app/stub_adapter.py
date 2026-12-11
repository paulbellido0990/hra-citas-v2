from __future__ import annotations

from datetime import date

from app.model_adapter import (
    InternalTurnRequest,
    InternalTurnResponse,
    ProposedToolCall,
    UsageMetrics,
)


class StubModelAdapter:
    """Deterministic zero-network stub adapter mandatory for local dev, tests, and CI."""

    async def generate_turn(
        self,
        req: InternalTurnRequest,
        *,
        effective_timeout_ms: int,
    ) -> InternalTurnResponse:
        _ = effective_timeout_ms
        q = req.reconstructedQuery
        p = q.validatedParams
        topic = q.administrativeTopic
        allowed = set(req.allowedTools)

        zero_usage = UsageMetrics(
            promptTokens=0,
            outputTokens=0,
            thoughtsTokens=0,
            totalTokens=0,
            usageEstimated=False,
        )

        if topic == "BOOKING_DRAFT" and "draft_appointment" in allowed:
            slot_handle = p.opaqueHandle or next(
                (h for h in req.allowedOpaqueHandles if h.startswith("slot_")), None
            )
            if slot_handle:
                return InternalTurnResponse(
                    dispatchStatus="NOT_DISPATCHED",
                    operationalMode="stub",
                    modelId="stub-deterministic-v1",
                    intentCode="DRAFT_BOOKING",
                    proposedToolCall=ProposedToolCall(
                        name="draft_appointment",
                        arguments={
                            "slotOpaqueHandle": slot_handle,
                            "modality": p.modality or "SIS",
                        },
                    ),
                    assistantText="Preparando borrador administrativo de cita sin reservar cupo.",
                    finishReason="STOP",
                    usage=zero_usage,
                )
            return InternalTurnResponse(
                dispatchStatus="NOT_DISPATCHED",
                operationalMode="stub",
                modelId="stub-deterministic-v1",
                intentCode="DRAFT_BOOKING",
                proposedToolCall=None,
                assistantText=(
                    "Para preparar un borrador necesito que selecciones un cupo disponible "
                    "y la modalidad (SIS, PARTICULAR o REFERRED)."
                ),
                finishReason="STOP",
                usage=zero_usage,
            )

        if topic == "SLOTS" and "search_available_slots" in allowed and p.specialtyCode:
            from_date = p.fromDate or date.today().isoformat()
            args: dict[str, object] = {
                "specialtyCode": p.specialtyCode,
                "fromDate": from_date,
            }
            if p.toDate:
                args["toDate"] = p.toDate
            if p.modality:
                args["modality"] = p.modality
            return InternalTurnResponse(
                dispatchStatus="NOT_DISPATCHED",
                operationalMode="stub",
                modelId="stub-deterministic-v1",
                intentCode="SEARCH_SLOTS",
                proposedToolCall=ProposedToolCall(
                    name="search_available_slots",
                    arguments=args,
                ),
                assistantText="Consultando cupos disponibles autoritativos en Express.",
                finishReason="STOP",
                usage=zero_usage,
            )

        if topic == "SPECIALTIES" and "search_specialties" in allowed:
            args = {}
            if q.validatedParams.specialtyCode:
                args["queryTerm"] = q.validatedParams.specialtyCode.lower()
            return InternalTurnResponse(
                dispatchStatus="NOT_DISPATCHED",
                operationalMode="stub",
                modelId="stub-deterministic-v1",
                intentCode="SEARCH_SPECIALTIES",
                proposedToolCall=ProposedToolCall(
                    name="search_specialties",
                    arguments=args,
                ),
                assistantText="Consultando catálogo oficial de especialidades activas.",
                finishReason="STOP",
                usage=zero_usage,
            )

        if topic == "APPOINTMENTS" and "get_my_appointments" in allowed:
            return InternalTurnResponse(
                dispatchStatus="NOT_DISPATCHED",
                operationalMode="stub",
                modelId="stub-deterministic-v1",
                intentCode="MY_APPOINTMENTS",
                proposedToolCall=ProposedToolCall(
                    name="get_my_appointments",
                    arguments={"statusFilter": "UPCOMING", "limit": 10},
                ),
                assistantText="Consultando tus citas propias en Express.",
                finishReason="STOP",
                usage=zero_usage,
            )

        if topic == "REFERRALS" and "get_my_referrals" in allowed:
            return InternalTurnResponse(
                dispatchStatus="NOT_DISPATCHED",
                operationalMode="stub",
                modelId="stub-deterministic-v1",
                intentCode="MY_REFERRALS",
                proposedToolCall=ProposedToolCall(
                    name="get_my_referrals",
                    arguments={"statusFilter": "ACTIVE", "limit": 10},
                ),
                assistantText="Consultando tus referencias recibidas en Express.",
                finishReason="STOP",
                usage=zero_usage,
            )

        if "get_help_article" in allowed:
            terms = q.normalizedTerms[:8] or ["citas"]
            args = {"terms": terms, "locale": req.locale}
            if p.faqCategory:
                args["category"] = p.faqCategory
            return InternalTurnResponse(
                dispatchStatus="NOT_DISPATCHED",
                operationalMode="stub",
                modelId="stub-deterministic-v1",
                intentCode="FAQ_HELP",
                proposedToolCall=ProposedToolCall(
                    name="get_help_article",
                    arguments=args,
                ),
                assistantText="Buscando orientación administrativa en la base FAQ curada.",
                finishReason="STOP",
                usage=zero_usage,
            )

        return InternalTurnResponse(
            dispatchStatus="NOT_DISPATCHED",
            operationalMode="stub",
            modelId="stub-deterministic-v1",
            intentCode="UNKNOWN",
            proposedToolCall=None,
            assistantText="Indica tu consulta administrativa sobre citas, especialidades o FAQ.",
            finishReason="STOP",
            usage=zero_usage,
        )
