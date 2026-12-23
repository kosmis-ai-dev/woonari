/** CR-050; CR-052 / T-088; CR-053 / T-090; CR-057 / T-096: journey and birth form regressions. */
import assert from "node:assert/strict";
import test from "node:test";
import { createJourneyStore, JOURNEY_STORAGE_KEY, SINGLE_READING_PRICE, ARI_PACKAGES,
  TOKENS_PER_ARI, CHART_READING_SERVICE, estimateChatCost } from "../front/public/js/journey-store.js";
import { createJourneyBirthForm, formatBirthDigits, readJourneyBirth } from "../front/public/js/journey-birth.js";
import { findService, SERVICES, serviceOptions, SELF_SERVICES } from "../front/public/js/services.js";
import { mockBiorhythmTimeline } from "../front/public/js/mock-client.js";

const FIXED_NOW = Date.parse("2026-12-10T03:00:00.000Z");
const birth = (changes = {}) => ({ year: 1990, month: 5, day: 17, hour: 9, minute: 30,
  gender: "male", calendar: "solar", leap_month: false, time_unknown: false, ...changes });
function memoryStorage(initial) {
  const values = new Map(initial ? [[JOURNEY_STORAGE_KEY, initial]] : []);
  return { getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)), removeItem: (key) => values.delete(key) };
}
function fixture() {
  const storage = memoryStorage();
  return { storage, store: createJourneyStore({ storage, now: () => FIXED_NOW }) };
}
function member() {
  const value = fixture();
  value.store.signup("naver");
  value.profile = value.store.saveProfile({ name: "나", relation: "self", birth: birth() });
  value.store.selectProfile(value.profile.id);
  return value;
}

test("the first visit is anonymous and signup requires an actual profile before purchase", () => {
  const { store } = fixture();
  assert.equal(store.read().authenticated, false);
  assert.equal(store.read().requiresBirthRegistration, false);
  assert.equal(store.read().profiles.length, 0);
  assert.equal(store.read().readings.length, 0);
  assert.equal(store.read().balance, 0);
  assert.throws(() => store.purchaseReading("daily"), { code: "unauthenticated" });
  store.signup("naver");
  assert.equal(store.read().authenticated, true);
  assert.equal(store.read().selectedProfileId, null);
  assert.equal(store.read().requiresBirthRegistration, true);
  assert.throws(() => store.purchaseReading("daily"), { code: "profile_required" });
  assert.throws(() => store.currentReading("daily"), { code: "profile_required" });
});

test("valid saved sessions reuse the last profile, while a returning login asks for a selection", () => {
  const { store, storage, profile } = member();
  const family = store.saveProfile({ name: "가족", relation: "family", birth: birth({ year: 1988, gender: "female" }) });
  store.selectProfile(family.id);
  const restored = createJourneyStore({ storage, now: () => FIXED_NOW });
  assert.equal(restored.read().authenticated, true);
  assert.equal(restored.read().selectedProfileId, family.id);
  assert.equal(restored.read().requiresProfileSelection, false);
  assert.equal(restored.read().requiresBirthRegistration, false);
  restored.logout();
  restored.login("naver");
  assert.equal(restored.read().requiresProfileSelection, true);
  assert.equal(restored.read().requiresBirthRegistration, false);
  assert.throws(() => restored.purchaseReading("daily"), { code: "profile_required" });
  restored.selectProfile(profile.id);
  assert.equal(restored.read().requiresProfileSelection, false);
  assert.equal(restored.read().selectedProfileId, profile.id);
});

test("logout restarts signup onboarding without removing profiles, purchases or AriMoney history", () => {
  const { store, storage, profile } = member();
  const purchased = store.purchaseReading("daily");
  store.topUp(1000);
  store.sendMessage(purchased.id, "내일부터 어떻게 시작하면 좋을까요?");
  const saved = store.read();
  const loggedOut = store.logout();
  assert.equal(loggedOut.authenticated, false);
  assert.equal(loggedOut.user, null);
  assert.equal(loggedOut.sessionExpiresAt, 0);
  assert.equal(loggedOut.selectedProfileId, null);
  assert.equal(loggedOut.requiresProfileSelection, false);
  assert.equal(loggedOut.requiresBirthRegistration, false);
  const restored = createJourneyStore({ storage, now: () => FIXED_NOW });
  assert.equal(restored.read().authenticated, false);
  assert.equal(restored.read().selectedProfileId, null);
  const signup = restored.signup("naver");
  assert.equal(signup.requiresBirthRegistration, true);
  assert.equal(signup.requiresProfileSelection, false);
  assert.equal(signup.selectedProfileId, null);
  for (const key of ["profiles", "readings", "balance", "transactions"]) {
    assert.deepEqual(signup[key], saved[key], `${key} must survive a repeat signup`);
  }
  assert.throws(() => restored.purchaseReading("daily"), { code: "profile_required" });
  restored.selectProfile(profile.id);
  assert.equal(restored.read().requiresBirthRegistration, true);
  assert.throws(() => restored.currentReading("daily"), { code: "profile_required" });
  assert.throws(() => restored.purchaseReading("daily"), { code: "profile_required" });
  restored.saveProfile({ ...profile, birth: birth() });
  assert.equal(restored.read().requiresBirthRegistration, false);
  assert.equal(restored.read().selectedProfileId, profile.id);
  assert.equal(restored.read().profiles.length, 1);
  assert.deepEqual(restored.getReading(purchased.id), saved.readings[0]);
  assert.equal(restored.currentReading("daily").id, purchased.id);
  assert.deepEqual(restored.read().transactions, saved.transactions);
  assert.equal(restored.read().balance, 900);
  restored.logout();
  const login = restored.login("naver");
  assert.equal(login.requiresBirthRegistration, false);
  assert.equal(login.requiresProfileSelection, true);
  assert.equal(login.selectedProfileId, null);
  assert.throws(() => restored.purchaseReading("daily"), { code: "profile_required" });
  restored.selectProfile(profile.id);
  assert.deepEqual(restored.getReading(purchased.id), saved.readings[0]);
  assert.equal(restored.read().balance, 900);
  assert.deepEqual(restored.read().transactions, saved.transactions);
});

test("older saved journeys default to no birth registration and an expired signup clears the pending flag", () => {
  const { store, storage, profile } = member();
  const previous = store.read();
  delete previous.requiresBirthRegistration;
  storage.setItem(JOURNEY_STORAGE_KEY, JSON.stringify(previous));
  const compatible = createJourneyStore({ storage, now: () => FIXED_NOW });
  assert.equal(compatible.read().requiresBirthRegistration, false);
  assert.equal(compatible.read().selectedProfileId, profile.id);
  assert.ok(compatible.purchaseReading("daily").id);
  compatible.logout();
  compatible.signup("naver");
  assert.equal(compatible.read().requiresBirthRegistration, true);
  const pending = createJourneyStore({ storage, now: () => FIXED_NOW });
  assert.equal(pending.read().requiresBirthRegistration, true, "the new birth step survives a refresh");
  const expired = createJourneyStore({ storage, now: () => FIXED_NOW + 48 * 3600000 + 1 });
  assert.equal(expired.read().authenticated, false);
  assert.equal(expired.read().requiresBirthRegistration, false);
  assert.equal(expired.read().readings.length, 1);
});

test("an expired session hides owned results and rejects spending while preserving saved purchases for login", () => {
  const { store, storage, profile } = member();
  const purchased = store.purchaseReading("daily");
  store.topUp(1000);
  const expired = createJourneyStore({ storage, now: () => FIXED_NOW + 48 * 3600000 + 1 });
  assert.equal(expired.read().authenticated, false);
  assert.throws(() => expired.getReading(purchased.id), { code: "unauthenticated" });
  assert.throws(() => expired.sendMessage(purchased.id, "이야기를 이어갈까요?"), { code: "unauthenticated" });
  assert.equal(expired.read().balance, 1000);
  expired.login("naver");
  assert.equal(expired.read().requiresProfileSelection, true);
  expired.selectProfile(profile.id);
  assert.deepEqual(expired.getReading(purchased.id), purchased);
});

test("daily and paid readings save complete results without creating a charge for today's fortune", (t) => {
  const previousFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = () => { requests += 1; throw new Error("Mock journeys must never request an API"); };
  t.after(() => { globalThis.fetch = previousFetch; });
  const { store, profile } = member();
  const partner = store.saveProfile({ name: "친구", relation: "friend", birth: birth({ year: 1992, gender: "female" }) });
  store.selectProfile(profile.id);
  assert.equal(SINGLE_READING_PRICE, 1100);
  assert.equal(SERVICES.length, 15);
  for (const service of SERVICES.filter((item) => !SELF_SERVICES.includes(item))) {
    const options = { targetDate: "2026-12-10", targetYear: 2027,
      ...(serviceOptions(service).requiresPartner ? { partnerProfileId: partner.id } : {}) };
    assert.equal(store.currentReading(service.id, options), null);
    const reading = store.purchaseReading(service.id, options);
    assert.equal(reading.price, service.id === "daily" ? 0 : 1100);
    assert.equal(reading.serviceId, service.id);
    assert.equal(reading.profileId, profile.id);
    assert.ok(reading.result.content.trim());
    assert.ok(reading.result.interpretation.summary.trim());
    assert.ok(reading.result.interpretation.sections.length > 0);
    assert.equal(store.currentReading(service.id, options).id, reading.id);
    assert.equal(store.getReading(reading.id).id, reading.id);
    if (serviceOptions(service).requiresPartner) assert.equal(reading.partnerSnapshot.id, partner.id);
  }
  assert.equal(store.listReadings().length, 11);
  assert.equal(store.read().transactions.length, 10);
  assert.equal(store.read().balance, 0, "single reading purchases are separate from AriMoney");
  assert.equal(requests, 0);
});

test("the featured 2027 card and other saved years keep separate titles, keys and purchases", () => {
  const { store, storage } = member();
  const annual = store.purchaseReading("yearly");
  assert.equal(annual.serviceName, "2027년 운세");
  assert.equal(annual.targetDate, "2027-01-01");
  assert.equal(store.purchaseReading("yearly", { targetYear: 2027 }).id, annual.id);
  const other = store.purchaseReading("yearly", { targetYear: 2028 });
  assert.equal(other.serviceName, "2028년 운세");
  assert.notEqual(other.id, annual.id);
  const study = store.purchaseReading("studentluck");
  assert.equal(study.serviceName, "오늘의 공부운");
  assert.equal(study.targetDate, "2026-12-10");
  const raw = JSON.parse(storage.getItem(JOURNEY_STORAGE_KEY));
  for (const item of raw.readings) {
    const previous = item.serviceId === "yearly" ? "연간 운세" : "학생운세";
    raw.transactions.find((entry) => entry.readingId === item.id).label = previous + " 단품 구매";
    item.serviceName = previous;
  }
  storage.setItem(JOURNEY_STORAGE_KEY, JSON.stringify(raw));
  const restored = createJourneyStore({ storage, now: () => FIXED_NOW });
  assert.equal(restored.currentReading("yearly").id, annual.id);
  for (const item of [annual, other, study]) {
    assert.deepEqual(restored.getReading(item.id), item);
    assert.equal(restored.read().transactions.find((entry) => entry.readingId === item.id).label,
      item.serviceName + " 단품 구매");
  }
  assert.equal(restored.read().transactions.length, 3);
});

test("a purchased result is saved once and remains an immutable birth snapshot after edits", () => {
  const { store, storage, profile } = member();
  const options = { targetDate: "2026-12-10" };
  const first = store.purchaseReading("daily", options);
  const transactionCount = store.read().transactions.length;
  assert.equal(store.purchaseReading("daily", options).id, first.id);
  assert.equal(store.read().transactions.length, transactionCount, "reopening an owned result cannot charge again");
  const restored = createJourneyStore({ storage, now: () => FIXED_NOW });
  assert.deepEqual(restored.getReading(first.id), first);
  restored.saveProfile({ ...profile, birth: birth({ day: 18 }) });
  assert.equal(restored.currentReading("daily", options), null);
  assert.deepEqual(restored.getReading(first.id).profileSnapshot.birth, birth());
  const revised = restored.purchaseReading("daily", options);
  assert.notEqual(revised.id, first.id);
  assert.equal(restored.listReadings(profile.id).length, 2);
  assert.equal(restored.getReading(first.id).result.content, first.result.content);
});

test("older past-life purchases show the new name while keeping their results and account history", () => {
  const { store, storage } = member();
  const reading = store.purchaseReading("lifetime");
  const title = "재미로 보는 내전생";
  const legacy = "도통 전생록";
  assert.equal(findService("preluck").name, title);
  store.topUp(1000);
  store.sendMessage(reading.id, legacy);
  const raw = JSON.parse(storage.getItem(JOURNEY_STORAGE_KEY));
  const saved = raw.readings[0];
  saved.serviceId = "preluck";
  saved.serviceName = legacy;
  saved.messages[1].text = saved.messages[1].text.replace(reading.serviceName, legacy);
  for (const item of raw.transactions) item.label = item.label.replace(reading.serviceName, legacy);
  storage.setItem(JOURNEY_STORAGE_KEY, JSON.stringify(raw));

  const restored = createJourneyStore({ storage, now: () => FIXED_NOW });
  const result = restored.getReading(reading.id);
  assert.equal(result.serviceName, title);
  assert.deepEqual(result.result, reading.result);
  assert.equal(result.messages[0].text, legacy);
  assert.ok(result.messages[1].text.includes(title));
  assert.equal(restored.read().balance, raw.balance);
  assert.deepEqual(restored.read().transactions, raw.transactions.map((item) => ({
    ...item, label: item.label.replace(legacy, title),
  })));
  assert.equal(restored.purchaseReading("preluck").id, reading.id);
  assert.equal(restored.read().transactions.length, raw.transactions.length);
});

test("all four self readings follow the selected profile without a purchase or a transaction", () => {
  const { store } = member();
  const before = store.read();
  const first = store.selfReadings();
  assert.deepEqual(first.map(({ service }) => service.id), ["flowerluck", "jewelryluck", "preluck", "biorhythm"]);
  assert.ok(first.every(({ result }) => result.interpretation.summary && result.result.saju.solar_birth.startsWith("1990-05-17")));
  assert.deepEqual(store.read(), before);
  const family = store.saveProfile({ name: "친구", relation: "friend", birth: birth({ month: 8, day: 18 }) });
  const second = store.selfReadings();
  assert.equal(store.read().selectedProfileId, family.id);
  for (const [index, { result }] of second.entries()) {
    assert.ok(result.result.saju.solar_birth.startsWith("1990-08-18"));
    assert.notDeepEqual(result.interpretation.summary + JSON.stringify(result.result.calculations),
      first[index].result.interpretation.summary + JSON.stringify(first[index].result.result.calculations));
  }
  assert.throws(() => store.purchaseReading("preluck"), { code: "self_reading_available" });
  assert.equal(store.listReadings().length, 0);
  assert.equal(store.read().transactions.length, 0);
});

test("the biorhythm graph centers the displayed values on today's date for the selected birth", () => {
  const { store } = member();
  const rhythmResult = () => store.selfReadings().find(({ service }) => service.id === "biorhythm").result.result;
  const timeline = (result) => mockBiorhythmTimeline(result.saju.solar_birth, result.period_start);
  const valuesAt = (series, index) => Object.fromEntries(
    Object.entries(series[index]).map(([key, rhythm]) => [key, rhythm.value]));
  const original = rhythmResult();
  const series = timeline(original);
  assert.equal(series.length, 15);
  assert.deepEqual(valuesAt(series, 7), original.calculations[0].values);
  assert.notDeepEqual(valuesAt(series, 0), valuesAt(series, 14));
  const nextDay = mockBiorhythmTimeline(original.saju.solar_birth, "2026-12-11");
  assert.deepEqual(nextDay.slice(0, -1), series.slice(1));
  store.saveProfile({ name: "가족", relation: "family", birth: birth({ day: 18, hour: null, minute: null, time_unknown: true }) });
  const switched = rhythmResult();
  assert.equal(switched.saju.pillars.hour, null);
  assert.deepEqual(valuesAt(timeline(switched), 7), switched.calculations[0].values);
  assert.notDeepEqual(timeline(switched), series);
});

test("chart readings cache each focus per birth snapshot and share the existing consultation ledger", () => {
  const { store, storage, profile } = member();
  const paid = store.purchaseReading("lifetime");
  store.topUp(1000);
  const ledgerBefore = store.read().transactions;
  const whole = store.openChartReading("all", profile.id);
  const elements = ["목", "화", "토", "금", "수"].map((focus) => store.openChartReading(focus, profile.id));
  const wood = elements[0];
  assert.equal(whole.serviceId, CHART_READING_SERVICE);
  assert.equal(whole.price, 0);
  assert.equal(new Set([whole.id, ...elements.map(({ id }) => id)]).size, 6);
  assert.match(wood.result.interpretation.summary, /기둥/);
  assert.match(whole.result.interpretation.summary, /태어난 날/);
  assert.deepEqual(store.read().transactions, ledgerBefore);
  assert.equal(store.read().balance, 1000);
  assert.throws(() => store.openChartReading("invalid", profile.id), { code: "unknown_chart_focus" });
  assert.throws(() => store.openChartReading("all", "old-selection"), { code: "profile_changed" });
  const restored = createJourneyStore({ storage, now: () => FIXED_NOW + 86400000 });
  assert.deepEqual(restored.openChartReading("목", profile.id), wood);
  assert.deepEqual(restored.getReading(paid.id), paid);
  const answer = restored.sendMessage(wood.id, "이 내용을 어떻게 읽으면 좋아?");
  assert.equal(answer.balance, 900);
  assert.match(answer.message.text, /목의 기운 풀이/);
  assert.equal(restored.openChartReading("목", profile.id).messages.length, 2);
  assert.equal(restored.read().transactions.filter(({ type }) => type === "chat").length, 1);
  restored.saveProfile({ ...profile, birth: birth({ day: 18 }) });
  const edited = restored.openChartReading("목", profile.id);
  assert.notEqual(edited.id, wood.id);
  assert.notEqual(edited.result.interpretation.summary, wood.result.interpretation.summary);
  const other = restored.saveProfile({ name: "가족", relation: "family", birth: birth({ day: 18 }) });
  assert.notEqual(restored.openChartReading("목", other.id).id, edited.id);
  assert.deepEqual(restored.getReading(wood.id).profileSnapshot.birth, birth());
  assert.equal(restored.read().balance, 900);
});

test("birth-based purchases reopen on later days and keep older date-keyed purchases without charging again", () => {
  const { store, storage, profile } = member();
  const lifetime = store.purchaseReading("lifetime", { targetDate: "2026-12-10" });
  const raw = JSON.parse(storage.getItem(JOURNEY_STORAGE_KEY));
  raw.readings[0].key = JSON.stringify(["lifetime", profile.id, profile.birth, "2026-12-10", null]);
  storage.setItem(JOURNEY_STORAGE_KEY, JSON.stringify(raw));
  const later = createJourneyStore({ storage, now: () => FIXED_NOW + 24 * 3600000 });
  const before = later.read().transactions.length;
  assert.equal(later.currentReading("lifetime", { targetDate: "2026-12-11" }).id, lifetime.id);
  assert.equal(later.purchaseReading("lifetime", { targetDate: "2026-12-11" }).id, lifetime.id);
  assert.equal(later.read().transactions.length, before);
  const daily = later.purchaseReading("daily", { targetDate: "2026-12-10" });
  assert.equal(later.currentReading("daily", { targetDate: "2026-12-11" }), null);
  assert.equal(later.getReading(daily.id).id, daily.id);
});

test("chat requires an owned result and sufficient AriMoney before changing any transcript", () => {
  const { store } = member();
  assert.throws(() => store.sendMessage("unowned-reading", "조금 더 이야기해 볼까요?"), { code: "reading_not_found" });
  const reading = store.purchaseReading("daily", { targetDate: "2026-12-10" });
  const before = store.read();
  assert.equal(reading.price, 0);
  assert.equal(before.transactions.length, 0);
  assert.throws(() => store.sendMessage(reading.id, "오늘 먼저 해볼 작은 일은 무엇일까요?"), { code: "insufficient_balance" });
  assert.deepEqual(store.read(), before, "insufficient funds cannot append a message or a charge");
  assert.ok(ARI_PACKAGES.includes(1000));
  store.topUp(1000);
  const text = "오늘 먼저 해볼 작은 일은 무엇일까요?";
  const estimate = estimateChatCost(text);
  assert.ok(estimate.inputTokens > 0 && estimate.outputTokens > 0);
  assert.equal(estimate.totalTokens, estimate.inputTokens + estimate.outputTokens);
  assert.equal(estimate.cost, Math.ceil(estimate.totalTokens / TOKENS_PER_ARI));
  const result = store.sendMessage(reading.id, text);
  assert.equal(result.cost, estimate.cost);
  assert.equal(result.balance, 1000 - result.cost);
  assert.equal(store.read().balance, result.balance);
  assert.equal(store.getReading(reading.id).messages.length, 2);
  assert.ok(JSON.stringify(store.getReading(reading.id).messages).includes(text));
  assert.ok(result.tokens > 0 || result.tokens?.totalTokens > 0);
});

test("blank, oversized and logged-out chat requests do not spend AriMoney", () => {
  const { store } = member();
  const reading = store.purchaseReading("daily");
  store.topUp(1000);
  for (const [text, code] of [["   ", "empty_message"], ["가".repeat(10001), "message_too_long"]]) {
    const before = store.read();
    assert.throws(() => store.sendMessage(reading.id, text), { code });
    assert.deepEqual(store.read(), before);
  }
  assert.throws(() => store.topUp(-1000), { code: "invalid_amount" });
  store.logout();
  const before = store.read();
  assert.throws(() => store.sendMessage(reading.id, "아직 읽을 수 있나요?"), { code: "unauthenticated" });
  assert.throws(() => store.getReading(reading.id), { code: "unauthenticated" });
  assert.deepEqual(store.read(), before);
});

test("unknown birth time is retained as unknown in profiles and purchased chart output", () => {
  const { store } = fixture();
  store.signup("naver");
  const unknown = birth({ hour: null, minute: null, time_unknown: true });
  const profile = store.saveProfile({ name: "나", relation: "self", birth: unknown });
  store.selectProfile(profile.id);
  assert.deepEqual(store.read().profiles[0].birth, unknown);
  const chart = store.previewSaju(unknown);
  assert.equal(chart.pillars.hour, null);
  assert.equal(chart.time_unknown, true);
  assert.ok(!chart.solar_birth.includes("T"));
  assert.deepEqual(chart.elements, { 목: 1, 화: 0, 토: 2, 금: 1, 수: 2 });
  assert.deepEqual(store.previewSaju(birth()).elements, { 목: 1, 화: 0, 토: 2, 금: 3, 수: 2 });
  const reading = store.purchaseReading("daily");
  assert.deepEqual(reading.profileSnapshot.birth, unknown);
  assert.equal(reading.result.result.saju.pillars.hour, null);
  assert.equal(reading.result.result.saju.time_unknown, true);
});

test("callers cannot mutate saved profiles, owned results or the AriMoney balance by editing returned copies", () => {
  const { store, profile } = member();
  const reading = store.purchaseReading("daily");
  const state = store.read();
  state.balance = 999999;
  state.profiles[0].birth.year = 1901;
  reading.result.content = "changed outside the store";
  const listed = store.listReadings();
  listed[0].profileSnapshot.birth.year = 1902;
  assert.equal(store.read().balance, 0);
  assert.equal(store.read().profiles[0].birth.year, profile.birth.year);
  assert.notEqual(store.getReading(reading.id).result.content, "changed outside the store");
  assert.equal(store.getReading(reading.id).profileSnapshot.birth.year, profile.birth.year);
});

test("corrupt or unavailable browser storage recovers safely without borrowing another account's samples", () => {
  for (const raw of ["{broken", JSON.stringify({ version: 999, authenticated: true, balance: 99999 })]) {
    const store = createJourneyStore({ storage: memoryStorage(raw), now: () => FIXED_NOW });
    assert.equal(store.read().authenticated, false);
    assert.equal(store.read().balance, 0);
  }
  const blocked = { getItem() { throw new Error("Unavailable storage"); }, setItem() { throw new Error("Unavailable storage"); } };
  const store = createJourneyStore({ storage: blocked, now: () => FIXED_NOW });
  assert.doesNotThrow(() => store.signup("naver"));
  const saved = store.saveProfile({ name: "메모리 예시", relation: "self", birth: birth() });
  store.selectProfile(saved.id);
  assert.equal(store.read().profiles[0].name, "메모리 예시");
  assert.equal(fixture().store.read().profiles.length, 0);
  const quota = memoryStorage(); quota.setItem = () => { throw new Error("Quota exceeded"); };
  const quotaStore = createJourneyStore({ storage: quota, now: () => FIXED_NOW });
  quotaStore.signup("naver");
  quotaStore.saveProfile({ name: "임시 예시", relation: "self", birth: birth() });
  assert.equal(quotaStore.read().profiles[0].name, "임시 예시");
});

test("legacy combined date and time inputs are still accepted", () => {
  assert.equal(formatBirthDigits("1990-05-17"), "19900517");
  assert.equal(formatBirthDigits("a19900517b999"), "19900517");
  const parsed = readJourneyBirth({ birth_date: "19900517", birth_time: "09:30" }, { today: "2026-12-10" });
  assert.equal(parsed.gender, "male");
  assert.equal(parsed.calendar, "solar");
  assert.equal(parsed.hour, 9);
  assert.equal(parsed.minute, 30);
  const unknown = readJourneyBirth({ birth_date: "19900517", birth_time: "", time_unknown: true }, { today: "2026-12-10" });
  assert.equal(unknown.hour, null);
  assert.equal(unknown.minute, null);
  assert.equal(unknown.time_unknown, true);
});

test("separate clock fields convert midnight, noon and PM hours without changing the saved shape", () => {
  const date = { year: "1990", month: "5", day: "17", birth_time: "03:07", time_unknown: true };
  const options = { today: "2026-12-10" };
  for (const [period, hour, minute, expectedHour, expectedMinute] of [
    ["am", "12", "0", 0, 0],
    ["pm", "12", "00", 12, 0],
    ["am", "9", "5", 9, 5],
    ["pm", "1", "59", 13, 59],
    ["pm", "11", "59", 23, 59],
  ]) {
    assert.deepEqual(readJourneyBirth({ ...date, birth_meridiem: period, birth_hour: hour, birth_minute: minute }, options),
      birth({ hour: expectedHour, minute: expectedMinute }));
  }
  assert.deepEqual(readJourneyBirth({ ...date, birth_meridiem: "unknown", birth_hour: "13", birth_minute: "" }, options),
    birth({ hour: null, minute: null, time_unknown: true }));
});

test("incomplete or invalid split clock fields do not reuse an old combined time", () => {
  const input = { year: "1990", month: "5", day: "17", birth_meridiem: "am", birth_hour: "9",
    birth_minute: "30", birth_time: "03:07" };
  const options = { today: "2026-12-10" };
  for (const [field, invalid] of [
    ["birth_meridiem", [undefined, "", "evening"]],
    ["birth_hour", [undefined, "", "0", "13", "1.5"]],
    ["birth_minute", [undefined, "", "-1", "60", "3a"]],
  ]) {
    for (const value of invalid) {
      assert.throws(() => readJourneyBirth({ ...input, [field]: value }, options), { field });
    }
  }
});

function birthFormFixture(options = {}) {
  let focused;
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.attributes = {}; this.events = new Map(); this.value = ""; }
    append(...children) { this.children.push(...children); }
    setAttribute(key, value) { this.attributes[key] = String(value); }
    removeAttribute(key) { delete this.attributes[key]; }
    addEventListener(type, work) { this.events.set(type, work); }
    focus() { focused = this; }
    setSelectionRange() {}
    async dispatch(type, values = {}) { await this.events.get(type)?.({ preventDefault() {}, ...values }); }
  }
  const document = { createElement: (tag) => new Element(tag) };
  const form = createJourneyBirthForm({ document, ...options });
  const descendants = (element) => [element, ...element.children.flatMap(descendants)];
  const elements = descendants(form.element);
  return { form, elements, focused: () => focused,
    input: (name) => elements.find((element) => element.tag === "input" && element.name === name),
    radios: (name) => elements.filter((element) => element.type === "radio" && element.name === name) };
}

test("the mobile form separates numeric birth fields and lets unknown time hide the clock without losing input", async () => {
  let submitted;
  const { form, elements, input, radios, focused } = birthFormFixture({ onSubmit: (value) => { submitted = value; } });
  assert.deepEqual(radios("gender").map((element) => [element.value, element.checked]), [["male", true], ["female", false]]);
  assert.equal(radios("calendar").find((element) => element.checked).value, "solar");
  assert.equal(radios("relation").find((element) => element.checked).value, "self");
  assert.equal(input("birth_date"), undefined, "a combined date field cannot invite an eight-digit entry mistake");
  assert.equal(input("birth_time"), undefined, "hours and minutes use different fields");
  assert.equal(input("time_unknown"), undefined, "unknown belongs to the time radio group");
  const periods = radios("birth_meridiem");
  assert.deepEqual(periods.map((element) => [element.value, element.checked]), [["am", false], ["pm", false], ["unknown", false]]);
  const [am, pm, unknown] = periods;
  for (const [name, length] of [["year", 4], ["month", 2], ["day", 2], ["birth_hour", 2], ["birth_minute", 2]]) {
    assert.equal(input(name).type, "text");
    assert.equal(input(name).attributes.inputmode, "numeric");
    assert.equal(input(name).maxLength, length);
  }
  const year = input("year"); const month = input("month"); const day = input("day");
  const hour = input("birth_hour"); const minute = input("birth_minute");
  const clock = elements.find((element) => element.className?.split(" ").includes("jb-time-grid"));
  year.value = "19a90"; await year.dispatch("input");
  assert.equal(year.value, "1990");
  assert.equal(focused(), month, "a complete year advances to the separate month field");
  month.value = "1"; month.focus(); await month.dispatch("input");
  assert.equal(focused(), month, "the first month digit must remain editable, for example 1 before 12");
  month.value = "05"; await month.dispatch("input");
  assert.equal(focused(), day);
  day.value = "17extra"; await day.dispatch("input");
  assert.equal(day.value, "17");
  assert.equal(submitted, undefined, "completing the day field must not submit an unfinished profile");
  let prevented = false;
  await day.dispatch("keydown", { key: "Enter", preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(focused(), am, "Enter in the day field continues to the time choice instead of submitting");
  await form.element.dispatch("submit");
  assert.equal(submitted, undefined, "AM or PM cannot be guessed when the user has made no choice");
  assert.equal(focused(), am);
  pm.checked = true; await pm.dispatch("change");
  hour.value = "9"; minute.value = "60";
  await hour.dispatch("keydown", { key: "Enter" });
  assert.equal(focused(), minute);
  assert.equal(submitted, undefined);
  await form.element.dispatch("submit");
  assert.equal(submitted, undefined);
  assert.equal(focused(), minute);
  assert.equal(minute.attributes["aria-invalid"], "true");
  minute.value = "30";
  pm.checked = false;
  unknown.checked = true; await unknown.dispatch("change");
  assert.equal(clock.hidden, true);
  assert.equal(Boolean(pm.disabled), false, "the time choice stays available while the clock is hidden");
  for (const field of [hour, minute]) {
    assert.equal(field.disabled, true);
    assert.equal(field.required, false);
  }
  await form.element.dispatch("submit");
  assert.deepEqual(submitted.birth, birth({ hour: null, minute: null, time_unknown: true }));
  unknown.checked = false;
  pm.checked = true; await pm.dispatch("change");
  assert.equal(clock.hidden, false);
  assert.equal(hour.value, "9");
  assert.equal(minute.value, "30");
  for (const field of [hour, minute]) {
    assert.equal(field.disabled, false);
    assert.equal(field.required, true);
  }
  await form.element.dispatch("submit");
  assert.deepEqual(submitted.birth, birth({ hour: 21 }));
});

test("split date validation accepts one-digit month/day and never falls back to a stale combined date", () => {
  const input = { year: "2000", month: "2", day: "9", birth_time: "09:30" };
  const parsed = readJourneyBirth(input, { today: "2026-12-10" });
  assert.equal(parsed.year, 2000);
  assert.equal(parsed.month, 2);
  assert.equal(parsed.day, 9);
  assert.equal(parsed.hour, 9);
  assert.equal(parsed.minute, 30);
  const preferred = readJourneyBirth({ birth_date: "19900517", ...input }, { today: "2026-12-10" });
  assert.equal(preferred.year, 2000, "the visible split fields are the source of truth");
  for (const field of ["year", "month", "day"]) {
    for (const invalid of ["", "x", field === "year" ? "200" : "000"]) {
      assert.throws(() => readJourneyBirth({ ...input, birth_date: "19900517", [field]: invalid }, { today: "2026-12-10" }),
        { field }, `invalid ${field} cannot silently use the old combined date`);
    }
    const missing = { ...input, birth_date: "19900517" }; delete missing[field];
    assert.throws(() => readJourneyBirth(missing, { today: "2026-12-10" }), { field });
  }
});

test("separate birth dates validate leap years, impossible dates, future dates and lunar day limits", () => {
  const input = { year: "2000", month: "2", day: "29", birth_time: "09:30" };
  assert.doesNotThrow(() => readJourneyBirth(input, { today: "2026-12-10" }));
  for (const patch of [
    { year: "1900" }, { year: "1990", month: "2", day: "30" }, { month: "4", day: "31" },
    { year: "2027", month: "1", day: "1" }, { year: "2026", month: "12", day: "11" },
    { month: "0" }, { month: "13" }, { day: "0" }, { day: "32" },
    { calendar: "lunar", month: "5", day: "31" },
  ]) assert.throws(() => readJourneyBirth({ ...input, ...patch }, { today: "2026-12-10" }));
  assert.doesNotThrow(() => readJourneyBirth({ ...input, calendar: "lunar", month: "5", day: "30" }, { today: "2026-12-10" }));
});

test("editing an existing profile fills all date parts and focuses the mistaken day without losing the saved input", async () => {
  let submitted;
  const profile = { id: "profile-existing", name: "샘플 가족", relation: "family", birth: birth() };
  const { form, input, radios, focused } = birthFormFixture({ profile, onSubmit: (value) => { submitted = value; } });
  assert.equal(input("year").value, "1990");
  assert.equal(Number(input("month").value), 5);
  assert.equal(Number(input("day").value), 17);
  assert.equal(radios("birth_meridiem").find((element) => element.checked).value, "am");
  assert.equal(Number(input("birth_hour").value), 9);
  assert.equal(Number(input("birth_minute").value), 30);
  input("month").value = "2"; input("day").value = "31";
  await form.element.dispatch("submit");
  assert.equal(submitted, undefined);
  assert.equal(focused(), input("day"));
  assert.equal(input("day").attributes["aria-invalid"], "true");
  assert.equal(input("year").value, "1990");
  assert.equal(input("month").value, "2");
  input("year").value = "2000"; input("day").value = "29";
  await form.element.dispatch("submit");
  assert.equal(submitted.id, profile.id);
  assert.equal(submitted.name, profile.name);
  assert.deepEqual(submitted.birth, birth({ year: 2000, month: 2, day: 29 }));
});

test("editing saved midnight, noon, late PM and unknown restores the original time on submit", async () => {
  for (const [savedHour, savedMinute, period, visibleHour] of [
    [0, 7, "am", 12], [12, 0, "pm", 12], [23, 59, "pm", 11], [null, null, "unknown", null],
  ]) {
    let submitted;
    const profile = { id: "profile-existing", name: "나", relation: "self",
      birth: birth({ hour: savedHour, minute: savedMinute, time_unknown: period === "unknown" }) };
    const { form, input, radios } = birthFormFixture({ profile, onSubmit: (value) => { submitted = value; } });
    assert.equal(radios("birth_meridiem").find((element) => element.checked).value, period);
    assert.equal(input("birth_hour").disabled, period === "unknown");
    assert.equal(input("birth_minute").disabled, period === "unknown");
    if (period === "unknown") {
      assert.equal(input("birth_hour").value, "");
      assert.equal(input("birth_minute").value, "");
    } else {
      assert.equal(Number(input("birth_hour").value), visibleHour);
      assert.equal(Number(input("birth_minute").value), savedMinute);
    }
    await form.element.dispatch("submit");
    assert.deepEqual(submitted, profile);
  }
});

test("birth validation rejects impossible dates and times without replacing them with a default", () => {
  const input = { birth_date: "19900517", birth_time: "09:30", gender: "male", calendar: "solar" };
  for (const patch of [{ birth_date: "19900230" }, { birth_date: "20500101" }, { birth_date: "199005" },
    { birth_time: "24:00" }, { birth_time: "09:60" }, { birth_time: "" }]) {
    assert.throws(() => readJourneyBirth({ ...input, ...patch }, { today: "2026-12-10" }));
  }
  assert.throws(() => readJourneyBirth({ ...input, calendar: "lunar", birth_date: "19900531" }, { today: "2026-12-10" }));
  assert.doesNotThrow(() => readJourneyBirth({ ...input, birth_date: "20000229" }, { today: "2026-12-10" }));
});
