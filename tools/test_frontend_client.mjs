/** CR-028 / T-049, CR-029, CR-039 / T-065: client contracts; no API or AI calls. */
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { SERVICES, findService } from "../front/public/js/services.js";
import { buildFortuneRequest, defaultTarget, koreanToday } from "../front/public/js/fortune-form.js";
import { API_BASE_URL, FortuneApiError, apiBaseUrlForHostname, requestFortune as rawRequestFortune, sha256Body } from "../front/public/js/fortune-api.js";
import { createAuthClient } from "../front/public/js/auth-api.js";
import { renderFortuneResult } from "../front/public/js/fortune-result.js";

function birthValues(prefix = "birth", changes = {}) {
  return Object.fromEntries(Object.entries({
    year: "1990", month: "5", day: "17", hour: "0", minute: "0",
    calendar: "solar", gender: "female", ...changes,
  }).map(([key, value]) => [`${prefix}_${key}`, value]));
}

function values(changes = {}) {
  return new Map(Object.entries({
    ...birthValues(), target_date: "2027-03-02", target_year: "2027", ...changes,
  }));
}

const result = { content: "예시 풀이", interpretation: null, result: { kind: "daily", calculations: [] } };
const response = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data });
const session = { authenticated: true, user: { id: "unit-member", nickname: "회원" }, csrf_token: "a".repeat(64), refresh_available: false, requires_birth_registration: false };
function requestFortune(service, payload, { fetchImpl, cryptoImpl = webcrypto, signal, timeoutMs } = {}) {
  const client = createAuthClient({ cryptoImpl, timeoutMs,
    locks: { request: (_name, _options, work) => work() },
    fetchImpl: (url, options) => url.endsWith("/session") ? Promise.resolve(response(session)) : fetchImpl(url, options),
  });
  return client.fortune(service, payload, { ownerId: "unit-member", signal, timeoutMs });
}


test("loopback frontend hostnames choose the matching local API", () => {
  assert.equal(apiBaseUrlForHostname("localhost"), "http://localhost:9090");
  assert.equal(apiBaseUrlForHostname("127.0.0.1"), "http://127.0.0.1:9090");
  for (const hostname of [
    "woonari.com", "www.woonari.com", "another.invalid", "localhost.another.invalid",
    "127.0.0.1.another.invalid", "localhost:5178", "[::1]", "192.168.0.10", "", undefined,
  ]) assert.equal(apiBaseUrlForHostname(hostname), "https://api.woonari.com");
});

test("fresh local authenticated requests stay local and never fall back to cloud", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  for (const hostname of ["localhost", "127.0.0.1"]) {
    const program = `globalThis.location = { hostname: ${JSON.stringify(hostname)} };
      const { createAuthClient } = await import('./front/public/js/auth-api.js');
      const { findService } = await import('./front/public/js/services.js');
      const { webcrypto } = await import('node:crypto');
      const member = ${JSON.stringify(session)};
      const value = ${JSON.stringify(result)};
      let calls = [], fail = false;
      const client = createAuthClient({cryptoImpl:webcrypto,locks:{request:(_n,_o,work)=>work()},fetchImpl:async(url,options)=>{
        calls.push(url);
        if(url.endsWith('/session'))return{ok:true,status:200,json:async()=>member};
        if(fail)throw new TypeError('Local unavailable');
        return{ok:true,status:200,json:async()=>value};
      }});
      await client.fortune(findService('daily'),{}, {ownerId:'unit-member'});
      const success=calls;calls=[];fail=true;let code;
      try{await client.fortune(findService('daily'),{}, {ownerId:'unit-member'});}catch(error){code=error.code;}
      process.stdout.write(JSON.stringify({success,failed:calls,code}));`;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", program], { cwd: root, encoding: "utf8" });
    assert.equal(child.status, 0, child.stderr);
    const actual = JSON.parse(child.stdout);
    const base = `http://${hostname}:9090`;
    assert.deepEqual(actual.success, [base + "/v1/auth/browser/session", base + "/v1/fortunes/daily", base + "/v1/auth/browser/session"]);
    assert.deepEqual(actual.failed, [base + "/v1/auth/browser/session", base + "/v1/fortunes/daily"]);
    assert.equal(actual.code, "connection_failed");
  }
});

test("all 15 selected services build strict public request shapes", () => {
  assert.equal(SERVICES.length, 15);
  assert.equal(new Set(SERVICES.map((service) => service.path)).size, 15);
  for (const service of SERVICES) {
    const data = values(birthValues("partner"));
    const body = buildFortuneRequest(service, data);
    assert.equal(body.include_ai, true);
    assert.equal(body.birth.hour, 0);
    assert.equal(body.birth.minute, 0);
    assert.equal(body.birth.leap_month, false);
    assert.equal(body.birth.gender, "female");
    assert.equal("partner" in body, service.id === "ourgrowthluck");
    assert.equal("parameters" in body, service.path.startsWith("/v1/un/"));
    if (body.parameters) assert.deepEqual(body.parameters, {});
    assert.equal(body.target_date, service.id === "yearly" ? "2027-01-01" : "2027-03-02");
  }
});

test("a raw fortune call cannot fall back to anonymous fetch", async () => {
  let calls = 0;
  await assert.rejects(rawRequestFortune(findService("daily"), {}, { fetchImpl: async()=>{calls+=1;} }), {code:"login_required",status:401});
  assert.equal(calls, 0);
});

test("the public form always requests AI and an explicit diagnostic request may still disable it", async () => {
  const service = findService("daily");
  const payload = buildFortuneRequest(service, values({ reading_mode: "calculation" }));
  assert.equal(payload.include_ai, true);
  const diagnostic = { ...result, content: null };
  let calls = 0;
  const computed = await requestFortune(service, { ...payload, include_ai: false }, { fetchImpl: async (_url, options) => {
    calls += 1;
    assert.equal(JSON.parse(options.body).include_ai, false);
    return response(diagnostic);
  } });
  assert.equal(calls, 1);
  assert.deepEqual(computed, diagnostic);
});

test("only the paired service requires partner birth values", () => {
  assert.throws(() => buildFortuneRequest(findService("ourgrowthluck"), values()), /상대방/);
  assert.doesNotThrow(() => buildFortuneRequest(findService("ddiluck"), values()));
});

test("missing gender and hour are explicit input errors, not inferred defaults", () => {
  for (const field of ["birth_gender", "birth_hour", "birth_year", "birth_day"]) {
    const data = values();
    data.delete(field);
    assert.throws(() => buildFortuneRequest(findService("daily"), data));
  }
});

test("solar dates reject impossible days and preserve leap day rules", () => {
  assert.throws(() => buildFortuneRequest(findService("daily"), values(birthValues("birth", { year: "1900", month: "2", day: "29" }))));
  const leap = buildFortuneRequest(findService("daily"), values(birthValues("birth", { year: "2000", month: "2", day: "29" })));
  assert.equal(leap.birth.day, 29);
  assert.throws(() => buildFortuneRequest(findService("daily"), values(birthValues("birth", { month: "4", day: "31" }))));
});

test("lunar dates are sent as entered and solar input cannot claim a leap month", () => {
  const data = values(birthValues("birth", { calendar: "lunar", month: "2", day: "30", leap_month: "on" }));
  const body = buildFortuneRequest(findService("daily"), data);
  assert.equal(body.birth.calendar, "lunar");
  assert.equal(body.birth.day, 30);
  assert.equal(body.birth.leap_month, true);
  assert.throws(() => buildFortuneRequest(findService("daily"), values({ birth_leap_month: "on" })));
  assert.throws(() => buildFortuneRequest(findService("daily"), values(birthValues("birth", { calendar: "lunar", day: "31" }))));
});

test("birth stone accepts only solar while flower accepts lunar", () => {
  const lunar = values({ birth_calendar: "lunar" });
  assert.throws(() => buildFortuneRequest(findService("jewelryluck"), lunar), /양력/);
  assert.equal(buildFortuneRequest(findService("flowerluck"), lunar).birth.calendar, "lunar");
});

test("fractional, empty, out-of-range inputs and invalid target dates fail locally", () => {
  for (const change of [
    { birth_hour: "24" }, { birth_minute: "60" }, { birth_year: "1899" },
    { birth_day: "2.5" }, { birth_month: "" }, { target_date: "2027-02-30" },
    { target_date: "2051-01-01" }, { birth_gender: "unknown" },
  ]) assert.throws(() => buildFortuneRequest(findService("daily"), values(change)));
  assert.throws(() => buildFortuneRequest(findService("yearly"), values({ target_year: "2051" })));
});

test("target defaults use Korea time and next annual year", () => {
  const before = new Date("2026-12-05T01:00:00Z");
  assert.equal(koreanToday(before), "2026-12-05");
  assert.equal(defaultTarget(findService("daily"), before), "2026-12-05");
  assert.equal(defaultTarget(findService("yearly"), before), "2027");
  const midnight = new Date("2026-12-31T16:00:00Z");
  assert.equal(koreanToday(midnight), "2027-01-01");
  assert.equal(defaultTarget(findService("yearly"), new Date("2050-01-01T00:00:00Z")), "2050");
});

test("hash uses exact UTF-8 JSON, including Korean characters", async () => {
  const body = JSON.stringify({ text: "오늘의 운세 ☀", minute: 0 });
  assert.equal(await sha256Body(body, webcrypto), createHash("sha256").update(body, "utf8").digest("hex"));
});

test("request sends owner-checked cookie JSON with CSRF and the exact body digest", async () => {
  let calls = 0;
  const payload = buildFortuneRequest(findService("daily"), values());
  const actual = await requestFortune(findService("daily"), payload, {
    cryptoImpl: webcrypto,
    fetchImpl: async (url, options) => {
      calls += 1;
      assert.equal(url, API_BASE_URL + "/v1/fortunes/daily");
      assert.equal(options.credentials, "include");
      assert.equal(options.cache, "no-store");
      assert.equal(options.referrerPolicy, "no-referrer");
      assert.equal(options.method, "POST");
      assert.equal(options.body, JSON.stringify(payload));
      assert.deepEqual(Object.keys(options.headers).sort(), ["Accept", "Content-Type", "X-Woonari-CSRF", "x-amz-content-sha256"]);
      assert.equal(options.headers["X-Woonari-CSRF"], session.csrf_token);
      assert.equal("Authorization" in options.headers, false);
      assert.equal(options.headers["x-amz-content-sha256"], createHash("sha256").update(options.body, "utf8").digest("hex"));
      return response(result);
    },
  });
  assert.equal(calls, 1);
  assert.equal(actual, result);
});

test("unknown paths and missing secure hashing cannot send a request", async () => {
  let calls = 0;
  const fake = async () => { calls += 1; return response(result); };
  for (const path of ["https://outside.invalid/", "/v1/fortunes/weekly", "/v1/fortunes/monthly"]) {
    await assert.rejects(requestFortune({ path }, {}, { cryptoImpl: webcrypto, fetchImpl: fake }), { code: "unknown_service" });
  }
  await assert.rejects(requestFortune(findService("daily"), {}, { cryptoImpl: {}, fetchImpl: fake }), { code: "secure_context_required" });
  assert.equal(calls, 0);
});

test("daily limit and other rate limits are actionable and never retried", async () => {
  for (const code of ["ai_daily_limit_reached", "ai_rate_limited"]) {
    let calls = 0;
    await assert.rejects(requestFortune(findService("daily"), {}, {
      cryptoImpl: webcrypto,
      fetchImpl: async () => { calls += 1; return response({ error: { code } }, 429); },
    }), (error) => error.status === 429 && (code !== "ai_daily_limit_reached" || error.message.includes("자정")));
    assert.equal(calls, 1);
  }
});

test("plain-language rejection gives a friendly message without retrying or exposing server details", async () => {
  let calls = 0;
  await assert.rejects(requestFortune(findService("daily"), {}, {
    cryptoImpl: webcrypto,
    fetchImpl: async () => {
      calls += 1;
      return response({ error: { code: "ai_jargon_detected", message: "INTERNAL-VALIDATION-DETAIL" } }, 503);
    },
  }), (error) => error.code === "ai_jargon_detected" && error.status === 503
    && error.message.includes("편하게 읽을 수 있는 풀이") && !error.message.includes("INTERNAL"));
  assert.equal(calls, 1);
});

test("malformed success responses and proxy errors do not become fortune text", async () => {
  for (const fake of [
    async () => response({ message: "not a result" }),
    async () => ({ ok: false, status: 502, json: async () => { throw new Error("not JSON"); } }),
  ]) {
    await assert.rejects(requestFortune(findService("daily"), {}, { cryptoImpl: webcrypto, fetchImpl: fake }), FortuneApiError);
  }
});

test("timeout consumes no automatic second request", async () => {
  let calls = 0;
  await assert.rejects(requestFortune(findService("daily"), {}, {
    cryptoImpl: webcrypto, timeoutMs: 5,
    fetchImpl: async (_url, options) => {
      calls += 1;
      return new Promise((_resolve, reject) => options.signal.addEventListener("abort", () => reject(new DOMException("cancelled", "AbortError")), { once: true }));
    },
  }), { code: "request_timeout" });
  assert.equal(calls, 1);
});

test("closing a request propagates user cancellation without a retry", async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  await assert.rejects(requestFortune(findService("daily"), {}, {
    cryptoImpl: webcrypto, signal: controller.signal,
    fetchImpl: async (_url, options) => {
      calls += 1;
      assert.equal(options.signal.aborted, true);
      throw new DOMException("cancelled", "AbortError");
    },
  }), { name: "AbortError" });
  assert.equal(calls, 0);
});

class TextElement {
  constructor(tag, registry) { this.tag = tag; this.children = []; this.ownText = ""; registry.push(this); }
  set textContent(value) { this.ownText = value; this.children = []; }
  get textContent() { return this.ownText + this.children.map((child) => child.textContent).join(""); }
  set innerHTML(_value) { throw new Error("Server prose must never be parsed as HTML"); }
  append(...children) { this.children.push(...children); }
}

test("AI prose and result data remain literal text, including HTML-like strings", () => {
  const registry = [];
  const document = { createElement: (tag) => new TextElement(tag, registry) };
  const hostile = '<img src="x" onerror="alert(1)">';
  const reading = renderFortuneResult({
    interpretation: { summary: hostile, sections: [{ topic: "<script>bad</script>", text: hostile }], practical_advice: [hostile] },
    result: { calculations: [{ topic: hostile, values: { name: hostile } }] },
  }, { name: hostile }, document);
  assert.ok(reading.textContent.includes(hostile));
  assert.equal(registry.some((element) => ["script", "img", "iframe", "a"].includes(element.tag)), false);
});

test("encouragement and alternatives are safe text before collapsed calculation details", () => {
  const registry = [];
  const document = { createElement: (tag) => new TextElement(tag, registry) };
  const message = '<svg onload="alert(1)">마음에 전하는 문장</svg>';
  const alternative = '<img src="x" onerror="alert(2)">쉬운 대안';
  const reading = renderFortuneResult({
    interpretation: { summary: "지금의 속도로도 괜찮아요.", sections: [], practical_advice: [],
      encouragement: { message, alternative } },
    result: { calculations: [] },
  }, { name: "연간 운세" }, document);
  const comfort = registry.find((element) => element.className === "reading-encouragement");
  const details = registry.find((element) => element.tag === "details");
  assert.ok(comfort.textContent.includes(message));
  assert.ok(comfort.textContent.includes(alternative));
  assert.ok(reading.children.indexOf(comfort) < reading.children.indexOf(details));
  assert.equal(details.open, false);
  assert.equal(registry.some((element) => ["svg", "script", "img", "iframe", "a"].includes(element.tag)), false);
});

test("older readings with missing or incomplete encouragement still render without invented text", () => {
  for (const encouragement of [undefined, null, {}, { message: "위로만 있는 이전 응답" }, { message: "  ", alternative: "대안" }]) {
    const registry = [];
    const document = { createElement: (tag) => new TextElement(tag, registry) };
    const reading = renderFortuneResult({
      interpretation: { summary: "기존 요약", sections: [{ topic: "생활", text: "기존 풀이" }],
        practical_advice: [], encouragement },
      result: { calculations: [] },
    }, { name: "오늘의 운세" }, document);
    assert.ok(reading.textContent.includes("기존 요약"));
    assert.ok(reading.textContent.includes("기존 풀이"));
    assert.equal(registry.some((element) => element.className === "reading-encouragement"), false);
  }
});

test("calculation-only results still show real zero values and do not invent prose or ratings", () => {
  const registry = [];
  const document = { createElement: (tag) => new TextElement(tag, registry) };
  const reading = renderFortuneResult({
    content: null, interpretation: null,
    result: { scores: [], calculations: [{ topic: "리듬", values: { physical: 0, active: false } }] },
  }, { name: "바이오리듬" }, document);
  assert.ok(reading.textContent.includes("0"));
  assert.ok(reading.textContent.includes("아니요"));
  assert.ok(reading.textContent.includes("계산 결과를 확인해 보세요"));
  assert.ok(!reading.textContent.includes("100점"));
  assert.equal(registry.some((element) => element.className === "reading-encouragement"), false);
});
