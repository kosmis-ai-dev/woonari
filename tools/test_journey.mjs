/** CR-050; CR-052 / T-088; CR-053 / T-090: mocked journeys, birth input and repeat onboarding. */
import assert from "node:assert/strict";
import test from "node:test";
import { createJourneyStore, JOURNEY_STORAGE_KEY, SINGLE_READING_PRICE, ARI_PACKAGES,
  TOKENS_PER_ARI, estimateChatCost } from "../front/public/js/journey-store.js";
import { createJourneyBirthForm, formatBirthDigits, formatTimeDigits, readJourneyBirth } from "../front/public/js/journey-birth.js";
import { SERVICES, serviceOptions } from "../front/public/js/services.js";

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

test("each service has a complete owned result but the free state exposes no saved body", (t) => {
  const previousFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = () => { requests += 1; throw new Error("Mock journeys must never request an API"); };
  t.after(() => { globalThis.fetch = previousFetch; });
  const { store, profile } = member();
  const partner = store.saveProfile({ name: "친구", relation: "friend", birth: birth({ year: 1992, gender: "female" }) });
  store.selectProfile(profile.id);
  assert.equal(SINGLE_READING_PRICE, 1100);
  assert.equal(SERVICES.length, 15);
  for (const service of SERVICES) {
    const options = { targetDate: "2026-12-10", targetYear: 2027,
      ...(serviceOptions(service).requiresPartner ? { partnerProfileId: partner.id } : {}) };
    assert.equal(store.currentReading(service.id, options), null);
    const reading = store.purchaseReading(service.id, options);
    assert.equal(reading.price, 1100);
    assert.equal(reading.serviceId, service.id);
    assert.equal(reading.profileId, profile.id);
    assert.ok(reading.result.content.trim());
    assert.ok(reading.result.interpretation.summary.trim());
    assert.ok(reading.result.interpretation.sections.length > 0);
    assert.equal(store.currentReading(service.id, options).id, reading.id);
    assert.equal(store.getReading(reading.id).id, reading.id);
    if (serviceOptions(service).requiresPartner) assert.equal(reading.partnerSnapshot.id, partner.id);
  }
  assert.equal(store.listReadings().length, 15);
  assert.equal(store.read().balance, 0, "single reading purchases are separate from AriMoney");
  assert.equal(requests, 0);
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

test("mobile birth input keeps only eight date digits and adds the hour/minute separator", () => {
  assert.equal(formatBirthDigits("1990-05-17"), "19900517");
  assert.equal(formatBirthDigits("a19900517b999"), "19900517");
  assert.equal(formatTimeDigits("0"), "0");
  assert.equal(formatTimeDigits("09"), "09:");
  assert.equal(formatTimeDigits("0930"), "09:30");
  assert.equal(formatTimeDigits("09:30aa99"), "09:30");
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

test("the mobile form separates numeric year, month and day while preserving the existing time and radio defaults", async () => {
  let submitted;
  const { form, input, radios, focused } = birthFormFixture({ onSubmit: (value) => { submitted = value; } });
  assert.deepEqual(radios("gender").map((element) => [element.value, element.checked]), [["male", true], ["female", false]]);
  assert.equal(radios("calendar").find((element) => element.checked).value, "solar");
  assert.equal(input("birth_date"), undefined, "a combined date field cannot invite an eight-digit entry mistake");
  for (const [name, length] of [["year", 4], ["month", 2], ["day", 2]]) {
    assert.equal(input(name).type, "text");
    assert.equal(input(name).attributes.inputmode, "numeric");
    assert.equal(input(name).maxLength, length);
  }
  const year = input("year"); const month = input("month"); const day = input("day"); const time = input("birth_time");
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
  assert.equal(focused(), time, "Enter in the day field continues to the time input instead of submitting");
  assert.equal(time.type, "text");
  assert.equal(time.attributes.inputmode, "numeric");
  time.value = "09"; await time.dispatch("input", { inputType: "insertText" });
  assert.equal(time.value, "09:");
  time.value = "09"; await time.dispatch("input", { inputType: "deleteContentBackward" });
  assert.equal(time.value, "0", "the inserted colon cannot trap backspace in the hour field");
  const unknown = input("time_unknown"); unknown.checked = true; await unknown.dispatch("change");
  assert.equal(time.disabled, true);
  await form.element.dispatch("submit");
  assert.deepEqual(submitted.birth, birth({ hour: null, minute: null, time_unknown: true }));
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
  const { form, input, focused } = birthFormFixture({ profile, onSubmit: (value) => { submitted = value; } });
  assert.equal(input("year").value, "1990");
  assert.equal(Number(input("month").value), 5);
  assert.equal(Number(input("day").value), 17);
  assert.equal(input("birth_time").value, "09:30");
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

test("birth validation rejects impossible dates and times without replacing them with a default", () => {
  const input = { birth_date: "19900517", birth_time: "09:30", gender: "male", calendar: "solar" };
  for (const patch of [{ birth_date: "19900230" }, { birth_date: "20500101" }, { birth_date: "199005" },
    { birth_time: "24:00" }, { birth_time: "09:60" }, { birth_time: "" }]) {
    assert.throws(() => readJourneyBirth({ ...input, ...patch }, { today: "2026-12-10" }));
  }
  assert.throws(() => readJourneyBirth({ ...input, calendar: "lunar", birth_date: "19900531" }, { today: "2026-12-10" }));
  assert.doesNotThrow(() => readJourneyBirth({ ...input, birth_date: "20000229" }, { today: "2026-12-10" }));
});
