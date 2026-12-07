/** CR-035 / T-058: owner registration, private data cleanup and safe renewal. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, webcrypto } from "node:crypto";
import { existsSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { AuthApiError, createAuthClient, startFrontend } from "../front/public/js/auth-api.js";
import { createMemberBirthForm, readMemberBirth } from "../front/public/js/member-form.js";
import { createMemberPage, renderMemberSaju } from "../front/public/js/my-saju.js";

const proofA = "a".repeat(64), proofB = "b".repeat(64);
const anonymous = { authenticated: false, user: null, csrf_token: null, refresh_available: false, requires_birth_registration: false };
const member = { authenticated: true, user: { id: "owner-a", nickname: "회원" }, csrf_token: proofB, refresh_available: true, requires_birth_registration: true };
const renewable = { ...anonymous, csrf_token: proofA, refresh_available: true };
const birth = { year: 1990, month: 5, day: 17, hour: 0, minute: 0, gender: "male", calendar: "solar", leap_month: false };
const response = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data });
const saju = () => ({ solar_birth: "1990-05-17T00:00:00+09:00", lunar_birth: { year: 1990, month: 4, day: 23, leap_month: false },
  pillars: Object.fromEntries(["year", "month", "day", "hour"].map((key) => [key, { hangul: "경오", hanja: "庚午" }])),
  day_master: "壬", elements: { 목: 0, 화: 3, 토: 0, 금: 4, 수: 1 }, solar_term_window: {} });

function locks() {
  let pending = Promise.resolve();
  return { request(name, options, work) {
    assert.equal(name, "woonari-auth-refresh"); assert.equal(options.mode, "exclusive");
    const result = pending.then(work); pending = result.catch(() => {}); return result;
  } };
}

test("www canonicalization happens before any page/auth initialization", () => {
  let apiCalls = 0, destination;
  const location = { hostname: "www.woonari.com", pathname: "/my-saju.html", search: "?login=success", hash: "#profile",
    replace: (value) => { destination = value; } };
  assert.equal(startFrontend(location, () => { apiCalls += 1; }), false);
  assert.equal(apiCalls, 0);
  assert.equal(destination, "https://woonari.com/my-saju.html?login=success#profile");
  assert.equal(startFrontend({ hostname: "localhost" }, () => { apiCalls += 1; }), true);
  assert.equal(apiCalls, 1);
});

test("expired access renews once with a fresh proof read inside the shared lock", async () => {
  let valid = false, refreshes = 0;
  const client = createAuthClient({ locks: locks(), cryptoImpl: webcrypto, fetchImpl: async (url, options) => {
    if (url.endsWith("/session")) return response(valid ? member : renewable);
    assert.ok(url.endsWith("/refresh")); refreshes += 1;
    assert.equal(options.body, "{}"); assert.equal(options.headers["X-Woonari-CSRF"], proofA);
    assert.equal(options.headers["x-amz-content-sha256"], createHash("sha256").update("{}").digest("hex"));
    valid = true; return response(member);
  } });
  const results = await Promise.all([client.session(), client.session(), client.session()]);
  assert.ok(results.every((value) => value.authenticated));
  assert.equal(refreshes, 1);
});

test("independent tabs sharing Web Locks do not replay a rotated refresh cookie", async () => {
  const tabA = await import("../front/public/js/auth-api.js?member-test-tab=a");
  const tabB = await import("../front/public/js/auth-api.js?member-test-tab=b");
  let valid = false, refreshes = 0;
  const sharedLocks = locks();
  const fetchImpl = async (url) => {
    if (url.endsWith("/session")) return response(valid ? member : renewable);
    refreshes += 1; valid = true; return response(member);
  };
  const [a, b] = await Promise.all([tabA.createAuthClient({ locks: sharedLocks, fetchImpl, cryptoImpl: webcrypto }).session(),
    tabB.createAuthClient({ locks: sharedLocks, fetchImpl, cryptoImpl: webcrypto }).session()]);
  assert.equal(a.authenticated, true); assert.equal(b.authenticated, true); assert.equal(refreshes, 1);
});

test("without Web Locks renewal stops safely and a valid access session still works", async () => {
  let posts = 0;
  const client = createAuthClient({ locks: null, fetchImpl: async (_url, options) => { if (options.method === "POST") posts += 1; return response(renewable); } });
  await assert.rejects(client.session(), { code: "auth_refresh_unavailable" });
  assert.equal(posts, 0);
  assert.equal((await createAuthClient({ locks: null, fetchImpl: async () => response(member) }).session()).authenticated, true);
});

test("uncertain refresh transport failures never trigger an automatic second POST", async () => {
  let committed = false, posts = 0;
  const client = createAuthClient({ locks: locks(), cryptoImpl: webcrypto, fetchImpl: async (url) => {
    if (url.endsWith("/session")) return response(committed ? member : renewable);
    posts += 1; committed = true; throw new TypeError("network unavailable");
  } });
  await assert.rejects(client.session(), { code: "auth_unavailable" });
  assert.equal(posts, 1);
  assert.equal((await client.session()).authenticated, true);
  assert.equal(posts, 1);
});

test("owner changes stop the first personal-data write before sending a birth payload", async () => {
  let writes = 0;
  const client = createAuthClient({ locks: locks(), cryptoImpl: webcrypto, fetchImpl: async (_url, options) => {
    if (options.method === "PUT") writes += 1;
    return response({ ...member, user: { id: "owner-b", nickname: "다른 회원" } });
  } });
  await assert.rejects(client.saveBirth(birth, { ownerId: "owner-a" }), { code: "account_changed" });
  assert.equal(writes, 0);
});

test("birth PUT unauthorized is not replayed after recovery; saving again needs explicit action", async () => {
  let phase = 0, writes = 0, refreshes = 0;
  const client = createAuthClient({ locks: locks(), cryptoImpl: webcrypto, fetchImpl: async (url, options) => {
    if (url.endsWith("/session")) return response(phase === 1 ? renewable : member);
    if (url.endsWith("/refresh")) { refreshes += 1; phase = 2; return response(member); }
    writes += 1;
    if (writes === 1) { phase = 1; return response({ error: { code: "unauthorized" } }, 401); }
    assert.deepEqual(JSON.parse(options.body), birth);
    return response({ birth, updated_at: 1 });
  } });
  await assert.rejects(client.saveBirth(birth, { ownerId: "owner-a" }), { code: "save_confirmation_required" });
  assert.equal(writes, 1); assert.equal(refreshes, 1);
  assert.deepEqual((await client.saveBirth(birth, { ownerId: "owner-a" })).birth, birth);
  assert.equal(writes, 2);
});

test("birth writes never replay CSRF rejection or ambiguous transport failures", async () => {
  for (const kind of ["csrf", "network"]) {
    let writes = 0;
    const client = createAuthClient({ locks: locks(), cryptoImpl: webcrypto, fetchImpl: async (url) => {
      if (url.endsWith("/session")) return response(member);
      writes += 1;
      if (kind === "network") throw new TypeError("unknown commit");
      return response({ error: { code: "csrf_invalid" } }, 403);
    } });
    await assert.rejects(client.saveBirth(birth, { ownerId: "owner-a" }));
    assert.equal(writes, 1);
  }
});

test("birth input requires explicit time, gender, calendar and lunar month choice", () => {
  assert.deepEqual(readMemberBirth(birth), birth);
  for (const key of ["year", "hour", "minute", "gender", "calendar"]) assert.throws(() => readMemberBirth({ ...birth, [key]: "" }));
  assert.throws(() => readMemberBirth({ ...birth, month: 2, day: 30 }));
  assert.throws(() => readMemberBirth({ ...birth, calendar: "lunar", leap_month: "" }));
  assert.throws(() => readMemberBirth({ ...birth, calendar: "lunar", day: 31 }));
  const lunar = { ...birth, year: 2023, month: 2, day: 29, calendar: "lunar", leap_month: true };
  assert.deepEqual(readMemberBirth(lunar), lunar);
});

class Element {
  constructor(tag, document) { this.tag = tag; this.document = document; this.children = []; this.attributes = {}; this.events = new Map();
    this.ownText = ""; this.value = ""; this.hidden = false; this.disabled = false; document.elements.push(this); }
  set textContent(value) { this.ownText = String(value); this.children = []; }
  get textContent() { return this.ownText + this.children.map((child) => child.textContent).join(""); }
  set innerHTML(_value) { throw new Error("Private member values cannot become executable HTML"); }
  append(...children) { for (const child of children) { child.parent = this; this.children.push(child); } }
  replaceChildren(...children) { this.children = []; this.ownText = ""; this.append(...children); }
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(name, handler) { this.events.set(name, [...(this.events.get(name) || []), handler]); }
  async emit(name) { for (const handler of this.events.get(name) || []) await handler({ preventDefault() {} }); }
  focus() { this.document.activeElement = this; }
}
function documentFixture() { return { elements: [], createElement(tag) { return new Element(tag, this); } }; }
const hasClass = (element, name) => element.className?.split(" ").includes(name);
const byClass = (document, name) => document.elements.find((element) => hasClass(element, name));
function descendants(element) { return element.children.flatMap((child) => [child, ...descendants(child)]); }
function elementRows(document) {
  return document.elements.filter((element) => hasClass(element, "member-element-row"));
}
function accessiblePercent(row) {
  const description = descendants(row).find((element) => hasClass(element, "visually-hidden"));
  assert.ok(description, "Every element proportion needs a readable text alternative");
  const match = description.textContent.match(/([\d.]+)%/);
  assert.ok(match, "The text alternative includes the actual percentage");
  return Number(match[1]);
}
function view(client = {}) {
  const document = documentFixture(), container = document.createElement("main");
  const api = { getBirth: async () => ({ birth: null, updated_at: null }), getSaju: async () => saju(),
    saveBirth: async (value) => ({ birth: value, updated_at: 1 }), session: async () => member, ...client };
  const page = createMemberPage({ container, document, client: api });
  return { page, document, container, find: (name) => document.elements.find((element) => element.className?.split(" ").includes(name)),
    fields: () => Object.fromEntries(document.elements.filter((element) => element.name).map((element) => [element.name, element])) };
}

test("new member form starts fully blank without invented birthday, time or gender", () => {
  const document = documentFixture(), form = createMemberBirthForm(document);
  for (const input of document.elements.filter((element) => element.name)) assert.equal(input.value, "");
  assert.throws(() => form.read());
  const lunar = { ...birth, calendar: "lunar", leap_month: true };
  form.fill(lunar); assert.deepEqual(form.read(), lunar);
  form.fill(null); for (const input of document.elements.filter((element) => element.name)) assert.equal(input.value, "");
});

test("missing owner profile requires blank registration and only a successful save displays Manse", async () => {
  let saved, sajuCalls = 0;
  const actual = view({ saveBirth: async (value, options) => { saved = { value, options }; return { birth: value, updated_at: 1 }; },
    getSaju: async () => { sajuCalls += 1; return saju(); } });
  await actual.page.updateSession(member);
  assert.equal(actual.find("member-editor").hidden, false);
  assert.equal(actual.find("member-required").hidden, false);
  assert.equal(actual.find("member-home-link").hidden, true);
  assert.equal(sajuCalls, 0);
  for (const [key, value] of Object.entries(birth)) actual.fields()[key].value = String(value);
  await actual.find("member-birth-form").emit("submit");
  assert.deepEqual(saved.value, birth); assert.equal(saved.options.ownerId, "owner-a");
  assert.equal(sajuCalls, 1); assert.equal(actual.find("member-home-link").hidden, false);
  assert.ok(actual.find("member-manse").textContent.includes("내 만세력"));
});

test("logout and account switch immediately clear birth form and prior Manse values", async () => {
  let stored = birth;
  const actual = view({ getBirth: async () => ({ birth: stored, updated_at: 1 }) });
  await actual.page.updateSession(member);
  assert.equal(actual.fields().year.value, "1990");
  await actual.page.updateSession(anonymous);
  assert.equal(actual.fields().year.value, ""); assert.equal(actual.find("member-manse").children.length, 0);
  assert.equal(actual.find("member-guest").hidden, false);
  stored = null;
  const changing = actual.page.updateSession({ ...member, user: { id: "owner-b", nickname: "새 회원" } });
  assert.equal(actual.fields().year.value, ""); assert.equal(actual.find("member-manse").children.length, 0);
  await changing; assert.equal(actual.find("member-required").hidden, false);
});

test("a late Manse response cannot reinsert private data after logout", async () => {
  let finish;
  const actual = view({ getBirth: async () => ({ birth, updated_at: 1 }), getSaju: async () => new Promise((resolve) => { finish = resolve; }) });
  const loading = actual.page.updateSession(member);
  for (let index = 0; index < 5 && !finish; index += 1) await Promise.resolve();
  assert.equal(typeof finish, "function");
  await actual.page.updateSession(anonymous);
  finish(saju()); await loading;
  assert.equal(actual.fields().year.value, ""); assert.equal(actual.find("member-manse").children.length, 0);
});

test("save failures do not fabricate a saved profile or Manse and account switches discard the form", async () => {
  for (const code of ["auth_unavailable", "account_changed"]) {
    let calls = 0;
    const actual = view({ saveBirth: async () => { calls += 1; throw new AuthApiError("확인해 주세요.", code, code === "account_changed" ? 409 : 503); } });
    await actual.page.updateSession(member);
    for (const [key, value] of Object.entries(birth)) actual.fields()[key].value = String(value);
    await actual.find("member-birth-form").emit("submit");
    assert.equal(calls, 1); assert.equal(actual.find("member-manse").children.length, 0);
    assert.equal(actual.find("member-home-link").hidden, true);
    assert.equal(actual.find("member-error").hidden, false);
    if (code === "account_changed") assert.equal(actual.fields().year.value, "");
  }
});

test("Manse displays only real calculated values safely, including zero counts", () => {
  const document = documentFixture(), data = saju();
  data.pillars.year.hangul = '<img src=x onerror="bad()">';
  data.pillars.month.hanja = '<script>bad()</script>';
  const result = renderMemberSaju(data, document);
  assert.ok(result.textContent.includes(data.pillars.year.hangul));
  assert.ok(result.textContent.includes(data.pillars.month.hanja));
  assert.ok(byClass(document, "member-elements-donut").attributes["aria-label"].includes("목 · 나무 0개 (0%)"));
  assert.equal(document.elements.some((element) => ["script", "img", "iframe"].includes(element.tag)), false);
  assert.equal(document.elements.some((element) => hasClass(element, "member-manse-details")), false);
  assert.throws(() => renderMemberSaju({ message: "not a calculation" }, document));
});

test("each pillar shows its supplied Hanja and Hangul together once without duplicate details", () => {
  const document = documentFixture(), data = saju();
  const values = [["甲子", "갑자"], ["乙丑", "을축"], ["丙寅", "병인"], ["丁卯", "정묘"]];
  for (const [index, key] of ["year", "month", "day", "hour"].entries()) {
    data.pillars[key] = { hanja: values[index][0], hangul: values[index][1] };
  }
  const card = renderMemberSaju(data, document);
  const pillars = byClass(document, "member-pillars");
  assert.deepEqual(pillars.children.map((item) => item.children[1].textContent),
    values.map(([hanja, hangul]) => `${hanja}(${hangul})`));
  for (const [hanja] of values) assert.equal(card.textContent.split(hanja).length - 1, 1);
  assert.equal(byClass(document, "member-day-master").textContent, "일간 壬(임)");
  assert.equal(byClass(document, "member-small-title").textContent, "오행의 기운");
});

test("element graph proportions use the supplied totals and zero never receives a positive segment", () => {
  const document = documentFixture(), data = saju();
  data.elements = { 목: 5, 화: 1, 토: 1, 금: 0, 수: 1 };
  renderMemberSaju(data, document);
  const rows = elementRows(document);
  assert.deepEqual(rows.map((row) => row.attributes["data-element"]), ["목", "화", "토", "금", "수"]);
  assert.deepEqual(rows.map(accessiblePercent), [62.5, 12.5, 12.5, 0, 12.5]);
  assert.equal(rows.reduce((total, row) => total + accessiblePercent(row), 0), 100);
  const zero = rows.find((row) => row.attributes["data-element"] === "금");
  assert.ok(descendants(zero).some((element) => hasClass(element, "member-element-empty") && element.textContent === "포함 없음"));
  const fill = descendants(zero).find((element) => hasClass(element, "member-element-fill"));
  assert.match(fill.attributes.style, /width:\s*0%/);
  const donut = byClass(document, "member-elements-donut");
  assert.equal(donut.attributes.role, "img");
  assert.ok(donut.attributes["aria-label"].includes("목 · 나무 5개 (62.5%)"));
  // Read the actual geometry, without fixing colors or cosmetic layout rules.
  const segments = [...donut.attributes.style.matchAll(/([\d.]+)%\s+([\d.]+)%/g)]
    .map((match) => [Number(match[1]), Number(match[2])]);
  assert.deepEqual(segments, [[0, 62.5], [62.5, 75], [75, 87.5], [87.5, 100]]);
  assert.ok(segments.every(([start, end]) => end > start));
});

test("an all-zero element graph stays explicit and finite without inventing proportions", () => {
  const document = documentFixture(), data = saju();
  data.elements = { 목: 0, 화: 0, 토: 0, 금: 0, 수: 0 };
  const card = renderMemberSaju(data, document);
  assert.deepEqual(elementRows(document).map(accessiblePercent), [0, 0, 0, 0, 0]);
  const donut = byClass(document, "member-elements-donut");
  assert.ok(donut.attributes["aria-label"].includes("표시할 기운이 없어요"));
  assert.doesNotMatch(card.textContent + JSON.stringify(document.elements.map((element) => element.attributes)), /NaN|Infinity/);
  assert.equal([...donut.attributes.style.matchAll(/([\d.]+)%\s+([\d.]+)%/g)].length, 0);
});

test("missing pillar text or invalid counts are rejected before drawing a misleading chart", () => {
  for (const alter of [
    (data) => { delete data.pillars.year.hanja; },
    (data) => { data.pillars.month.hangul = ""; },
    (data) => { delete data.elements.목; },
    (data) => { data.elements.수 = -1; },
    (data) => { data.elements.금 = 0.5; },
    (data) => { data.elements.화 = Number.MAX_SAFE_INTEGER; },
  ]) {
    const document = documentFixture(), data = saju();
    alter(data);
    assert.throws(() => renderMemberSaju(data, document), { code: "invalid_member_result" });
    assert.equal(document.elements.length, 0);
  }
});

test("member Manse renders the real Python public serializer contract without guessed field names", () => {
  const localPython = fileURLToPath(new URL("../python_api/.venv/bin/python", import.meta.url));
  const python = process.env.WOONARI_TEST_PYTHON || (existsSync(localPython) ? localPython : "python3");
  const pythonApi = fileURLToPath(new URL("../python_api/", import.meta.url));
  const program = String.raw`
import json
import socket
import sys

def forbid_network(*_args, **_kwargs):
    raise AssertionError("The public Saju contract test must remain offline")

socket.socket.connect = forbid_network
socket.socket.connect_ex = forbid_network
socket.getaddrinfo = forbid_network
sys.path.insert(0, sys.argv[1])
from app.calendar import calculate_saju
from app.manse_store import ManseStore, configure_manse_store
from app.models import Birth
from app.public_results import saju_result

# Use only the bundled read-only SQLite data; no Settings, dotenv or AWS client.
configure_manse_store(ManseStore)
birth = Birth.model_validate(json.load(sys.stdin))
print(saju_result(calculate_saju(birth)).model_dump_json())
`;
  const data = JSON.parse(execFileSync(python, ["-I", "-B", "-c", program, pythonApi], {
    input: JSON.stringify(birth), encoding: "utf8", timeout: 15000,
    env: { PATH: process.env.PATH || "/usr/bin:/bin" },
  }));
  const document = documentFixture();
  const card = renderMemberSaju(data, document);
  assert.deepEqual(Object.keys(data.elements), ["목", "화", "토", "금", "수"]);
  const rows = elementRows(document);
  assert.deepEqual(rows.map((row) => row.attributes["data-element"]), Object.keys(data.elements));
  const total = Object.values(data.elements).reduce((sum, count) => sum + count, 0);
  assert.deepEqual(rows.map(accessiblePercent), Object.values(data.elements).map((count) => count / total * 100));
  const donutDescription = byClass(document, "member-elements-donut").attributes["aria-label"];
  assert.ok(donutDescription.includes("목 · 나무 0개 (0%)") && donutDescription.includes("토 · 흙 0개 (0%)"));
  const pillars = byClass(document, "member-pillars");
  assert.deepEqual(pillars.children.map((item) => item.children[1].textContent),
    ["year", "month", "day", "hour"].map((key) => `${data.pillars[key].hanja}(${data.pillars[key].hangul})`));
  assert.ok(card.textContent.includes(`음력 ${data.lunar_birth.year}년 ${data.lunar_birth.month}월 ${data.lunar_birth.day}일`));
});

test("member Manse rejects the old fabricated English element shape instead of inventing counts", () => {
  const data = { ...saju(), elements: { wood: 0, fire: 3, earth: 0, metal: 4, water: 1 } };
  const document = documentFixture();
  assert.throws(() => renderMemberSaju(data, document), { code: "invalid_member_result" });
  assert.equal(document.elements.length, 0);
});
