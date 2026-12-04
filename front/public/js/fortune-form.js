/** CR-028 / T-049: one accessible input/result dialog for the 17 services. */
import { requestFortune } from "./fortune-api.js";
import { renderFortuneResult } from "./fortune-result.js";
import { findService, serviceOptions } from "./services.js";

const SERVICE_NOTES = {
  yearly: "선택한 양력 연도 전체의 흐름을 살펴봐요.",
  weekly: "조회 날짜가 속한 일요일부터 토요일까지의 흐름을 살펴봐요.",
  monthly: "조회 날짜의 절기 기준으로 한 달의 흐름을 살펴봐요.",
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

function birthFields(prefix, title) {
  const options = (count, suffix) => Array.from({ length: count }, (_, value) =>
    `<option value="${value}">${String(value).padStart(2, "0")}${suffix}</option>`).join("");
  return `
    <fieldset class="birth-fields" data-birth="${prefix}">
      <legend>${title}</legend>
      <div class="birth-date-grid">
        <label for="${prefix}-year">출생 연도<input id="${prefix}-year" name="${prefix}_year" type="number" min="1900" max="2050" placeholder="1990" inputmode="numeric" autocomplete="off" required /></label>
        <label for="${prefix}-month">월<input id="${prefix}-month" name="${prefix}_month" type="number" min="1" max="12" placeholder="5" inputmode="numeric" autocomplete="off" required /></label>
        <label for="${prefix}-day">일<input id="${prefix}-day" name="${prefix}_day" type="number" min="1" max="31" placeholder="17" inputmode="numeric" autocomplete="off" required /></label>
      </div>
      <div class="birth-pair-grid">
        <label for="${prefix}-calendar">생일 달력<select id="${prefix}-calendar" name="${prefix}_calendar"><option value="solar">양력</option><option value="lunar">음력</option></select></label>
        <label for="${prefix}-gender">성별<select id="${prefix}-gender" name="${prefix}_gender" required><option value="" selected disabled>선택해 주세요</option><option value="male">남성</option><option value="female">여성</option></select></label>
      </div>
      <label class="check-field"><input name="${prefix}_leap_month" type="checkbox" disabled />음력 윤달 생일이에요</label>
      <div class="birth-pair-grid">
        <label for="${prefix}-hour">태어난 시<select id="${prefix}-hour" name="${prefix}_hour" required><option value="" selected disabled>시 선택</option>${options(24, "시")}</select></label>
        <label for="${prefix}-minute">분<select id="${prefix}-minute" name="${prefix}_minute">${options(60, "분")}</select></label>
      </div>
      <p class="field-hint">태어난 시각은 한국시간·24시간제로 입력해 주세요.</p>
    </fieldset>`;
}

export function createFortuneDialog({ mascotUrl, requester = requestFortune, document = globalThis.document } = {}) {
  const dialog = document.createElement("dialog");
  dialog.className = "fortune-dialog";
  dialog.setAttribute("aria-labelledby", "fortune-title");
  dialog.innerHTML = `
    <div class="fortune-dialog-heading">
      <img class="dialog-mascot" src="${mascotUrl}" alt="" width="804" height="804" />
      <div><span class="section-kicker">for you</span><h2 id="fortune-title"></h2></div>
      <button class="dialog-close" type="button" aria-label="운세 화면 닫기">×</button>
    </div>
    <div class="fortune-dialog-content">
      <p class="fortune-note" data-service-note></p>
      <form class="fortune-form" autocomplete="off">
        ${birthFields("birth", "나의 생년월일")}
        <div data-partner-fields hidden>${birthFields("partner", "상대방의 생년월일")}</div>
        <fieldset class="target-fields"><legend>언제의 흐름을 볼까요?</legend>
          <label data-target-date for="fortune-target-date">조회 날짜<input id="fortune-target-date" name="target_date" type="date" min="1900-01-01" max="2050-12-31" required /></label>
          <label data-target-year for="fortune-target-year" hidden>조회 연도<input id="fortune-target-year" name="target_year" type="number" min="1900" max="2050" inputmode="numeric" disabled required /></label>
        </fieldset>
        <p class="privacy-note">입력한 정보는 이 기기에 별도로 저장하지 않습니다.</p>
        <div class="fortune-form-actions"><button class="btn btn-primary" name="reading_mode" value="reading" type="submit">un 풀이 보기</button><button class="btn btn-ghost" name="reading_mode" value="calculation" type="submit">계산만 확인</button></div>
      </form>
      <div class="fortune-progress" role="status" aria-live="polite" hidden><span class="reading-spinner" aria-hidden="true"></span><p></p></div>
      <p class="fortune-error" role="alert" tabindex="-1" hidden></p>
      <div class="fortune-result" hidden></div>
      <button class="btn btn-ghost reading-again" type="button" hidden>입력 수정하기</button>
    </div>`;
  document.body.append(dialog);
  const form = dialog.querySelector("form");
  const title = dialog.querySelector("#fortune-title");
  const note = dialog.querySelector("[data-service-note]");
  const partner = dialog.querySelector("[data-partner-fields]");
  const progress = dialog.querySelector(".fortune-progress");
  const errorBox = dialog.querySelector(".fortune-error");
  const resultBox = dialog.querySelector(".fortune-result");
  const again = dialog.querySelector(".reading-again");
  let currentService;
  let activeController;
  let opener;
  let progressTimers = [];

  function syncOptions() {
    const options = serviceOptions(currentService);
    partner.hidden = !options.requiresPartner;
    partner.querySelector("fieldset").disabled = !options.requiresPartner;
    for (const prefix of ["birth", "partner"]) {
      const calendar = form.elements.namedItem(`${prefix}_calendar`);
      const leap = form.elements.namedItem(`${prefix}_leap_month`);
      leap.disabled = calendar.value !== "lunar";
      if (leap.disabled) leap.checked = false;
      form.elements.namedItem(`${prefix}_day`).max = calendar.value === "lunar" ? "30" : "31";
    }
    const date = form.elements.namedItem("target_date");
    const year = form.elements.namedItem("target_year");
    date.disabled = options.annual;
    year.disabled = !options.annual;
    dialog.querySelector("[data-target-date]").hidden = options.annual;
    dialog.querySelector("[data-target-year]").hidden = !options.annual;
  }

  function setBusy(busy) {
    for (const timer of progressTimers) clearTimeout(timer);
    progressTimers = [];
    form.setAttribute("aria-busy", String(busy));
    for (const group of form.querySelectorAll("fieldset")) group.disabled = busy;
    for (const button of form.querySelectorAll("button[type='submit']")) button.disabled = busy;
    progress.hidden = !busy;
    if (busy) {
      const message = progress.querySelector("p");
      message.textContent = "나를 위한 풀이를 준비하고 있어요. 잠시만 기다려 주세요.";
      progressTimers = [
        setTimeout(() => { message.textContent = "조금 더 살펴보고 있어요. 이 화면에서 기다려 주세요."; }, 25000),
        setTimeout(() => { message.textContent = "풀이가 길어지고 있어요. 잠시만 더 기다려 주세요."; }, 65000),
      ];
    } else if (currentService) syncOptions();
  }

  dialog.querySelector(".dialog-close").addEventListener("click", () => dialog.close());
  form.addEventListener("change", () => { if (currentService && !activeController) syncOptions(); });
  again.addEventListener("click", () => {
    resultBox.hidden = true;
    resultBox.replaceChildren();
    again.hidden = true;
    form.hidden = false;
    form.elements.namedItem("birth_year").focus();
  });
  dialog.addEventListener("close", () => {
    activeController?.abort();
    activeController = undefined;
    setBusy(false);
    form.reset();
    resultBox.replaceChildren();
    errorBox.textContent = "";
    opener?.focus();
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (activeController) return;
    errorBox.hidden = true;
    errorBox.textContent = "";
    let payload;
    try {
      payload = buildFortuneRequest(currentService, new FormData(form), event.submitter?.value !== "calculation");
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.hidden = false;
      form.elements.namedItem(error.field)?.focus();
      return;
    }
    const controller = new AbortController();
    activeController = controller;
    setBusy(true);
    try {
      const result = await requester(currentService, payload, { signal: controller.signal });
      if (activeController !== controller || !dialog.open) return;
      resultBox.replaceChildren(renderFortuneResult(result, currentService, document));
      resultBox.hidden = false;
      form.hidden = true;
      again.hidden = false;
      resultBox.setAttribute("tabindex", "-1");
      resultBox.focus();
      dialog.querySelector(".fortune-dialog-content").scrollTop = 0;
    } catch (error) {
      if (activeController !== controller || !dialog.open || error.name === "AbortError") return;
      errorBox.textContent = error.message || "풀이를 확인하지 못했어요. 잠시 후 다시 시도해 주세요.";
      errorBox.hidden = false;
      errorBox.focus();
    } finally {
      if (activeController === controller) {
        activeController = undefined;
        setBusy(false);
      }
    }
  });

  return {
    open(identifier, trigger) {
      const service = findService(identifier);
      if (!service || dialog.open) return;
      currentService = service;
      opener = trigger;
      form.reset();
      form.hidden = false;
      resultBox.hidden = true;
      resultBox.replaceChildren();
      again.hidden = true;
      errorBox.hidden = true;
      title.textContent = service.name;
      note.textContent = SERVICE_NOTES[service.id] || "생년월일과 태어난 시각을 입력하면 나를 위한 흐름을 살펴드려요.";
      const calendar = form.elements.namedItem("birth_calendar");
      calendar.querySelector("option[value='lunar']").disabled = serviceOptions(service).solarOnly;
      form.elements.namedItem("target_date").value = koreanToday();
      form.elements.namedItem("target_year").value = serviceOptions(service).annual ? defaultTarget(service) : koreanToday().slice(0, 4);
      syncOptions();
      dialog.showModal();
      dialog.querySelector(".fortune-dialog-content").scrollTop = 0;
    },
  };
}
