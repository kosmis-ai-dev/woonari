/** CR-032 / T-053: browser sessions use HttpOnly cookies, never JavaScript tokens. */
import { API_BASE_URL, FortuneApiError, REQUEST_TIMEOUT_MS, requestFortune, sha256Body } from "./fortune-api.js";
import { SERVICES, findService, serviceOptions } from "./services.js";

export const LOGIN_PROVIDERS = Object.freeze([
  Object.freeze({ provider: "kakao", name: "카카오", symbol: "K" }),
  Object.freeze({ provider: "google", name: "구글", symbol: "G" }),
  Object.freeze({ provider: "naver", name: "네이버", symbol: "N" }),
]);
const FRONTEND_ORIGINS = new Set([
  "https://woonari.com", "https://www.woonari.com",
  "http://localhost:5178", "http://127.0.0.1:5178",
]);
const CSRF_PATTERN = /^[a-f0-9]{64}$/;
const PROFILE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CALCULATION_PATHS = new Set([...SERVICES.map((service) => service.path), "/v1/saju/preview", "/v1/saju/preview-pair"]);
let refreshFlight;
let mutationQueue = Promise.resolve();

export function canonicalFrontendTarget(location) {
  if (location?.hostname !== "www.woonari.com") return null;
  const target = new URL("https://woonari.com/");
  target.pathname = typeof location.pathname === "string" ? location.pathname : "/";
  target.search = location.search || "";
  target.hash = location.hash || "";
  return target.href;
}

export function startFrontend(location, mount) {
  const canonical = canonicalFrontendTarget(location);
  if (canonical) { location.replace(canonical); return false; }
  mount();
  return true;
}

export class AuthApiError extends Error {
  constructor(message, code = "auth_unavailable", status = 0) {
    super(message);
    this.name = "AuthApiError";
    this.code = code;
    this.status = status;
  }
}

function invalidResponse() {
  return new AuthApiError("로그인 상태를 확인하지 못했어요. 잠시 후 다시 확인해 주세요.", "invalid_auth_response");
}

export function readProviders(data) {
  if (!Array.isArray(data?.items) || data.items.length > LOGIN_PROVIDERS.length) throw invalidResponse();
  const entries = new Map();
  for (const item of data.items) {
    const known = LOGIN_PROVIDERS.find((provider) => provider.provider === item?.provider);
    if (!known || entries.has(item.provider) || typeof item.configured !== "boolean"
      || item.login_path !== `/v1/auth/browser/${item.provider}/login`) throw invalidResponse();
    entries.set(item.provider, item);
  }
  return LOGIN_PROVIDERS.map((known) => ({
    ...known,
    configured: entries.get(known.provider)?.configured === true,
    login_path: `/v1/auth/browser/${known.provider}/login`,
  }));
}

export function readSession(data) {
  const refreshAvailable = data?.refresh_available === true;
  const requiresBirth = data?.requires_birth_registration === true;
  if (data?.authenticated === false && data.user == null
    && (refreshAvailable ? typeof data.csrf_token === "string" && CSRF_PATTERN.test(data.csrf_token) : data.csrf_token == null)) {
    return { authenticated: false, user: null, csrf_token: refreshAvailable ? data.csrf_token : null,
      refresh_available: refreshAvailable, requires_birth_registration: false };
  }
  if (data?.authenticated !== true || !data.user || typeof data.user !== "object" || Array.isArray(data.user)
    || typeof data.csrf_token !== "string" || !CSRF_PATTERN.test(data.csrf_token)) throw invalidResponse();
  const nickname = typeof data.user.nickname === "string" ? data.user.nickname.trim().slice(0, 80) : "";
  // The owner ID stays in memory only to prevent saving an old form to a
  // different account. It is never rendered, persisted or put in a URL.
  if (typeof data.user.id !== "string" || !data.user.id || data.user.id.length > 128) throw invalidResponse();
  return { authenticated: true, user: { id: data.user.id, nickname: nickname || "회원" }, csrf_token: data.csrf_token,
    refresh_available: refreshAvailable, requires_birth_registration: data.requires_birth_registration === undefined ? true : requiresBirth };
}

function overviewObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readMemberProfileContext(data) {
  const session = readSession(data?.session);
  const { profile } = data;
  if (!session.authenticated) {
    if (profile !== null) throw invalidResponse();
  } else if (!overviewObject(profile) || (profile.birth === null) !== session.requires_birth_registration
    || (profile.birth !== null && !overviewObject(profile.birth))) {
    throw invalidResponse();
  }
  return { session, profile };
}

function readMemberOverview(data) {
  const { session, profile } = readMemberProfileContext(data);
  const { saju, saju_error } = data;
  if (!profile?.birth) {
    if (saju !== null || saju_error !== null) throw invalidResponse();
  } else if (!(overviewObject(saju) && saju_error === null)
    && !(saju === null && overviewObject(saju_error) && typeof saju_error.code === "string"
      && typeof saju_error.message === "string")) {
    throw invalidResponse();
  }
  return { session, profile, saju, saju_error };
}

export function browserLoginUrl(provider, loginPath, frontendOrigin) {
  if (!LOGIN_PROVIDERS.some((known) => known.provider === provider)
    || loginPath !== `/v1/auth/browser/${provider}/login`
    || !FRONTEND_ORIGINS.has(frontendOrigin)) {
    throw new AuthApiError("이 주소에서는 로그인을 시작할 수 없어요. 운아리 화면에서 다시 열어주세요.", "invalid_login_destination");
  }
  const target = new URL(API_BASE_URL + loginPath);
  target.searchParams.set("frontend_origin", frontendOrigin);
  return target.href;
}

export function consumeLoginOutcome(location, history) {
  if (!location?.href) return null;
  const url = new URL(location.href);
  const outcomes = url.searchParams.getAll("login");
  if (!outcomes.length) return null;
  url.searchParams.delete("login");
  history?.replaceState(null, "", url.pathname + url.search + url.hash);
  return outcomes.length === 1 && ["success", "cancelled", "error"].includes(outcomes[0]) ? outcomes[0] : null;
}

export function createAuthClient({ fetchImpl = globalThis.fetch, cryptoImpl = globalThis.crypto,
  timeoutMs = 15000, locks = globalThis.navigator?.locks } = {}) {
  let lastSession;
  const anonymous = () => ({ authenticated: false, user: null, csrf_token: null,
    refresh_available: false, requires_birth_registration: false });

  function withSessionLock(work) {
    if (typeof locks?.request === "function") return locks.request("woonari-auth-refresh", { mode: "exclusive" }, work);
    const result = mutationQueue.then(work, work);
    mutationQueue = result.catch(() => {});
    return result;
  }

  async function request(path, { method = "GET", csrf, payload, signal, requestTimeoutMs = timeoutMs } = {}) {
    if (signal?.aborted) throw new DOMException("요청을 닫았습니다.", "AbortError");
    const controller = new AbortController();
    let timedOut = false;
    const cancel = () => controller.abort();
    if (signal?.aborted) cancel();
    signal?.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, requestTimeoutMs);
    try {
      const headers = { Accept: "application/json" };
      const body = ["POST", "PUT", "PATCH"].includes(method) ? JSON.stringify(payload ?? {}) : undefined;
      if (body) {
        if (typeof csrf !== "string" || !CSRF_PATTERN.test(csrf)) throw new AuthApiError("로그인 상태를 다시 확인해 주세요.", "invalid_csrf");
        headers["Content-Type"] = "application/json";
        headers["X-Woonari-CSRF"] = csrf;
        headers["x-amz-content-sha256"] = await sha256Body(body, cryptoImpl);
      }
      if (signal?.aborted) throw new DOMException("요청을 닫았습니다.", "AbortError");
      const response = await fetchImpl(API_BASE_URL + path, {
        method, credentials: "include", mode: "cors", cache: "no-store", referrerPolicy: "no-referrer",
        headers, ...(body ? { body } : {}), signal: controller.signal,
      });
      let result;
      try { result = await response.json(); } catch { throw invalidResponse(); }
      if (!response.ok) {
        const code = typeof result?.error?.code === "string" && /^[a-z_]{1,64}$/.test(result.error.code)
          ? result.error.code : response.status === 401 ? "auth_expired" : "auth_unavailable";
        const message = response.status === 401 ? "로그인 시간이 지났어요. 다시 로그인해 주세요."
          : response.status === 422 && typeof result?.error?.message === "string" && result.error.message.length < 400
            ? result.error.message : "지금은 정보를 확인할 수 없어요. 잠시 후 다시 확인해 주세요.";
        throw new AuthApiError(message, code, response.status);
      }
      return result;
    } catch (error) {
      if (signal?.aborted) throw new DOMException("로그인 확인을 닫았습니다.", "AbortError");
      if (timedOut) throw new AuthApiError("응답 시간이 지났어요. 잠시 후 다시 확인해 주세요.", "request_timeout", 504);
      if (error instanceof AuthApiError || error instanceof FortuneApiError) throw error;
      throw new AuthApiError("로그인 서버에 연결하지 못했어요. 잠시 후 다시 확인해 주세요.", "auth_unavailable");
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
    }
  }

  async function rawSession(options) {
    try { return readSession(await request("/v1/auth/browser/session", options)); }
    catch (error) { if (error.status === 401) return anonymous(); throw error; }
  }

  async function recoverUnlocked() {
    const current = await rawSession();
    if (current.authenticated || !current.refresh_available) return current;
    try {
      return readSession(await request("/v1/auth/browser/refresh", { method: "POST", csrf: current.csrf_token }));
    } catch (error) { if (error.status === 401) return anonymous(); throw error; }
  }

  async function recover() {
    if (typeof locks?.request !== "function") {
      throw new AuthApiError("안전한 로그인 확인을 위해 다시 로그인해 주세요.", "auth_refresh_unavailable", 401);
    }
    if (!refreshFlight) {
      // Re-read inside the cross-tab lock; never reuse a captured refresh proof.
      const flight = withSessionLock(recoverUnlocked);
      refreshFlight = flight;
      void flight.finally(() => { if (refreshFlight === flight) refreshFlight = undefined; }).catch(() => {});
    }
    return refreshFlight;
  }

  async function session(options = {}) {
    let value = await rawSession(options);
    if (!value.authenticated && value.refresh_available) value = await recover();
    if (options.signal?.aborted) throw new DOMException("로그인 확인을 닫았습니다.", "AbortError");
    lastSession = value;
    return value;
  }

  function sameOwner(current, ownerId) {
    if (ownerId && current.user?.id !== ownerId) {
      throw new AuthApiError("로그인한 회원이 바뀌었어요. 저장된 정보를 다시 확인해 주세요.", "account_changed", 409);
    }
  }

  async function profileContext(path, read, { signal, ownerId } = {}) {
    let value = read(await request(path, { signal }));
    if (!value.session.authenticated && value.session.refresh_available && !signal?.aborted) {
      const recovered = await recover();
      if (recovered.authenticated) {
        sameOwner(recovered, ownerId);
        value = read(await request(path, { signal }));
        if (value.session.authenticated) sameOwner(value.session, recovered.user.id);
      } else value = { ...value, session: recovered };
    }
    if (signal?.aborted) throw new DOMException("로그인 확인을 닫았습니다.", "AbortError");
    if (value.session.authenticated) sameOwner(value.session, ownerId);
    lastSession = value.session;
    return value;
  }

  async function memberRequest(path, { method = "GET", payload, signal, ownerId } = {}) {
    if (method !== "GET" && (typeof ownerId !== "string" || !ownerId)) {
      throw new AuthApiError("회원 정보를 다시 확인한 뒤 저장해 주세요.", "invalid_owner_context");
    }
    if (method !== "GET") return withSessionLock(async () => {
      let current = await rawSession({ signal });
      if (!current.authenticated && current.refresh_available) {
        if (typeof locks?.request !== "function") throw new AuthApiError("다시 로그인한 뒤 저장해 주세요.", "auth_refresh_unavailable", 401);
        current = await recoverUnlocked();
      }
      if (!current.authenticated) throw new AuthApiError("내 사주를 저장하려면 로그인해 주세요.", "auth_expired", 401);
      sameOwner(current, ownerId || lastSession?.user?.id);
      lastSession = current;
      try { return await request(path, { method, payload, signal, csrf: current.csrf_token }); }
      catch (error) {
        if (error.status === 401 && error.code === "unauthorized" && typeof locks?.request === "function" && !signal?.aborted) {
          const recovered = await recoverUnlocked();
          if (!recovered.authenticated) throw new AuthApiError("로그인 시간이 지났어요. 다시 로그인해 주세요.", "auth_expired", 401);
          sameOwner(recovered, ownerId || current.user.id);
          lastSession = recovered;
          throw new AuthApiError("로그인을 다시 확인했어요. 내용을 확인한 뒤 저장 버튼을 다시 눌러 주세요.", "save_confirmation_required", 401);
        }
        throw error;
      }
    });
    let current = await session({ signal });
    if (!current.authenticated) throw new AuthApiError("내 사주를 보려면 로그인해 주세요.", "auth_expired", 401);
    sameOwner(current, ownerId);
    try {
      return await request(path, { method, payload, signal, csrf: current.csrf_token });
    } catch (error) {
      // These owner-profile routes reject unauthorized requests before mutation.
      // Do not replay CSRF errors, timeouts, transport errors or unknown failures.
      if (error.status !== 401 || error.code !== "unauthorized" || signal?.aborted) throw error;
      current = await recover();
      lastSession = current;
      if (!current.authenticated) throw new AuthApiError("로그인 시간이 지났어요. 다시 로그인해 주세요.", "auth_expired", 401);
      sameOwner(current, ownerId);
      return request(path, { method, payload, signal, csrf: current.csrf_token });
    }
  }

  function profilePath(id) {
    if (typeof id !== "string" || !PROFILE_ID_PATTERN.test(id)) {
      throw new AuthApiError("선택한 사주 정보를 다시 확인해 주세요.", "invalid_profile_id");
    }
    return `/v1/auth/browser/me/profiles/${id}`;
  }

  function startCalculation(ownerId, signal) {
    if (typeof ownerId !== "string" || !ownerId) throw new AuthApiError("로그인 후 운세를 선택해 주세요.", "invalid_owner_context", 401);
    return withSessionLock(async () => {
      if (signal?.aborted) throw new DOMException("요청을 닫았습니다.", "AbortError");
      let current = await rawSession({ signal });
      if (!current.authenticated && current.refresh_available) {
        if (typeof locks?.request !== "function") throw new AuthApiError("안전한 확인을 위해 다시 로그인해 주세요.", "auth_refresh_unavailable", 401);
        current = await recoverUnlocked();
      }
      if (!current.authenticated) throw new AuthApiError("운세를 보려면 로그인해 주세요.", "unauthorized", 401);
      sameOwner(current, ownerId); lastSession = current;
      return current.csrf_token;
    });
  }

  async function checkCalculationOwner(ownerId, signal) {
    const current = await session({ signal });
    if (!current.authenticated) throw new AuthApiError("로그인 상태가 바뀌었어요. 다시 로그인해 주세요.", "unauthorized", 401);
    sameOwner(current, ownerId);
    return current.csrf_token;
  }

  function postCalculation(path, payload, csrf, { signal, timeoutMs: calculationTimeout = timeoutMs } = {}) {
    if (!CALCULATION_PATHS.has(path)) throw new AuthApiError("선택한 운세를 다시 확인해 주세요.", "unknown_service");
    if (signal?.aborted) throw new DOMException("요청을 닫았습니다.", "AbortError");
    // Do not hold the refresh/logout lock while Bedrock is generating prose.
    // A rejected, timed-out or interrupted POST is never automatically replayed.
    return request(path, { method: "POST", payload, csrf, signal,
      requestTimeoutMs: Math.min(REQUEST_TIMEOUT_MS, Math.max(1, calculationTimeout)) });
  }

  async function calculationRequest(path, payload, { ownerId, signal, timeoutMs: calculationTimeout } = {}) {
    if (!CALCULATION_PATHS.has(path)) throw new AuthApiError("선택한 운세를 다시 확인해 주세요.", "unknown_service");
    const snapshot = JSON.parse(JSON.stringify(payload));
    const proof = await startCalculation(ownerId, signal);
    const result = await postCalculation(path, snapshot, proof, { signal, timeoutMs: calculationTimeout });
    await checkCalculationOwner(ownerId, signal);
    return result;
  }

  async function readFortune(service, payload, { ownerId, signal, onPreview, timeoutMs: readingTimeout = REQUEST_TIMEOUT_MS } = {}) {
    const selected = findService(service?.id);
    if (!selected || selected.path !== service.path) {
      throw new AuthApiError("선택한 운세를 다시 확인해 주세요.", "unknown_service");
    }
    // Keep both protected requests tied to the same input even while the UI waits.
    const snapshot = JSON.parse(JSON.stringify({ ...payload, include_ai: true }));
    const paired = serviceOptions(selected).requiresPartner;
    const previewInput = { service_id: selected.id, birth: snapshot.birth };
    if (paired) previewInput.partner = snapshot.partner;
    const proof = await startCalculation(ownerId, signal);
    const calculated = await postCalculation(paired ? "/v1/saju/preview-pair" : "/v1/saju/preview", previewInput, proof, { signal });
    const readingProof = await checkCalculationOwner(ownerId, signal);
    const preview = paired ? calculated : { saju: calculated };
    if (!overviewObject(preview?.saju) || (paired && !overviewObject(preview.partner_saju))) throw invalidResponse();
    onPreview(preview);
    const reading = await requestFortune(selected, snapshot, {
      signal, timeoutMs: readingTimeout,
      authenticatedRequest: async (path, body, options) => {
        const result = await postCalculation(path, body, readingProof, options);
        await checkCalculationOwner(ownerId, signal);
        return result;
      },
    });
    if (typeof reading.content !== "string" || !reading.content.trim()) {
      throw new FortuneApiError("운세 풀이를 확인하지 못했어요. 잠시 후 다시 시도해 주세요.", "invalid_response");
    }
    return reading;
  }

  return {
    async providers(options) { return readProviders(await request("/v1/auth/browser/providers", options)); },
    session,
    readFortune,
    memberOverview(options) { return profileContext("/v1/auth/browser/me/overview", readMemberOverview, options); },
    fortuneContext(options) { return profileContext("/v1/auth/browser/me/fortune-context", readMemberProfileContext, options); },
    async logout(csrf, options = {}) {
      if (typeof csrf !== "string" || !CSRF_PATTERN.test(csrf)) throw new AuthApiError("로그인 상태를 다시 확인해 주세요.", "invalid_csrf");
      return withSessionLock(async () => {
        const current = await rawSession(options);
        const result = current.csrf_token ? await request("/v1/auth/browser/logout", {
          ...options, method: "POST", csrf: current.csrf_token,
        }) : { logged_out: true };
        if (result?.logged_out !== true) throw invalidResponse();
        lastSession = anonymous();
        return result;
      });
    },
    getBirth(options) { return memberRequest("/v1/auth/browser/me/birth", options); },
    saveBirth(birth, options = {}) { return memberRequest("/v1/auth/browser/me/birth", { ...options, method: "PUT", payload: birth }); },
    patchBirth(changes, options = {}) { return memberRequest("/v1/auth/browser/me/birth", { ...options, method: "PATCH", payload: changes }); },
    getSaju(options) { return memberRequest("/v1/auth/browser/me/saju", options); },
    // CR-038 / T-063: all family profiles share the existing owner, cookie and CSRF checks.
    listProfiles(options) { return memberRequest("/v1/auth/browser/me/profiles", options); },
    getProfile(id, options) { return memberRequest(profilePath(id), options); },
    createProfile(profile, options = {}) {
      return memberRequest("/v1/auth/browser/me/profiles", { ...options, method: "POST", payload: profile });
    },
    updateProfile(id, profile, options = {}) {
      return memberRequest(profilePath(id), { ...options, method: "PUT", payload: profile });
    },
    getProfileSaju(id, options) { return memberRequest(`${profilePath(id)}/saju`, options); },
    calculateSaju(birth, { serviceId, ...options } = {}) {
      if (!SERVICES.some((service) => service.id === serviceId)) throw new AuthApiError("선택한 운세를 다시 확인해 주세요.", "unknown_service");
      return calculationRequest("/v1/saju/preview", { service_id: serviceId, birth }, options);
    },
    calculateSajuPair(birth, partner, { serviceId, ...options } = {}) {
      const service = findService(serviceId);
      if (!service || !serviceOptions(service).requiresPartner) {
        throw new AuthApiError("선택한 운세를 다시 확인해 주세요.", "unknown_service");
      }
      return calculationRequest("/v1/saju/preview-pair", { service_id: serviceId, birth, partner }, options);
    },
    fortune(service, payload, { ownerId, signal, timeoutMs: readingTimeout = REQUEST_TIMEOUT_MS } = {}) {
      return requestFortune(service, payload, { signal, timeoutMs: readingTimeout,
        authenticatedRequest: (path, body, options) => calculationRequest(path, body, { ...options, ownerId }) });
    },
  };
}
