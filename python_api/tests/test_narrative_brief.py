"""CR-041 / T-069: writing plans vary perspective, never evidence or judgment.

Fixtures are explicit DTOs. These tests do not calculate a chart, read a database
or credential, invoke a model, or depend on external state.
"""

from copy import deepcopy
from datetime import date

import pytest

from app.ai import interpretation_payload
from app.annual_ai import METHOD
from app.models import Evidence, NarrativeTarget, Score
from app.narrative_brief import build_narrative_brief
from app.service_models import ServiceAnalysis

ANNUAL_TARGETS = (
    ("annual.overview", "연간 총운"), ("annual.career", "직장·사업·학업"),
    ("annual.wealth", "재물·생활 관리"), ("annual.relationships", "연애·가족·인간관계"),
    ("annual.wellbeing", "건강·생활 습관"), ("annual.movement", "이동·변화"),
    ("annual.preparation", "올해의 준비와 실천"),
)


def annual(*, gender="male", service_id="fixture-yearly"):
    return ServiceAnalysis(
        reader_gender=gender, service_id=service_id, kind="yearly", title="연간 운세",
        target_date=date(2027, 1, 1), period_start=date(2027, 1, 1),
        period_end=date(2027, 12, 31), method=METHOD, ready_for_ai=True,
        evidence=[
            Evidence(id="natal", topic="natal", source="fixture", facts={"fixture": "personal"}),
            Evidence(id="annual-context", topic="annual_saju_context", source="fixture", facts={
                "year": 2027, "ratings": {"stars": None, "scores": None, "status": "not_provided"},
            }),
        ],
        narrative_contract=[NarrativeTarget(
            id=identifier, topic=topic, output_field=identifier.split(".")[-1],
            evidence_ids=["natal", "annual-context"],
        ) for identifier, topic in ANNUAL_TARGETS],
    )


def annual_policy(analysis):
    return {
        "overall_mode": "annual_saju_interpretation",
        "targets": {target.id: "annual_saju_interpretation" for target in analysis.narrative_contract},
    }


def test_annual_topics_have_distinct_decisions_and_multiple_opening_patterns():
    analysis = annual()
    plans = build_narrative_brief(analysis, annual_policy(analysis))["targets"]
    assert set(plans) == {identifier for identifier, _ in ANNUAL_TARGETS}
    assert len({plan["focus"] for plan in plans.values()}) == 7
    assert len({plan["decision_lens"] for plan in plans.values()}) == 7
    assert len({plan["opening"] for plan in plans.values()}) >= 3
    assert len({tuple(plan["progression"]) for plan in plans.values()}) >= 3
    assert plans["annual.career"]["perspective"] == "work"
    assert plans["annual.wealth"]["perspective"] == "money"
    assert plans["annual.relationships"]["perspective"] == "relationships"
    assert plans["annual.wellbeing"]["perspective"] == "wellbeing"


def test_same_input_and_canonical_service_alias_produce_the_same_plan():
    analysis = annual()
    policy = annual_policy(analysis)
    result = build_narrative_brief(analysis, policy)
    assert build_narrative_brief(analysis, policy) == result
    alias = annual(service_id="2014yearluck")
    assert build_narrative_brief(alias, policy) == result


def test_gender_changes_reader_tone_only_not_perspective_or_grounding():
    male, female = annual(gender="male"), annual(gender="female")
    male_payload, female_payload = interpretation_payload(male), interpretation_payload(female)
    assert male_payload["reader_style"]["tone"] != female_payload["reader_style"]["tone"]
    assert male_payload["narrative_brief"] == female_payload["narrative_brief"]
    assert male_payload["writing_policy"] == female_payload["writing_policy"]
    assert male_payload["evidence"] == female_payload["evidence"]
    assert male.scores == female.scores == []


def test_payload_does_not_change_annual_facts_contract_or_empty_ratings():
    analysis = annual()
    before = deepcopy(analysis.model_dump(mode="json"))
    payload = interpretation_payload(analysis)
    assert analysis.model_dump(mode="json") == before
    assert payload["scores"] == []
    assert payload["evidence"] == before["evidence"]
    assert payload["narrative_contract"] == before["narrative_contract"]
    assert payload["evidence"][1]["facts"]["ratings"] == {
        "stars": None, "scores": None, "status": "not_provided",
    }
    # The presentation plan supplies no replacement rating or sentiment field.
    forbidden = {"score", "scores", "stars", "polarity", "risk_level", "prediction"}
    assert not forbidden.intersection(payload["narrative_brief"])
    assert all(not forbidden.intersection(plan)
               for plan in payload["narrative_brief"]["targets"].values())


def test_plans_keep_each_targets_own_evidence_and_cannot_promote_scope():
    analysis = annual()
    first, second = analysis.narrative_contract[:2]
    first.evidence_ids, second.evidence_ids = ["source-first"], ["source-second"]
    policy = annual_policy(analysis)
    policy["targets"][first.id] = "general_advice_only"
    policy["targets"][second.id] = "grounded_source_definition"
    before = deepcopy(policy)
    plans = build_narrative_brief(analysis, policy)["targets"]
    assert plans[first.id]["evidence_ids"] == ["source-first"]
    assert plans[second.id]["evidence_ids"] == ["source-second"]
    assert plans[first.id]["writing_scope"] == "general_advice_only"
    assert plans[second.id]["writing_scope"] == "grounded_source_definition"
    assert policy == before
    del policy["targets"][first.id]
    assert build_narrative_brief(analysis, policy)["targets"][first.id]["writing_scope"] == "general_advice_only"


def test_result_mutation_does_not_change_contract_or_shared_plan_constants():
    analysis = annual()
    before = deepcopy(analysis.model_dump())
    policy = annual_policy(analysis)
    original = build_narrative_brief(analysis, policy)
    changed = build_narrative_brief(analysis, policy)
    plan = changed["targets"]["annual.wealth"]
    plan["evidence_ids"].append("unexpected")
    plan["possible_contexts"].append("unexpected")
    plan["progression"].clear()
    assert analysis.model_dump() == before
    assert build_narrative_brief(analysis, policy) == original


def test_brief_does_not_read_personal_information_or_calculate_anything():
    class MinimalReader:
        kind = "yearly"
        narrative_contract = annual().narrative_contract

        def __getattr__(self, field):
            raise AssertionError(f"Unexpected access: {field}")

    reader = MinimalReader()
    result = build_narrative_brief(reader, annual_policy(reader))
    assert len(result["targets"]) == 7


def test_daily_temporal_scopes_and_different_score_directions_are_preserved():
    analysis = annual().model_copy(deep=True)
    analysis.kind, analysis.method = "daily", "asp-commercial"
    analysis.narrative_contract = [NarrativeTarget(
        id=identifier, topic=topic, output_field="contents", evidence_ids=["natal"],
    ) for identifier, topic in (
        ("prevcontent.contents", "어제의 운세"), ("todaycontent.contents", "오늘의 운세"),
        ("nextcontent.contents", "내일의 운세"),
    )]
    analysis.scores = [
        Score(key="money", label="재물", raw=90, direction="opportunity", favorable=90),
        Score(key="conflict", label="관계", raw=90, direction="caution", favorable=10),
    ]
    before = deepcopy(analysis.model_dump(mode="json"))
    payload = interpretation_payload(analysis)
    plans = payload["narrative_brief"]["targets"]
    assert payload["scores"] == before["scores"]
    assert analysis.model_dump(mode="json") == before
    assert plans["todaycontent.contents"]["writing_scope"] == "grounded_interpretation"
    assert plans["prevcontent.contents"]["writing_scope"] == "general_natal_advice_no_day_judgement"
    assert plans["nextcontent.contents"]["writing_scope"] == "general_natal_advice_no_day_judgement"
    assert plans["prevcontent.contents"]["perspective"] != plans["nextcontent.contents"]["perspective"]


@pytest.mark.parametrize("kind,expected", [
    ("wealth", "money"), ("love", "relationships"), ("studentluck", "learning"),
    ("unknown-service", "specific_topic"),
])
def test_service_identity_supplies_a_lens_without_needing_new_facts(kind, expected):
    analysis = annual()
    analysis.kind = kind
    analysis.narrative_contract = [NarrativeTarget(
        id="message.text", topic="현재 항목", output_field="text", evidence_ids=["natal"],
    )]
    policy = {"targets": {"message.text": "general_advice_only"}}
    plan = build_narrative_brief(analysis, policy)["targets"]["message.text"]
    assert plan["perspective"] == expected
    assert plan["writing_scope"] == "general_advice_only"


def test_related_relationship_services_do_not_receive_one_interchangeable_brief():
    plans = []
    for kind in ("love", "sweetluck", "meetluck", "analysisluck", "ourgrowthluck", "ddiluck"):
        reader = annual()
        reader.kind = kind
        reader.narrative_contract = [NarrativeTarget(
            id="message.text", topic="관계에서 살펴볼 점", output_field="text", evidence_ids=["natal"],
        )]
        policy = {"targets": {"message.text": "general_advice_only"}}
        plans.append(build_narrative_brief(reader, policy)["targets"]["message.text"])
    assert len({plan["focus"] for plan in plans}) == 6
    assert len({plan["decision_lens"] for plan in plans}) == 6
    assert all(plan["writing_scope"] == "general_advice_only" for plan in plans)
