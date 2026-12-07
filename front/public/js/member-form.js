/** CR-035 / T-058: explicit owner birth input; no client-side calendar fallback. */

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

export function createMemberBirthForm(document = globalThis.document) {
  const create = (tag, text) => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const form = create("form");
  form.className = "member-birth-form";
  form.setAttribute("autocomplete", "off");
  form.noValidate = true;
  const group = create("fieldset");
  group.append(create("legend", "나의 생년월일과 태어난 시각"));
  const fields = new Map();
  const date = create("div"); date.className = "member-date-fields";
  const others = create("div"); others.className = "member-other-fields";
  function field(name, labelText, options) {
    const label = create("label"); label.setAttribute("for", `member-${name}`);
    label.append(create("span", labelText));
    const input = create(options ? "select" : "input");
    input.id = `member-${name}`; input.name = name; input.required = true;
    if (options) {
      const empty = create("option", "선택해 주세요"); empty.value = ""; input.append(empty);
      for (const [value, title] of options) { const option = create("option", title); option.value = value; input.append(option); }
      input.value = "";
    } else { input.type = "number"; input.setAttribute("inputmode", "numeric"); input.value = ""; }
    label.append(input); fields.set(name, input);
    return label;
  }
  date.append(field("year", "출생 연도"), field("month", "월"), field("day", "일"));
  for (const [key, min, max] of [["year", 1900, 2050], ["month", 1, 12], ["day", 1, 31]]) {
    fields.get(key).min = min; fields.get(key).max = max;
  }
  others.append(field("calendar", "생일 달력", [["solar", "양력"], ["lunar", "음력"]]),
    field("gender", "성별", [["male", "남성"], ["female", "여성"]]),
    field("hour", "태어난 시", Array.from({ length: 24 }, (_, value) => [String(value), `${String(value).padStart(2, "0")}시`])),
    field("minute", "분", Array.from({ length: 60 }, (_, value) => [String(value), `${String(value).padStart(2, "0")}분`])));
  const leapLabel = field("leap_month", "음력 달 구분", [["false", "일반 달"], ["true", "윤달"]]);
  leapLabel.className = "member-leap-field";
  others.append(leapLabel);
  const hint = create("p", "태어난 시각은 한국시간·24시간제로 입력해 주세요. 음력·윤달의 실제 날짜는 저장할 때 확인합니다.");
  hint.className = "field-hint";
  group.append(date, others, hint);
  const save = create("button", "사주 정보 저장하기"); save.type = "submit"; save.className = "btn btn-primary member-save";
  form.append(group, save);
  function syncCalendar() {
    const lunar = fields.get("calendar").value === "lunar";
    leapLabel.hidden = !lunar; fields.get("leap_month").disabled = !lunar;
    if (!lunar) fields.get("leap_month").value = "";
    fields.get("day").max = lunar ? 30 : 31;
  }
  fields.get("calendar").addEventListener("change", syncCalendar);
  syncCalendar();
  return {
    element: form,
    fill(birth) {
      for (const [name, input] of fields) input.value = birth == null ? "" : String(birth[name] ?? "");
      syncCalendar();
    },
    read() { return readMemberBirth(Object.fromEntries([...fields].map(([name, input]) => [name, input.value]))); },
    setBusy(busy) { group.disabled = busy; save.disabled = busy; form.setAttribute("aria-busy", String(busy)); },
    focus(field = "year") { fields.get(field)?.focus(); },
  };
}
