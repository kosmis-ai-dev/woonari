/** CR-041 / T-068: explicit, shared solar/lunar birth input. */
export class MemberBirthError extends Error {
  constructor(message, field) { super(message); this.name = "MemberBirthError"; this.field = field; }
}

export function readMemberBirth(values) {
  const get = (key) => values.get ? values.get(key) : values[key];
  const number = (key, min, max, label) => {
    const value = String(get(key) ?? "");
    if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) {
      throw new MemberBirthError(`${label} 입력을 확인해 주세요.`, key);
    }
    return Number(value);
  };
  const birth = {
    year: number("year", 1900, 2050, "출생 연도"), month: number("month", 1, 12, "월"),
    day: number("day", 1, 31, "일"), hour: number("hour", 0, 23, "태어난 시"),
    minute: number("minute", 0, 59, "분"), calendar: get("calendar"), gender: get("gender"), leap_month: false,
  };
  if (!["male", "female"].includes(birth.gender)) throw new MemberBirthError("성별을 선택해 주세요.", "gender");
  if (!["solar", "lunar"].includes(birth.calendar)) throw new MemberBirthError("양력 또는 음력을 선택해 주세요.", "calendar");
  const leap = get("leap_month");
  if (birth.calendar === "lunar") {
    if (!["true", "false", true, false].includes(leap)) throw new MemberBirthError("음력 생일의 일반 달·윤달 여부를 선택해 주세요.", "leap_month");
    birth.leap_month = leap === "true" || leap === true;
    if (birth.day > 30) throw new MemberBirthError("음력 날짜는 1일부터 30일까지 입력해 주세요.", "day");
  } else {
    if (leap === "true" || leap === true) throw new MemberBirthError("양력 생일에는 윤달을 선택할 수 없어요.", "leap_month");
    const actual = new Date(Date.UTC(birth.year, birth.month - 1, birth.day));
    if (actual.getUTCMonth() !== birth.month - 1 || actual.getUTCDate() !== birth.day) {
      throw new MemberBirthError("실제로 존재하는 생일을 입력해 주세요.", "day");
    }
  }
  return birth;
}

export function readBirthInput(values) {
  const get = (key) => values.get ? values.get(key) : values[key];
  const date = String(get("birth_date") ?? "").trim();
  const match = date.match(/^(\d{4})(\d{2})(\d{2})$/) || date.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/);
  if (!match) throw new MemberBirthError("생년월일 8자리 또는 연도-월-일 형식으로 입력해 주세요.", "birth_date");
  const time = String(get("birth_time") ?? "").match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  if (!time) throw new MemberBirthError("태어난 시각을 시와 분까지 선택해 주세요.", "birth_time");
  return readMemberBirth({ year: match[1], month: match[2], day: match[3], hour: time[1], minute: time[2],
    calendar: get("calendar"), gender: get("gender"), leap_month: get("leap_month") });
}

export function createBirthInput(document = globalThis.document, { prefix = "member", title = "생년월일과 태어난 시각" } = {}) {
  const create = (tag, className, text) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const group = create("fieldset", "birth-input");
  const legend = create("legend", "", title); group.append(legend);
  const fields = new Map();
  function field(name, labelText, options, type = "text") {
    const label = create("label", ""); label.setAttribute("for", `${prefix}-${name}`);
    label.append(create("span", "", labelText));
    const input = create(options ? "select" : "input");
    input.id = `${prefix}-${name}`; input.name = `${prefix}_${name}`; input.required = true; input.value = "";
    if (options) {
      const empty = create("option", "", "선택해 주세요"); empty.value = ""; input.append(empty);
      for (const [value, text] of options) { const option = create("option", "", text); option.value = value; input.append(option); }
    } else input.type = type;
    fields.set(name, input); label.append(input); return label;
  }
  const date = field("birth_date", "생년월일");
  const dateInput = fields.get("birth_date"); dateInput.maxLength = 10; dateInput.placeholder = "예: 19900517";
  dateInput.setAttribute("inputmode", "numeric"); dateInput.setAttribute("autocomplete", "off");
  const dateHint = create("p", "field-hint", "양력·음력 모두 8자리로 입력할 수 있어요. 예: 19900517 또는 1990-05-17");
  dateHint.id = `${prefix}-date-hint`; dateInput.setAttribute("aria-describedby", dateHint.id);
  const time = field("birth_time", "태어난 시각", undefined, "time"); fields.get("birth_time").step = 60;
  const timeHint = create("p", "field-hint", "태어난 시각은 한국시간이에요. 시와 분을 모두 선택해 주세요. 모르는 시각은 임의로 입력하지 마세요.");
  timeHint.id = `${prefix}-time-hint`; fields.get("birth_time").setAttribute("aria-describedby", timeHint.id);
  const choices = create("div", "birth-input-choices");
  choices.append(field("calendar", "생일 달력", [["solar", "양력"], ["lunar", "음력"]]),
    field("gender", "성별", [["male", "남성"], ["female", "여성"]]));
  const leap = field("leap_month", "음력 달 구분", [["false", "일반 달"], ["true", "윤달"]]);
  leap.className = "birth-input-leap";
  group.append(date, dateHint, time, timeHint, choices, leap);
  function syncCalendar() {
    const lunar = fields.get("calendar").value === "lunar";
    leap.hidden = !lunar; fields.get("leap_month").disabled = !lunar;
    if (!lunar) fields.get("leap_month").value = "";
  }
  fields.get("calendar").addEventListener("change", syncCalendar); syncCalendar();
  const values = () => Object.fromEntries([...fields].map(([name, input]) => [name, input.value]));
  return {
    element: group,
    read() { return readBirthInput(values()); },
    fill(birth) {
      for (const input of fields.values()) input.value = "";
      if (birth) {
        fields.get("birth_date").value = `${birth.year}-${String(birth.month).padStart(2, "0")}-${String(birth.day).padStart(2, "0")}`;
        fields.get("birth_time").value = `${String(birth.hour).padStart(2, "0")}:${String(birth.minute).padStart(2, "0")}`;
        fields.get("calendar").value = birth.calendar; fields.get("gender").value = birth.gender;
        fields.get("leap_month").value = String(birth.leap_month);
      }
      syncCalendar();
    },
    focus(name = "birth_date") {
      const key = ["year", "month", "day"].includes(name) ? "birth_date" : ["hour", "minute"].includes(name) ? "birth_time" : name;
      fields.get(key)?.focus();
    },
    setTitle(value) { legend.textContent = value; },
    setDisabled(disabled) { group.disabled = disabled; },
  };
}

