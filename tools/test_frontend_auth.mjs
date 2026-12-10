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

test("additional profiles use only fixed owner routes and hash the exact protected JSON body", async () => {
  const id = "123e4567-e89b-42d3-a456-426614174000";
  const birth = { year: 1990, month: 5, day: 17, hour: 0, minute: 0, gender: "male", calendar: "solar", leap_month: false };
  const profile = { relation_text: "가족", alias: "별빛", birth };
  const saved = { id, ...profile, created_at: 1, updated_at: 1 };
  const calls = [];
  const client = createAuthClient({ cryptoImpl: webcrypto,
    locks: { request: (_name, _options, work) => work() },
    fetchImpl: async (url, options) => {
      calls.push({ path: new URL(url).pathname, options });
      if (url.endsWith("/session")) return response(member);
      if (url.endsWith("/profiles") && options.method === "GET") return response({ items: [saved] });
      if (url.endsWith("/saju")) return response({ calculated: true });
      return response(saved);
    },
  });
  assert.deepEqual(await client.listProfiles({ ownerId: "owner-a" }), { items: [saved] });
  assert.deepEqual(await client.getProfile(id, { ownerId: "owner-a" }), saved);
  assert.deepEqual(await client.createProfile(profile, { ownerId: "owner-a" }), saved);
  assert.deepEqual(await client.updateProfile(id, profile, { ownerId: "owner-a" }), saved);
  assert.deepEqual(await client.getProfileSaju(id, { ownerId: "owner-a" }), { calculated: true });
  const profileCalls = calls.filter(({ path }) => !path.endsWith("/session"));
  assert.deepEqual(profileCalls.map(({ path, options }) => [options.method, path]), [
    ["GET", "/v1/auth/browser/me/profiles"],
    ["GET", `/v1/auth/browser/me/profiles/${id}`],
    ["POST", "/v1/auth/browser/me/profiles"],
    ["PUT", `/v1/auth/browser/me/profiles/${id}`],
    ["GET", `/v1/auth/browser/me/profiles/${id}/saju`],
  ]);
  for (const { options } of profileCalls) {
    assert.equal(options.credentials, "include");
    assert.equal(options.cache, "no-store");
    assert.equal("Authorization" in options.headers, false);
    if (["POST", "PUT"].includes(options.method)) {
      assert.equal(options.body, JSON.stringify(profile));
      assert.equal(options.headers["X-Woonari-CSRF"], CSRF);
      assert.equal(options.headers["x-amz-content-sha256"], createHash("sha256").update(options.body).digest("hex"));
      assert.equal(JSON.parse(options.body).ownerId, undefined);
    } else assert.equal(options.body, undefined);
  }
});

test("unsafe additional-profile identifiers are rejected before any network request", () => {
  let calls = 0;
  const client = createAuthClient({ fetchImpl: async () => { calls += 1; throw new Error("No request is permitted"); } });
  for (const id of [null, 1, "", "../birth", "https://other.invalid", "123e4567-e89b-42d3-a456-426614174000/saju",
    "123e4567-e89b-42d3-a456-426614174000?owner=other", "123e4567-e89b-42d3-a456-426614174000\n"]) {
    for (const action of [() => client.getProfile(id), () => client.updateProfile(id, {}), () => client.getProfileSaju(id)]) {
      assert.throws(action, { code: "invalid_profile_id" });
    }
  }
  assert.equal(calls, 0);
});

test("changed owners cannot submit additional-profile payloads under another member", async () => {
  const id = "123e4567-e89b-42d3-a456-426614174000";
  for (const action of [
    (client) => client.createProfile({ relation_text: "가족", alias: "별빛", birth: {} }, { ownerId: "owner-b" }),
    (client) => client.updateProfile(id, { relation_text: "가족", alias: "별빛", birth: {} }, { ownerId: "owner-b" }),
  ]) {
    const calls = [];
    const client = createAuthClient({ locks: { request: (_name, _options, work) => work() }, fetchImpl: async (url) => {
      calls.push(new URL(url).pathname); return response(member);
    } });
    await assert.rejects(action(client), { code: "account_changed" });
    assert.deepEqual(calls, ["/v1/auth/browser/session"]);
  }
});

test("additional-profile creates and updates never replay unauthorized or uncertain writes", async () => {
  const id = "123e4567-e89b-42d3-a456-426614174000";
  for (const status of [401, 403, "transport"]) for (const method of ["create", "update"]) {
    let writes = 0;
    const client = createAuthClient({ cryptoImpl: webcrypto, locks: { request: (_name, _options, work) => work() },
      fetchImpl: async (url) => {
        if (url.endsWith("/session")) return response(member);
        writes += 1;
        if (status === "transport") throw new TypeError("Uncertain write result");
        return response({ error: { code: status === 401 ? "unauthorized" : "csrf_invalid" } }, status);
      },
    });
    const payload = { relation_text: "가족", alias: "별빛", birth: {} };
    const request = method === "create" ? client.createProfile(payload, { ownerId: "owner-a" })
      : client.updateProfile(id, payload, { ownerId: "owner-a" });
    await assert.rejects(request, { code: status === 401 ? "save_confirmation_required" : status === 403 ? "csrf_invalid" : "auth_unavailable" });
    assert.equal(writes, 1);
  }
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
  await assert.rejects(timeout.session(), { code: "request_timeout" });
  assert.equal(calls, 2);
  const expired = createAuthClient({ cryptoImpl: webcrypto, fetchImpl: async () => response({}, 401) });
  assert.deepEqual(await expired.session(), anonymous);
  assert.equal((await expired.logout(CSRF)).logged_out, true);
});

test("reading and preview posts use fresh owner proof, cookies and the exact immutable JSON", async () => {
  const birth = { year: 1990, month: 5, day: 17, hour: 14, minute: 30, calendar: "solar", leap_month: false, gender: "female" };
  const reading = { content: "풀이", interpretation: null, result: { kind: "daily", calculations: [] } };
  const calls = [];
  const client = createAuthClient({ cryptoImpl: webcrypto, locks: { request: (_name, _options, work) => work() },
    fetchImpl: async (url, options) => {
      calls.push({ path: new URL(url).pathname, options });
      if (url.endsWith("/session")) return response(member);
      return response(url.endsWith("/preview") ? { calculated: true } : reading);
    },
  });
  assert.deepEqual(await client.calculateSaju(birth, { serviceId: "daily", ownerId: "owner-a" }), { calculated: true });
  const payload = { birth, target_date: "2027-01-01", include_ai: true };
  assert.deepEqual(await client.fortune({ path: "/v1/fortunes/daily" }, payload, { ownerId: "owner-a" }), reading);
  const posts = calls.filter(({ options }) => options.method === "POST");
  assert.deepEqual(posts.map(({ path }) => path), ["/v1/saju/preview", "/v1/fortunes/daily"]);
  assert.deepEqual(JSON.parse(posts[0].options.body), { service_id: "daily", birth });
  assert.deepEqual(JSON.parse(posts[1].options.body), payload);
  for (const { options } of posts) {
    assert.equal(options.credentials, "include");
    assert.equal(options.headers["X-Woonari-CSRF"], CSRF);
    assert.equal(options.headers["x-amz-content-sha256"], createHash("sha256").update(options.body).digest("hex"));
    assert.equal("Authorization" in options.headers, false);
    assert.equal("ownerId" in JSON.parse(options.body), false);
  }
  assert.equal(calls.filter(({ path }) => path.endsWith("/session")).length, 4);
});

test("one reading workflow shares the preview owner check with the single AI request", async () => {
  const service = { id: "daily", path: "/v1/fortunes/daily" };
  const payload = { birth: { year: 1990 }, target_date: "2027-01-01", include_ai: false };
  const reading = { content: "풀이", result: { kind: "daily" } };
  const chart = { pillars: {} };
  const paths = [];
  let checks = 0;
  const nextProof = "b".repeat(64);
  const client = createAuthClient({ cryptoImpl: webcrypto, fetchImpl: async (url, options) => {
    const path = new URL(url).pathname;
    paths.push(path);
    if (path.endsWith("/session")) {
      checks += 1;
      return response({ ...member, csrf_token: checks === 1 ? CSRF : nextProof });
    }
    assert.equal(options.credentials, "include");
    assert.equal(options.headers["x-amz-content-sha256"], createHash("sha256").update(options.body).digest("hex"));
    if (path.endsWith("/preview")) {
      assert.equal(options.headers["X-Woonari-CSRF"], CSRF);
      assert.deepEqual(JSON.parse(options.body), { service_id: "daily", birth: { year: 1990 } });
      payload.birth.year = 1991;
      return response(chart);
    }
    assert.equal(options.headers["X-Woonari-CSRF"], nextProof);
    assert.deepEqual(JSON.parse(options.body), { birth: { year: 1990 }, target_date: "2027-01-01", include_ai: true });
    return response(reading);
  } });
  assert.deepEqual(await client.readFortune(service, payload, { ownerId: "owner-a", onPreview: (value) => {
    paths.push("render preview");
    assert.deepEqual(value, { saju: chart });
  } }), reading);
  assert.deepEqual(paths, [
    "/v1/auth/browser/session", "/v1/saju/preview", "/v1/auth/browser/session",
    "render preview", "/v1/fortunes/daily", "/v1/auth/browser/session",
  ]);
});

test("a changed account never sees a stale preview or a finished reading", async () => {
  for (const changedAt of [2, 3]) {
    const service = { id: "daily", path: "/v1/fortunes/daily" };
    let checks = 0, previews = 0, readings = 0;
    const client = createAuthClient({ cryptoImpl: webcrypto, fetchImpl: async (url) => {
      if (url.endsWith("/session")) {
        checks += 1;
        return response(checks === changedAt ? { ...member, user: { id: "owner-b" } } : member);
      }
      if (url.endsWith("/preview")) return response({ pillars: {} });
      readings += 1;
      return response({ content: "풀이", result: { kind: "daily" } });
    } });
    await assert.rejects(client.readFortune(service, { birth: {} }, { ownerId: "owner-a", onPreview: () => { previews += 1; } }),
      { code: "account_changed" });
    assert.equal(previews, changedAt === 2 ? 0 : 1);
    assert.equal(readings, changedAt === 2 ? 0 : 1);
  }
});

test("a calculation-only response is never displayed as an AI reading", async () => {
  const service = { id: "daily", path: "/v1/fortunes/daily" };
  let readings = 0;
  const client = createAuthClient({ cryptoImpl: webcrypto, fetchImpl: async (url) => {
    if (url.endsWith("/session")) return response(member);
    if (url.endsWith("/preview")) return response({ pillars: {} });
    readings += 1;
    return response({ content: null, result: { kind: "daily" } });
  } });
  await assert.rejects(client.readFortune(service, { birth: {} }, { ownerId: "owner-a", onPreview: () => {} }),
    { code: "invalid_response" });
  assert.equal(readings, 1);
});

test("fortune context renews a renewable session once using fresh locked proof", async () => {
  const calls = [];
  const renewable = { ...anonymous, csrf_token: "b".repeat(64), refresh_available: true };
  const context = { session: member, profile: { birth: { year: 1990 }, updated_at: 1 } };
  let refreshed = false;
  const client = createAuthClient({ cryptoImpl: webcrypto, locks: { request: (_name, _options, work) => work() },
    fetchImpl: async (url, options) => {
      const path = new URL(url).pathname;
      calls.push([path.split("/").at(-1), options.method]);
      assert.equal(options.credentials, "include");
      assert.equal(options.cache, "no-store");
      if (path.endsWith("/fortune-context")) return response(refreshed ? context : { session: renewable, profile: null });
      if (path.endsWith("/session")) return response(renewable);
      assert.ok(path.endsWith("/refresh"));
      assert.equal(options.headers["X-Woonari-CSRF"], renewable.csrf_token);
      refreshed = true;
      return response(member);
    } });
  assert.deepEqual(await client.fortuneContext(), context);
  assert.deepEqual(calls, [["fortune-context", "GET"], ["session", "GET"], ["refresh", "POST"], ["fortune-context", "GET"]]);
});

test("paired preview sends one fixed authenticated POST and discards a result after account change", async () => {
  const body = { service_id: "ourgrowthluck", birth: { year: 1990 }, partner: { year: 1991 } };
  const paths = [];
  const client = createAuthClient({ cryptoImpl: webcrypto, fetchImpl: async (url, options) => {
    const path = new URL(url).pathname;
    paths.push(path);
    assert.equal(options.credentials, "include");
    if (path.endsWith("/session")) return response(paths.length === 1 ? member : { ...member, user: { id: "owner-b" } });
    assert.equal(path, "/v1/saju/preview-pair");
    assert.equal(options.method, "POST");
    assert.deepEqual(JSON.parse(options.body), body);
    assert.equal(options.headers["X-Woonari-CSRF"], CSRF);
    assert.equal(options.headers["x-amz-content-sha256"], createHash("sha256").update(options.body).digest("hex"));
    return response({ saju: {}, partner_saju: {} });
  } });
  assert.throws(() => client.calculateSajuPair(body.birth, body.partner, { serviceId: "daily", ownerId: "owner-a" }), { code: "unknown_service" });
  await assert.rejects(client.calculateSajuPair(body.birth, body.partner, { serviceId: body.service_id, ownerId: "owner-a" }), { code: "account_changed" });
  assert.deepEqual(paths, ["/v1/auth/browser/session", "/v1/saju/preview-pair", "/v1/auth/browser/session"]);
});

test("missing, expired or changed reading owners never send a computation", async () => {
  for (const [sessionValue, ownerId, code] of [[member, undefined, "invalid_owner_context"], [anonymous, "owner-a", "unauthorized"], [member, "owner-b", "account_changed"]]) {
    let posts = 0;
    const client = createAuthClient({ cryptoImpl: webcrypto, fetchImpl: async (_url, options) => {
      if (options.method === "POST") posts += 1;
      return response(sessionValue);
    } });
    await assert.rejects(client.calculateSaju({}, { serviceId: "daily", ownerId }), { code });
    await assert.rejects(client.fortune({ path: "/v1/fortunes/daily" }, {}, { ownerId }), { code });
    assert.equal(posts, 0);
  }
});

test("unauthorized, CSRF and uncertain reading posts are never replayed", async () => {
  for (const failure of [401, 403, "transport"]) {
    let posts = 0;
    const client = createAuthClient({ cryptoImpl: webcrypto, fetchImpl: async (url) => {
      if (url.endsWith("/session")) return response(member);
      posts += 1;
      if (failure === "transport") throw new TypeError("uncertain");
      return response({ error: { code: failure === 401 ? "unauthorized" : "csrf_invalid" } }, failure);
    } });
    await assert.rejects(client.fortune({ path: "/v1/fortunes/daily" }, {}, { ownerId: "owner-a" }));
    assert.equal(posts, 1);
  }
});

test("model generation releases the session lock and discards results after logout", async () => {
  let locked = false, loggedOut = false, release, started;
  const modelStarted = new Promise((resolve) => { started = resolve; });
  const modelResult = new Promise((resolve) => { release = resolve; });
  const client = createAuthClient({ cryptoImpl: webcrypto,
    locks: { request: async (_name, _options, work) => {
      assert.equal(locked, false); locked = true;
      try { return await work(); } finally { locked = false; }
    } },
    fetchImpl: async (url) => {
      if (url.endsWith("/session")) return response(loggedOut ? anonymous : member);
      if (url.endsWith("/logout")) { loggedOut = true; return response({ logged_out: true }); }
      assert.equal(locked, false, "the long model request must not hold the refresh/logout lock");
      started(); return modelResult;
    },
  });
  const pending = client.fortune({ path: "/v1/fortunes/daily" }, {}, { ownerId: "owner-a" });
  await modelStarted;
  assert.deepEqual(await client.logout(CSRF), { logged_out: true });
  release(response({ result: { kind: "daily" } }));
  await assert.rejects(pending, { code: "unauthorized" });
});

test("a changed owner after generation cannot receive the old member's result", async () => {
  let reads = 0, posts = 0;
  const client = createAuthClient({ cryptoImpl: webcrypto, fetchImpl: async (url) => {
    if (url.endsWith("/session")) return response(++reads === 1 ? member : { ...member, user: { id: "owner-b" } });
    posts += 1; return response({ result: { kind: "daily" } });
  } });
  await assert.rejects(client.fortune({ path: "/v1/fortunes/daily" }, {}, { ownerId: "owner-a" }), { code: "account_changed" });
  assert.equal(posts, 1);
});

test("closing during preflight prevents a late preview from being submitted", async () => {
  let finish, posts = 0;
  const waiting = new Promise((resolve) => { finish = resolve; });
  const controller = new AbortController();
  const client = createAuthClient({ cryptoImpl: webcrypto, fetchImpl: async (_url, options) => {
    if (options.method === "POST") posts += 1;
    return waiting;
  } });
  const pending = client.calculateSaju({}, { serviceId: "daily", ownerId: "owner-a", signal: controller.signal });
  controller.abort(); finish(response(member));
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(posts, 0);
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

class EventSurface {
  constructor() { this.events = new Map(); }
  addEventListener(name, handler) { this.events.set(name, [...(this.events.get(name) || []), handler]); }
  removeEventListener(name, handler) { this.events.set(name, (this.events.get(name) || []).filter((item) => item !== handler)); }
  async emit(name, event = {}) {
    await Promise.all((this.events.get(name) || []).map((handler) => handler(event)));
  }
}

function channelHub() {
  const channels = new Set(), messages = [], pending = [];
  return {
    messages,
    channels,
    create(name) {
      const channel = new EventSurface();
      channel.name = name;
      channel.closed = false;
      channel.postMessage = (data) => {
        assert.equal(channel.closed, false);
        messages.push({ name, data });
        for (const target of channels) if (target !== channel && target.name === name) {
          pending.push(target.emit("message", { data }));
        }
      };
      channel.close = () => { channel.closed = true; channels.delete(channel); };
      channels.add(channel);
      return channel;
    },
    async flush() { while (pending.length) await Promise.all(pending.splice(0)); },
  };
}

function setup({ client = {}, href = "http://localhost:5178/", eventTarget = new EventSurface(),
  channelFactory, onSessionChange, loadOverviewOnEntry, onOverviewError } = {}) {
  const document = Object.assign(new EventSurface(), {
    elements: [], visibilityState: "visible", createElement(tag) { return new Element(tag, this); },
  });
  document.body = document.createElement("body");
  const container = document.createElement("div");
  const notice = document.createElement("p");
  document.body.append(container, notice);
  const historyCalls = [], destinations = [];
  const ui = createAuthUI({ container, noticeElement: notice, document,
    location: { href, origin: new URL(href).origin }, history: { replaceState: (...args) => historyCalls.push(args) },
    client: { session: async () => anonymous, providers: async () => readProviders(providerData()), logout: async () => ({ logged_out: true }), ...client },
    navigate: (url) => destinations.push(url),
    eventTarget, channelFactory, onSessionChange, loadOverviewOnEntry, onOverviewError,
  });
  const find = (className) => document.elements.find((element) => element.className?.split(" ").includes(className));
  return { ui, document, eventTarget, notice, destinations, historyCalls, find,
    provider: (id) => document.elements.find((element) => element.attributes["data-provider"] === id) };
}

test("mock login preview stays open through session revalidation and closes only after a provider choice", async () => {
  let sessionChecks = 0;
  const loginChoices = [];
  const view = setup({
    client: { isMock: true,
      session: async () => { sessionChecks += 1; return member; },
      providers: async () => readProviders(providerData(true)),
      login: async (provider) => { loginChoices.push(provider); return member; },
    },
    channelFactory: () => assert.fail("Mock login must not subscribe to real session signals"),
  });
  await view.ui.ready;
  assert.equal(view.find("auth-account").hidden, false);
  const trigger = view.document.createElement("button");
  await view.ui.open(trigger);
  assert.equal(view.find("auth-dialog").open, true, "An authenticated sample member can inspect the login screen");
  for (const lifecycle of [
    () => view.eventTarget.emit("focus"),
    () => view.document.emit("visibilitychange"),
    () => view.eventTarget.emit("pageshow"),
  ]) {
    await lifecycle();
    assert.equal(view.find("auth-dialog").open, true, "Background session checks preserve the preview chooser");
  }
  assert.equal(sessionChecks, 4);
  assert.deepEqual(loginChoices, []);
  await view.provider("naver").emit("click");
  assert.deepEqual(loginChoices, ["naver"]);
  assert.equal(view.find("auth-dialog").open, false);
  assert.equal(view.find("auth-account").hidden, false);
  assert.equal(view.document.activeElement, view.find("auth-logout-button"));
  assert.deepEqual(view.destinations, [], "The sample choice must not navigate to an OAuth provider");
  assert.ok(view.notice.textContent.includes("샘플 회원으로 로그인"));
  view.ui.destroy();
});

test("page entry renders immediately and shares a pending session check with page events", async () => {
  const calls = [];
  let complete;
  const pending = new Promise((resolve) => { complete = resolve; });
  const client = createAuthClient({ fetchImpl(url, options) {
    calls.push([new URL(url).pathname, options.method, options.cache]);
    return pending;
  } });
  const view = setup({ client });
  assert.equal(view.find("auth-login-button").hidden, false);

  const navigation = view.eventTarget.emit("pageshow");
  const focus = view.eventTarget.emit("focus");
  await Promise.resolve();
  assert.deepEqual(calls, [["/v1/auth/browser/session", "GET", "no-store"]]);

  complete(response(anonymous));
  await Promise.all([view.ui.ready, navigation, focus]);
  assert.equal(calls.length, 1);
  view.ui.destroy();
});

test("member entry shares a single overview with focus and initial page events", async () => {
  const calls = [], changes = [];
  let complete;
  const pending = new Promise((resolve) => { complete = resolve; });
  const overview = { session: member, profile: { birth: {} }, saju: {}, saju_error: null };
  const client = createAuthClient({ fetchImpl(url) {
    const path = new URL(url).pathname;
    calls.push(path);
    return path.endsWith("/overview") ? pending : response(member);
  } });
  const view = setup({ client, loadOverviewOnEntry: true, onSessionChange: (...values) => changes.push(values) });
  const focus = view.eventTarget.emit("focus");
  const visible = view.document.emit("visibilitychange");
  await view.eventTarget.emit("pageshow", { persisted: false });
  assert.deepEqual(calls, ["/v1/auth/browser/me/overview"]);
  complete(response(overview));
  await Promise.all([view.ui.ready, focus, visible]);
  assert.deepEqual(changes, [[member, overview]]);
  await view.eventTarget.emit("pageshow", { persisted: false });
  assert.deepEqual(calls, ["/v1/auth/browser/me/overview"]);
  await view.eventTarget.emit("pageshow", { persisted: true });
  assert.deepEqual(calls, ["/v1/auth/browser/me/overview", "/v1/auth/browser/session"]);
  assert.deepEqual(changes, [[member, overview]], "The existing member view stays intact on same-owner revalidation");
  view.ui.destroy();
});

test("a failed overview is surfaced and explicit reload makes one new overview request", async () => {
  const overview = { session: member, profile: { birth: {} }, saju: {}, saju_error: null };
  const errors = [];
  let requests = 0;
  const view = setup({ loadOverviewOnEntry: true, onOverviewError: (error) => errors.push(error.code),
    client: { session: () => assert.fail("No extra session preflight"), memberOverview: async () => {
      if (++requests === 1) throw new AuthApiError("잠시 후 확인해 주세요.", "auth_unavailable");
      return overview;
    } } });
  await view.ui.ready;
  assert.deepEqual(errors, ["auth_unavailable"]);
  assert.equal(view.find("auth-account").hidden, true);
  await view.ui.reloadOverview();
  assert.equal(requests, 2);
  assert.equal(view.find("auth-account").hidden, false);
  view.ui.destroy();
});

test("readiness chooser keeps all three unconfigured providers disabled and restores focus on close", async () => {
  const view = setup();
  await view.ui.ready;
  await view.find("auth-login-button").emit("click");
  assert.equal(view.find("auth-dialog").open, true);
  for (const id of ["kakao", "google", "naver"]) {
    assert.equal(view.provider(id).disabled, true);
    assert.ok(view.provider(id).textContent.includes("준비 중"));
  }
  assert.ok(view.find("auth-hint").textContent.includes("로그인하면"));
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

test("cancelled login and missing API leave a usable login chooser", async () => {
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

test("another tab's logout hides private views before revalidation and broadcasts only a change signal", async () => {
  const hub = channelHub();
  let checks = 0, finishCheck, privateView = "saved birth and reading", generations = 0;
  const second = setup({ channelFactory: (name) => hub.create(name),
    onSessionChange(value) { if (!value.authenticated || value.user.id !== member.user.id) privateView = null; },
    client: {
      session: async () => ++checks === 1 ? member : new Promise((resolve) => { finishCheck = resolve; }),
      fortune: async () => { generations += 1; },
    },
  });
  const first = setup({ channelFactory: (name) => hub.create(name), client: { session: async () => member } });
  await Promise.all([first.ui.ready, second.ui.ready]);
  await first.find("auth-logout-button").emit("click");
  assert.equal(privateView, null);
  assert.equal(second.find("auth-user-name").textContent, "");
  assert.deepEqual(hub.messages, [{ name: "woonari-session-changes", data: "changed" }]);
  finishCheck(anonymous);
  await hub.flush();
  assert.equal(checks, 2);
  assert.equal(generations, 0);
  first.ui.destroy(); second.ui.destroy();
});

test("a confirmed callback signals other tabs to replace the former owner, without rebroadcast loops", async () => {
  const hub = channelHub(), changes = [];
  const newOwner = { ...member, user: { id: "owner-b", nickname: "다른 회원" } };
  let current = member;
  const existing = setup({ channelFactory: (name) => hub.create(name),
    client: { session: async () => current }, onSessionChange: (value) => changes.push(value) });
  await existing.ui.ready;
  current = newOwner;
  const callback = setup({ href: "https://woonari.com/?login=success", channelFactory: (name) => hub.create(name),
    client: { session: async () => current } });
  await callback.ui.ready; await hub.flush();
  assert.equal(changes[1].authenticated, false);
  assert.equal(changes.at(-1).user.id, "owner-b");
  assert.equal(existing.find("auth-user-name").textContent, "다른 회원님");
  assert.deepEqual(hub.messages, [{ name: "woonari-session-changes", data: "changed" }]);
  callback.ui.destroy(); existing.ui.destroy();

  const unconfirmed = setup({ href: "https://woonari.com/?login=success", channelFactory: (name) => hub.create(name) });
  await unconfirmed.ui.ready;
  assert.equal(hub.messages.length, 1, "a callback flag without a confirmed member must not publish login");
  unconfirmed.ui.destroy();
});

test("focus, visible and restored pages recheck the session while keeping the same owner's draft", async () => {
  let checks = 0, notifications = 0, current = member, privateView = "draft", logoutProof;
  const view = setup({ client: {
    session: async () => { checks += 1; return current; },
    logout: async (proof) => { logoutProof = proof; return { logged_out: true }; },
  },
    onSessionChange(value) {
      notifications += 1;
      if (!value.authenticated || value.user.id !== member.user.id) privateView = null;
    } });
  await view.ui.ready;
  current = { ...member, csrf_token: "b".repeat(64), user: { ...member.user, nickname: "새 별명" } };
  await view.eventTarget.emit("focus");
  assert.equal(view.find("auth-user-name").textContent, "새 별명님");
  await view.eventTarget.emit("pageshow", { persisted: true });
  view.document.visibilityState = "hidden";
  await view.document.emit("visibilitychange");
  assert.equal(checks, 3);
  view.document.visibilityState = "visible";
  await view.document.emit("visibilitychange");
  assert.equal(checks, 4);
  assert.equal(notifications, 1, "an unchanged member must not reset the member-page editor");
  assert.equal(privateView, "draft");
  current = { ...current, user: { id: "owner-b", nickname: "다른 회원" } };
  await view.eventTarget.emit("focus");
  assert.equal(privateView, null);
  assert.equal(notifications, 2);
  assert.equal(view.find("auth-user-name").textContent, "다른 회원님");
  await view.find("auth-logout-button").emit("click");
  assert.equal(logoutProof, "b".repeat(64), "background verification updates the current CSRF proof");
  view.ui.destroy();
});

test("an unavailable session check hides private state without claiming logout or retrying generation", async () => {
  let checks = 0, privateView = "reading", generations = 0;
  const view = setup({ client: {
    session: async () => { if (++checks > 1) throw new TypeError("private transport details"); return member; },
    fortune: async () => { generations += 1; },
  }, onSessionChange(value) { if (!value.authenticated) privateView = null; } });
  await view.ui.ready;
  await view.eventTarget.emit("focus");
  assert.equal(privateView, null);
  assert.equal(view.find("auth-user-name").textContent, "");
  assert.ok(view.notice.textContent.includes("로그인 상태를 확인하지 못했어요"));
  assert.ok(!view.notice.textContent.includes("로그아웃"));
  assert.ok(!view.notice.textContent.includes("private transport details"));
  assert.equal(checks, 2);
  assert.equal(generations, 0);
  view.ui.destroy();
});

test("session-change signals invalidate old checks, and unknown channel data is ignored", async () => {
  const hub = channelHub(), changes = [];
  let checks = 0, oldCheck, newCheck;
  const view = setup({ channelFactory: (name) => hub.create(name), onSessionChange: (value) => changes.push(value),
    client: { session: async () => {
      checks += 1;
      if (checks === 1) return member;
      return new Promise((resolve) => { if (checks === 2) oldCheck = resolve; else newCheck = resolve; });
    } } });
  await view.ui.ready;
  const checking = view.eventTarget.emit("focus");
  await Promise.resolve();
  const channel = [...hub.channels][0];
  await channel.emit("message", { data: { authenticated: true, user: member.user } });
  assert.equal(checks, 2);
  const changing = channel.emit("message", { data: "changed" });
  await Promise.resolve();
  assert.equal(changes.at(-1).authenticated, false);
  newCheck(anonymous);
  await changing;
  oldCheck(member);
  await checking;
  assert.equal(changes.at(-1).authenticated, false);
  assert.equal(view.find("auth-user-name").textContent, "");
  view.ui.destroy();
});

test("confirmed session proof overrides an older background check, and destruction removes listeners", async () => {
  const hub = channelHub();
  let checks = 0, finish, signal;
  const view = setup({ channelFactory: (name) => hub.create(name), client: { session: async (options) => {
    checks += 1;
    if (checks === 1) return member;
    signal = options.signal;
    return new Promise((resolve) => { finish = resolve; });
  } } });
  await view.ui.ready;
  const checking = view.eventTarget.emit("focus");
  await Promise.resolve();
  const newOwner = { ...member, user: { id: "owner-b", nickname: "새 회원" } };
  view.ui.confirmSession(newOwner);
  assert.equal(signal.aborted, true);
  finish(member); await checking;
  assert.equal(view.find("auth-user-name").textContent, "새 회원님");
  const channel = [...hub.channels][0];
  view.ui.destroy();
  await view.eventTarget.emit("focus");
  await view.eventTarget.emit("pageshow");
  await view.document.emit("visibilitychange");
  await channel.emit("message", { data: "changed" });
  assert.equal(checks, 2);
  assert.equal(channel.closed, true);
  assert.equal(hub.channels.size, 0);
});

test("a browser without BroadcastChannel still clears stale private state on return", async () => {
  let current = member, privateView = "reading";
  const view = setup({ channelFactory() { throw new Error("BroadcastChannel is unavailable"); },
    client: { session: async () => current }, onSessionChange(value) { if (!value.authenticated) privateView = null; } });
  await view.ui.ready;
  current = anonymous;
  await view.eventTarget.emit("pageshow");
  assert.equal(privateView, null);
  view.ui.destroy();
});
