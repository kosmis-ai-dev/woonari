/** CR-041 / T-068: safe, side-effect-free public Manse rendering. */
class SajuViewError extends Error {
  constructor(message, code) { super(message); this.name = "SajuViewError"; this.code = code; }
}
const STEM_READINGS = new Map([
  ["甲", "갑"], ["乙", "을"], ["丙", "병"], ["丁", "정"], ["戊", "무"],
  ["己", "기"], ["庚", "경"], ["辛", "신"], ["壬", "임"], ["癸", "계"],
]);
const ELEMENT_STYLE = [
  { key: "목", hanja: "木", label: "나무", color: "#648f73" },
  { key: "화", hanja: "火", label: "불", color: "#d98170" },
  { key: "토", hanja: "土", label: "흙", color: "#c9a05a" },
  { key: "금", hanja: "金", label: "금속", color: "#929da6" },
  { key: "수", hanja: "水", label: "물", color: "#6d9db8" },
];

function node(document, tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = String(text);
  return element;
}

function combinedNotation(hanja, hangul) {
  const first = typeof hanja === "string" ? hanja.trim() : "";
  const second = typeof hangul === "string" ? hangul.trim() : "";
  return first && second ? `${first}(${second})` : first || second || "—";
}

function elementGraphic(counts, document) {
  const total = ELEMENT_STYLE.reduce((sum, { key }) => sum + counts[key], 0);
  if (!Number.isSafeInteger(total)) throw new SajuViewError("오행 결과를 확인할 수 없어요. 다시 확인해 주세요.", "invalid_member_result");
  const chart = node(document, "figure", "member-elements-chart");
  const donut = node(document, "div", "member-elements-donut");
  donut.setAttribute("role", "img");
  const legend = node(document, "ul", "member-elements-legend");
  const descriptions = [];
  const segments = [];
  let cursor = 0;
  for (const { key, hanja, label, color } of ELEMENT_STYLE) {
    const value = counts[key];
    const percentage = total ? value / total * 100 : 0;
    const rounded = Math.round(percentage * 100) / 100;
    const percentText = percentage > 0 && rounded === 0 ? "0.01% 미만" : `${rounded}%`;
    const description = `${hanja} · ${label} ${value}개 (${percentText})`;
    descriptions.push(description);
    if (value > 0) {
      const start = cursor / total * 100;
      cursor += value;
      segments.push(`${color} ${start}% ${cursor / total * 100}%`);
    }
    const item = node(document, "li", "member-element-row");
    item.setAttribute("data-element", key);
    item.setAttribute("title", description);
    item.setAttribute("style", `--element-color: ${color};`);
    item.append(node(document, "span", "member-element-label", `${hanja} · ${label}`),
      node(document, "span", "visually-hidden", `${value}개, ${percentText}`));
    const track = node(document, "div", "member-element-track");
    track.setAttribute("aria-hidden", "true");
    const fill = node(document, "span", "member-element-fill");
    fill.setAttribute("style", `width: ${percentage}%;`);
    track.append(fill);
    item.append(track);
    if (value === 0) item.append(node(document, "span", "member-element-empty", "포함 없음"));
    legend.append(item);
  }
  const ring = total ? `conic-gradient(${segments.join(", ")})` : "#e8e2dd";
  donut.setAttribute("style", `--element-ring: ${ring};`);
  donut.setAttribute("aria-label", `오행의 기운: ${total ? "" : "표시할 기운이 없어요. "}${descriptions.join(", ")}`);
  const center = node(document, "span", "member-elements-center", "오행 분포");
  center.setAttribute("aria-hidden", "true");
  donut.append(center);
  chart.append(donut, legend);
  if (!total) chart.append(node(document, "figcaption", "member-elements-empty", "표시할 기운이 없어요."));
  return chart;
}

export function renderMemberSaju(saju, document = globalThis.document, { title = "내 만세력" } = {}) {
  const columns = [["year", "태어난 해"], ["month", "태어난 달"], ["day", "태어난 날"], ["hour", "태어난 시각"]];
  if (!saju || typeof saju.solar_birth !== "string" || !saju.solar_birth.trim() || !saju.lunar_birth
    || ["year", "month", "day"].some((key) => !Number.isInteger(saju.lunar_birth[key]))
    || typeof saju.lunar_birth.leap_month !== "boolean"
    || columns.some(([key]) => typeof saju.pillars?.[key]?.hangul !== "string" || !saju.pillars[key].hangul.trim()
      || typeof saju.pillars[key].hanja !== "string" || !saju.pillars[key].hanja.trim())
    || ELEMENT_STYLE.some(({ key }) => !Number.isSafeInteger(saju.elements?.[key]) || saju.elements[key] < 0)) {
    throw new SajuViewError("만세력 결과를 확인할 수 없어요. 다시 확인해 주세요.", "invalid_member_result");
  }
  if (!Number.isSafeInteger(ELEMENT_STYLE.reduce((sum, { key }) => sum + saju.elements[key], 0))) {
    throw new SajuViewError("오행 결과를 확인할 수 없어요. 다시 확인해 주세요.", "invalid_member_result");
  }
  const card = node(document, "section", "member-manse-card");
  card.append(node(document, "h2", "", title));
  const solar = saju.solar_birth.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  card.append(node(document, "p", "member-converted-date", solar
    ? `양력 ${solar[1]}년 ${Number(solar[2])}월 ${Number(solar[3])}일 ${solar[4]}:${solar[5]} · 한국시간`
    : `양력 ${saju.solar_birth}`));
  const lunar = saju.lunar_birth;
  card.append(node(document, "p", "member-converted-date", `음력 ${lunar.year}년 ${lunar.month}월 ${lunar.day}일 · ${lunar.leap_month ? "윤달" : "일반 달"}`));
  const pillars = node(document, "dl", "pillar-grid member-pillars");
  for (const [key, title] of columns) {
    const item = node(document, "div");
    item.append(node(document, "dt", "", title), node(document, "dd", "member-pillar-value",
      combinedNotation(saju.pillars[key].hanja, saju.pillars[key].hangul)));
    pillars.append(item);
  }
  const master = typeof saju.day_master === "string" ? saju.day_master.trim() : "";
  card.append(pillars, node(document, "p", "member-day-master", `일간 ${combinedNotation(master, STEM_READINGS.get(master))}`),
    node(document, "h3", "member-small-title", "오행의 기운"), elementGraphic(saju.elements, document));
  return card;
}

