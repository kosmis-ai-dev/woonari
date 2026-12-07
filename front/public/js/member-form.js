/** CR-038 / T-063: explicit birth input for the owner or a selected related profile. */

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

export function readRelatedProfile(values) {
  const get = (key) => values.get ? values.get(key) : values[key];
  const relation = typeof get("relation_text") === "string" ? get("relation_text").trim() : "";
  const aliasValue = get("alias");
  const alias = typeof aliasValue === "string" ? aliasValue.trim() : "";
  if (!relation || Array.from(relation).length > 32) {
    throw new MemberBirthError("관계·호칭을 1자부터 32자까지 입력해 주세요.", "relation_text");
  }
  if (Array.from(alias).length > 40) throw new MemberBirthError("별칭·이니셜은 40자까지 입력해 주세요.", "alias");
  return { relation_text: relation, alias: alias || null, birth: readMemberBirth(values) };
}

export function createMemberBirthForm(document = globalThis.document, { includeProfileFields = false } = {}) {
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
  const legend = create("legend", "나의 생년월일과 태어난 시각");
  group.append(legend);
  const fields = new Map();
  const date = create("div"); date.className = "member-date-fields";
  const others = create("div"); others.className = "member-other-fields";
  function field(name, labelText, options, type = "number") {
    const label = create("label"); label.setAttribute("for", `member-${name}`);
    label.append(create("span", labelText));
    const input = create(options ? "select" : "input");
    input.id = `member-${name}`; input.name = name; input.required = true;
    if (options) {
      const empty = create("option", "선택해 주세요"); empty.value = ""; input.append(empty);
      for (const [value, title] of options) { const option = create("option", title); option.value = value; input.append(option); }
      input.value = "";
    } else { input.type = type; if (type === "number") input.setAttribute("inputmode", "numeric"); input.value = ""; }
    label.append(input); fields.set(name, input);
    return label;
  }
  let profileFields;
  if (includeProfileFields) {
    profileFields = create("div"); profileFields.className = "member-profile-fields";
    profileFields.append(field("relation_text", "관계·호칭", undefined, "text"), field("alias", "별칭·이니셜 (선택)", undefined, "text"));
    fields.get("relation_text").maxLength = 32;
    fields.get("alias").maxLength = 40; fields.get("alias").required = false;
    const suggestions = create("div"); suggestions.className = "member-relation-suggestions";
    for (const text of ["배우자", "형", "누나", "동생", "자녀", "부모", "친구", "지인"]) {
      const choice = create("button", text); choice.type = "button";
      choice.addEventListener("click", () => {
        if (group.disabled) return;
        fields.get("relation_text").value = text; fields.get("relation_text").focus();
      });
      suggestions.append(choice);
    }
    profileFields.append(suggestions); group.append(profileFields);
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
  const values = () => Object.fromEntries([...fields].map(([name, input]) => [name, input.value]));
  const api = {
    element: form,
    fill(birth) {
      for (const [name, input] of fields) input.value = birth == null ? "" : String(birth[name] ?? "");
      syncCalendar();
    },
    fillProfile(record) {
      api.fill(record?.birth || null);
      if (profileFields) {
        fields.get("relation_text").value = record?.relation_text || "";
        fields.get("alias").value = record?.alias || "";
      }
    },
    setProfileMode(enabled) {
      legend.textContent = enabled ? "생년월일과 태어난 시각" : "나의 생년월일과 태어난 시각";
      if (profileFields) {
        profileFields.hidden = !enabled;
        fields.get("relation_text").disabled = !enabled; fields.get("alias").disabled = !enabled;
      }
      save.textContent = enabled ? "프로필 저장하기" : "사주 정보 저장하기";
    },
    read() { return readMemberBirth(values()); },
    readProfile() { return readRelatedProfile(values()); },
    setBusy(busy) { group.disabled = busy; save.disabled = busy; form.setAttribute("aria-busy", String(busy)); },
    focus(field = "year") { fields.get(field)?.focus(); },
  };
  api.setProfileMode(false);
  return api;
}
