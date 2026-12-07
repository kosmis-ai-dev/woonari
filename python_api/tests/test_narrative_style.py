"""CR-031 / T-052: readable prose, private tone settings and safe encouragement."""

import asyncio
import json
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.ai import (
    PROMPT_VERSION,
    SYSTEM_PROMPT,
    OpenAIInterpreter,
    interpretation_payload,
    validate_interpretation,
)
from app.config import Settings
from app.errors import DomainError
from app.fortunes import analyze
from app.models import FortuneKind, FortuneRequest, Interpretation
from app.narrative_style import (
    encouragement_for,
    readable_topic,
    reader_style,
    validate_plain_language,
)


@pytest.fixture(scope="module")
def analysis():
    return analyze(FortuneKind.daily, FortuneRequest(
        birth={"year": 1974, "month": 3, "day": 2, "hour": 8, "minute": 30, "gender": "male"},
        target_date="2027-01-01", include_ai=False
    ))


def interpretation(analysis):
    return Interpretation(
        summary="서두르지 않고 오늘 할 일을 살펴보세요.",
        sections=[{
            "target_id": target.id, "topic": target.topic,
            "text": "중요한 일 한 가지부터 골라 보세요. 부담스럽다면 잠시 쉬었다 살펴봐도 괜찮아요.",
            "evidence_ids": target.evidence_ids
        } for target in analysis.narrative_contract],
        practical_advice=["지금 필요한 일을 메모해 보세요."]
    )


@pytest.mark.parametrize("gender,tone", [
    ("male", "proactive_supportive"), ("female", "gentle_supportive"),
    (None, "neutral_supportive"), ("unknown", "neutral_supportive")
])
def test_reader_style_changes_expression_only_without_exposing_input(gender, tone):
    reader = SimpleNamespace(reader_gender=gender)
    style = reader_style(reader)
    assert style["tone"] == tone
    assert set(style) == {"tone", "expression", "limits"}
    assert "표현 방식만" in style["limits"]
    encoded = json.dumps(style, ensure_ascii=False)
    assert "reader_gender" not in encoded
    assert "male" not in encoded and "female" not in encoded
    assert reader.reader_gender == gender
    style["expression"] = "caller mutation"
    assert reader_style(reader)["expression"] != "caller mutation"


def test_missing_style_is_neutral_and_does_not_read_birth_or_other_personal_data():
    class Reader:
        reader_gender = None

        def __getattr__(self, name):
            raise AssertionError(f"Unexpected private-data access: {name}")

    assert reader_style(Reader())["tone"] == "neutral_supportive"
    assert reader_style(SimpleNamespace())["tone"] == "neutral_supportive"


@pytest.mark.parametrize("gender", ["male", "female", None])
def test_encouragement_always_has_reassurance_and_optional_small_step(gender):
    reader = SimpleNamespace(reader_gender=gender)
    value = encouragement_for(reader)
    assert set(value) == {"message", "alternative"}
    assert "괜찮아요" in value["message"]
    assert any(word in value["alternative"] for word in ("한 가지", "하나만"))
    assert any(word in value["alternative"] for word in ("부담", "어렵다면", "지금 어렵다면"))
    encoded = json.dumps(value, ensure_ascii=False)
    assert not any(word in encoded for word in ("성공", "반드시", "운명", "질병", "수익", "남자", "여자"))
    value["message"] = "caller mutation"
    assert encouragement_for(reader)["message"] != "caller mutation"


@pytest.mark.parametrize("text", [
    "올해의 에너지는 질서와 맞닿아 있어요.", "사주와 올해 에너지의 관계를 살펴보세요.",
    "2027년은 사주 안에서 재물과 질서를 상징하는 기운이 함께 강하게 움직이는 해입니다.",
    "사주 구조를 바탕으로 설명해요.", "나무의 기운이 더해져요.", "불 에너지가 강해져요.",
    "丁未년을 살펴보세요.", "壬水가 강합니다.", "좋은 運을 기다리세요.", "\U00020000 표시입니다.",
    "정재가 들어옵니다.", "정관은 책임을 뜻합니다.", "일간의 성향을 살펴보세요.",
    "오행을 살펴보세요.", "간지의 관계를 봅니다.", "십성이 강합니다.",
    "용신을 따르세요.", "대운이 바뀝니다.", "지장간을 살펴보세요.",
    "신강한 구조입니다.", "사주팔자를 살펴보세요.", "목화토금수의 조화입니다.",
    "상관의 십성을 살펴보세요.", "지지의 기운을 살펴보세요.", "인성 기운이 있습니다.",
    "정화 일간입니다.", "계수의 기운입니다.", "금의 기운을 살펴보세요.",
    "정\u200b재가 들어옵니다.", "정\u2060관이 있습니다.", "정 재가 들어옵니다.",
    "정·재가 들어옵니다.", "정재를 봅니다.", "ｄａｙ ｍａｓｔｅｒ가 강합니다.",
    "heavenly stems를 살펴보세요.", "임수일간을 살펴보세요.", "정재운이 들어옵니다.",
    "오행상생의 구조입니다.", "사주원국을 봅니다.", "원국의 흐름입니다.",
    "정미년에는 달라집니다.", "갑자일의 흐름입니다."
])
@pytest.mark.parametrize("location", ["summary", "section", "advice"])
def test_professional_terms_and_hanzi_are_rejected_in_each_generated_area(analysis, text, location):
    value = interpretation(analysis)
    if location == "summary":
        value.summary = text
    elif location == "section":
        value.sections[0].text = text
    else:
        value.practical_advice[0] = text
    before = deepcopy(value.model_dump())
    with pytest.raises(DomainError) as error:
        validate_plain_language(value)
    assert error.value.code == "ai_jargon_detected"
    assert error.value.status == 502
    assert text not in error.value.message
    assert value.model_dump() == before


@pytest.mark.parametrize("text", [
    "결과와 상관없이 목표 한 가지부터 적어 보세요.",
    "금요일에는 편한 시간을 골라 보세요.",
    "목요일과 토요일 중 편한 날을 골라도 괜찮아요.",
    "서로의 지지가 도움이 될 수 있어요.",
    "생각과 행동의 상관관계를 돌아보세요.",
    "주변 상황과 상관 없는 작은 선택부터 해도 괜찮아요.",
    "3일간 천천히 살펴보고 편안한 방식을 골라 보세요.",
    "계수나무처럼 친숙한 풍경을 떠올려 보세요.",
    "일간지 대신 짧은 메모를 읽어도 좋아요.",
    "새로운 목표를 정하고 지금 할 수 있는 일을 골라 보세요.",
    "부모님의 지지가 강한 날에는 대화를 나눠 보세요.",
    "주변의 지지가 강해져요.", "인성이 강한 사람이라고 단정하지 마세요.",
    "관성이 강해도 작은 선택부터 바꾸어 볼 수 있어요.",
    "불안한 기미가 보인다면 잠시 쉬었다 살펴봐도 괜찮아요.",
    "일주일간 천천히 살펴봐도 좋아요.", "다른 사람과 비견될 필요는 없어요.",
    "갑자기 결론을 내리지 않아도 좋아요.", "서로 상생하는 방법을 대화해 보세요."
])
def test_ordinary_words_are_not_mistaken_for_astrology(analysis, text):
    value = interpretation(analysis)
    value.summary = text
    assert validate_plain_language(value) is None


def test_fixed_topics_and_identifiers_are_not_scanned_or_changed(analysis):
    value = interpretation(analysis)
    value.sections[0].topic = "정재 丁未 고정 제목"
    value.sections[0].target_id = "정관-internal-identifier"
    value.sections[0].evidence_ids = ["壬水-fixed-evidence"]
    before = deepcopy(value.model_dump())
    assert validate_plain_language(value) is None
    assert value.model_dump() == before


@pytest.mark.parametrize("topic", ["일간", "정재의 흐름", "丁未", "Mod144", "raw_topic", "", "지지의 기운", "상관"])
def test_technical_heading_gets_a_public_alias_without_returning_it(topic):
    assert readable_topic(topic, 3) == "생활 속 풀이 3"


@pytest.mark.parametrize("topic", ["오늘의 흐름", "나를 돌보는 시간", "금요일의 작은 목표", "상관없이 선택하기"])
def test_ordinary_headings_are_preserved(topic):
    assert readable_topic(topic, 2) == topic


def test_topic_alias_number_is_one_based_and_normalized():
    assert readable_topic("정\u200b재", 0) == "생활 속 풀이 1"
    assert readable_topic(None, -2) == "생활 속 풀이 1"
    assert readable_topic("  오늘의 흐름  ", 1) == "오늘의 흐름"


@pytest.mark.parametrize("gender,tone", [
    ("male", "proactive_supportive"), ("female", "gentle_supportive"), (None, "neutral_supportive")
])
def test_payload_adds_only_the_style_and_preserves_grounding_and_contract(analysis, gender, tone):
    configured = analysis.model_copy(update={"reader_gender": gender}, deep=True)
    before = deepcopy(configured.model_dump())
    payload = interpretation_payload(configured)
    assert payload["reader_style"]["tone"] == tone
    assert payload["prompt_version"] == PROMPT_VERSION
    assert "reader_gender" not in payload and "birth" not in payload
    assert "1974-03-02" not in json.dumps(payload)
    assert payload["narrative_contract"] == [target.model_dump() for target in configured.narrative_contract]
    assert payload["evidence"] == [item.model_dump(mode="json") for item in configured.evidence]
    assert configured.model_dump() == before


def test_prompt_keeps_the_original_schema_and_limits_style_to_wording():
    assert "성별에 따른 고정관념" in SYSTEM_PROMPT
    assert "일상 한국어" in SYSTEM_PROMPT
    assert "2~4문장" in SYSTEM_PROMPT
    assert "따뜻한 위로" in SYSTEM_PROMPT
    assert "좋은 결과를 보장하지" in SYSTEM_PROMPT
    assert "수입·지출의 불안정이나 특정 신체 장기·질환을 추정하지" in SYSTEM_PROMPT
    assert "encouragement 등 새 필드를 추가하지" in SYSTEM_PROMPT
    assert "topic도 그대로 복사" in SYSTEM_PROMPT
    assert set(Interpretation.model_fields) == {"summary", "sections", "practical_advice"}


def test_jargon_gate_runs_after_existing_contract_checks(analysis):
    value = interpretation(analysis)
    value.summary = "정재가 들어옵니다."
    value.sections[0].target_id = "unknown-target"
    with pytest.raises(DomainError) as error:
        validate_interpretation(value, analysis)
    assert error.value.code == "ai_contract_mismatch"
    value = interpretation(analysis)
    value.summary = "정재가 들어옵니다."
    with pytest.raises(DomainError) as error:
        validate_interpretation(value, analysis)
    assert error.value.code == "ai_jargon_detected"


def test_openai_jargon_result_fails_once_without_repair_or_retry(analysis):
    value = interpretation(analysis)
    value.sections[0].text = "丁未년이 정재를 가져옵니다."
    parse = AsyncMock(return_value=SimpleNamespace(status="completed", output_parsed=value))
    provider = OpenAIInterpreter(Settings(_env_file=None, openai_api_key=None, openai_model="fixture"))
    provider.client = SimpleNamespace(responses=SimpleNamespace(parse=parse))
    with pytest.raises(DomainError) as error:
        asyncio.run(provider.interpret(analysis))
    assert error.value.code == "ai_jargon_detected"
    parse.assert_awaited_once()
