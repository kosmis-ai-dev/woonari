/** CR-031 / T-052: public readings and encouragement are text, never HTML. */

const LABELS = {
  year: "연도", month: "월", day: "일", hour: "시", minute: "분",
  year_branch: "태어난 해의 띠", target_date: "조회 날짜", reference_date: "기준일",
  year_pillar: "연도 간지", hanja: "한자", hangul: "한글", day_master: "일간",
  stem: "천간", branch: "지지", name: "이름", title: "제목", age: "나이",
  physical: "신체 리듬", emotional: "감정 리듬", intellectual: "지적 리듬",
  classification: "상징 정보", flower_name: "탄생화", stone_name: "탄생석",
  name_h: "꽃 이름", name_e: "영문 이름", stoneName_kor: "보석 이름",
  stoneName_en: "영문 이름", stoneLang: "보석의 뜻", fw_word: "꽃말",
  word: "상징", symbol: "상징", meaning: "의미", contents: "이야기", story: "이야기",
  origin: "유래", description: "설명", value: "값", type: "유형",
  ordered_zodiac_relations: "띠별 관계", zodiac: "띠", relation: "관계",
  relations_to_natal_stems: "사주 천간과의 관계", relations_to_natal_branches: "사주 지지와의 관계",
  solar_birth: "양력 생일", lunar_birth: "음력 생일", leap_month: "윤달",
  period_start: "시작일", period_end: "마지막 날", score: "점수", favorable: "흐름 값",
  wood: "목", fire: "화", earth: "토", metal: "금", water: "수",
};

function node(document, tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = String(text);
  return element;
}

function resultValue(document, value, depth = 0) {
  if (value === null || value === undefined) return node(document, "span", "", "—");
  if (typeof value === "boolean") return node(document, "span", "", value ? "예" : "아니요");
  if (typeof value !== "object") return node(document, "span", "", value);
  if (depth > 4) return node(document, "span", "", "상세 항목");
  if (Array.isArray(value)) {
    const list = node(document, "ul", "result-values");
    for (const child of value.slice(0, 100)) {
      const item = node(document, "li");
      item.append(resultValue(document, child, depth + 1));
      list.append(item);
    }
    return list;
  }
  const list = node(document, "dl", "result-values");
  for (const [key, child] of Object.entries(value).slice(0, 80)) {
    list.append(node(document, "dt", "", LABELS[key] || key.replaceAll("_", " ")));
    const detail = node(document, "dd");
    detail.append(resultValue(document, child, depth + 1));
    list.append(detail);
  }
  return list;
}

function sajuCard(document, saju, title) {
  const section = node(document, "section", "result-saju");
  section.append(node(document, "h4", "", title));
  const grid = node(document, "dl", "pillar-grid");
  for (const [key, name] of [["year", "년주"], ["month", "월주"], ["day", "일주"], ["hour", "시주"]]) {
    const pair = node(document, "div");
    pair.append(node(document, "dt", "", name));
    const pillar = saju.pillars?.[key];
    pair.append(node(document, "dd", "", pillar ? `${pillar.hangul || ""} ${pillar.hanja || ""}`.trim() : "—"));
    grid.append(pair);
  }
  section.append(grid);
  if (saju.solar_birth) section.append(node(document, "p", "result-caption", `양력 ${saju.solar_birth}`));
  if (saju.day_master) section.append(node(document, "p", "result-caption", `일간 ${saju.day_master}`));
  if (saju.elements) section.append(resultValue(document, saju.elements));
  return section;
}

export function renderFortuneResult(data, service, document = globalThis.document) {
  const article = node(document, "article", "fortune-reading");
  const result = data.result || {};
  article.append(node(document, "h3", "reading-title", service.name));
  if (result.period_start && result.period_end) {
    article.append(node(document, "p", "result-period", result.period_start === result.period_end
      ? result.period_start : `${result.period_start} ~ ${result.period_end}`));
  }
  const interpretation = data.interpretation;
  if (interpretation && typeof interpretation === "object") {
    if (interpretation.summary) article.append(node(document, "p", "reading-summary", interpretation.summary));
    for (const part of Array.isArray(interpretation.sections) ? interpretation.sections : []) {
      const section = node(document, "section", "reading-section");
      section.append(node(document, "h4", "", part.topic || "항목별 풀이"));
      section.append(node(document, "p", "reading-text", part.text || ""));
      article.append(section);
    }
    if (Array.isArray(interpretation.practical_advice) && interpretation.practical_advice.length) {
      const advice = node(document, "section", "reading-advice");
      advice.append(node(document, "h4", "", "오늘의 작은 실천"));
      const list = node(document, "ul");
      for (const item of interpretation.practical_advice) list.append(node(document, "li", "", item));
      advice.append(list);
      article.append(advice);
    }
    const encouragement = interpretation.encouragement;
    if (typeof encouragement?.message === "string" && encouragement.message.trim()
      && typeof encouragement?.alternative === "string" && encouragement.alternative.trim()) {
      const comfort = node(document, "section", "reading-encouragement");
      comfort.append(node(document, "h4", "", "마음에 전하는 한마디"));
      comfort.append(node(document, "p", "reading-text", encouragement.message));
      comfort.append(node(document, "h5", "encouragement-alternative-title", "부담될 때는 이렇게 해보세요"));
      comfort.append(node(document, "p", "reading-text", encouragement.alternative));
      article.append(comfort);
    }
  } else if (typeof data.content === "string" && data.content) {
    article.append(node(document, "p", "reading-text", data.content));
  } else {
    article.append(node(document, "p", "reading-summary", "계산 결과를 확인해 보세요."));
  }
  const details = node(document, "details", "reading-details");
  details.append(node(document, "summary", "", "사주·계산 결과 보기"));
  details.open = !interpretation && !data.content;
  if (result.saju) details.append(sajuCard(document, result.saju, "나의 사주"));
  if (result.partner_saju) details.append(sajuCard(document, result.partner_saju, "상대방의 사주"));
  if (Array.isArray(result.scores) && result.scores.length) {
    const scores = node(document, "dl", "result-scores");
    for (const score of result.scores) {
      scores.append(node(document, "dt", "", score.label || "항목"));
      scores.append(node(document, "dd", "", score.favorable ?? score.raw ?? "—"));
    }
    details.append(scores);
  }
  for (const calculation of Array.isArray(result.calculations) ? result.calculations : []) {
    const section = node(document, "section", "result-calculation");
    section.append(node(document, "h4", "", calculation.topic || "계산 결과"));
    section.append(resultValue(document, calculation.values || {}));
    details.append(section);
  }
  article.append(details);
  return article;
}
