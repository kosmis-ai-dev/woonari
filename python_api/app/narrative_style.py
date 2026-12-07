"""CR-031 / T-052: everyday wording and supportive presentation, without predictions."""

from __future__ import annotations

import re
import unicodedata
from typing import TYPE_CHECKING

from app.errors import DomainError

if TYPE_CHECKING:
    from app.models import Analysis, Interpretation
    from app.service_models import ServiceAnalysis


_HANZI = re.compile("[\u3007\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U000323af]")
_TERMS = (
    "정재", "편재", "정관", "편관", "정인", "편인", "비견", "겁재", "식신",
    "일간", "일주", "월주", "년주", "연주", "시주", "오행", "간지", "십성", "십신",
    "십이운성", "천간", "지장간", "사주팔자", "명리학", "용신", "희신", "기신",
    "신강", "신약", "대운", "세운", "월운", "일진", "합충", "형충", "충살", "신살",
    "도화살", "역마살", "육친", "육합", "삼합", "방합", "천을귀인", "괴강살",
    "백호살", "공망", "격국", "생극", "제화", "십격", "당사주", "십육궁",
    "통근", "투간", "득령", "실령", "절입", "갑목", "을목", "병화", "경금", "신금",
    "임수", "무토", "기토", "자미두수", "주성", "십이궁", "목화토금수", "오행상생", "오행상극",
    "사주원국", "원국"
)
_GAP = r"[\s·・ㆍ‐‑–—-]*"
_START = r"(?<![A-Za-z0-9_가-힣])"
_END = r"(?=$|[^A-Za-z0-9_가-힣]|은|는|이|가|을|를|와|과|의|에|으로|로|도|만|라|입|운|격|형|적|한|하|해)"
_TERM = "(?:" + "|".join(_GAP.join(map(re.escape, term)) for term in _TERMS) + ")"
_PROFESSIONAL = re.compile(
    _START + r"(?!일주일|일간지)" + _TERM + "(?:" + _GAP + _TERM + ")*" + _END
)
# These words also have ordinary meanings (support, relevance, character,
# inertia, purification, counting). Reject their astrology uses by context.
_CONTEXTUAL = re.compile(
    _START + r"(?:상관|지지|인성|관성|식상|비겁|정화|계수)\s*"
    r"(?:(?:의\s*)?(?:기운|격국|십성|오행|일간|천간|생극)|격(?:은|이|을|의|$)|운(?:이|은|을|의|$)"
    r")"
)
_ELEMENT_CONTEXT = re.compile(_START + r"[목화토금수](?:의)?\s*기운")
_ASTROLOGY_METAPHOR = re.compile(
    r"(?:올해|연간|연도|사주)(?:의)?\s*에너지|사주(?:의)?\s*구조"
    r"|(?<![가-힣])(?:나무|불|흙|쇠|물|금속)(?:의)?\s*(?:기운|에너지)"
    r"|사주[^\n.!?]{0,60}(?:기운|에너지)"
    r"|상징하는\s*(?:기운|에너지)"
)
_KOREAN_GANJI = re.compile(
    _START + r"[갑을병정무기경신임계][자축인묘진사오미신유술해]\s*[년월일시]" + _END
)
_ENGLISH_TERMS = re.compile(
    r"(?<![A-Za-z0-9_])(?:day\s*master|ten\s*gods?|heavenly\s*stems?|earthly\s*branches?|bazi)(?![A-Za-z0-9_])",
    re.IGNORECASE
)
_TECHNICAL_TOPIC = re.compile(r"[_{}<>]|\b(?:mod\s*\d+|intmydee|memno)\b", re.IGNORECASE)
_AMBIGUOUS_TOPIC = {"상관", "지지", "인성", "관성", "식상", "비겁", "정화", "계수"}


def _normalized(text: str) -> str:
    normalized = unicodedata.normalize("NFKC", text)
    return "".join(character for character in normalized if unicodedata.category(character) not in {"Cf", "Mn", "Me"})


def _has_jargon(text: str) -> bool:
    normalized = _normalized(text)
    return any(pattern.search(normalized) for pattern in (
        _HANZI, _PROFESSIONAL, _CONTEXTUAL, _ELEMENT_CONTEXT, _KOREAN_GANJI,
        _ENGLISH_TERMS, _ASTROLOGY_METAPHOR
    ))


def reader_style(analysis: Analysis | ServiceAnalysis) -> dict:
    """The optional input selects wording only, never traits or future outcomes."""
    tone, expression = {
        "male": (
            "proactive_supportive",
            "응원과 함께 '~정해보세요', '~시작해보세요'처럼 작은 행동을 또렷하게 권하는 존댓말을 사용하세요."
        ),
        "female": (
            "gentle_supportive",
            "'~해요', '~해보셔도 좋아요', '~괜찮아요'처럼 부드러운 해요체로 공감과 선택지를 제안하세요."
        ),
    }.get(getattr(analysis, "reader_gender", None), (
        "neutral_supportive", "차분한 응원과 작은 선택지를 균형 있게 제안하세요."
    ))
    return {
        "tone": tone,
        "expression": expression,
        "limits": "표현 방식만 조절하며 성격·능력·취향·역할·관계·미래를 추정하지 않습니다."
    }


def encouragement_for(analysis: Analysis | ServiceAnalysis) -> dict[str, str]:
    """Fixed reassurance and optional low-burden steps, without new judgments."""
    tone = reader_style(analysis)["tone"]
    message, alternative = {
        "proactive_supportive": (
            "모든 답을 한 번에 찾을 필요는 없어요. 작은 선택부터 천천히 이어가도 괜찮아요.",
            "오늘 할 수 있는 일 한 가지를 골라 5분만 시작해 보세요. 부담스럽다면 필요한 것 하나만 메모해 두어도 좋아요."
        ),
        "gentle_supportive": (
            "마음이 지치는 날에는 잠시 쉬어가도 괜찮아요. 스스로를 재촉하지 않아도 돼요.",
            "편한 방식으로 지금 필요한 것 한 가지를 적어 보세요. 어렵다면 잠깐 숨을 고르고 나중에 다시 살펴봐도 괜찮아요."
        ),
        "neutral_supportive": (
            "원하는 속도로 차근차근 살펴봐도 괜찮아요. 오늘 모든 결정을 끝낼 필요는 없어요.",
            "부담이 가장 적은 일 한 가지부터 골라 보세요. 지금 어렵다면 메모만 남기고 쉬었다 이어가도 좋아요."
        ),
    }[tone]
    return {"message": message, "alternative": alternative}


def readable_topic(topic: str, index: int) -> str:
    """Alias a technical heading without changing its internal contract label."""
    label = _normalized(topic).strip() if isinstance(topic, str) else ""
    if label and label not in _AMBIGUOUS_TOPIC and not _has_jargon(label) and not _TECHNICAL_TOPIC.search(label):
        return label
    number = index if type(index) is int and index > 0 else 1
    return f"생활 속 풀이 {number}"


def validate_plain_language(value: Interpretation) -> None:
    """Inspect model prose only; trusted fixed topics/IDs remain contract-owned."""
    texts = [value.summary, *(section.text for section in value.sections), *value.practical_advice]
    if any(_has_jargon(text) for text in texts):
        raise DomainError(
            "ai_jargon_detected", "AI 해석에 어려운 표현이 포함되어 결과를 제공할 수 없습니다.", 502
        )
