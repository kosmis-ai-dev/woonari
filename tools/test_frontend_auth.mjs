/** CR-032 / T-053: cookie-based login preparation; no real login or network. */
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { AuthApiError, browserLoginUrl, consumeLoginOutcome, createAuthClient, readProviders, readSession } from "../front/public/js/auth-api.js";
import { createAuthUI } from "../front/public/js/auth-ui.js";

const CSRF = "a".repeat(64);
const anonymous = { authenticated: false, user: null, csrf_token: null, refresh_available: false, requires_birth_registration: false };
const member = { authenticated: true, user: { id: "owner-a", nickname: "운아리" }, csrf_token: CSRF, refresh_available: true, requires_birth_registration: false };
const response = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data });
const providerData = (configured = false) => ({ items: ["kakao", "google", "naver"].map((provider) => ({
  provider, name: provider, configured, login_path: `/v1/auth/browser/${provider}/login`,
})) });

test("provider destinations are exact known relative paths, including disabled entries", () => {
  assert.deepEqual(readProviders(providerData()).map((item) => item.name), ["카카오", "구글", "네이버"]);
  assert.ok(readProviders({ items: [] }).every((item) => item.configured === false));
  for (const invalid of [
    { items: [{ provider: "another", configured: true, login_path: "/outside" }] },
    { items: [providerData().items[0], providerData().items[0]] },
    { items: [{ ...providerData().items[0], login_path: "https://outside.invalid/login" }] },
    { items: [{ ...providerData().items[0], login_path: "/v1/auth/browser/kakao/login?redirect=bad" }] },
  ]) assert.throws(() => readProviders(invalid), AuthApiError);
  const url = new URL(browserLoginUrl("kakao", "/v1/auth/browser/kakao/login", "https://woonari.com"));
  assert.equal(url.origin, "https://api.woonari.com");
  assert.equal(url.searchParams.get("frontend_origin"), "https://woonari.com");
  assert.throws(() => browserLoginUrl("kakao", "/v1/auth/browser/kakao/login", "https://woonari.com.outside.invalid"));
  assert.throws(() => browserLoginUrl("kakao", "//outside.invalid/login", "https://woonari.com"));
});

test("session state keeps nickname and an in-memory owner guard, without email or tokens", () => {
  const actual = readSession({ ...member, user: { nickname: "  별빛  ", id: "private-user-id", email: "private-address", access_token: "not-for-browser" } });
  assert.deepEqual(actual, { ...member, user: { id: "private-user-id", nickname: "별빛" } });
  assert.deepEqual(readSession(anonymous), anonymous);
  assert.equal(readSession({ ...member, user: { id: "owner-a", nickname: null } }).user.nickname, "회원");
  for (const value of [{ ...member, csrf_token: null }, { ...member, csrf_token: "A".repeat(64) },
    { ...member, user: [] }, { authenticated: true }, { access_token: "wrong-contract" }]) {
    assert.throws(() => readSession(value), AuthApiError);
  }
});

test("callback flags are removed from the address and are never login proof", () => {
  let replacement;
  const history = { replaceState: (...values) => { replacement = values; } };
  assert.equal(consumeLoginOutcome({ href: "https://woonari.com/?login=success&source=test#services" }, history), "success");
  assert.deepEqual(replacement, [null, "", "/?source=test#services"]);
  assert.equal(consumeLoginOutcome({ href: "https://woonari.com/?login=success&login=error" }, history), null);
  assert.equal(consumeLoginOutcome({ href: "https://woonari.com/?login=untrusted" }, history), null);
});

test("browser auth uses cookies and logout hashes exactly '{}' without a bearer token", async () => {
  const calls = [];
  const client = createAuthClient({ cryptoImpl: webcrypto, fetchImpl: async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith("/providers")) return response(providerData());
    if (url.endsWith("/session")) return response(member);
    return response({ logged_out: true });
  } });
  await client.providers();
  await client.session();
  await client.logout(CSRF);
  assert.equal(calls.length, 4);
  for (const { options } of calls) {
    assert.equal(options.credentials, "include");
    assert.equal(options.cache, "no-store");
    assert.equal(options.referrerPolicy, "no-referrer");
    assert.equal("Authorization" in options.headers, false);
    assert.equal("Origin" in options.headers, false);
  }
  const { options } = calls.at(-1);
  assert.equal(options.method, "POST");
  assert.equal(options.body, "{}");
  assert.equal(options.headers["X-Woonari-CSRF"], CSRF);
  assert.equal(options.headers["x-amz-content-sha256"], createHash("sha256").update("{}").digest("hex"));
});

test("both supported local origins keep auth requests on their matching local API", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  for (const hostname of ["localhost", "127.0.0.1"]) {
    const source = `globalThis.location = { hostname: ${JSON.stringify(hostname)} };
      const { createAuthClient, browserLoginUrl } = await import('./front/public/js/auth-api.js');
      const urls = [];
      await createAuthClient({ fetchImpl: async (url) => { urls.push(url); return { ok: true, status: 200, json: async () => ({ authenticated: false, user: null, csrf_token: null }) }; } }).session();
      urls.push(browserLoginUrl('google', '/v1/auth/browser/google/login', 'http://${hostname}:5178'));
      process.stdout.write(JSON.stringify(urls));`;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", source], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const urls = JSON.parse(result.stdout);
    assert.equal(urls[0], `http://${hostname}:9090/v1/auth/browser/session`);
    assert.equal(new URL(urls[1]).origin, `http://${hostname}:9090`);
    assert.equal(new URL(urls[1]).searchParams.get("frontend_origin"), `http://${hostname}:5178`);
  }
});

test("unavailable endpoints, invalid CSRF and timeouts never cause automatic retries", async () => {
  let calls = 0;
  const unavailable = createAuthClient({ fetchImpl: async () => { calls += 1; return response({}, 404); } });
  await assert.rejects(unavailable.providers(), { code: "auth_unavailable" });
  assert.equal(calls, 1);
  await assert.rejects(unavailable.logout("invalid"), { code: "invalid_csrf" });
  assert.equal(calls, 1);
  const timeout = createAuthClient({ timeoutMs: 3, fetchImpl: async (_url, options) => {
    calls += 1;
    return new Promise((_resolve, reject) => options.signal.addEventListener("abort", () => reject(new DOMException("cancelled", "AbortError")), { once: true }));
  } });
  await assert.rejects(timeout.session(), { code: "auth_unavailable" });
  assert.equal(calls, 2);
  const expired = createAuthClient({ cryptoImpl: webcrypto, fetchImpl: async () => response({}, 401) });
  assert.deepEqual(await expired.session(), anonymous);
  assert.equal((await expired.logout(CSRF)).logged_out, true);
});

class Element {
  constructor(tag, document) {
    this.tag = tag; this.document = document; this.children = []; this.attributes = {}; this.events = new Map();
    this.ownText = ""; this.hidden = false; this.disabled = false; this.open = false;
    document.elements.push(this);
  }
  set textContent(value) { this.ownText = String(value); this.children = []; }
  get textContent() { return this.ownText + this.children.map((item) => item.textContent).join(""); }
  set innerHTML(_value) { throw new Error("Auth UI must not parse server strings as HTML"); }
  append(...nodes) { for (const node of nodes) { node.parent = this; this.children.push(node); } }
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(name, handler) { this.events.set(name, [...(this.events.get(name) || []), handler]); }
  async emit(name) {
    if (name === "click" && this.disabled) return;
    for (const handler of this.events.get(name) || []) await handler({ target: this });
  }
  focus() { this.document.activeElement = this; }
  showModal() { this.open = true; }
  close() { this.open = false; return this.emit("close"); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((node) => node !== this); }
}

function setup({ client = {}, href = "http://localhost:5178/" } = {}) {
  const document = { elements: [], createElement(tag) { return new Element(tag, this); } };
  document.body = document.createElement("body");
  const container = document.createElement("div");
  const notice = document.createElement("p");
  document.body.append(container, notice);
  const historyCalls = [], destinations = [];
  const ui = createAuthUI({ container, noticeElement: notice, document,
    location: { href, origin: new URL(href).origin }, history: { replaceState: (...args) => historyCalls.push(args) },
    client: { session: async () => anonymous, providers: async () => readProviders(providerData()), logout: async () => ({ logged_out: true }), ...client },
    navigate: (url) => destinations.push(url),
  });
  const find = (className) => document.elements.find((element) => element.className?.split(" ").includes(className));
  return { ui, document, notice, destinations, historyCalls, find,
    provider: (id) => document.elements.find((element) => element.attributes["data-provider"] === id) };
}

test("readiness chooser keeps all three unconfigured providers disabled and restores focus on close", async () => {
  const view = setup();
  await view.ui.ready;
  await view.find("auth-login-button").emit("click");
  assert.equal(view.find("auth-dialog").open, true);
  for (const id of ["kakao", "google", "naver"]) {
    assert.equal(view.provider(id).disabled, true);
    assert.ok(view.provider(id).textContent.includes("준비 중"));
  }
  assert.ok(view.find("auth-hint").textContent.includes("로그인 없이도"));
  await view.find("dialog-close").emit("click");
  assert.equal(view.find("auth-dialog").open, false);
  assert.equal(view.document.activeElement, view.find("auth-login-button"));
  assert.equal(view.destinations.length, 0);
});

test("manual retry recovers unavailable providers without navigating before user selection", async () => {
  let requests = 0;
  const view = setup({ client: { providers: async () => {
    requests += 1;
    if (requests === 1) throw new AuthApiError("지금은 확인할 수 없어요.", "auth_unavailable", 404);
    return readProviders(providerData(true));
  } } });
  await view.ui.ready;
  await view.ui.open();
  assert.equal(view.find("auth-error").hidden, false);
  assert.equal(view.find("auth-retry").disabled, false);
  assert.equal(requests, 1);
  await view.find("auth-retry").emit("click");
  assert.equal(requests, 2);
  assert.equal(view.provider("kakao").disabled, false);
  assert.equal(view.destinations.length, 0);
  await view.provider("kakao").emit("click");
  assert.equal(view.destinations.length, 1);
  assert.equal(new URL(view.destinations[0]).pathname, "/v1/auth/browser/kakao/login");
});

test("only a confirmed session displays nickname, safely, and logout requires server success", async () => {
  const hostile = '<img src=x onerror="alert(1)">';
  let fail = true, csrf;
  const view = setup({ client: { session: async () => ({ ...member, user: { nickname: hostile } }),
    logout: async (value) => { csrf = value; if (fail) throw new Error("private-upstream-error"); return { logged_out: true }; } } });
  await view.ui.ready;
  assert.equal(view.find("auth-login-button").hidden, true);
  assert.equal(view.find("auth-user-name").textContent, hostile + "님");
  assert.equal(view.document.elements.some((element) => ["img", "script", "iframe"].includes(element.tag)), false);
  assert.ok(!view.document.body.textContent.includes(CSRF));
  await view.find("auth-logout-button").emit("click");
  assert.equal(view.find("auth-login-button").hidden, true);
  assert.ok(!view.notice.textContent.includes("private-upstream-error"));
  fail = false;
  await view.find("auth-logout-button").emit("click");
  assert.equal(csrf, CSRF);
  assert.equal(view.find("auth-login-button").hidden, false);
  assert.ok(view.notice.textContent.includes("로그아웃했어요"));
});

test("success callback flag alone cannot fabricate login; authenticated session confirms it", async () => {
  for (const authenticated of [false, true]) {
    const view = setup({ href: "https://woonari.com/?login=success", client: { session: async () => authenticated ? member : anonymous } });
    await view.ui.ready;
    assert.equal(view.historyCalls[0][2], "/");
    assert.equal(view.find("auth-login-button").hidden, authenticated);
    assert.equal(view.notice.textContent.includes("로그인했어요"), authenticated);
  }
});

test("cancelled login and missing API leave a usable chooser and anonymous fortune access", async () => {
  const view = setup({ href: "https://woonari.com/?login=cancelled", client: { session: async () => { throw new AuthApiError("unavailable"); } } });
  await view.ui.ready;
  assert.equal(view.find("auth-login-button").hidden, false);
  await view.ui.open();
  assert.equal(view.find("auth-dialog").open, true);
  await view.find("dialog-close").emit("click");
  assert.equal(view.find("auth-dialog").open, false);
  assert.equal(view.destinations.length, 0);
});

test("closing then reopening the chooser ignores stale provider responses", async () => {
  let resolveFirst, calls = 0;
  const view = setup({ client: { providers: async () => {
    calls += 1;
    if (calls === 1) return new Promise((resolve) => { resolveFirst = resolve; });
    return readProviders(providerData());
  } } });
  await view.ui.ready;
  const opening = view.ui.open();
  await view.find("auth-dialog").close();
  await view.ui.open();
  resolveFirst(readProviders(providerData(true)));
  await opening;
  assert.equal(view.provider("kakao").disabled, true);
});
