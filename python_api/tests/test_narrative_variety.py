"""CR-041 / T-069: literal paragraph copies fail once; shared themes may pass."""

import asyncio
from copy import deepcopy
from datetime import date
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.ai import OpenAIInterpreter, validate_interpretation
from app.bedrock import TOOL_NAME, BedrockInterpreter
from app.errors import DomainError
from app.models import Evidence, Interpretation, NarrativeTarget
from app.narrative_variety import validate_narrative_variety
from app.service_models import ServiceAnalysis

LONG_PARAGRAPH = (
    "새로운 선택을 고려하고 있다면 먼저 본인에게 필요한 조건과 편한 진행 방식을 정리해 보세요. "
    "여러 선택지가 있을 때에는 각각의 준비 과정과 계속 유지할 수 있는 범위를 나누어 비교하는 방법이 도움이 됩니다. "
    "당장 결론을 내릴 필요는 없으니 직접 확인할 질문을 남겨 두고 자신의 속도에 맞추어 다음 단계를 골라 보세요."
)


def interpretation(first=LONG_PARAGRAPH, second=LONG_PARAGRAPH):
    return Interpretation(
        summary="원하는 방향에 맞게 지금 살펴볼 선택을 정리해 보세요.",
        sections=[
            {"target_id": "work.text", "topic": "일에서 살펴볼 점", "text": first, "evidence_ids": ["context"]},
            {"target_id": "money.text", "topic": "생활에서 살펴볼 점", "text": second, "evidence_ids": ["context"]},
        ],
        practical_advice=["현재 상황에서 확인할 조건을 적어 보세요."],
    )


def analysis():
    return ServiceAnalysis(
        service_id="fixture-variety", kind="fixture-variety", title="운세 사례",
        target_date=date(2027, 1, 1), period_start=date(2027, 1, 1),
        period_end=date(2027, 1, 1), ready_for_ai=True,
        evidence=[Evidence(id="context", topic="fixture", facts={}, source="fixture")],
        narrative_contract=[NarrativeTarget(
            id=identifier, topic=topic, output_field="text", evidence_ids=["context"],
        ) for identifier, topic in (
            ("work.text", "일에서 살펴볼 점"), ("money.text", "생활에서 살펴볼 점"),
        )],
    )


def test_obvious_long_paragraph_copy_is_rejected_without_changing_response():
    value = interpretation()
    before = deepcopy(value.model_dump())
    with pytest.raises(DomainError) as error:
        validate_narrative_variety(value)
    assert error.value.code == "ai_repetitive_response"
    assert error.value.status == 502
    assert LONG_PARAGRAPH not in error.value.message
    assert value.model_dump() == before


def test_spacing_punctuation_and_invisible_characters_do_not_hide_a_copy():
    reformatted = LONG_PARAGRAPH.replace(" ", "\u200b\n").replace(".", "!")
    with pytest.raises(DomainError) as error:
        validate_narrative_variety(interpretation(second=reformatted))
    assert error.value.code == "ai_repetitive_response"


def test_copied_long_paragraph_inside_different_sections_is_also_rejected():
    first = "먼저 맡을 역할을 생각해 보세요.\n\n" + LONG_PARAGRAPH
    second = LONG_PARAGRAPH + "\n\n그다음에는 조건을 확인해 보세요."
    with pytest.raises(DomainError):
        validate_narrative_variety(interpretation(first, second))


def test_common_energy_and_short_reassurance_do_not_mean_copied_prose():
    value = interpretation(
        "활기 있는 흐름을 일에 연결하고 싶다면 맡을 과제의 순서를 정해 보세요. "
        "함께하는 사람이 있다면 역할을 어디까지 나눌지 먼저 물어보는 방법도 있습니다. 서두르지 않아도 괜찮아요.",
        "활기 있는 흐름 속에서도 돈을 쓸지는 조건을 살펴 정해 보세요. "
        "유지할 비용과 지금 필요한 부분을 나누어 비교하면 선택 기준을 세우는 데 도움이 됩니다. 서두르지 않아도 괜찮아요.",
    )
    assert validate_narrative_variety(value) is None


def test_short_reassurance_can_repeat_and_summary_can_recap_a_section():
    assert validate_narrative_variety(interpretation("서두르지 않아도 괜찮아요.", "서두르지 않아도 괜찮아요.")) is None
    value = interpretation(second="편한 시간을 골라 생각을 정리해 보세요.")
    value.summary = LONG_PARAGRAPH
    value.practical_advice = [LONG_PARAGRAPH]
    assert validate_narrative_variety(value) is None


def test_one_long_section_is_not_mistaken_for_cross_section_repetition():
    value = interpretation()
    value.sections.pop()
    assert validate_narrative_variety(value) is None


def test_existing_contract_errors_keep_precedence_over_copy_detection():
    value = interpretation()
    value.sections[0].target_id = "unknown"
    with pytest.raises(DomainError) as error:
        validate_interpretation(value, analysis())
    assert error.value.code == "ai_contract_mismatch"


def test_valid_contract_with_long_copy_reaches_the_repetition_gate():
    with pytest.raises(DomainError) as error:
        validate_interpretation(interpretation(), analysis())
    assert error.value.code == "ai_repetitive_response"


@pytest.mark.parametrize("provider_name", ["openai", "bedrock"])
def test_repetitive_model_output_consumes_one_attempt_without_repair_or_retry(provider_name):
    reserved = []
    settings = SimpleNamespace(
        openai_model="fixture", openai_api_key=None, bedrock_model_id="fixture-claude",
        bedrock_region="ap-northeast-2", bedrock_max_tokens=8192,
        ai_timeout_seconds=5, ai_max_concurrency=2,
    )
    if provider_name == "openai":
        provider = OpenAIInterpreter(settings, reserve_call=lambda: reserved.append(True))
        transport = AsyncMock(return_value=SimpleNamespace(status="completed", output_parsed=interpretation()))
        provider.client = SimpleNamespace(responses=SimpleNamespace(parse=transport))
    else:
        transport = AsyncMock(return_value={"stopReason": "tool_use", "output": {"message": {
            "role": "assistant", "content": [{"toolUse": {
                "name": TOOL_NAME, "input": interpretation().model_dump(),
            }}],
        }}})
        transport.reserves_ai_call = False
        provider = BedrockInterpreter(settings, invoker=transport, reserve_call=lambda: reserved.append(True))
    with pytest.raises(DomainError) as error:
        asyncio.run(provider.interpret(analysis()))
    assert error.value.code == "ai_repetitive_response"
    transport.assert_awaited_once()
    assert reserved == [True]
