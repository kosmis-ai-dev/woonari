"""CR-041 / T-069: reject obvious long paragraph copies, without model retries."""

from __future__ import annotations

import re
import unicodedata
from typing import TYPE_CHECKING

from app.errors import DomainError

if TYPE_CHECKING:
    from app.models import Interpretation


MIN_PARAGRAPH_CHARACTERS = 80


def _normalized(text: str) -> str:
    # Keep words and their order, including negation. Differences in spacing,
    # punctuation and invisible formatting cannot hide an otherwise exact copy.
    return "".join(
        character for character in unicodedata.normalize("NFKC", text).casefold()
        if character.isalnum()
    )


def validate_narrative_variety(value: Interpretation) -> None:
    """Inspect section prose only, not intended recaps or fixed encouragement.

    This detects long literal copies, not semantic similarity or fortune truth.
    A common word, short reassurance or similar theme is deliberately allowed.
    """
    seen = {}
    for index, section in enumerate(value.sections):
        candidates = {section.text, *re.split(r"\n\s*\n", section.text)}
        for paragraph in candidates:
            normalized = _normalized(paragraph)
            if len(normalized) < MIN_PARAGRAPH_CHARACTERS:
                continue
            previous = seen.setdefault(normalized, index)
            if previous != index:
                raise DomainError(
                    "ai_repetitive_response",
                    "AI 해석의 항목별 본문이 반복되어 결과를 제공할 수 없습니다.", 502,
                )
