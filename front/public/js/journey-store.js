/** CR-050 / T-082; CR-053 / T-090: browser-only journeys and restartable onboarding. */
import { readMemberBirth } from "./birth-input.js";
import { mockFortune, mockSaju } from "./mock-client.js";
import { findService, serviceOptions, SELF_SERVICES } from "./services.js";

export const JOURNEY_STORAGE_KEY = "woonari:journey:v1";
export const SINGLE_READING_PRICE = 1100;
export const ARI_PACKAGES = Object.freeze([1000, 3000, 5000]);
export const TOKENS_PER_ARI = 10;
export const CHAT_REPLY_COST = 100;
export const CHART_READING_SERVICE = "saju-insight";
const PROVIDERS = new Set(["naver", "kakao", "google"]);
const DAY_SERVICES = new Set(["daily", "love", "biorhythm", "meetluck", "studentluck"]);
const USER_ID = "journey-member";
const DAY_MS = 86400000;
const PILLAR_ELEMENTS = {
  목: "甲乙寅卯", 화: "丙丁巳午", 토: "戊己辰戌丑未", 금: "庚辛申酉", 수: "壬癸亥子",
};
const CHART_REFLECTIONS = {
  목: "새로 시작해 보고 싶은 일이 있다면, 오늘 할 수 있는 첫걸음은 무엇인가요?",
  화: "요즘 더 활기를 주고 싶은 일과 여유를 두고 싶은 일은 무엇인가요?",
  토: "여러 일이 겹쳐도 계속 지키고 싶은 일상의 기준 한 가지는 무엇인가요?",
  금: "하던 일 중 하나를 마무리한다면 어디까지 정리하면 충분할까요?",
  수: "지금 답을 내리기보다 시간을 두고 다시 살펴보고 싶은 고민은 무엇인가요?",
};
const PILLAR_LABELS = { year: "해", month: "달", day: "날", hour: "시" };
const PILLAR_SEASONS = { 봄: "寅卯辰", 여름: "巳午未", 가을: "申酉戌", 겨울: "亥子丑" };
const copy = (value) => JSON.parse(JSON.stringify(value));
const pad = (value) => String(value).padStart(2, "0");
const memoryByStorage = new WeakMap();
const failedStorage = new WeakSet();
let memoryWithoutStorage;

export class JourneyError extends Error {
  constructor(message, code) { super(message); this.name = "JourneyError"; this.code = code; }
}

export function journeyServicePeriod(serviceId) {
  if (serviceId === CHART_READING_SERVICE) return "birth";
  if (!findService(serviceId)) throw new JourneyError("선택한 운세를 다시 확인해 주세요.", "unknown_service");
  return serviceId === "yearly" ? "year" : DAY_SERVICES.has(serviceId) ? "day" : "birth";
}

function readingKey(serviceId, profileId, birth, target, partner) {
  return JSON.stringify([serviceId, profileId, birth, target,
    partner ? [partner.id, partner.birth] : null]);
}
function keyForSavedReading(reading) {
  // Earlier screen builds keyed every service by date. Preserve those purchases
  // and their original bodies while recognizing unchanged natal snapshots.
  if (reading.serviceId === CHART_READING_SERVICE || journeyServicePeriod(reading.serviceId) !== "birth") return reading.key;
  return readingKey(reading.serviceId, reading.profileId, reading.profileSnapshot.birth,
    "natal", reading.partnerSnapshot);
}

function defaultStorage() {
  try { return globalThis.localStorage; } catch { return undefined; }
}
function emptyState() {
  return { version: 1, authenticated: false, user: null, sessionExpiresAt: 0,
    profiles: [], selectedProfileId: null, requiresProfileSelection: false, requiresBirthRegistration: false,
    readings: [], balance: 0, transactions: [], sequence: 0 };
}
function kstDate(timestamp) { return new Date(timestamp + 9 * 3600000).toISOString().slice(0, 10); }
function requireText(value, max, message, code) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) throw new JourneyError(message, code);
  return value.trim();
}
function validateBirth(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new JourneyError("사주 정보를 다시 입력해 주세요.", "invalid_birth");
  const unknown = value.time_unknown === true;
  if (!unknown && (value.hour === null || value.minute === null)) throw new JourneyError("태어난 시각을 입력하거나 모름을 선택해 주세요.", "invalid_birth");
  try {
    const birth = readMemberBirth({ ...value, ...(unknown ? { hour: 0, minute: 0 } : {}) });
    return { ...birth, hour: unknown ? null : birth.hour, minute: unknown ? null : birth.minute, time_unknown: unknown };
  } catch (error) { throw new JourneyError(error.message || "사주 정보를 다시 입력해 주세요.", "invalid_birth"); }
}
function chartFor(birth) {
  const chart = mockSaju({ ...birth, ...(birth.time_unknown ? { hour: 0, minute: 0 } : {}) });
  if (birth.time_unknown) {
    chart.pillars.hour = null;
    chart.solar_birth = `${birth.year}-${pad(birth.month)}-${pad(birth.day)}`;
    chart.time_unknown = true;
    chart.element_note = "태어난 시각을 제외한 화면 확인용 예시";
  }
  const characters = Object.values(chart.pillars).map((pillar) => pillar?.hanja || "").join("");
  chart.elements = Object.fromEntries(Object.entries(PILLAR_ELEMENTS).map(([element, symbols]) =>
    [element, Array.from(characters).filter((character) => symbols.includes(character)).length]));
  return chart;
}

function isChartFocus(focus) {
  return focus === "all" || Object.hasOwn(PILLAR_ELEMENTS, focus);
}

function mockChartReading(chart, focus) {
  const elements = Object.keys(PILLAR_ELEMENTS);
  const dayElement = elements.find((element) => PILLAR_ELEMENTS[element].includes(chart.day_master));
  const datePillar = chart.pillars.day.hangul;
  const basis = `이 예시에서 태어난 날의 두 글자는 ‘${datePillar}’이고, 첫 글자는 오행 중 ‘${dayElement}’에 속해요.`;
  const month = chart.pillars.month;
  const season = Object.keys(PILLAR_SEASONS).find((name) => PILLAR_SEASONS[name].includes(month.hanja[1]));
  const seasonText = `예시의 달 기둥(${month.hangul})이 가리키는 계절은 ‘${season}’이에요. 전통 풀이에서는 같은 오행도 이 계절과 다른 기운의 관계를 함께 살펴봐요.`;
  const counts = elements.map((element) => `${element} ${chart.elements[element]}개`);
  const overview = `표시된 글자를 세면 ${counts.join(", ")}예요.` +
    (chart.time_unknown ? " 태어난 시간을 모르므로 해·달·날에 해당하는 여섯 글자를 살펴봤어요." : " 해·달·날·시에 해당하는 여덟 글자를 살펴봤어요.");
  const sections = [];
  let summary;
  if (focus === "all") {
    summary = basis;
    sections.push({ topic: "오행이 모여 있는 모습", text: overview });
  } else {
    const positions = Object.entries(chart.pillars).filter(([, pillar]) =>
      Array.from(pillar?.hanja || "").some((character) => PILLAR_ELEMENTS[focus].includes(character)))
      .map(([key]) => PILLAR_LABELS[key]);
    summary = positions.length
      ? `이 예시에서 ‘${focus}’에 해당하는 글자 ${chart.elements[focus]}개가 태어난 ${positions.join("·")} 기둥에 있어요.`
      : `이 예시에서 현재 볼 수 있는 기둥의 글자에는 ‘${focus}’에 해당하는 글자가 없어요.`;
    const distance = (elements.indexOf(focus) - elements.indexOf(dayElement) + elements.length) % elements.length;
    const relations = ["기준 기운과 같은 요소", "기준 기운에서 이어지는 요소", "기준 기운의 조절을 받는 요소",
      "기준 기운을 조절하는 요소", "기준 기운을 돕는 요소"];
    const relation = positions.length ? ` 전통적인 오행 관계에서 ‘${focus}’는 태어난 날의 첫 글자와 비교하면 ${relations[distance]}로 살펴볼 수 있어요.` : "";
    sections.push({ topic: "태어난 날의 기운과 함께 보기", text: basis + relation });
    if (chart.time_unknown) sections.push({ topic: "풀이에 사용한 범위", text: overview });
  }
  sections.push({ topic: "달 기둥에서 보는 계절", text: seasonText });
  sections.push({ topic: "일상에서 돌아볼 질문", text: CHART_REFLECTIONS[focus === "all" ? dayElement : focus] });
  return { mock: true, interpretation: { summary, sections }, result: { saju: chart },
    content: [summary, ...sections.map(({topic, text}) => `${topic}\n${text}`)].join("\n\n") };
}

export function journeyServiceTitle(service, year = service.featuredYear) {
  return service.id === "yearly" && Number.isInteger(year) ? `${year}년 운세` : service.name;
}

function updateReadingLabels(state) {
  const renamed = new Map();
  for (const reading of state.readings) {
    if (!["preluck", "yearly", "studentluck"].includes(reading.serviceId)) continue;
    const title = journeyServiceTitle(findService(reading.serviceId), reading.targetYear ?? null);
    if (reading.serviceName === title) continue;
    const previous = reading.serviceName;
    reading.serviceName = title;
    if (typeof previous !== "string" || !previous) continue;
    renamed.set(reading.id, {previous, title});
    if (reading.result.result.title === previous) reading.result.result.title = title;
    for (const message of reading.messages) {
      if (message.role === "assistant") {
        message.text = message.text.replace(`의 ${previous}에서 함께 살펴본`, `의 ${title}에서 함께 살펴본`);
      }
    }
  }
  if (!renamed.size) return state;
  for (const entry of state.transactions) {
    const { previous, title } = renamed.get(entry?.readingId) ?? {};
    if (!previous) continue;
    const suffix = entry.type === "reading" ? " 단품 구매" : entry.type === "chat" ? " 이어서 상담" : null;
    if (suffix && entry.label === previous + suffix) entry.label = title + suffix;
  }
  return state;
}

function validSavedState(raw) {
  if (raw?.version !== 1 || typeof raw.authenticated !== "boolean" || !Number.isSafeInteger(raw.sequence)
    || raw.sequence < 0 || !Number.isSafeInteger(raw.balance) || raw.balance < 0
    || !Array.isArray(raw.profiles) || raw.profiles.length > 1000
    || !Array.isArray(raw.readings) || raw.readings.length > 5000
    || !Array.isArray(raw.transactions) || raw.transactions.length > 20000) return null;
  if (raw.user !== null && (!raw.user || raw.user.id !== USER_ID || !PROVIDERS.has(raw.user.provider))) return null;
  if (raw.authenticated && (!raw.user || !Number.isFinite(raw.sessionExpiresAt))) return null;
  try {
    const profiles = raw.profiles.map((profile) => ({
      id: requireText(profile.id, 80, "", "invalid_profile"),
      name: requireText(profile.name, 40, "", "invalid_profile"),
      relation: requireText(profile.relation, 32, "", "invalid_profile"),
      birth: validateBirth(profile.birth), createdAt: profile.createdAt, updatedAt: profile.updatedAt,
    }));
    if (new Set(profiles.map(({ id }) => id)).size !== profiles.length) return null;
    if (raw.selectedProfileId !== null && !profiles.some(({ id }) => id === raw.selectedProfileId)) return null;
    for (const reading of raw.readings) {
      const chartReading = reading?.serviceId === CHART_READING_SERVICE;
      const validService = chartReading ? isChartFocus(reading.chartFocus) : findService(reading?.serviceId);
      const validPrice = chartReading ? reading.price === 0
        : reading?.price === SINGLE_READING_PRICE || (reading?.serviceId === "daily" && reading.price === 0);
      if (!reading || !validService || reading.ownerId !== USER_ID
        || typeof reading.id !== "string" || typeof reading.key !== "string"
        || typeof reading.profileId !== "string"
        || !validPrice
        || !reading.profileSnapshot || !reading.result?.interpretation || !reading.result?.result
        || typeof reading.result.content !== "string" || !Array.isArray(reading.messages)) return null;
      validateBirth(reading.profileSnapshot.birth);
      if (reading.partnerSnapshot) validateBirth(reading.partnerSnapshot.birth);
      if (reading.messages.some((message) => !["user", "assistant"].includes(message?.role) || typeof message.text !== "string")) return null;
    }
    if (new Set(raw.readings.map(({ id }) => id)).size !== raw.readings.length
      || new Set(raw.readings.map(({ key }) => key)).size !== raw.readings.length) return null;
    return updateReadingLabels({ ...emptyState(), ...copy(raw), profiles,
      requiresProfileSelection: raw.requiresProfileSelection === true,
      requiresBirthRegistration: raw.requiresBirthRegistration === true });
  } catch { return null; }
}

/** Temporary screen pricing: one illustrative answer uses 1,000 example tokens. */
export function estimateChatCost(text = "") {
  const inputTokens = Math.min(500, Math.max(1, Math.ceil(String(text).length / 2)));
  return { inputTokens, outputTokens: 1000 - inputTokens, totalTokens: 1000, tokens: 1000, cost: CHAT_REPLY_COST };
}

export function createJourneyStore({ storage = defaultStorage(), now = Date.now } = {}) {
  const storageObject = storage && ["object", "function"].includes(typeof storage) ? storage : null;
  const timestamp = () => {
    const value = Number(typeof now === "function" ? now() : now);
    return Number.isFinite(value) ? value : Date.now();
  };
  const fallback = () => copy((storageObject ? memoryByStorage.get(storageObject) : memoryWithoutStorage) || emptyState());
  function save(state) {
    const value = copy(state);
    if (storageObject) memoryByStorage.set(storageObject, value); else memoryWithoutStorage = value;
    if (storageObject && failedStorage.has(storageObject)) return;
    try { storage?.setItem(JOURNEY_STORAGE_KEY, JSON.stringify(value)); }
    catch { if (storageObject) failedStorage.add(storageObject); }
  }
  function load() {
    let state;
    if (storageObject && !failedStorage.has(storageObject)) {
      try {
        const raw = storage.getItem(JOURNEY_STORAGE_KEY);
        if (raw === null || raw === undefined) state = emptyState();
        else {
          try { state = validSavedState(JSON.parse(raw)) || emptyState(); }
          catch { state = emptyState(); }
        }
      } catch { failedStorage.add(storageObject); state = fallback(); }
    } else state = fallback();
    if (state.authenticated && state.sessionExpiresAt <= timestamp()) {
      state.authenticated = false; state.requiresProfileSelection = false; state.requiresBirthRegistration = false; save(state);
    }
    return state;
  }
  save(load());
  function requireSession(state) {
    if (!state.authenticated || state.user?.id !== USER_ID) throw new JourneyError("로그인 후 이용해 주세요.", "unauthenticated");
  }
  function profileById(state, id) {
    const profile = state.profiles.find((item) => item.id === id);
    if (!profile) throw new JourneyError("선택한 사주를 찾지 못했어요. 다시 선택해 주세요.", "profile_not_found");
    return profile;
  }
  function selectedProfile(state) {
    requireSession(state);
    if (!state.selectedProfileId || state.requiresProfileSelection || state.requiresBirthRegistration) throw new JourneyError("먼저 사주를 선택해 주세요.", "profile_required");
    return profileById(state, state.selectedProfileId);
  }
  function nextId(state, kind) { state.sequence += 1; return `${kind}-${state.sequence}`; }
  function serviceById(id) {
    const service = findService(id);
    if (!service) throw new JourneyError("선택한 운세를 다시 확인해 주세요.", "unknown_service");
    return service;
  }
  function readingSelection(state, serviceId, options = {}) {
    const profile = selectedProfile(state); const service = serviceById(serviceId);
    const annual = serviceOptions(service).annual;
    const today = kstDate(timestamp());
    const targetYear = annual ? Number(options.targetYear ?? service.featuredYear) : null;
    const targetDate = annual ? `${targetYear}-01-01` : options.targetDate || today;
    if (annual && (!Number.isInteger(targetYear) || targetYear < 1900 || targetYear > 2050)
      || !/^\d{4}-\d{2}-\d{2}$/.test(targetDate) || Number.isNaN(Date.parse(`${targetDate}T00:00:00Z`))
      || new Date(`${targetDate}T00:00:00Z`).toISOString().slice(0, 10) !== targetDate) {
      throw new JourneyError("운세의 조회 날짜를 확인해 주세요.", "invalid_target");
    }
    let partner = null;
    if (serviceOptions(service).requiresPartner) {
      if (!options.partnerProfileId) throw new JourneyError("함께 볼 상대의 사주를 선택해 주세요.", "partner_required");
      partner = profileById(state, options.partnerProfileId);
      if (partner.id === profile.id) throw new JourneyError("서로 다른 두 사람의 사주를 선택해 주세요.", "partner_required");
    }
    // Keep previously purchased daily snapshots available in the library.
    const target = serviceId === "daily" ? `free:${targetDate}` :
      journeyServicePeriod(serviceId) === "birth" ? "natal" : targetDate;
    const key = readingKey(serviceId, profile.id, profile.birth, target, partner);
    return { service, profile, partner, key, targetDate, targetYear };
  }
  function ownedReading(state, id) {
    requireSession(state);
    const reading = state.readings.find((item) => item.id === id && item.ownerId === state.user.id);
    if (!reading) throw new JourneyError("저장한 운세를 찾지 못했어요. 보관함에서 다시 선택해 주세요.", "reading_not_found");
    return reading;
  }
  function transaction(state, type, amount, label, extra = {}) {
    state.transactions.unshift({ id: nextId(state, "transaction"), type, amount, label, createdAt: timestamp(), ...extra });
  }
  function saveReading(state, { serviceId, serviceName, profile, partner = null, key, targetDate = null,
    targetYear = null, price, result, chartFocus }) {
    const reading = { id: nextId(state, "reading"), ownerId: USER_ID, key, serviceId, serviceName,
      profileId: profile.id, profileName: profile.name, profileSnapshot: copy(profile), partnerSnapshot: copy(partner),
      targetDate, targetYear, purchasedAt: timestamp(), price, result, messages: [],
      ...(chartFocus ? { chartFocus } : {}) };
    state.readings.unshift(reading);
    if (price) transaction(state, "reading", -price, `${serviceName} 단품 구매`, { currency: "KRW", readingId: reading.id });
    save(state);
    return copy(reading);
  }
  function authenticate(provider, signup) {
    if (!PROVIDERS.has(provider)) throw new JourneyError("로그인 방법을 다시 선택해 주세요.", "invalid_provider");
    const state = load();
    state.user = { id: USER_ID, nickname: "샘플 회원", provider };
    state.authenticated = true; state.sessionExpiresAt = timestamp() + DAY_MS * 2;
    state.requiresBirthRegistration = signup;
    state.requiresProfileSelection = !signup && state.profiles.length > 0;
    if (signup || !state.profiles.length) state.selectedProfileId = null;
    save(state); return copy(state);
  }
  const api = {
    read() { return copy(load()); },
    signup(provider = "naver") { return authenticate(provider, true); },
    login(provider = "naver") { return authenticate(provider, false); },
    logout() {
      const state = load(); state.authenticated = false; state.user = null; state.sessionExpiresAt = 0;
      state.selectedProfileId = null; state.requiresProfileSelection = false; state.requiresBirthRegistration = false;
      save(state); return copy(state);
    },
    saveProfile(value) {
      const state = load(); requireSession(state);
      const name = requireText(value?.name, 40, "호칭이나 이름을 40자 이내로 입력해 주세요.", "invalid_profile");
      const relation = requireText(value?.relation || "본인", 32, "관계를 32자 이내로 입력해 주세요.", "invalid_profile");
      const birth = validateBirth(value?.birth);
      if (birth.calendar === "solar" && `${birth.year}-${pad(birth.month)}-${pad(birth.day)}` > kstDate(timestamp())) {
        throw new JourneyError("오늘 이후의 생일은 입력할 수 없어요.", "invalid_birth");
      }
      const previous = value.id ? profileById(state, value.id) : null;
      const profile = { id: previous?.id || nextId(state, "profile"), name, relation, birth,
        createdAt: previous?.createdAt || timestamp(), updatedAt: timestamp() };
      if (previous) state.profiles = state.profiles.map((item) => item.id === profile.id ? profile : item);
      else state.profiles.push(profile);
      state.selectedProfileId = profile.id; state.requiresProfileSelection = false; state.requiresBirthRegistration = false;
      save(state); return copy(profile);
    },
    selectProfile(id) {
      const state = load(); requireSession(state); profileById(state, id);
      state.selectedProfileId = id; state.requiresProfileSelection = false; save(state); return copy(state);
    },
    previewSaju(birth) { return copy(chartFor(validateBirth(birth))); },
    selfReadings() {
      const profile = selectedProfile(load());
      const birth = profile.birth.time_unknown ? { ...profile.birth, hour: 0, minute: 0 } : profile.birth;
      const target_date = kstDate(timestamp());
      const chart = chartFor(profile.birth);
      return SELF_SERVICES.map((service) => {
        const result = mockFortune(service, { birth, target_date });
        result.result.saju = copy(chart);
        return { service, result };
      });
    },
    openChartReading(focus, expectedProfileId) {
      const state = load();
      const profile = selectedProfile(state);
      if (profile.id !== expectedProfileId) throw new JourneyError("현재 선택된 사주를 다시 확인해 주세요.", "profile_changed");
      if (!isChartFocus(focus)) throw new JourneyError("살펴볼 풀이를 다시 선택해 주세요.", "unknown_chart_focus");
      const key = readingKey(CHART_READING_SERVICE, profile.id, profile.birth, `v1:${focus}`, null);
      const existing = state.readings.find((item) => item.key === key && item.ownerId === USER_ID);
      if (existing) return copy(existing);
      const result = mockChartReading(chartFor(profile.birth), focus);
      const serviceName = focus === "all" ? "사주 전체 풀이" : `${focus}의 기운 풀이`;
      return saveReading(state, { serviceId: CHART_READING_SERVICE, serviceName, profile, key, price: 0,
        result, chartFocus: focus });
    },
    currentReading(serviceId, options) {
      const state = load(); const selection = readingSelection(state, serviceId, options);
      return copy(state.readings.find((item) => keyForSavedReading(item) === selection.key && item.ownerId === USER_ID) || null);
    },
    purchaseReading(serviceId, options) {
      const state = load(); const selection = readingSelection(state, serviceId, options);
      const existing = state.readings.find((item) => keyForSavedReading(item) === selection.key && item.ownerId === USER_ID);
      if (existing) return copy(existing);
      if (SELF_SERVICES.some((service) => service.id === serviceId)) {
        throw new JourneyError("나를 알아보기에서 이 이야기를 바로 볼 수 있어요.", "self_reading_available");
      }
      const { service, profile, partner, key, targetDate, targetYear } = selection;
      const preparedBirth = (birth) => ({ ...birth, ...(birth.time_unknown ? { hour: 0, minute: 0 } : {}) });
      const result = mockFortune(service, { birth: preparedBirth(profile.birth), target_date: targetDate,
        ...(partner ? { partner: preparedBirth(partner.birth) } : {}) });
      result.result.saju = chartFor(profile.birth);
      if (partner) result.result.partner_saju = chartFor(partner.birth);
      const price = serviceId === "daily" ? 0 : SINGLE_READING_PRICE;
      return saveReading(state, { serviceId, serviceName: journeyServiceTitle(service, targetYear),
        profile, partner, key, targetDate, targetYear, price, result });
    },
    listReadings(profileId) {
      const state = load(); requireSession(state);
      return copy(state.readings.filter((item) => item.ownerId === USER_ID && (!profileId || item.profileId === profileId)));
    },
    getReading(id) { return copy(ownedReading(load(), id)); },
    topUp(amount) {
      const state = load(); requireSession(state);
      if (!ARI_PACKAGES.includes(amount) || state.balance > Number.MAX_SAFE_INTEGER - amount) {
        throw new JourneyError("충전할 아리머니를 선택해 주세요.", "invalid_amount");
      }
      state.balance += amount;
      transaction(state, "topup", amount, `아리머니 ${amount.toLocaleString("ko-KR")}아리 충전`, { currency: "ARI", price: amount });
      save(state); return copy(state);
    },
    sendMessage(readingId, text) {
      const state = load(); const reading = ownedReading(state, readingId);
      if (typeof text !== "string" || !text.trim()) throw new JourneyError("운아리에게 물어볼 내용을 입력해 주세요.", "empty_message");
      if (text.trim().length > 1000) throw new JourneyError("질문은 1,000자 이내로 입력해 주세요.", "message_too_long");
      const question = text.trim(); const estimate = estimateChatCost(question);
      if (state.balance < estimate.cost) throw new JourneyError("아리머니를 충전하면 대화를 이어갈 수 있어요.", "insufficient_balance");
      const userMessage = { id: nextId(state, "message"), role: "user", text: question, createdAt: timestamp() };
      const context = reading.serviceId === CHART_READING_SERVICE ? reading.serviceName
        : `${reading.profileName === "나" ? "너" : reading.profileName}의 ${reading.serviceName}`;
      const message = { id: nextId(state, "message"), role: "assistant",
        text: `${context}에서 함께 살펴본 이야기를 이어가 볼게요. ${reading.result.interpretation.summary}\n\n지금 고민에서 가장 마음에 걸리는 장면을 하나 골라보세요. 오늘 바꿀 수 있는 작은 행동과, 잠시 기다려도 되는 일을 나누어 적어보면 선택이 조금 가벼워질 수 있어요. 어떤 선택을 하든 한 번에 모든 답을 정할 필요는 없어요.`,
        createdAt: timestamp(), tokens: estimate.totalTokens, inputTokens: estimate.inputTokens,
        outputTokens: estimate.outputTokens, cost: estimate.cost };
      reading.messages.push(userMessage, message); state.balance -= estimate.cost;
      transaction(state, "chat", -estimate.cost, `${reading.serviceName} 이어서 상담`, {
        currency: "ARI", readingId, tokens: estimate.totalTokens, inputTokens: estimate.inputTokens, outputTokens: estimate.outputTokens });
      save(state); return copy({ reading, message, cost: estimate.cost, tokens: estimate.totalTokens, balance: state.balance });
    },
  };
  return api;
}
