/** CR-032 / T-053: browser sessions use HttpOnly cookies, never JavaScript tokens. */
import { API_BASE_URL, sha256Body } from "./fortune-api.js";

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
  if (data?.authenticated === false && data.user == null && data.csrf_token == null) {
    return { authenticated: false, user: null, csrf_token: null };
  }
  if (data?.authenticated !== true || !data.user || typeof data.user !== "object" || Array.isArray(data.user)
    || typeof data.csrf_token !== "string" || !CSRF_PATTERN.test(data.csrf_token)) throw invalidResponse();
  const nickname = typeof data.user.nickname === "string" ? data.user.nickname.trim().slice(0, 80) : "";
  // Only the displayed nickname stays in memory; user IDs, emails and provider
  // tokens are not needed by the header and are not copied into client state.
  return { authenticated: true, user: { nickname: nickname || "회원" }, csrf_token: data.csrf_token };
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

export function createAuthClient({ fetchImpl = globalThis.fetch, cryptoImpl = globalThis.crypto, timeoutMs = 15000 } = {}) {
  async function request(path, { method = "GET", csrf, signal } = {}) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (signal?.aborted) cancel();
    signal?.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = { Accept: "application/json" };
      const body = method === "POST" ? "{}" : undefined;
      if (body) {
        if (typeof csrf !== "string" || !CSRF_PATTERN.test(csrf)) throw new AuthApiError("로그인 상태를 다시 확인해 주세요.", "invalid_csrf");
        headers["Content-Type"] = "application/json";
        headers["X-Woonari-CSRF"] = csrf;
        headers["x-amz-content-sha256"] = await sha256Body(body, cryptoImpl);
      }
      const response = await fetchImpl(API_BASE_URL + path, {
        method, credentials: "include", mode: "cors", cache: "no-store", referrerPolicy: "no-referrer",
        headers, ...(body ? { body } : {}), signal: controller.signal,
      });
      if (response.status === 401) {
        if (method === "GET") return { authenticated: false, user: null, csrf_token: null };
        throw new AuthApiError("로그인 시간이 지났어요. 다시 로그인해 주세요.", "auth_expired", 401);
      }
      if (!response.ok) throw new AuthApiError("지금은 로그인을 확인할 수 없어요. 잠시 후 다시 확인해 주세요.", "auth_unavailable", response.status);
      let result;
      try { result = await response.json(); } catch { throw invalidResponse(); }
      return result;
    } catch (error) {
      if (signal?.aborted) throw new DOMException("로그인 확인을 닫았습니다.", "AbortError");
      if (error instanceof AuthApiError) throw error;
      throw new AuthApiError("로그인 서버에 연결하지 못했어요. 잠시 후 다시 확인해 주세요.", "auth_unavailable");
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
    }
  }
  return {
    async providers(options) { return readProviders(await request("/v1/auth/browser/providers", options)); },
    async session(options) { return readSession(await request("/v1/auth/browser/session", options)); },
    async logout(csrf, options = {}) {
      const result = await request("/v1/auth/browser/logout", { ...options, method: "POST", csrf });
      if (result?.logged_out !== true) throw invalidResponse();
      return result;
    },
  };
}
