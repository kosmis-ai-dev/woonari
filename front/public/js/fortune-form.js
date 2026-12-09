/** CR-039 / T-065: one accessible input/result dialog for the selected services. */
import { AuthApiError, createAuthClient } from "./auth-api.js";
import { createBirthInput, readMemberBirth } from "./birth-input.js";
import { renderMemberSaju } from "./saju-view.js";
import { renderFortuneResult } from "./fortune-result.js";
import { findService, serviceOptions } from "./services.js";

const SERVICE_NOTES = {
  yearly: "선택한 양력 연도 전체의 흐름을 살펴봐요.",
  ddiluck: "본인의 사주로 12띠와의 관계를 살펴봐요. 상대방 정보는 필요하지 않아요.",
  ourgrowthluck: "두 사람의 생년월일시를 함께 입력해 주세요.",
  jewelryluck: "탄생석은 양력 생일로 살펴봐요. 양력으로 확인한 생일을 입력해 주세요.",
  preluck: "전통적인 상징으로 나를 돌아보는 이야기예요.",
};

export class FortuneInputError extends Error {
  constructor(message, field) {
    super(message);
    this.name = "FortuneInputError";
    this.field = field;
  }
}

export function koreanToday(now = new Date()) {
  const values = Object.fromEntries(new Intl.DateTimeFormat("en", {
    timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now).filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function defaultTarget(service, now = new Date()) {
  const today = koreanToday(now);
  return serviceOptions(service).annual ? String(Math.min(2050, Number(today.slice(0, 4)) + 1)) : today;
}

function integer(data, field, min, max, label) {
  const raw = data.get(field);
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) {
    throw new FortuneInputError(`${label}을 입력해 주세요.`, field);
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new FortuneInputError(`${label}은 ${min}~${max} 범위로 입력해 주세요.`, field);
  }
  return value;
}

function birthFromForm(data, prefix, name) {
  const year = integer(data, `${prefix}_year`, 1900, 2050, `${name} 출생 연도`);
  const month = integer(data, `${prefix}_month`, 1, 12, `${name} 출생 월`);
  const day = integer(data, `${prefix}_day`, 1, 31, `${name} 출생 일`);
  const hour = integer(data, `${prefix}_hour`, 0, 23, `${name} 태어난 시`);
  const minute = integer(data, `${prefix}_minute`, 0, 59, `${name} 태어난 분`);
  const calendar = data.get(`${prefix}_calendar`);
  const gender = data.get(`${prefix}_gender`);
  const leapMonth = data.get(`${prefix}_leap_month`) === "on";
  if (calendar !== "solar" && calendar !== "lunar") {
    throw new FortuneInputError("양력 또는 음력을 선택해 주세요.", `${prefix}_calendar`);
  }
  if (gender !== "male" && gender !== "female") {
    throw new FortuneInputError(`${name} 성별을 선택해 주세요.`, `${prefix}_gender`);
  }
  if (calendar === "solar") {
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
      throw new FortuneInputError("존재하는 양력 생일을 입력해 주세요.", `${prefix}_day`);
    }
    if (leapMonth) throw new FortuneInputError("윤달은 음력 생일에서만 선택해 주세요.", `${prefix}_calendar`);
  } else if (day > 30) {
    throw new FortuneInputError("음력 생일은 1~30일로 입력해 주세요.", `${prefix}_day`);
  }
  return { year, month, day, hour, minute, calendar, leap_month: leapMonth, gender };
}

export function buildFortuneRequest(service, data, includeAI = true) {
  const options = serviceOptions(service);
  const birth = birthFromForm(data, "birth", "본인");
  if (options.solarOnly && birth.calendar !== "solar") {
    throw new FortuneInputError("탄생석은 양력 생일로 입력해 주세요.", "birth_calendar");
  }
  let target;
  if (options.annual) {
    target = `${integer(data, "target_year", 1900, 2050, "조회 연도")}-01-01`;
  } else {
    target = data.get("target_date");
    if (typeof target !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(target)
      || target < "1900-01-01" || target > "2050-12-31") {
      throw new FortuneInputError("조회 날짜를 1900~2050년 범위로 입력해 주세요.", "target_date");
    }
    const [year, month, day] = target.split("-").map(Number);
    const checked = new Date(Date.UTC(year, month - 1, day));
    if (checked.getUTCFullYear() !== year || checked.getUTCMonth() !== month - 1 || checked.getUTCDate() !== day) {
      throw new FortuneInputError("존재하는 조회 날짜를 입력해 주세요.", "target_date");
    }
  }
  const request = { birth, target_date: target, include_ai: Boolean(includeAI) };
  if (options.requiresPartner) request.partner = birthFromForm(data, "partner", "상대방");
  if (options.extraParameters) request.parameters = {};
  return request;
}

function element(document, tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}

function createPersonPicker(document, { prefix, title, onChange }) {
  const node = (tag, className, text) => element(document, tag, className, text);
  const root = node("section", "fortune-person-picker");
  root.setAttribute("data-person", prefix);
  const label = node("label", "fortune-person-label", title);
  label.setAttribute("for", `${prefix}-profile`);
  const select = node("select", "fortune-person-select"); select.id = `${prefix}-profile`; select.name = `${prefix}_profile`;
  const summary = node("div", "fortune-person-summary");
  const name = node("strong", "fortune-person-name"); const details = node("p", "fortune-person-details"); summary.append(name, details);
  const direct = node("button", "btn btn-ghost fortune-direct-toggle", "다른 사주 직접 입력"); direct.type = "button";
  const directBox = node("div", "fortune-direct-input"); directBox.hidden = true;
  const input = createBirthInput(document, { prefix, title: prefix === "partner" ? "상대방 사주 직접 입력" : "사주 직접 입력" });
  const back = node("button", "btn btn-ghost fortune-saved-toggle", "저장된 사주로 돌아가기"); back.type = "button";
  directBox.append(input.element, back);
  root.append(label, select, summary, direct, directBox);
  let records = []; let selection = ""; let busy = false;
  function render() {
    const current = records.find(({ id }) => id === selection);
    select.value = selection;
    summary.hidden = !current; directBox.hidden = selection !== "manual"; direct.hidden = selection === "manual";
    name.textContent = current?.name || "";
    const birth = current?.birth;
    details.textContent = birth ? `${birth.year}.${String(birth.month).padStart(2, "0")}.${String(birth.day).padStart(2, "0")} · ${String(birth.hour).padStart(2, "0")}:${String(birth.minute).padStart(2, "0")} · ${birth.calendar === "solar" ? "양력" : `음력 ${birth.leap_month ? "윤달" : "일반 달"}`} · ${birth.gender === "male" ? "남성" : "여성"}` : "";
  }
  select.addEventListener("change", () => {
    if (busy) return;
    selection = select.value; input.fill(null); render(); onChange();
    if (selection === "manual") input.focus();
  });
  for (const event of ["input", "change"]) input.element.addEventListener(event, () => { if (!busy) onChange(); });
  direct.addEventListener("click", () => {
    if (busy) return;
    selection = "manual"; input.fill(null); render(); onChange(); input.focus();
  });
  back.addEventListener("click", () => {
    if (busy) return;
    selection = prefix === "birth" && records.length ? records[0].id : "";
    input.fill(null); render(); onChange(); select.focus();
  });
  return {
    element: root,
    setRecords(values) {
      records = values;
      select.replaceChildren();
      const empty = node("option", "", "사주를 선택해 주세요"); empty.value = ""; select.append(empty);
      for (const record of records) { const option = node("option", "", record.name); option.value = record.id; select.append(option); }
      const manual = node("option", "", "새 사주 직접 입력"); manual.value = "manual"; select.append(manual);
      selection = prefix === "birth" && records.length ? records[0].id : ""; input.fill(null); render();
    },
    read() {
      if (selection === "manual") {
        try { return { birth: input.read(), name: prefix === "partner" ? "직접 입력한 상대방" : "직접 입력한 사주" }; }
        catch (value) { if (value?.field) value.field = `${prefix}_${value.field}`; throw value; }
      }
      const record = records.find(({ id }) => id === selection);
      if (!record) throw new FortuneInputError(prefix === "partner" ? "함께 볼 상대방의 사주를 선택해 주세요." : "운세를 볼 사주를 선택해 주세요.", `${prefix}_profile`);
      return { birth: readMemberBirth(record.birth), name: record.name };
    },
    focus(field) { if (selection === "manual") input.focus(field?.replace(new RegExp(`^${prefix}_`), "")); else select.focus(); },
    setBusy(value) { busy = value; select.disabled = value; direct.disabled = value; back.disabled = value; input.setDisabled(value); },
    clear() { records = []; selection = ""; input.fill(null); select.replaceChildren(); render(); },
  };
}

export function createFortuneDialog({ mascotUrl, client = createAuthClient(), document = globalThis.document,
  onLogin = () => {}, onSessionExpired = () => {}, onVerifiedSession = () => {},
  onRegistrationRequired = () => globalThis.location.assign("/my-saju.html") } = {}) {
  const node = (tag, className, text) => element(document, tag, className, text);
  const dialog = node("dialog", "fortune-dialog"); dialog.setAttribute("aria-labelledby", "fortune-title");
  const heading = node("div", "fortune-dialog-heading");
  const mascot = node("img", "dialog-mascot"); mascot.src = mascotUrl; mascot.alt = ""; mascot.width = 804; mascot.height = 804;
  const title = node("h2", "", ""); title.id = "fortune-title";
  const close = node("button", "dialog-close", "×"); close.type = "button"; close.setAttribute("aria-label", "운세 화면 닫기");
  heading.append(mascot, title, close);
  const content = node("div", "fortune-dialog-content");
  const note = node("p", "fortune-note");
  const form = node("form", "fortune-form"); form.noValidate = true; form.setAttribute("autocomplete", "off");
  let activeController; let openingController; let epoch = 0; let ownerId; let currentService; let opener; let progressTimers = []; let loadingPeople = false;
  const preview = node("div", "fortune-preview"); preview.hidden = true;
  const resultBox = node("div", "fortune-result"); resultBox.hidden = true;
  const errorBox = node("p", "fortune-error"); errorBox.hidden = true; errorBox.setAttribute("role", "alert"); errorBox.setAttribute("tabindex", "-1");
  function invalidateResult() { preview.replaceChildren(); preview.hidden = true; resultBox.replaceChildren(); resultBox.hidden = true; errorBox.textContent = ""; errorBox.hidden = true; }
  const birthPicker = createPersonPicker(document, { prefix: "birth", title: "누구의 운세를 볼까요?", onChange: invalidateResult });
  const partnerPicker = createPersonPicker(document, { prefix: "partner", title: "함께 볼 상대방", onChange: invalidateResult });
  const listNote = node("p", "fortune-profile-note"); listNote.setAttribute("role", "status");
  const listRetry = node("button", "btn btn-ghost fortune-profiles-retry", "저장된 사주 다시 확인"); listRetry.type = "button"; listRetry.hidden = true;
  const targets = node("fieldset", "target-fields"); targets.append(node("legend", "", "언제의 흐름을 볼까요?"));
  const dateLabel = node("label", "", "조회 날짜"); dateLabel.setAttribute("for", "fortune-target-date");
  const dateInput = node("input"); dateInput.id = "fortune-target-date"; dateInput.name = "target_date"; dateInput.type = "date";
  dateInput.min = "1900-01-01"; dateInput.max = "2050-12-31"; dateInput.required = true; dateLabel.append(dateInput);
  const yearLabel = node("label", "", "조회 연도"); yearLabel.setAttribute("for", "fortune-target-year");
  const yearInput = node("input"); yearInput.id = "fortune-target-year"; yearInput.name = "target_year"; yearInput.type = "number";
  yearInput.min = 1900; yearInput.max = 2050; yearInput.required = true; yearInput.setAttribute("inputmode", "numeric"); yearLabel.append(yearInput);
  targets.append(dateLabel, yearLabel);
  const actions = node("div", "fortune-form-actions");
  const reading = node("button", "btn btn-primary", "운세 풀이 보기"); reading.type = "submit"; reading.name = "reading_mode"; reading.value = "reading";
  const calculation = node("button", "btn btn-ghost", "계산만 확인"); calculation.type = "submit"; calculation.name = "reading_mode"; calculation.value = "calculation";
  actions.append(reading, calculation);
  form.append(birthPicker.element, partnerPicker.element, listNote, listRetry, targets,
    node("p", "privacy-note", "직접 입력한 사주는 이번 풀이에만 사용해요. 저장된 사주는 내 사주·만세력에서 수정할 수 있어요."), actions);
  const progress = node("div", "fortune-progress"); progress.hidden = true; progress.setAttribute("role", "status"); progress.setAttribute("aria-live", "polite");
  const spinner = node("span", "reading-spinner"); spinner.setAttribute("aria-hidden", "true"); const progressText = node("p"); progress.append(spinner, progressText);
  const again = node("button", "btn btn-ghost reading-again", "입력 수정하기"); again.type = "button"; again.hidden = true;
  content.append(note, form, progress, preview, errorBox, resultBox, again); dialog.append(heading, content); document.body.append(dialog);

  function setBusy(busy, message = "") {
    for (const timer of progressTimers) clearTimeout(timer); progressTimers = [];
    form.setAttribute("aria-busy", String(busy)); birthPicker.setBusy(busy); partnerPicker.setBusy(busy);
    targets.disabled = busy; reading.disabled = busy || loadingPeople; calculation.disabled = busy || loadingPeople;
    listRetry.disabled = busy || loadingPeople; again.disabled = busy; progress.hidden = !busy;
    progressText.textContent = message;
  }
  function clear() {
    epoch += 1; activeController?.abort(); openingController?.abort(); activeController = undefined; openingController = undefined;
    ownerId = undefined; loadingPeople = false; birthPicker.clear(); partnerPicker.clear();
    invalidateResult(); note.textContent = ""; title.textContent = ""; listNote.textContent = ""; listRetry.hidden = true;
    dateInput.value = ""; yearInput.value = ""; again.hidden = true; form.hidden = false; setBusy(false);
  }
  function closeAndClear() { if (dialog.open) dialog.close(); else clear(); }
  function failSession(value) {
    if (value?.status === 401 || value?.code === "account_changed") {
      closeAndClear(); onSessionExpired(); return true;
    }
    return false;
  }
  function showError(value) { errorBox.textContent = value?.message || "정보를 확인하지 못했어요. 다시 시도해 주세요."; errorBox.hidden = false; errorBox.focus(); }
  const valid = (revision, controller) => epoch === revision && dialog.open && !controller.signal.aborted;
  async function verifyOwner(signal) {
    const expected = ownerId; const session = await client.session({ signal });
    if (!session.authenticated) throw new AuthApiError("로그인한 뒤 운세를 이용해 주세요.", "auth_expired", 401);
    if (session.user.id !== expected) throw new AuthApiError("로그인한 회원이 바뀌었어요. 운세를 다시 선택해 주세요.", "account_changed", 409);
    onVerifiedSession(session); return session;
  }
  async function loadPeople(revision, controller) {
    loadingPeople = true; setBusy(true, "저장된 사주 정보를 확인하고 있어요.");
    listNote.textContent = "저장된 본인·가족 사주를 불러오고 있어요."; listRetry.hidden = true;
    try {
      const own = await client.getBirth({ ownerId, signal: controller.signal });
      if (!valid(revision, controller)) return;
      if (!own?.birth) { closeAndClear(); onRegistrationRequired(); return; }
      const records = [{ id: "self", name: "본인", birth: readMemberBirth(own.birth) }];
      birthPicker.setRecords(records); partnerPicker.setRecords(records);
      try {
        const response = await client.listProfiles({ ownerId, signal: controller.signal });
        if (!valid(revision, controller)) return;
        if (!Array.isArray(response?.items)) throw new Error("가족·지인 목록을 확인하지 못했어요.");
        const extra = response.items.map((record) => {
          if (typeof record.id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(record.id)
            || typeof record.relation_text !== "string" || !record.relation_text.trim() || Array.from(record.relation_text).length > 32
            || !(record.alias === null || typeof record.alias === "string" && record.alias.trim() && Array.from(record.alias).length <= 40)) {
            throw new Error("저장된 사주를 확인하지 못했어요.");
          }
          return { id: record.id, name: `${record.relation_text}${record.alias ? ` · ${record.alias}` : ""}`, birth: readMemberBirth(record.birth) };
        });
        if (new Set(extra.map(({ id }) => id)).size !== extra.length) throw new Error("저장된 사주 목록을 다시 확인해 주세요.");
        birthPicker.setRecords([...records, ...extra]); partnerPicker.setRecords([...records, ...extra]);
        listNote.textContent = "저장된 사주를 선택하거나 다른 사주를 직접 입력할 수 있어요.";
      } catch (value) {
        if (!valid(revision, controller) || value?.name === "AbortError") return;
        if (failSession(value)) return;
        listNote.textContent = "가족·지인 목록을 불러오지 못했어요. 본인 사주를 이용하거나 직접 입력할 수 있어요."; listRetry.hidden = false;
      }
    } catch (value) {
      if (!valid(revision, controller) || value?.name === "AbortError") return;
      if (!failSession(value)) { showError(value); listNote.textContent = "저장된 사주를 다시 확인해 주세요."; listRetry.hidden = false; }
    } finally {
      if (valid(revision, controller)) { loadingPeople = false; setBusy(false); }
    }
  }

  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => { clear(); opener?.focus(); });
  again.addEventListener("click", () => { if (activeController) return; invalidateResult(); form.hidden = false; again.hidden = true; birthPicker.focus(); });
  listRetry.addEventListener("click", async () => {
    if (activeController || loadingPeople) return;
    const controller = new AbortController(); openingController = controller;
    await loadPeople(epoch, controller);
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault(); if (activeController || loadingPeople || !ownerId || !dialog.open) return;
    invalidateResult(); let selected; let paired; let payload;
    try {
      selected = birthPicker.read(); paired = serviceOptions(currentService).requiresPartner ? partnerPicker.read() : undefined;
      if (serviceOptions(currentService).solarOnly && selected.birth.calendar !== "solar") {
        throw new FortuneInputError("탄생석은 양력 생일이 필요해요. 다른 사주 직접 입력에서 확인한 양력 생일을 입력해 주세요.", "calendar");
      }
      const values = new Map();
      for (const [prefix, person] of [["birth", selected], ["partner", paired]]) if (person) {
        for (const [key, value] of Object.entries(person.birth)) values.set(`${prefix}_${key}`, key === "leap_month" ? value ? "on" : "" : String(value));
      }
      values.set("target_date", dateInput.value); values.set("target_year", yearInput.value);
      payload = buildFortuneRequest(currentService, values, event.submitter?.value !== "calculation");
    } catch (value) {
      showError(value);
      if (value.field === "target_date") dateInput.focus();
      else if (value.field === "target_year") yearInput.focus();
      else (value.field?.startsWith("partner") ? partnerPicker : birthPicker).focus(value.field);
      return;
    }
    const controller = new AbortController(); activeController = controller; const revision = epoch; const requestOwner = ownerId;
    // This immutable snapshot is used for both preview and the single generation request.
    payload.birth = Object.freeze({ ...payload.birth }); if (payload.partner) payload.partner = Object.freeze({ ...payload.partner }); Object.freeze(payload);
    setBusy(true, "선택한 사주로 만세력을 계산하고 있어요.");
    try {
      await verifyOwner(controller.signal); if (!valid(revision, controller) || ownerId !== requestOwner) return;
      const calculations = await Promise.all([client.calculateSaju(payload.birth, { serviceId: currentService.id, ownerId: requestOwner, signal: controller.signal }),
        ...(payload.partner ? [client.calculateSaju(payload.partner, { serviceId: currentService.id, ownerId: requestOwner, signal: controller.signal })] : [])]);
      if (!valid(revision, controller)) return;
      preview.replaceChildren(renderMemberSaju(calculations[0], document, { title: `${selected.name}의 만세력` }),
        ...(paired ? [renderMemberSaju(calculations[1], document, { title: `${paired.name}의 만세력` })] : []));
      preview.hidden = false; form.hidden = true; content.scrollTop = 0;
      progressText.textContent = payload.include_ai ? "이 사주를 바탕으로 풀이를 쓰고 있어요. 아래에서 만세력과 오행을 먼저 살펴보세요." : "계산 결과를 준비하고 있어요.";
      progressTimers = [setTimeout(() => { progressText.textContent = "나를 위한 풀이를 조금 더 살펴보고 있어요. 만세력과 오행을 보며 잠시 기다려 주세요."; }, 25000),
        setTimeout(() => { progressText.textContent = "풀이가 길어지고 있어요. 이 화면에서 잠시만 더 기다려 주세요."; }, 65000)];
      const result = await client.fortune(currentService, payload, { ownerId: requestOwner, signal: controller.signal });
      if (!valid(revision, controller)) return;
      resultBox.replaceChildren(node("p", "fortune-selected-name", `${selected.name}${paired ? ` · ${paired.name}` : ""}의 운세`), renderFortuneResult(result, currentService, document));
      resultBox.hidden = false; preview.hidden = true; form.hidden = true; again.hidden = false;
      resultBox.setAttribute("tabindex", "-1"); resultBox.focus(); content.scrollTop = 0;
    } catch (value) {
      if (!valid(revision, controller) || value?.name === "AbortError") return;
      if (!failSession(value)) { showError(value); again.hidden = !form.hidden; }
    } finally { if (activeController === controller) { activeController = undefined; setBusy(false); } }
  });

  return {
    async open(identifier, trigger) {
      const service = findService(identifier); if (!service || dialog.open || openingController) return;
      clear(); currentService = service; opener = trigger;
      const revision = epoch; const controller = new AbortController(); openingController = controller;
      title.textContent = service.name; form.hidden = true; note.textContent = "로그인 상태를 확인하고 있어요.";
      dialog.showModal(); setBusy(true, "로그인 상태를 확인하고 있어요."); content.scrollTop = 0;
      try {
        const session = await client.session({ signal: controller.signal });
        if (revision !== epoch || controller.signal.aborted) return;
        onVerifiedSession(session);
        if (!session.authenticated) { closeAndClear(); onLogin(trigger); return; }
        if (session.requires_birth_registration) { closeAndClear(); onRegistrationRequired(); return; }
        ownerId = session.user.id; title.textContent = service.name;
        note.textContent = SERVICE_NOTES[service.id] || "저장된 사주를 고르면 바로 나를 위한 운세를 볼 수 있어요.";
        const options = serviceOptions(service); partnerPicker.element.hidden = !options.requiresPartner;
        dateLabel.hidden = options.annual; yearLabel.hidden = !options.annual; dateInput.disabled = options.annual; yearInput.disabled = !options.annual;
        dateInput.value = koreanToday(); yearInput.value = options.annual ? defaultTarget(service) : koreanToday().slice(0, 4);
        form.hidden = false;
        await loadPeople(revision, controller);
      } catch (value) {
        if (revision !== epoch || value?.name === "AbortError") return;
        if (value?.status === 401) { closeAndClear(); onSessionExpired(value); }
        else {
          setBusy(false); form.hidden = true;
          note.textContent = "로그인 상태를 확인하지 못했어요. 이 화면을 닫고 운세를 다시 선택해 주세요.";
          showError(value);
        }
      } finally { if (openingController === controller) openingController = undefined; }
    },
    updateSession(value) {
      if (ownerId && (!value.authenticated || value.user?.id !== ownerId || value.requires_birth_registration)) closeAndClear();
      else if (openingController && !value.authenticated) { clear(); }
    },
    close: closeAndClear,
    destroy() { closeAndClear(); dialog.remove(); },
  };
}
