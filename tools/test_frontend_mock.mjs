/** CR-048 / T-079: complete mock journeys run without API, database or model calls. */
import assert from "node:assert/strict";
import test from "node:test";
import { createMockAuthClient, MOCK_STORAGE_KEY } from "../front/public/js/mock-client.js";
import { createFrontendClient, frontendDataMode } from "../front/public/js/frontend-client.js";
import { mountMockTools } from "../front/public/js/mock-ui.js";
import { SERVICES, serviceOptions } from "../front/public/js/services.js";
import { renderMemberSaju } from "../front/public/js/saju-view.js";
import { renderFortuneResult } from "../front/public/js/fortune-result.js";

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

// These renderers must remain usable with plain text, even for hostile profile data.
class Element {
  constructor(tag) { this.tag = tag; this.children = []; this.attributes = {}; this.ownText = ""; this.events = new Map(); }
  set textContent(value) { this.ownText = String(value); this.children = []; }
  get textContent() { return this.ownText + this.children.map((child) => child.textContent).join(""); }
  set innerHTML(_value) { throw new Error("Mock values must never be interpreted as HTML"); }
  append(...nodes) { this.children.push(...nodes); }
  prepend(...nodes) { this.children.unshift(...nodes); }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  addEventListener(name, handler) { this.events.set(name, handler); }
  async click() { await this.events.get("click")?.({ preventDefault() {} }); }
}
const documentFixture = () => ({ createElement: (tag) => new Element(tag) });
const descendants = (node) => [node, ...node.children.flatMap(descendants)];
const hasClass = (node, name) => node.className?.split(" ").includes(name);

function fixture() {
  const storage = memoryStorage();
  const client = createMockAuthClient({ storage, delayMs: 0, readingDelayMs: 0 });
  return { storage, client };
}

async function context(client) {
  const value = await client.fortuneContext();
  assert.equal(value.session.authenticated, true);
  assert.ok(value.profile.birth);
  return { ...value, ownerId: value.session.user.id };
}

test("frontend defaults to samples and selects API mode only when explicitly configured", async () => {
  for (const value of [undefined, "", "mock", "API", "unknown"]) assert.equal(frontendDataMode(value), "mock");
  assert.equal(frontendDataMode("api"), "api");
  const client = createFrontendClient({ storage: memoryStorage(), delayMs: 0, readingDelayMs: 0 });
  assert.equal(client.isMock, true);
  assert.equal((await client.session()).authenticated, true);
});

test("sample toolbar opens login, registration and chart pages without OAuth destinations", async () => {
  const { client } = fixture();
  const document = documentFixture();
  const container = document.createElement("div");
  const navigations = []; let opened = 0;
  const auth = { ready: Promise.resolve(), async open() { opened += 1; } };
  const location = { pathname: "/my-saju.html", hash: "", assign: (url) => navigations.push(url) };
  assert.equal(mountMockTools({ client: { isMock: false }, auth, container, document, location }), undefined);
  assert.equal(container.children.length, 0);
  const panel = mountMockTools({ client, auth, container, document, location });
  assert.equal(container.children[0], panel);
  const find = (text) => descendants(panel).find((node) => ["a", "button"].includes(node.tag) && node.textContent === text);
  await find("로그인 화면").click(); assert.equal(opened, 1);
  await find("빈 등록 화면").click();
  assert.equal(navigations.at(-1), "/my-saju.html");
  assert.equal((await client.memberOverview()).profile.birth, null);
  await find("샘플 복원").click();
  assert.ok((await client.memberOverview()).profile.birth);
  await client.logout((await client.session()).csrf_token);
  await find("사주·오행").click();
  assert.equal((await client.session()).authenticated, true);
  assert.equal(navigations.at(-1), "/my-saju.html");
  assert.ok(navigations.every((url) => url.startsWith("/") && !url.startsWith("//")));
});

test("mock defaults provide a fictional registered member, all login choices and family profiles", async () => {
  const { client } = fixture();
  const current = await context(client);
  assert.match(current.session.user.nickname, /샘플|모의|예시/);
  assert.equal(current.session.requires_birth_registration, false);
  const providers = await client.providers();
  assert.deepEqual(providers.map((item) => item.provider).sort(), ["google", "kakao", "naver"]);
  assert.ok(providers.every((item) => item.configured));
  const family = await client.listProfiles({ ownerId: current.ownerId });
  assert.ok(family.items.length >= 2);
  for (const person of family.items) {
    assert.ok(person.id && person.relation_text && person.birth);
    assert.deepEqual(await client.getProfile(person.id, { ownerId: current.ownerId }), person);
    const chart = await client.getProfileSaju(person.id, { ownerId: current.ownerId });
    assert.doesNotThrow(() => renderMemberSaju(chart, documentFixture()));
  }
});

test("all fifteen mock readings display complete preview, prose and result details with fetch unavailable", async (t) => {
  const realFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = () => { requests += 1; throw new Error("Mock mode must never contact an API"); };
  t.after(() => { globalThis.fetch = realFetch; });
  const { client } = fixture();
  const { ownerId, profile } = await context(client);
  const family = (await client.listProfiles({ ownerId })).items;
  assert.equal(SERVICES.length, 15);
  const summaries = new Set();
  for (const service of SERVICES) {
    let previews = 0;
    const paired = serviceOptions(service).requiresPartner;
    const payload = { birth: profile.birth, target_date: service.id === "yearly" ? "2027-01-01" : "2026-12-10", include_ai: true,
      ...(paired ? { partner: family[0].birth } : {}) };
    const result = await client.readFortune(service, payload, { ownerId, onPreview(preview) {
      previews += 1;
      for (const chart of [preview.saju, ...(paired ? [preview.partner_saju] : [])]) {
        const rendered = renderMemberSaju(chart, documentFixture());
        assert.equal(descendants(rendered).filter((node) => hasClass(node, "member-pillar-value")).length, 4);
        assert.equal(descendants(rendered).filter((node) => hasClass(node, "member-element-row")).length, 5);
        assert.ok(!rendered.textContent.includes("undefined"));
        assert.ok(!JSON.stringify(chart.elements).includes("NaN"));
      }
    } });
    assert.equal(previews, 1, `${service.id} preview happens exactly once`);
    assert.ok(result.content.trim());
    assert.ok(result.interpretation.summary.trim());
    summaries.add(result.interpretation.summary);
    assert.ok(result.interpretation.sections.length >= 2);
    assert.ok(result.interpretation.sections.every((section) => typeof section.topic === "string" && section.topic.trim()));
    assert.ok(result.interpretation.encouragement.message.trim());
    assert.ok(result.interpretation.encouragement.alternative.trim());
    const rendered = renderFortuneResult(result, service, documentFixture());
    assert.ok(rendered.textContent.includes(service.name));
    assert.ok(rendered.textContent.includes(result.interpretation.summary));
    assert.ok(rendered.textContent.includes("마음에 전하는 한마디"));
    assert.equal(descendants(rendered).filter((node) => hasClass(node, "reading-section")).length, result.interpretation.sections.length);
    assert.ok(!rendered.textContent.includes("undefined"));
    assert.ok(!rendered.textContent.includes("NaN"));
    if (paired) assert.ok(result.result.partner_saju);
    if (service.id === "yearly") assert.ok(!result.result.scores?.length);
    if (["flowerluck", "jewelryluck", "biorhythm", "ddiluck"].includes(service.id)) assert.ok(result.result.calculations.length);
  }
  assert.equal(summaries.size, 15, "each service has its own sample content");
  assert.equal(requests, 0);
});

test("edited self and added family profiles survive page client recreation without changing the samples", async () => {
  const { client, storage } = fixture();
  const { ownerId, profile } = await context(client);
  const editedBirth = { ...profile.birth, day: 19, hour: 9, minute: 25 };
  const savedSelf = await client.saveBirth(editedBirth, { ownerId });
  assert.deepEqual(savedSelf.birth, editedBirth);
  const created = await client.createProfile({ relation_text: "친구", alias: "화면 확인용", birth: { ...editedBirth, year: 1994 } }, { ownerId });
  const edited = await client.updateProfile(created.id, { relation_text: "동료", alias: "모의 동료", birth: { ...created.birth, minute: 40 } }, { ownerId });
  assert.equal(edited.id, created.id);
  const reloaded = createMockAuthClient({ storage, delayMs: 0, readingDelayMs: 0 });
  assert.deepEqual((await reloaded.getBirth({ ownerId })).birth, editedBirth);
  assert.deepEqual(await reloaded.getProfile(created.id, { ownerId }), edited);
  assert.deepEqual((await reloaded.fortuneContext()).profile.birth, editedBirth);
  const chart = await reloaded.getProfileSaju(created.id, { ownerId });
  assert.doesNotThrow(() => renderMemberSaju(chart, documentFixture()));
  const independent = fixture().client;
  assert.deepEqual((await independent.getBirth()).birth, profile.birth);
});

test("mock renderers treat arbitrary sample text as literal content", () => {
  const malicious = '<img src=x onerror="alert(1)">';
  const result = { content: malicious, interpretation: { summary: malicious, sections: [{ topic: malicious, text: malicious }],
    practical_advice: [malicious], encouragement: { message: malicious, alternative: malicious } },
    result: { calculations: [{ topic: malicious, values: { description: malicious } }] } };
  const rendered = renderFortuneResult(result, SERVICES[0], documentFixture());
  assert.ok(rendered.textContent.includes(malicious));
  assert.equal(descendants(rendered).filter((node) => ["img", "script", "iframe"].includes(node.tag)).length, 0);
});

test("mock logout, provider login and blank registration are reversible page states", async () => {
  const { client, storage } = fixture();
  await client.logout((await client.session()).csrf_token);
  assert.equal((await client.session()).authenticated, false);
  assert.equal((await createMockAuthClient({ storage, delayMs: 0, readingDelayMs: 0 }).session()).authenticated, false);
  for (const provider of ["kakao", "google", "naver"]) {
    await client.login(provider);
    assert.equal((await client.session()).authenticated, true);
    await client.logout((await client.session()).csrf_token);
  }
  await assert.rejects(client.login("unknown-provider"));
  await client.reset({ registered: false });
  const empty = await client.memberOverview();
  assert.equal(empty.session.authenticated, true);
  assert.equal(empty.session.requires_birth_registration, true);
  assert.equal(empty.profile.birth, null);
  assert.equal(empty.saju, null);
  const sampleBirth = (await fixture().client.getBirth()).birth;
  await client.saveBirth(sampleBirth, { ownerId: empty.session.user.id });
  assert.equal((await client.session()).requires_birth_registration, false);
  const chart = await client.getSaju({ ownerId: empty.session.user.id });
  assert.doesNotThrow(() => renderMemberSaju(chart, documentFixture()));
});

test("reset restores fictional defaults without retaining previous editor values", async () => {
  const { client } = fixture();
  const initial = await context(client);
  const initialFamily = await client.listProfiles({ ownerId: initial.ownerId });
  await client.saveBirth({ ...initial.profile.birth, year: 1995, day: 11 }, { ownerId: initial.ownerId });
  await client.createProfile({ relation_text: "지인", alias: "임시 수정값", birth: initial.profile.birth }, { ownerId: initial.ownerId });
  await client.reset();
  assert.deepEqual((await client.fortuneContext()).profile.birth, initial.profile.birth);
  assert.equal((await client.listProfiles()).items.length, initialFamily.items.length);
  assert.equal(JSON.stringify(await client.memberOverview()).includes("임시 수정값"), false);
});

test("cancelled mock previews cannot produce readings and a wrong owner cannot write or calculate", async () => {
  const { client } = fixture();
  const { ownerId, profile } = await context(client);
  const cancelled = new AbortController(); cancelled.abort();
  await assert.rejects(client.memberOverview({ signal: cancelled.signal }), { name: "AbortError" });
  await assert.rejects(client.saveBirth(profile.birth, { ownerId: "another-owner" }), { code: "account_changed" });
  await assert.rejects(client.calculateSaju(profile.birth, { ownerId: "another-owner", serviceId: "daily" }), { code: "account_changed" });
  const controller = new AbortController();
  let previews = 0;
  await assert.rejects(client.readFortune(SERVICES[0], { birth: profile.birth, target_date: "2026-12-10", include_ai: true }, {
    ownerId, signal: controller.signal, onPreview() { previews += 1; controller.abort(); },
  }), { name: "AbortError" });
  assert.equal(previews, 1);
  assert.deepEqual((await client.getBirth({ ownerId })).birth, profile.birth);
});

test("returned sample values are copies and do not mutate the stored page state", async () => {
  const { client } = fixture();
  const initial = await context(client);
  const expected = structuredClone(initial.profile.birth);
  initial.profile.birth.year = 1901;
  assert.deepEqual((await client.getBirth()).birth, expected);
  const overview = await client.memberOverview();
  overview.saju.elements.목 = 999;
  assert.notEqual((await client.getSaju()).elements.목, 999);
});

test("resetting the login state during preview rejects the late sample reading", async () => {
  const { client } = fixture();
  const { ownerId, profile } = await context(client);
  await assert.rejects(client.readFortune(SERVICES[0], { birth: profile.birth, target_date: "2026-12-10" }, {
    ownerId, onPreview() { client.reset({ authenticated: false }); },
  }), { status: 401 });
  assert.equal((await client.session()).authenticated, false);
});

test("corrupt stored samples recover to a complete fictional dataset", async () => {
  for (const raw of ["invalid JSON", JSON.stringify({ version: 1, authenticated: true, birth: {}, profiles: [] })]) {
    const storage = memoryStorage(); storage.setItem(MOCK_STORAGE_KEY, raw);
    const client = createMockAuthClient({ storage, delayMs: 0, readingDelayMs: 0 });
    const current = await context(client);
    assert.equal(current.session.requires_birth_registration, false);
    assert.ok((await client.listProfiles()).items.length >= 2);
  }
});

test("unavailable browser storage still permits the complete in-memory sample flow", async () => {
  const unavailable = { getItem() { throw new Error("blocked storage"); }, setItem() { throw new Error("blocked storage"); } };
  const client = createMockAuthClient({ storage: unavailable, delayMs: 0, readingDelayMs: 0 });
  const { ownerId, profile } = await context(client);
  const birth = { ...profile.birth, hour: 10 };
  await client.saveBirth(birth, { ownerId });
  assert.deepEqual((await client.getBirth({ ownerId })).birth, birth);
});

test("storage quota failures preserve edits across clients without leaking into another storage", async () => {
  const quotaLimited = { getItem() { return null; }, setItem() { throw new Error("quota exhausted"); } };
  const first = createMockAuthClient({ storage: quotaLimited, delayMs: 0, readingDelayMs: 0 });
  const original = await context(first);
  const edited = { ...original.profile.birth, hour: 4, minute: 15 };
  await first.saveBirth(edited, { ownerId: original.ownerId });
  const second = createMockAuthClient({ storage: quotaLimited, delayMs: 0, readingDelayMs: 0 });
  assert.deepEqual((await second.getBirth()).birth, edited);
  assert.deepEqual((await fixture().client.getBirth()).birth, original.profile.birth);
});

