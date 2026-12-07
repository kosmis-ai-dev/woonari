"""CR-031 / T-052: actual request gender reaches writing, never public facts."""

import json

import pytest

from app.ai import interpretation_payload
from app.errors import DomainError
from app.fortunes import analyze
from app.models import FortuneKind, FortuneRequest, Interpretation
from app.public_results import fortune_response, service_response
from app.service_engine import _reader_gender, analyze_service
from app.service_models import ServiceRequest

BIRTH = {"year": 1990, "month": 5, "day": 17, "hour": 14, "minute": 30}


def core(gender, kind=FortuneKind.yearly):
    return analyze(kind, FortuneRequest(
        birth={**BIRTH, "gender": gender}, target_date="2027-01-01", include_ai=False
    ))


def reading(analysis):
    return Interpretation(
        summary="지금 할 수 있는 일부터 차근차근 정리해 보세요.",
        sections=[{
            "target_id": target.id, "topic": target.topic,
            "text": "큰 계획이 부담된다면 오늘 할 일 하나부터 정해 보세요.",
            "evidence_ids": target.evidence_ids
        } for target in analysis.narrative_contract],
        practical_advice=["완벽한 준비보다 작은 실천부터 시작해 보세요."]
    )


@pytest.mark.parametrize("kind", [FortuneKind.daily, FortuneKind.weekly,
                                  FortuneKind.monthly, FortuneKind.yearly, FortuneKind.biorhythm])
@pytest.mark.parametrize("gender,tone", [("male", "proactive_supportive"),
                                        ("female", "gentle_supportive")])
def test_core_request_selects_tone_without_exposing_reader_gender(kind, gender, tone):
    value = core(gender, kind)
    assert value.reader_gender == gender
    assert interpretation_payload(value)["reader_style"]["tone"] == tone
    assert "reader_gender" not in value.model_dump()
    assert "reader_gender" not in json.dumps(fortune_response(value).model_dump(mode="json"))


@pytest.mark.parametrize("service_id", ["todayluck", "2014yearluck", "humanorganizationmanagement"])
@pytest.mark.parametrize("gender,tone", [("male", "proactive_supportive"),
                                        ("female", "gentle_supportive")])
def test_service_request_and_core_aliases_preserve_reader_tone(service_id, gender, tone):
    value = analyze_service(service_id, ServiceRequest(
        birth={**BIRTH, "gender": gender}, target_date="2027-01-01", include_ai=False
    ))
    assert value.reader_gender == gender
    assert interpretation_payload(value)["reader_style"]["tone"] == tone
    assert "reader_gender" not in value.model_dump()
    assert "reader_gender" not in json.dumps(service_response(value).model_dump(mode="json"))


@pytest.mark.parametrize("parameters,expected", [
    ({}, None), ({"gender": "남"}, "male"), ({"sex": "여"}, "female"),
    ({"gender": "unknown"}, None), ({"gender": "남", "sex": "여"}, None),
    ({"face": "남성처럼 보임"}, None), ({"gender": 1}, None)
])
def test_birthless_reader_uses_only_unambiguous_explicit_input(parameters, expected):
    request = ServiceRequest(target_date="2027-01-01", parameters=parameters)
    assert _reader_gender(request) == expected


def test_partner_gender_and_calculation_override_do_not_choose_reader_tone():
    request = ServiceRequest(target_date="2027-01-01", partner={**BIRTH, "gender": "female"})
    assert _reader_gender(request) is None
    request.birth = request.partner.model_copy(update={"gender": "male"})
    request.parameters = {"sex": "여"}
    assert _reader_gender(request) == "male"


def test_reader_style_does_not_recalculate_annual_facts_or_scores():
    male, female = core("male"), core("female")
    assert male.evidence == female.evidence
    assert male.scores == female.scores == []
    assert male.narrative_contract == female.narrative_contract


def test_valid_reading_always_has_support_and_small_alternative_in_both_formats():
    male, female = core("male"), core("female")
    for value in (male, female):
        original = reading(value)
        before = original.model_dump()
        public = fortune_response(value, original).model_dump(mode="json")
        support = public["interpretation"]["encouragement"]
        assert support["message"].strip() and support["alternative"].strip()
        assert support["message"] in public["content"]
        assert support["alternative"] in public["content"]
        assert original.model_dump() == before
    assert fortune_response(male, reading(male)).interpretation.encouragement != \
        fortune_response(female, reading(female)).interpretation.encouragement


def test_calculation_only_does_not_invent_encouragement():
    public = fortune_response(core("male")).model_dump(mode="json")
    assert public["interpretation"] is None and public["content"] is None
    assert "encouragement" not in public


def test_technical_model_prose_cannot_bypass_public_projection():
    value = core("male")
    generated = reading(value)
    generated.summary = "정미(丁未)년은 일간 壬水에게 정재와 정관이 작용합니다."
    with pytest.raises(DomainError) as error:
        fortune_response(value, generated)
    assert error.value.code == "ai_jargon_detected"
