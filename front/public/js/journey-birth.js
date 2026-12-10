/** CR-050 / T-083: mobile birth entry for the frontend journey. */
export class JourneyBirthError extends Error {
  constructor(message, field) { super(message); this.name = "JourneyBirthError"; this.field = field; }
}

export function formatBirthDigits(value) {
  return String(value ?? "").replace(/\D/g, "").slice(0, 8);
}

export function formatTimeDigits(value) {
  const digits = String(value ?? "").replace(/\D/g, "").slice(0, 4);
  return digits.length < 2 ? digits : `${digits.slice(0, 2)}:${digits.slice(2)}`;
}

function koreanToday() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(new Date());
  const value = (type) => parts.find((part) => part.type === type).value;
  return `${value("year")}-${value("month")}-${value("day")}`;
}

const selected = (value) => value === true || value === "true" || value === "on";

export function readJourneyBirth(values, { today = koreanToday() } = {}) {
  const get = (key) => typeof values?.get === "function" ? values.get(key) : values?.[key];
  const split = ["year", "month", "day"].some((key) => get(key) !== undefined && get(key) !== null);
  let year; let month; let day;
  if (split) {
    const parts = Object.fromEntries(["year", "month", "day"].map((key) => [key, String(get(key) ?? "").trim()]));
    if (!/^\d{4}$/.test(parts.year)) throw new JourneyBirthError("출생 연도를 숫자 4자리로 입력해 주세요.", "year");
    if (!/^\d{1,2}$/.test(parts.month)) throw new JourneyBirthError("태어난 월을 숫자로 입력해 주세요.", "month");
    if (!/^\d{1,2}$/.test(parts.day)) throw new JourneyBirthError("태어난 일을 숫자로 입력해 주세요.", "day");
    year = Number(parts.year); month = Number(parts.month); day = Number(parts.day);
  } else {
    const date = String(get("birth_date") ?? "");
    if (!/^\d{8}$/.test(date)) throw new JourneyBirthError("생년월일을 숫자 8자리로 입력해 주세요.", "birth_date");
    year = Number(date.slice(0, 4)); month = Number(date.slice(4, 6)); day = Number(date.slice(6));
  }
  const field = (name) => split ? name : "birth_date";
  const gender = get("gender") ?? "male"; const calendar = get("calendar") ?? "solar";
  if (!["male", "female"].includes(gender)) throw new JourneyBirthError("성별을 선택해 주세요.", "gender");
  if (!["solar", "lunar"].includes(calendar)) throw new JourneyBirthError("양력 또는 음력을 선택해 주세요.", "calendar");
  if (year < 1900 || year > 2050) throw new JourneyBirthError("출생 연도를 1900년부터 2050년 사이로 입력해 주세요.", field("year"));
  if (month < 1 || month > 12) throw new JourneyBirthError("태어난 월을 1월부터 12월 사이로 입력해 주세요.", field("month"));
  if (day < 1 || day > (calendar === "lunar" ? 30 : 31)) throw new JourneyBirthError("태어난 일을 다시 확인해 주세요.", field("day"));
  const dateKey = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  if (year > Number(today.slice(0, 4))) throw new JourneyBirthError("아직 지나지 않은 생일은 입력할 수 없어요.", field("year"));
  if (calendar === "solar") {
    const actual = new Date(Date.UTC(year, month - 1, day));
    if (actual.getUTCFullYear() !== year || actual.getUTCMonth() !== month - 1 || actual.getUTCDate() !== day) {
      throw new JourneyBirthError("실제로 존재하는 생년월일을 입력해 주세요.", field("day"));
    }
    if (dateKey > today) throw new JourneyBirthError("아직 지나지 않은 생일은 입력할 수 없어요.", field(month > Number(today.slice(5, 7)) ? "month" : "day"));
  }
  const unknown = selected(get("time_unknown"));
  let hour = null; let minute = null;
  if (!unknown) {
    const time = String(get("birth_time") ?? "").match(/^([01]\d|2[0-3]):([0-5]\d)$/);
    if (!time) throw new JourneyBirthError("태어난 시간을 시·분 4자리로 입력하거나 모름을 선택해 주세요.", "birth_time");
    hour = Number(time[1]); minute = Number(time[2]);
  }
  return { year, month, day, hour, minute, gender, calendar,
    leap_month: calendar === "lunar" && selected(get("leap_month")), time_unknown: unknown };
}

let nextFormId = 0;

export function createJourneyBirthForm({ document = globalThis.document, profile = null, onSubmit = () => {},
  onCancel, submitLabel = "입력 완료", showName = true } = {}) {
  const prefix = `journey-birth-${++nextFormId}`;
  const make = (tag, className, text) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const form = make("form", "jb-form"); form.noValidate = true; form.setAttribute("autocomplete", "off");
  const group = make("fieldset", "jb-fields"); group.append(make("legend", "jb-form-legend", "사주 정보"));
  const fields = new Map(); const controls = [];
  let destroyed = false; let busy = false;
  function inputField(name, labelText, { numeric = false, placeholder = "", maxLength, suffix } = {}) {
    const box = make("div", "jb-field");
    const label = make("label", "jb-label", labelText); label.htmlFor = `${prefix}-${name}`;
    const input = make("input", "jb-input"); input.type = "text"; input.id = label.htmlFor; input.name = name;
    input.value = ""; input.placeholder = placeholder; input.required = true;
    if (maxLength) input.maxLength = maxLength;
    if (numeric) { input.setAttribute("inputmode", "numeric"); input.setAttribute("pattern", name === "birth_time" ? "[0-9:]*" : "[0-9]*"); }
    input.setAttribute("autocomplete", "off");
    fields.set(name, input); controls.push(input); box.append(label);
    if (suffix) {
      const wrap = make("div", "jb-date-input-wrap");
      const unit = make("span", "jb-date-unit", suffix); unit.setAttribute("aria-hidden", "true");
      wrap.append(input, unit); box.append(wrap);
    } else box.append(input);
    return { box, input };
  }
  function radios(name, title, choices, initial) {
    const box = make("fieldset", "jb-choice-group"); box.append(make("legend", "jb-label", title));
    const options = make("div", "jb-options"); const entries = [];
    for (const [value, labelText] of choices) {
      const label = make("label", "jb-radio");
      const input = make("input"); input.type = "radio"; input.name = name; input.value = value;
      input.id = `${prefix}-${name}-${value}`; input.checked = value === initial;
      input.required = true; controls.push(input); entries.push(input);
      label.append(input, make("span", "", labelText)); options.append(label);
    }
    fields.set(name, entries); box.append(options); return box;
  }
  let nameInput;
  if (showName) {
    const field = inputField("name", "누구의 사주인가요?", { placeholder: "나, 가족, 친구의 이름이나 별명", maxLength: 20 });
    nameInput = field.input; nameInput.value = profile?.name || "나";
    group.append(field.box, radios("relation", "나와의 관계", [["self", "나"], ["family", "가족"], ["friend", "친구·지인"]], profile?.relation || "self"));
  }
  const date = make("fieldset", "jb-date-group");
  date.append(make("legend", "jb-label", "생년월일"));
  const dateGrid = make("div", "jb-date-grid");
  const dateHint = make("p", "jb-hint", "년·월·일을 각각 확인해 주세요. 예: 1990년 5월 17일");
  dateHint.id = `${prefix}-date-hint`;
  const dateParts = [["year", "출생 연도", 4, "1990", "년"], ["month", "월", 2, "05", "월"], ["day", "일", 2, "17", "일"]];
  for (const [index, [name, label, maxLength, placeholder, suffix]] of dateParts.entries()) {
    const part = inputField(name, label, { numeric: true, placeholder, maxLength, suffix });
    part.box.className = "jb-date-part";
    part.input.setAttribute("aria-describedby", dateHint.id);
    part.input.setAttribute("enterkeyhint", "next");
    part.input.addEventListener("input", (event) => {
      const raw = part.input.value; const caret = part.input.selectionStart;
      part.input.value = raw.replace(/\D/g, "").slice(0, maxLength);
      if (typeof caret === "number") {
        const next = Math.min(raw.slice(0, caret).replace(/\D/g, "").length, part.input.value.length);
        part.input.setSelectionRange?.(next, next);
      }
      if (index < 2 && part.input.value.length === maxLength && !String(event.inputType || "").startsWith("delete")
        && (caret === null || caret === undefined || caret >= raw.length)) fields.get(dateParts[index + 1][0])?.focus();
    });
    part.input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      fields.get(index < 2 ? dateParts[index + 1][0] : "birth_time")?.focus();
    });
    dateGrid.append(part.box);
  }
  date.append(dateGrid, dateHint);
  const gender = radios("gender", "성별", [["male", "남자"], ["female", "여자"]], profile?.birth?.gender || "male");
  const time = inputField("birth_time", "태어난 시간", { numeric: true, placeholder: "예: 0930 → 09:30", maxLength: 5 });
  time.input.required = true;
  const timeHint = make("p", "jb-hint", "24시간 기준으로 시와 분을 입력해 주세요. 두 자리 뒤에 :가 자동으로 붙어요.");
  timeHint.id = `${prefix}-time-hint`; time.input.setAttribute("aria-describedby", timeHint.id); time.box.append(timeHint);
  let previousTime = "";
  time.input.addEventListener("input", (event) => {
    const raw = time.input.value; const caret = time.input.selectionStart;
    let value = formatTimeDigits(raw);
    let nextCaret;
    // Deleting the automatic colon must still let a mobile user erase the hour.
    if (event.inputType === "deleteContentBackward" && /^\d{2}:$/.test(previousTime) && /^\d{2}$/.test(raw)) value = raw.slice(0, 1);
    else if (event.inputType === "deleteContentBackward" && previousTime[2] === ":" && !raw.includes(":") && caret === 2) {
      value = formatTimeDigits(raw.slice(0, 1) + raw.slice(2)); nextCaret = 1;
    }
    time.input.value = value; previousTime = value;
    if (typeof caret === "number") {
      const digitsBefore = raw.slice(0, caret).replace(/\D/g, "").length;
      const next = nextCaret ?? Math.min(value.length, digitsBefore < 2 ? digitsBefore : digitsBefore + 1);
      time.input.setSelectionRange?.(next, next);
    }
  });
  const unknownLabel = make("label", "jb-check");
  const unknown = make("input"); unknown.type = "checkbox"; unknown.name = "time_unknown";
  unknown.id = `${prefix}-time-unknown`; unknown.checked = profile?.birth?.time_unknown === true;
  controls.push(unknown); unknownLabel.append(unknown, make("span", "", "태어난 시간 모름"));
  time.box.append(unknownLabel);
  function syncUnknown() {
    time.input.disabled = busy || unknown.checked; time.input.required = !unknown.checked;
    time.input.setAttribute("aria-disabled", String(unknown.checked));
  }
  unknown.addEventListener("change", syncUnknown);
  const calendar = radios("calendar", "양력·음력", [["solar", "양력"], ["lunar", "음력"]], profile?.birth?.calendar || "solar");
  const leapLabel = make("label", "jb-check jb-leap");
  const leap = make("input"); leap.type = "checkbox"; leap.name = "leap_month";
  leap.id = `${prefix}-leap-month`; leap.checked = profile?.birth?.leap_month === true;
  controls.push(leap); leapLabel.append(leap, make("span", "", "음력 윤달이에요")); calendar.append(leapLabel);
  const radioValue = (name) => fields.get(name)?.find((input) => input.checked)?.value;
  function syncCalendar() {
    const lunar = radioValue("calendar") === "lunar"; leapLabel.hidden = !lunar; leap.disabled = busy || !lunar;
    if (!lunar) leap.checked = false;
  }
  for (const input of fields.get("calendar")) input.addEventListener("change", syncCalendar);
  group.append(date, gender, time.box, calendar);
  const birth = profile?.birth;
  if (birth) {
    fields.get("year").value = String(birth.year);
    fields.get("month").value = String(birth.month).padStart(2, "0");
    fields.get("day").value = String(birth.day).padStart(2, "0");
    if (!birth.time_unknown && Number.isInteger(birth.hour) && Number.isInteger(birth.minute)) {
      time.input.value = `${String(birth.hour).padStart(2, "0")}:${String(birth.minute).padStart(2, "0")}`;
    }
  }
  previousTime = time.input.value; syncUnknown(); syncCalendar();
  const error = make("p", "jb-error"); error.hidden = true; error.id = `${prefix}-error`;
  error.setAttribute("role", "alert"); error.setAttribute("tabindex", "-1");
  const actions = make("div", "jb-actions");
  const submit = make("button", "jb-submit", submitLabel); submit.type = "submit"; controls.push(submit);
  let cancel;
  if (onCancel) {
    cancel = make("button", "jb-cancel", "취소"); cancel.type = "button"; controls.push(cancel);
    cancel.addEventListener("click", () => { if (!busy && !destroyed) onCancel(); }); actions.append(cancel);
  }
  actions.append(submit); form.append(group, error, actions);
  function focusField(name = "year") {
    const entry = fields.get(name === "birth_date" ? "year" : name);
    (Array.isArray(entry) ? entry.find((input) => input.checked) || entry[0] : entry)?.focus();
  }
  function setBusy(value) {
    busy = value; group.disabled = value; form.setAttribute("aria-busy", String(value));
    for (const control of controls) control.disabled = value;
    syncUnknown(); syncCalendar(); submit.textContent = value ? "저장하고 있어요…" : submitLabel;
  }
  form.addEventListener("submit", async (event) => {
    event.preventDefault(); if (busy || destroyed) return;
    error.hidden = true; error.textContent = "";
    for (const entry of fields.values()) for (const input of Array.isArray(entry) ? entry : [entry]) input.removeAttribute("aria-invalid");
    let result;
    try {
      const name = showName ? nameInput.value.trim() : profile?.name || "나";
      if (!name || Array.from(name).length > 20) throw new JourneyBirthError("이름이나 별명을 20자 이내로 입력해 주세요.", "name");
      result = { ...(profile?.id ? { id: profile.id } : {}), name,
        relation: showName ? radioValue("relation") : profile?.relation || "self",
        birth: readJourneyBirth({ year: fields.get("year").value, month: fields.get("month").value, day: fields.get("day").value, birth_time: time.input.value,
          gender: radioValue("gender"), calendar: radioValue("calendar"), time_unknown: unknown.checked, leap_month: leap.checked }) };
      setBusy(true); await onSubmit(result);
    } catch (value) {
      if (destroyed) return;
      error.textContent = value instanceof Error && value.message ? value.message : "입력 내용을 저장하지 못했어요. 다시 확인해 주세요.";
      error.hidden = false;
      const entry = fields.get(value?.field);
      if (entry) {
        for (const input of Array.isArray(entry) ? entry : [entry]) input.setAttribute("aria-invalid", "true");
        setBusy(false); focusField(value.field);
      } else error.focus();
    } finally { if (!destroyed) setBusy(false); }
  });
  return { element: form, focus: focusField, destroy() { destroyed = true; } };
}
