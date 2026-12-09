/** CR-041 / T-068: isolated member-only dialog flow; no network or model calls. */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import test from "node:test";
import { AuthApiError, createAuthClient } from "../front/public/js/auth-api.js";
import { createFortuneDialog } from "../front/public/js/fortune-form.js";
import { readBirthInput } from "../front/public/js/birth-input.js";
import { SERVICES, serviceOptions } from "../front/public/js/services.js";

const birth = { year: 1990, month: 5, day: 17, hour: 14, minute: 30, calendar: "solar", gender: "male", leap_month: false };
const proof = "a".repeat(64);
const member = { authenticated: true, user: { id: "owner-a", nickname: "회원" }, csrf_token: proof, requires_birth_registration: false };
const anonymous = { authenticated: false, user: null, csrf_token: null, requires_birth_registration: false };
const profile = { id: "123e4567-e89b-42d3-a456-426614174000", relation_text: "친구", alias: "별빛", birth: { ...birth, year: 1991 } };
const saju = () => ({ solar_birth: "1990-05-17T14:30:00+09:00", lunar_birth: { year: 1990, month: 4, day: 23, leap_month: false },
  pillars: Object.fromEntries(["year", "month", "day", "hour"].map((key) => [key, { hangul: "경오", hanja: "庚午" }])),
  day_master: "壬", elements: { 목: 0, 화: 3, 토: 0, 금: 4, 수: 1 }, solar_term_window: {} });
const fortune = () => ({ content: "천천히 계획을 세워 보세요.", interpretation: null, result: { kind: "daily", calculations: [] } });
const context = (session = member, savedBirth = birth) => ({ session, profile: session.authenticated
  ? { birth: session.requires_birth_registration ? null : savedBirth, updated_at: 1 } : null });
const response = (data) => ({ ok: true, status: 200, json: async () => data });

class Element {
  constructor(tag, document) { this.tag = tag; this.document = document; this.children = []; this.attributes = {}; this.events = new Map();
    this.ownText = ""; this.value = ""; this.hidden = false; this.disabled = false; this.open = false; document.elements.push(this); }
  set textContent(value) { this.ownText = String(value); this.children = []; }
  get textContent() { return this.ownText + this.children.map((child) => child.textContent).join(""); }
  set innerHTML(_value) { throw new Error("Private values must never be HTML"); }
  append(...values) { for (const child of values) { child.parent = this; this.children.push(child); } }
  replaceChildren(...values) { this.children = []; this.ownText = ""; this.append(...values); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  addEventListener(name, handler) { this.events.set(name, [...(this.events.get(name) || []), handler]); }
  async emit(name, extra = {}) { for (const handler of this.events.get(name) || []) await handler({ target: this, preventDefault() {}, ...extra }); }
  showModal() { this.open = true; }
  close() { this.open = false; for (const handler of this.events.get("close") || []) handler({ target: this }); }
  focus() { this.document.activeElement = this; }
  remove() { this.parent.children = this.parent.children.filter((child) => child !== this); }
}
function documentFixture() {
  const document = { elements: [], createElement(tag) { return new Element(tag, this); } };
  document.body = document.createElement("body"); return document;
}
const hasClass = (node, name) => node.className?.split(" ").includes(name);
const descendants = (node) => node.children.flatMap((child) => [child, ...descendants(child)]);
function fixture(changes = {}) {
  const document = documentFixture(); const calls = { preview: [], pair: [], fortune: [], protected: 0, login: 0, registration: 0, expired: 0 };
  const client = {
    fortuneContext: async () => context(),
    listProfiles: async () => { calls.protected += 1; return { items: [profile] }; },
    calculateSaju: async (value, options) => { calls.preview.push({ value, options }); return saju(); },
    calculateSajuPair: async (value, partner, options) => { calls.pair.push({ value, partner, options }); return { saju: saju(), partner_saju: saju() }; },
    fortune: async (service, payload, options) => { calls.fortune.push({ service, payload, options }); return fortune(); },
    async readFortune(service, payload, { ownerId, signal, onPreview }) {
      const options = { serviceId: service.id, ownerId, signal };
      const preview = payload.partner
        ? await client.calculateSajuPair(payload.birth, payload.partner, options)
        : { saju: await client.calculateSaju(payload.birth, options) };
      await onPreview(preview);
      return client.fortune(service, payload, { ownerId, signal });
    },
    ...changes,
  };
  const controller = createFortuneDialog({ document, client, mascotUrl: "/mascot.png", onLogin: () => { calls.login += 1; },
    onRegistrationRequired: () => { calls.registration += 1; }, onSessionExpired: () => { calls.expired += 1; } });
  const find = (name) => document.elements.find((node) => hasClass(node, name));
  const picker = (who) => document.elements.find((node) => node.attributes["data-person"] === who);
  const inside = (who, name) => descendants(picker(who)).find((node) => hasClass(node, name));
  const fields = (who) => Object.fromEntries(descendants(picker(who)).filter((node) => node.name).map((node) => [node.name, node]));
  return { document, calls, controller, find, picker, inside, fields, submit: () => find("fortune-form").emit("submit") };
}
async function until(predicate) {
  for (let index = 0; index < 60 && !predicate(); index += 1) await Promise.resolve();
  assert.ok(predicate(), "Expected asynchronous boundary was reached");
}
async function choose(actual, who, id) { const select = actual.inside(who, "fortune-person-select"); select.value = id; await select.emit("change"); }
function fill(actual, who, value = birth) {
  const fields = actual.fields(who);
  fields[`${who}_birth_date`].value = `${value.year}${String(value.month).padStart(2, "0")}${String(value.day).padStart(2, "0")}`;
  fields[`${who}_birth_time`].value = `${String(value.hour).padStart(2, "0")}:${String(value.minute).padStart(2, "0")}`;
  for (const key of ["calendar", "gender", "leap_month"]) fields[`${who}_${key}`].value = String(value[key]);
}

test("single birthday input accepts clear separators and preserves valid lunar dates and exact time", () => {
  for (const value of ["19900517", "1990-05-17", "1990.5.17", "1990/05/17"]) {
    assert.deepEqual(readBirthInput({ birth_date: value, birth_time: "14:30", ...birth }), birth);
  }
  const lunar = { ...birth, calendar: "lunar", month: 2, day: 30, leap_month: true, hour: 0, minute: 0 };
  assert.deepEqual(readBirthInput({ ...lunar, birth_date: "19900230", birth_time: "00:00" }), lunar);
});

test("single birth input refuses missing choices, invented time and impossible solar dates", () => {
  const valid = { ...birth, birth_date: "19900517", birth_time: "14:30" };
  for (const key of ["birth_date", "birth_time", "gender", "calendar"]) assert.throws(() => readBirthInput({ ...valid, [key]: "" }));
  for (const birth_time of ["24:00", "12:", "14:30:00", "00"]) assert.throws(() => readBirthInput({ ...valid, birth_time }));
  assert.throws(() => readBirthInput({ ...valid, birth_date: "19900230" }));
  assert.throws(() => readBirthInput({ ...valid, calendar: "lunar", leap_month: "" }));
});

test("anonymous and unregistered members cannot open personal inputs or request a preview", async () => {
  for (const session of [anonymous, { ...member, requires_birth_registration: true }]) {
    const actual = fixture({ fortuneContext: async () => context(session) });
    await actual.controller.open("daily");
    assert.equal(actual.find("fortune-dialog").open, false);
    assert.equal(actual.calls.protected, 0); assert.equal(actual.calls.preview.length, 0); assert.equal(actual.calls.fortune.length, 0);
    assert.equal(actual.calls.login, session.authenticated ? 0 : 1); assert.equal(actual.calls.registration, session.authenticated ? 1 : 0);
    assert.ok(!actual.document.body.textContent.includes("1990.05.17"));
  }
});

test("an anonymous home session during a pending context opens login and ignores the late profile", async () => {
  let finishContext, contextSignal;
  const actual = fixture({ fortuneContext: async ({ signal }) => {
    contextSignal = signal;
    return new Promise((resolve) => { finishContext = resolve; });
  } });
  const opening = actual.controller.open("daily");
  await until(() => finishContext);
  actual.controller.updateSession(anonymous);
  assert.equal(contextSignal.aborted, true);
  assert.equal(actual.calls.login, 1);
  finishContext(context()); await opening;
  assert.equal(actual.find("fortune-dialog").open, false);
  assert.equal(actual.calls.protected, 0);
  assert.ok(!actual.document.body.textContent.includes("1990.05.17"));
});

test("saved self is the default summary; partner stays an explicit independent choice", async () => {
  const actual = fixture(); await actual.controller.open("ourgrowthluck");
  assert.equal(actual.inside("birth", "fortune-person-select").value, "self");
  assert.equal(actual.inside("partner", "fortune-person-select").value, "");
  assert.match(actual.inside("birth", "fortune-person-summary").textContent, /본인.*1990\.05\.17.*14:30/);
  assert.equal(actual.inside("birth", "fortune-direct-input").hidden, true);
  for (const field of Object.values(actual.fields("birth")).filter((node) => node.tag !== "select" || node.name !== "birth_profile")) assert.equal(field.value, "");
  await actual.submit(); assert.equal(actual.calls.pair.length, 0); assert.match(actual.find("fortune-error").textContent, /상대방/);
  actual.controller.close();
});

test("preview must succeed before one generation; its exact frozen Birth remains displayed while waiting", async () => {
  let resolvePreview, resolveFortune; const order = [];
  const actual = fixture({ calculateSaju: async (value, options) => { order.push("preview"); actual.calls.preview.push({ value, options }); return new Promise((resolve) => { resolvePreview = resolve; }); },
    fortune: async (service, payload, options) => { order.push("fortune"); actual.calls.fortune.push({ service, payload, options }); return new Promise((resolve) => { resolveFortune = resolve; }); } });
  await actual.controller.open("daily"); const pending = actual.submit();
  await until(() => resolvePreview); assert.equal(actual.calls.fortune.length, 0); assert.equal(actual.find("fortune-preview").hidden, true);
  await actual.submit(); assert.equal(actual.calls.preview.length, 1);
  resolvePreview(saju()); await until(() => resolveFortune);
  assert.equal(actual.find("fortune-preview").hidden, false);
  assert.match(actual.find("fortune-preview").textContent, /본인의 만세력.*庚午\(경오\).*오행의 기운.*木 · 나무/);
  const { payload, options } = actual.calls.fortune[0];
  assert.equal(payload.birth, actual.calls.preview[0].value); assert.ok(Object.isFrozen(payload.birth)); assert.ok(Object.isFrozen(payload));
  assert.equal(payload.include_ai, true);
  assert.equal(actual.calls.preview[0].options.serviceId, "daily"); assert.equal(options.ownerId, "owner-a");
  resolveFortune(fortune()); await pending;
  assert.deepEqual(order, ["preview", "fortune"]); assert.equal(actual.calls.fortune.length, 1);
  assert.match(actual.find("fortune-result").textContent, /본인의 운세.*천천히/); actual.controller.close();
});

test("preview failures and invalid real graph data stop generation without inventing a chart", async () => {
  for (const calculateSaju of [async () => { throw new Error("계산을 확인해 주세요."); }, async () => ({ ...saju(), elements: {} })]) {
    const actual = fixture({ calculateSaju }); await actual.controller.open("daily"); await actual.submit();
    assert.equal(actual.calls.fortune.length, 0); assert.equal(actual.find("fortune-preview").hidden, true);
    assert.equal(actual.find("fortune-error").hidden, false); actual.controller.close();
  }
});

test("invalid second chart prevents a paired reading even when the first chart is available", async () => {
  const actual = fixture({ calculateSajuPair: async () => ({ saju: saju(), partner_saju: null }) });
  await actual.controller.open("ourgrowthluck");
  await choose(actual, "partner", profile.id);
  await actual.submit();
  assert.equal(actual.calls.fortune.length, 0);
  assert.equal(actual.find("fortune-preview").children.length, 0);
  assert.equal(actual.find("fortune-error").hidden, false);
  actual.controller.close();
});

test("family aliases remain safe text and paired preview/request use the two independent selections", async () => {
  const unsafe = { ...profile, alias: "<img src=x onerror=bad()>" };
  const actual = fixture({ listProfiles: async () => ({ items: [unsafe] }) });
  await actual.controller.open("ourgrowthluck"); await choose(actual, "birth", unsafe.id); await choose(actual, "partner", "self");
  await actual.submit();
  assert.equal(actual.calls.preview.length, 0); assert.equal(actual.calls.pair.length, 1);
  assert.equal(actual.calls.pair[0].options.serviceId, "ourgrowthluck");
  assert.deepEqual([actual.calls.pair[0].value, actual.calls.pair[0].partner], [profile.birth, birth]);
  const request = actual.calls.fortune[0].payload; assert.deepEqual(request.birth, profile.birth); assert.deepEqual(request.partner, birth);
  assert.ok(actual.find("fortune-result").textContent.includes(unsafe.alias));
  actual.controller.close(); assert.ok(!actual.document.body.textContent.includes(unsafe.alias));
});

test("stored lunar jewelry birth requires explicit verified solar input instead of flipping calendar", async () => {
  const lunar = { ...birth, calendar: "lunar", leap_month: true };
  const actual = fixture({ fortuneContext: async () => context(member, lunar) }); await actual.controller.open("jewelryluck");
  await actual.submit(); assert.equal(actual.calls.preview.length, 0); assert.match(actual.find("fortune-error").textContent, /양력.*직접 입력/);
  await actual.inside("birth", "fortune-direct-toggle").emit("click");
  for (const field of Object.values(actual.fields("birth")).filter((node) => node.name !== "birth_profile")) assert.equal(field.value, "");
  fill(actual, "birth"); await actual.submit(); assert.deepEqual(actual.calls.fortune[0].payload.birth, birth); actual.controller.close();
});

test("closing or changing account during preview discards late data and never starts generation", async () => {
  for (const close of [(actual) => actual.controller.close(), (actual) => actual.controller.updateSession({ ...member, user: { id: "owner-b" } }),
    (actual) => actual.controller.updateSession(anonymous)]) {
    let resolve; const actual = fixture({ calculateSaju: async () => new Promise((done) => { resolve = done; }) });
    await actual.controller.open("daily"); const pending = actual.submit(); await until(() => resolve);
    close(actual); resolve(saju()); await pending;
    assert.equal(actual.calls.fortune.length, 0); assert.equal(actual.find("fortune-dialog").open, false);
    assert.equal(actual.find("fortune-preview").children.length, 0); assert.equal(actual.find("fortune-result").children.length, 0);
    assert.ok(!actual.document.body.textContent.includes("별빛"));
    for (const field of Object.values(actual.fields("birth"))) assert.equal(field.value, "");
  }
});

test("logout during generation clears preview and a late model result cannot restore it", async () => {
  let resolve; const actual = fixture({ fortune: async () => new Promise((done) => { resolve = done; }) });
  await actual.controller.open("daily"); const pending = actual.submit(); await until(() => resolve);
  assert.equal(actual.find("fortune-preview").hidden, false); actual.controller.updateSession(anonymous);
  resolve(fortune()); await pending;
  assert.equal(actual.find("fortune-preview").children.length, 0); assert.equal(actual.find("fortune-result").children.length, 0);
  assert.equal(actual.find("fortune-dialog").open, false);
});

test("fresh owner mismatch blocks preview and generation; a failed generation is never retried", async () => {
  let current = member;
  const transport = createAuthClient({ fetchImpl: async (url, options) => {
    assert.equal(options.method, "GET");
    return response(url.endsWith("/fortune-context") ? context() : url.endsWith("/profiles") ? { items: [profile] } : current);
  } });
  const changed = fixture(transport);
  await changed.controller.open("daily");
  await until(() => changed.inside("birth", "fortune-person-select").children.some(({ value }) => value === profile.id));
  current = { ...member, user: { id: "owner-b" } };
  await changed.submit();
  assert.equal(changed.calls.expired, 1);
  let attempts = 0; const failure = fixture({ fortune: async () => { attempts += 1; throw new Error("잠시 후 다시 확인해 주세요."); } });
  await failure.controller.open("daily"); await failure.submit(); assert.equal(attempts, 1);
  assert.equal(failure.find("fortune-error").hidden, false); assert.equal(failure.find("fortune-preview").hidden, false); failure.controller.close();
});

test("family-list failure leaves self usable and manual retry can recover the saved selections", async () => {
  let attempts = 0; const actual = fixture({ listProfiles: async () => { if (++attempts === 1) throw new Error("통신 오류"); return { items: [profile] }; } });
  await actual.controller.open("daily"); assert.match(actual.inside("birth", "fortune-person-summary").textContent, /본인/);
  assert.equal(actual.find("fortune-profiles-retry").hidden, false);
  await actual.find("fortune-profiles-retry").emit("click"); assert.equal(attempts, 2);
  await choose(actual, "birth", profile.id); await actual.submit(); assert.deepEqual(actual.calls.fortune[0].payload.birth, profile.birth); actual.controller.close();
});

test("late family options preserve direct input, active owner checks and the preview", async () => {
  let finishList, finishReading, readingSignal;
  const actual = fixture({
    listProfiles: async () => new Promise((resolve) => { finishList = resolve; }),
    fortune: async (_service, _payload, { signal }) => {
      readingSignal = signal;
      return new Promise((resolve) => { finishReading = resolve; });
    },
  });
  await actual.controller.open("daily");
  await until(() => finishList);
  assert.equal(actual.inside("birth", "fortune-person-select").disabled, false);
  assert.match(actual.inside("birth", "fortune-person-summary").textContent, /본인/);
  await actual.inside("birth", "fortune-direct-toggle").emit("click");
  fill(actual, "birth", profile.birth);
  const pending = actual.submit();
  await until(() => finishReading);
  const preview = actual.find("fortune-preview").textContent;
  finishList({ items: [profile] });
  await until(() => actual.inside("birth", "fortune-person-select").children.some(({ value }) => value === profile.id));
  assert.equal(actual.inside("birth", "fortune-person-select").value, "manual");
  assert.equal(actual.fields("birth").birth_birth_date.value, "19910517");
  assert.equal(readingSignal.aborted, false);
  assert.equal(actual.find("fortune-preview").textContent, preview);
  assert.equal(actual.find("fortune-progress").hidden, false);
  finishReading(fortune()); await pending;
  assert.match(actual.find("fortune-result").textContent, /직접 입력한 사주의 운세/);
  actual.controller.close();
});

test("a background family owner mismatch closes and cancels the current preview", async () => {
  let failList, finishPreview, previewSignal;
  const actual = fixture({
    listProfiles: async () => new Promise((_resolve, reject) => { failList = reject; }),
    calculateSaju: async (_birth, { signal }) => {
      previewSignal = signal;
      return new Promise((resolve) => { finishPreview = resolve; });
    },
  });
  await actual.controller.open("daily");
  const pending = actual.submit();
  await until(() => finishPreview);
  failList(new AuthApiError("로그인한 회원이 바뀌었어요.", "account_changed", 409));
  await until(() => previewSignal.aborted);
  finishPreview(saju()); await pending;
  assert.equal(actual.find("fortune-dialog").open, false);
  assert.equal(actual.calls.expired, 1);
  assert.equal(actual.calls.fortune.length, 0);
});

test("all menus show one 운세 보기 action and request one preview followed by one AI result", async () => {
  for (const service of SERVICES) {
    const paired = serviceOptions(service).requiresPartner;
    const calls = [];
    const client = createAuthClient({ cryptoImpl: webcrypto, fetchImpl: async (url, options) => {
      const path = new URL(url).pathname;
      calls.push({ path, options });
      if (path.endsWith("/fortune-context")) return response(context());
      if (path.endsWith("/session")) return response(member);
      if (path.endsWith("/profiles")) return response({ items: [profile] });
      if (path.endsWith("/preview-pair")) return response({ saju: saju(), partner_saju: saju() });
      if (path.endsWith("/preview")) return response(saju());
      assert.equal(path, service.path);
      assert.equal(actual.find("fortune-preview").hidden, false);
      assert.equal(actual.find("fortune-preview").children.length, paired ? 2 : 1);
      return response(fortune());
    } });
    const actual = fixture(client);
    const opening = actual.controller.open(service.id);
    assert.equal(actual.find("fortune-dialog").open, true);
    assert.match(actual.find("fortune-progress").textContent, /로그인 상태를 확인/);
    await opening;
    await until(() => actual.inside("birth", "fortune-person-select").children.some(({ value }) => value === profile.id));
    const actions = descendants(actual.find("fortune-form")).filter((element) => element.type === "submit");
    assert.deepEqual(actions.map((element) => element.textContent), ["운세 보기"]);
    if (paired) await choose(actual, "partner", profile.id);
    await actual.submit();
    assert.equal(actual.find("fortune-result").hidden, false);
    const previewPath = paired ? "/v1/saju/preview-pair" : "/v1/saju/preview";
    const session = "/v1/auth/browser/session";
    assert.deepEqual(calls.map(({ path }) => path), ["/v1/auth/browser/me/fortune-context", session, "/v1/auth/browser/me/profiles",
      session, previewPath, session, service.path, session]);
    const posts = calls.filter(({ options }) => options.method === "POST").map(({ options }) => JSON.parse(options.body));
    assert.deepEqual(posts[0], { service_id: service.id, birth, ...(paired ? { partner: profile.birth } : {}) });
    assert.deepEqual(posts[1].birth, birth);
    assert.deepEqual(posts[1].partner, paired ? profile.birth : undefined);
    assert.equal(posts[1].include_ai, true);
    actual.controller.close();
  }
});

test("a context network error keeps personal data empty and offers a truthful manual retry path", async () => {
  const actual = fixture({ fortuneContext: async () => { throw new Error("로그인 서버에 연결하지 못했어요."); } });
  await actual.controller.open("daily");
  assert.equal(actual.calls.expired, 0); assert.equal(actual.calls.protected, 0);
  assert.equal(actual.find("fortune-form").hidden, true); assert.equal(actual.find("fortune-dialog").open, true);
  assert.match(actual.find("fortune-note").textContent, /닫고.*다시 선택/);
  assert.equal(actual.find("fortune-error").hidden, false); actual.controller.close();
});
