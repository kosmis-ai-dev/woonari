"""CR-041 / T-069: deterministic writing perspectives, never new fortune judgments.

Only canonical service/target identity and the existing writing/evidence scope
select presentation. No personal data, clock, randomness, score calculation or
external state is read here. Examples name possible decisions, not actual events.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from app.models import Analysis
    from app.service_models import ServiceAnalysis


@dataclass(frozen=True)
class _Perspective:
    focus: str
    decision: str
    examples: tuple[str, ...]


_PERSPECTIVES = {
    "overview": _Perspective(
        "전체 안내에서 이어갈 일과 조절할 일을 구분하기",
        "공통 배경을 짧게 정리하고 먼저 살펴볼 기준을 고르기",
        ("이미 이어가는 일과 새로 고려하는 일", "현재 선택에서 중요하게 볼 기준"),
    ),
    "work": _Perspective(
        "일·사업·학습에서 맡을 범위와 힘을 쓸 순서",
        "시도할 과제와 준비·협의할 부분을 구분하기",
        ("역할 범위나 마감의 순서", "협업 전에 서로 맞출 기대", "학습 과제의 우선순위"),
    ),
    "money": _Perspective(
        "돈을 쓰거나 관리할 때 비교할 조건과 선택 기준",
        "지출·유지·보류 중 자신의 상황에 맞는 선택을 검토하기",
        ("고려 중인 지출의 필요와 유지 비용", "약정 조건을 확인하는 순서", "나누어 진행할 수 있는 계획"),
    ),
    "relationships": _Perspective(
        "상대와 주고받는 대화의 속도와 약속의 조율",
        "먼저 표현할 부분과 직접 물어볼 부분을 나누기",
        ("서로 편한 연락 방식", "함께 정할 약속의 범위", "상대의 말을 듣고 확인할 질문"),
    ),
    "relationship_care": _Perspective(
        "관계를 이어갈 때 서로 편한 애정 표현과 돌봄",
        "지속할 표현과 서로의 여유를 존중할 방식을 고르기",
        ("편안하게 받아들이는 관심 표현", "함께 지켜갈 약속", "각자의 시간이 필요한 때의 조율"),
    ),
    "first_conversation": _Perspective(
        "누군가를 알아가는 자리에서 대화를 여는 방식",
        "자연스럽게 꺼낼 주제와 상대의 속도를 확인할 질문을 고르기",
        ("처음 이야기를 나눌 때 편한 주제", "함께할 다음 만남을 정하기 전의 확인"),
    ),
    "listening": _Perspective(
        "상대의 생각을 추측하지 않고 직접 듣는 과정",
        "이미 안다고 여긴 부분과 상대에게 물어볼 부분을 나누기",
        ("상대가 중요하게 여기는 일상을 묻는 질문", "들은 내용을 자신의 말로 다시 확인하는 방식"),
    ),
    "mutual_growth": _Perspective(
        "서로의 계획과 자율성을 존중하며 힘을 보태기",
        "도움을 제안할 부분과 각자가 선택할 부분을 구분하기",
        ("서로 응원할 목표", "도움이 필요한지 먼저 묻는 방식", "함께해 볼 일과 따로 이어갈 일"),
    ),
    "relation_comparison": _Perspective(
        "관계별 상징 풀이를 소통 방식을 돌아보는 계기로 쓰기",
        "사람을 한 유형으로 단정하지 않고 관계마다 확인할 질문을 고르기",
        ("서로 다르게 느끼는 약속 방식", "대화로 찾아볼 공통점", "상징과 실제 사람을 구분해 살펴볼 점"),
    ),
    "wellbeing": _Perspective(
        "생활 일정과 회복 시간을 함께 살펴보기",
        "생활 속에서 유지할 습관과 부담을 줄일 방법을 고르기",
        ("일정 사이에 쉴 여유를 두는 방식", "꾸준히 이어갈 수 있는 생활 습관"),
    ),
    "change": _Perspective(
        "변화를 고려할 때 필요한 확인과 단계 나누기",
        "바로 정할 부분과 더 비교한 뒤 정할 부분을 구분하기",
        ("선택지 사이의 조건 비교", "되돌릴 수 있는 작은 시도", "이동이나 변경 전에 확인할 순서"),
    ),
    "preparation": _Perspective(
        "읽은 내용을 자신의 선택과 다음 실천으로 연결하기",
        "먼저 해볼 선택과 부담될 때의 대안을 정하기",
        ("생활에 맞춰 조정할 계획", "결정 전에 필요한 정보", "다음에 다시 확인할 기준"),
    ),
    "reflection": _Perspective(
        "지나간 경험을 단정하지 않고 스스로 돌아볼 질문",
        "이어갈 점과 다르게 해보고 싶은 점을 독자가 직접 찾기",
        ("스스로 만족했던 선택", "다음에 다시 확인하고 싶은 대화나 준비"),
    ),
    "planning": _Perspective(
        "다가올 일을 예측하는 대신 준비할 조건을 정리하기",
        "원하는 방향에 필요한 준비와 조정 가능한 대안을 고르기",
        ("미리 확인할 연락이나 일정", "중요한 선택 전에 정리할 질문"),
    ),
    "daily_choices": _Perspective(
        "당일의 서로 다른 영역을 구분해 살펴보기",
        "제공된 영역별 점수의 방향에 맞게 추진·관찰·점검할 부분을 나누기",
        ("당일 점수가 다루는 일·돈·관계의 선택", "방향이 다른 영역을 구분해 정할 우선순위"),
    ),
    "weekly_pacing": _Perspective(
        "한 주 안에서 일을 나누고 진행 속도를 정하기",
        "제공된 주간 근거에 맞게 먼저 할 일과 돌아볼 시점을 구분하기",
        ("한 주의 준비·실행·정리 순서", "이미 잡힌 일정에 맞춰 조정할 여유"),
    ),
    "monthly_planning": _Perspective(
        "한 달 동안 이어갈 계획과 점검할 부분",
        "현재 항목의 근거에 맞춰 계획의 범위와 확인 기준을 정하기",
        ("꾸준히 이어갈 계획", "중간에 살펴볼 진행 기준"),
    ),
    "learning": _Perspective(
        "배움과 연습을 지속할 수 있는 방식",
        "지금 집중할 과제와 이해를 확인할 방법을 고르기",
        ("학습 범위를 나누는 순서", "복습하거나 질문할 지점", "자신에게 맞춰 조정할 학습 환경"),
    ),
    "self_reflection": _Perspective(
        "자신의 기준과 습관을 돌아보는 관점",
        "도움이 된 방식을 이어갈지 상황에 맞게 조정할지 살펴보기",
        ("스스로 중요하게 여기는 선택 기준", "편한 방식과 새로 시도해 볼 방식"),
    ),
    "social_role": _Perspective(
        "여러 사람과 함께할 때 역할과 기대를 맞추기",
        "잘 활용할 부분과 대화로 조율할 부분을 구분하기",
        ("함께 맡을 일의 경계", "도움을 주고받는 방식", "공동 목표를 확인할 질문"),
    ),
    "routines": _Perspective(
        "주어진 상태를 일상의 진행 속도와 연결하기",
        "무리한 판단 없이 현재 생활에 맞는 활동과 휴식을 고르기",
        ("이미 정해진 일의 진행 속도", "스스로 관찰할 일상의 편안함"),
    ),
    "symbols": _Perspective(
        "제공된 상징을 생활을 돌아보는 관점으로 활용하기",
        "상징의 뜻을 사실 판정으로 바꾸지 않고 자신에게 유용한 질문을 고르기",
        ("기억해 두고 싶은 태도", "자신의 생활과 연결해 생각해 볼 장면"),
    ),
    "specific_topic": _Perspective(
        "현재 항목에 해당하는 선택과 관찰만 설명하기",
        "다른 항목의 결론을 옮기지 않고 이 항목에서 살펴볼 기준을 고르기",
        ("해당 주제에서 직접 확인할 질문", "상황에 따라 선택할 수 있는 행동"),
    ),
}

_KIND_PERSPECTIVES = {
    "daily": "daily_choices", "weekly": "weekly_pacing", "monthly": "monthly_planning",
    "yearly": "overview", "lifetime": "self_reflection", "wealth": "money",
    "love": "relationships", "compatibility": "relationships", "biorhythm": "routines",
    "sweetluck": "relationship_care", "meetluck": "first_conversation", "analysisluck": "listening",
    "studentluck": "learning", "humanorganizationmanagement": "social_role",
    "ourgrowthluck": "mutual_growth", "ddiluck": "relation_comparison",
    "flowerluck": "symbols", "jewelryluck": "symbols", "preluck": "symbols",
}
_ANNUAL_PERSPECTIVES = {
    "annual.overview": "overview", "annual.career": "work", "annual.wealth": "money",
    "annual.relationships": "relationships", "annual.wellbeing": "wellbeing",
    "annual.movement": "change", "annual.preparation": "preparation",
}
_LIFETIME_PERSPECTIVES = {
    "lifetime-private-values": "self_reflection",
    "lifetime-private-character": "self_reflection",
    "lifetime-private-advice": "preparation",
    "lifetime-social-type": "social_role", "lifetime-social-strengths": "work",
    "lifetime-social-relations": "relationships", "lifetime-social-advice": "social_role",
    "lifetime-social-summary": "preparation", "lifetime-dangsaju-early": "reflection",
    "lifetime-dangsaju-middle": "planning", "lifetime-dangsaju-late": "planning",
    "lifetime-money-1": "money", "lifetime-money-2": "money",
}
_SCOPE_RULES = {
    "general_advice_only": "개인의 상태·성향·사건·길흉을 추정하지 않고 질문·관찰·일반적인 선택지만 제안합니다.",
    "general_natal_advice_no_day_judgement": "그날의 길흉·사건·감정 상태를 판단하지 않고 회고 질문이나 준비할 선택만 제안합니다.",
    "grounded_source_definition": "이 항목에 연결된 검증 원문의 의미만 사용하고 다른 항목의 원문이나 결론을 가져오지 않습니다.",
    "annual_saju_interpretation": "제공된 개인·연도 근거를 이 주제에 연결하되 확정 사건·영역별 등급·월별 예측·점수는 만들지 않습니다.",
    "grounded_interpretation": "이 항목에 지정된 근거가 허용하는 의미와 방향만 설명하며 없는 사실이나 반대 방향의 판정을 만들지 않습니다.",
}
_OPENINGS = (
    ("이 주제에서 독자가 마주할 수 있는 선택을 먼저 짚습니다.",
     ("선택할 상황", "근거가 허용하는 설명", "해볼 행동이나 조정 가능한 대안")),
    ("독자가 스스로 확인할 짧은 질문에서 시작합니다.",
     ("주제에 맞는 질문", "살펴볼 기준", "선택 가능한 다음 행동")),
    ("부담 없이 시도해 볼 행동에서 시작합니다.",
     ("작게 해볼 시도", "그 과정에서 관찰할 부분", "필요하다면 조정할 방법")),
    ("이 항목의 근거가 뜻하는 생활 속 의미를 짧게 짚습니다.",
     ("해당 항목의 의미", "함께 고려할 조건", "상황에 맞게 고를 실천")),
)


def _perspective(kind: str, target_id: str) -> str:
    if kind == "yearly" and target_id in _ANNUAL_PERSPECTIVES:
        return _ANNUAL_PERSPECTIVES[target_id]
    if kind == "daily":
        if target_id.startswith("prevcontent."):
            return "reflection"
        if target_id.startswith("nextcontent."):
            return "planning"
    if kind == "lifetime":
        prefix = target_id.rsplit(".", 1)[0]
        if prefix in _LIFETIME_PERSPECTIVES:
            return _LIFETIME_PERSPECTIVES[prefix]
    return _KIND_PERSPECTIVES.get(kind, "specific_topic")


def build_narrative_brief(
    analysis: Analysis | ServiceAnalysis, writing_policy: dict,
) -> dict:
    """Build a fresh presentation plan without inspecting or changing facts."""
    kind = str(getattr(analysis.kind, "value", analysis.kind))
    scopes = writing_policy.get("targets", {})
    plans = {}
    for target in analysis.narrative_contract:
        perspective = _perspective(kind, target.id)
        profile = _PERSPECTIVES[perspective]
        digest = hashlib.sha256(f"{kind}:{target.id}".encode()).digest()
        variant = digest[0] % len(_OPENINGS)
        if kind == "yearly" and target.id in _ANNUAL_PERSPECTIVES:
            variant = tuple(_ANNUAL_PERSPECTIVES).index(target.id) % len(_OPENINGS)
        opening, progression = _OPENINGS[variant]
        scope = scopes.get(target.id, "general_advice_only")
        if not isinstance(scope, str):
            scope = "general_advice_only"
        plans[target.id] = {
            "perspective": perspective, "focus": profile.focus,
            "decision_lens": profile.decision, "possible_contexts": list(profile.examples),
            "opening": opening, "progression": list(progression),
            "writing_scope": scope,
            "evidence_ids": list(target.evidence_ids),
        }
    return {
        "version": "topic-perspectives-v1",
        "summary_role": "공통 배경은 요약에서 한 번만 짧게 다루고, 항목별로는 서로 다른 선택과 관찰을 설명합니다.",
        "scope_limits": {
            scope: _SCOPE_RULES.get(scope, _SCOPE_RULES["general_advice_only"])
            for scope in sorted({plan["writing_scope"] for plan in plans.values()})
        },
        "limits": [
            "이 계획은 표현의 관점과 순서만 정합니다. 새로운 좋고 나쁨이나 개인 상황을 판정하는 자료가 아닙니다.",
            "한 해나 전체의 분위기를 재물·관계 등 모든 영역의 같은 결론으로 복사하지 않습니다.",
            "항목을 다르게 보이게 하려고 근거 없는 손실·갈등·질병·위험이나 좋은 결과를 만들어내지 않습니다.",
            "명시된 점수는 해당 영역과 기간에만 사용하고 raw·favorable·caution의 방향을 바꾸거나 새 등급을 만들지 않습니다.",
            "예시 상황은 독자가 선택할 수 있는 맥락입니다. 이미 실제로 일어났거나 앞으로 생길 사건으로 쓰지 않습니다.",
            "같은 설명→실천→위로를 모든 항목에 반복하지 않습니다. 따뜻함은 유지하되 같은 위로를 복제하지 않습니다.",
        ],
        "targets": plans,
    }
