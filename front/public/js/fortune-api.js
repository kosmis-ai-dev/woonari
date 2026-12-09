/** CR-029 / T-050: local API for loopback pages; HTTPS API for deployment. */
import { SERVICES } from "./services.js";

export function apiBaseUrlForHostname(hostname = globalThis.location?.hostname) {
  if (hostname === "localhost" || hostname === "127.0.0.1") {
    return `http://${hostname}:9090`;
  }
  return "https://api.woonari.com";
}

export const API_BASE_URL = apiBaseUrlForHostname();
export const REQUEST_TIMEOUT_MS = 150000;
const ALLOWED_PATHS = new Set(SERVICES.map((service) => service.path));

export class FortuneApiError extends Error {
  constructor(message, code = "request_failed", status = 0) {
    super(message);
    this.name = "FortuneApiError";
    this.code = code;
    this.status = status;
  }
}

function publicError(response, data) {
  const code = typeof data?.error?.code === "string" ? data.error.code : "request_failed";
  if (code === "ai_jargon_detected" || code === "ai_repetitive_response") {
    return new FortuneApiError("편하게 읽을 수 있는 풀이를 완성하지 못했어요. 잠시 후 다시 요청해 주세요.", code, response.status);
  }
  if (code === "ai_daily_limit_reached") {
    return new FortuneApiError(
      "오늘 준비한 풀이 이용량을 모두 사용했어요. 한국시간 자정 이후 다시 이용해 주세요.",
      code,
      response.status,
    );
  }
  if (response.status === 429) {
    return new FortuneApiError("요청이 잠시 몰리고 있어요. 조금 기다린 뒤 다시 시도해 주세요.", code, 429);
  }
  if (response.status === 422) {
    const message = data?.error?.message;
    return new FortuneApiError(
      typeof message === "string" && message.length < 400
        ? message
        : "생년월일·태어난 시각·양력과 음력 선택을 다시 확인해 주세요.",
      code,
      response.status,
    );
  }
  if (response.status === 401) {
    return new FortuneApiError("운세를 보려면 로그인해 주세요. 로그인 후 다시 요청할 수 있어요.", code, 401);
  }
  if (response.status === 403) {
    return new FortuneApiError("로그인 상태를 다시 확인한 뒤 운세 버튼을 눌러 주세요.", code, 403);
  }
  if (code === "login_unavailable") {
    return new FortuneApiError("로그인 서비스를 준비하고 있어요. 잠시 후 다시 이용해 주세요.", code, response.status);
  }
  return new FortuneApiError(
    response.status === 404
      ? "이 풀이를 준비하고 있어요. 다른 운세를 먼저 둘러봐 주세요."
      : "풀이를 준비하는 중 문제가 생겼어요. 잠시 후 다시 시도해 주세요.",
    code,
    response.status,
  );
}

export async function sha256Body(body, cryptoImpl = globalThis.crypto) {
  if (!cryptoImpl?.subtle) {
    throw new FortuneApiError("안전한 연결에서 풀이를 요청해 주세요. 최신 브라우저로 다시 열어주세요.", "secure_context_required");
  }
  const bytes = new TextEncoder().encode(body);
  const hash = await cryptoImpl.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function requestFortune(service, payload, {
  signal,
  authenticatedRequest,
  timeoutMs = REQUEST_TIMEOUT_MS,
} = {}) {
  if (!ALLOWED_PATHS.has(service?.path)) {
    throw new FortuneApiError("선택한 운세를 다시 확인해 주세요.", "unknown_service");
  }
  if (typeof authenticatedRequest !== "function") {
    throw new FortuneApiError("운세를 보려면 로그인해 주세요.", "login_required", 401);
  }
  if (signal?.aborted) throw new DOMException("요청을 닫았습니다.", "AbortError");
  try {
    // CR-041: only the owner-checked cookie/CSRF transport may submit a reading.
    // It hashes the exact UTF-8 JSON and never replays this model request.
    const data = await authenticatedRequest(service.path, payload, { signal, timeoutMs });
    if (signal?.aborted) throw new DOMException("요청을 닫았습니다.", "AbortError");
    if (!data || typeof data !== "object" || !data.result || typeof data.result !== "object") {
      throw new FortuneApiError("풀이 결과를 확인하지 못했어요. 잠시 후 다시 시도해 주세요.", "invalid_response");
    }
    return data;
  } catch (error) {
    if (signal?.aborted || error?.name === "AbortError") throw new DOMException("요청을 닫았습니다.", "AbortError");
    if (error?.code === "request_timeout") {
      throw new FortuneApiError("풀이 응답이 늦어지고 있어요. 잠시 후 다시 확인해 주세요.", "request_timeout");
    }
    if (error instanceof FortuneApiError) throw error;
    if (error?.code === "account_changed") {
      throw new FortuneApiError("로그인한 회원이 바뀌었어요. 다시 확인해 주세요.", "account_changed", 409);
    }
    if (error?.status) throw publicError({ status: error.status }, {
      error: { code: error.code, message: error.status === 422 ? error.message : undefined },
    });
    throw new FortuneApiError("연결이 원활하지 않아요. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.", "connection_failed");
  }
}
