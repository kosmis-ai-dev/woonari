"""CR-032 / T-053: host-only browser sessions alongside the existing Bearer API."""

from __future__ import annotations

import hashlib
import hmac
import re
from dataclasses import dataclass
from urllib.parse import urlencode, urlsplit

from fastapi import APIRouter, Query, Request, Response
from fastapi.responses import RedirectResponse

from app.auth_models import AuthUser, LogoutResult, SocialProvider
from app.auth_service import STATE_SECONDS, AuthService, cookie_name
from app.errors import DomainError
from app.models import Model

TAG = "브라우저 로그인"
_NAMES = {SocialProvider.kakao: "카카오", SocialProvider.google: "구글", SocialProvider.naver: "네이버"}
_CSRF = re.compile(r"[a-f0-9]{64}\Z")
_COOKIE_PREFIX = "wnb_"


@dataclass(frozen=True)
class BrowserTarget:
    prefix: str
    frontend_origin: str
    api_base: str


_TARGETS = (
    BrowserTarget("wnb_apex_", "https://woonari.com", "https://api.woonari.com"),
    BrowserTarget("wnb_www_", "https://www.woonari.com", "https://api.woonari.com"),
    BrowserTarget("wnb_ip_", "http://127.0.0.1:5178", "http://127.0.0.1:9090"),
    BrowserTarget("wnb_local_", "http://localhost:5178", "http://localhost:9090")
)
_LOCAL_API_BASES = frozenset({"http://127.0.0.1:9090", "http://localhost:9090"})


class BrowserProviderInfo(Model):
    provider: SocialProvider
    name: str
    configured: bool
    login_path: str


class BrowserProviderList(Model):
    items: list[BrowserProviderInfo]


class BrowserSession(Model):
    authenticated: bool = False
    user: AuthUser | None = None
    csrf_token: str | None = None


def target_for_origin(origin: str | None) -> BrowserTarget:
    for target in _TARGETS:
        if origin == target.frontend_origin:
            return target
    raise DomainError("browser_origin_invalid", "허용된 운세 화면에서 로그인을 시작해 주세요.", 403)


def target_for_cookie(cookie: str | None) -> BrowserTarget | None:
    if isinstance(cookie, str):
        for target in _TARGETS:
            if cookie.startswith(target.prefix):
                return target
        if cookie.startswith(_COOKIE_PREFIX):
            raise DomainError("oauth_state_invalid", "로그인 요청이 유효하지 않습니다. 다시 시작하세요.", 400)
    return None


def browser_service(service: AuthService, target: BrowserTarget) -> AuthService:
    """Only fixed production or explicit loopback bases may replace callbacks."""
    configured = service.settings.auth_public_base_url
    if (
        (target.api_base in _LOCAL_API_BASES and configured not in _LOCAL_API_BASES)
        or (target.api_base == "https://api.woonari.com" and configured != target.api_base)
    ):
        raise DomainError("browser_origin_invalid", "현재 로그인 서버와 운세 화면의 주소를 확인하세요.", 403)
    settings = service.settings.model_copy(update={"auth_public_base_url": target.api_base})
    return AuthService(settings, service.store, service.gateway, clock=service.clock)


def _local_naver_target(service: AuthService, target: BrowserTarget, provider: SocialProvider) -> BrowserTarget:
    """CR-034: use the configured local callback host before creating state."""
    if provider == SocialProvider.naver and target.api_base in _LOCAL_API_BASES:
        configured = service.settings.auth_public_base_url
        for candidate in _TARGETS:
            if candidate.api_base in _LOCAL_API_BASES and candidate.api_base == configured:
                return candidate
    return target


def validate_browser_host(request: Request, target: BrowserTarget) -> None:
    # CloudFront replaces the production Host with its Lambda origin host.
    # Local callbacks must remain on the same explicit loopback cookie host.
    expected = urlsplit(target.api_base)
    if expected.scheme == "http" and (
        request.url.scheme != "http" or request.url.hostname != expected.hostname or request.url.port != 9090
    ):
        raise DomainError("browser_origin_invalid", "로그인을 시작한 로컬 주소에서 계속해 주세요.", 403)


def session_cookie_name(secure: bool) -> str:
    return "__Host-woonari_browser_session" if secure else "woonari_browser_session"


def _session_cookie(response: Response, *, secure: bool, value: str, max_age: int) -> None:
    response.set_cookie(
        session_cookie_name(secure), value, max_age=max_age, path="/",
        secure=secure, httponly=True, samesite="lax"
    )


def clear_session_cookie(response: Response, *, secure: bool) -> None:
    response.delete_cookie(
        session_cookie_name(secure), path="/", secure=secure, httponly=True, samesite="lax"
    )


def clear_state_cookie(response: Response, service: AuthService, provider: SocialProvider) -> None:
    response.delete_cookie(
        cookie_name(provider), path="/v1/auth", secure=service.settings.secure_cookie,
        httponly=True, samesite="lax"
    )


def csrf_for(access_token: str) -> str:
    # The browser cannot read the opaque cookie. This domain-separated proof is
    # returned only to an exact allowed Origin and remains bound to that cookie.
    return hmac.new(access_token.encode("utf-8"), b"woonari-browser-csrf-v1", hashlib.sha256).hexdigest()


def browser_callback_response(service: AuthService, target: BrowserTarget, provider: SocialProvider, result):
    response = RedirectResponse(target.frontend_origin + "/?login=success", status_code=303)
    _session_cookie(
        response, secure=service.settings.secure_cookie, value=result.access_token,
        max_age=result.expires_in
    )
    clear_state_cookie(response, service, provider)
    return response


def browser_callback_failure(service: AuthService, target: BrowserTarget, provider: SocialProvider, error: DomainError):
    # State errors have not authenticated the prefix. They must not redirect.
    if error.code not in {"social_access_denied", "social_login_failed", "social_provider_error"}:
        raise error
    outcome = "cancelled" if error.code == "social_access_denied" else "error"
    response = RedirectResponse(target.frontend_origin + "/?login=" + outcome, status_code=303)
    clear_state_cookie(response, service, provider)
    return response


def browser_auth_router(*, enabled: bool) -> APIRouter:
    router = APIRouter(prefix="/v1/auth/browser", tags=[TAG])

    @router.get("/providers", response_model=BrowserProviderList, summary="브라우저 로그인 제공자·준비 상태")
    def providers(request: Request):
        settings = request.app.state.auth_settings
        return BrowserProviderList(items=[BrowserProviderInfo(
            provider=provider, name=_NAMES[provider],
            configured=enabled and settings.configured(provider),
            login_path=f"/v1/auth/browser/{provider}/login"
        ) for provider in SocialProvider])

    @router.get("/session", response_model=BrowserSession, summary="브라우저 로그인 상태 확인")
    async def session(request: Request, response: Response):
        target_for_origin(request.headers.get("origin"))
        service = request.app.state.auth_service
        secure = request.app.state.auth_settings.secure_cookie
        access = request.cookies.get(session_cookie_name(secure))
        if service is None or not access:
            if access:
                clear_session_cookie(response, secure=secure)
            return BrowserSession()
        try:
            user = await service.me(access)
        except DomainError as error:
            if error.status != 401:
                raise
            clear_session_cookie(response, secure=secure)
            return BrowserSession()
        return BrowserSession(authenticated=True, user=user, csrf_token=csrf_for(access))

    if not enabled:
        return router

    @router.get("/{provider}/login", summary="브라우저 소셜 로그인 시작", response_class=RedirectResponse)
    async def login(
        provider: SocialProvider, request: Request,
        frontend_origin: str = Query(max_length=200)
    ):
        target = target_for_origin(frontend_origin)
        validate_browser_host(request, target)
        original = request.app.state.auth_service
        service = browser_service(original, target)
        canonical = _local_naver_target(original, target, provider)
        if canonical != target and service.settings.configured(provider):
            # Only fixed loopback destinations are selected. Start a fresh
            # browser-bound attempt on that host so its state cookie, callback
            # and frontend session all remain together.
            query = urlencode({"frontend_origin": canonical.frontend_origin})
            return RedirectResponse(
                canonical.api_base + "/v1/auth/browser/naver/login?" + query, status_code=302
            )
        result, cookie = await service.begin(provider, browser_origin=target.frontend_origin)
        response = RedirectResponse(result.authorization_url, status_code=302)
        response.set_cookie(
            cookie_name(provider), cookie, max_age=STATE_SECONDS, path="/v1/auth",
            secure=service.settings.secure_cookie, httponly=True, samesite="lax"
        )
        return response

    @router.post("/logout", response_model=LogoutResult, summary="브라우저 로그아웃")
    async def logout(request: Request, response: Response):
        target_for_origin(request.headers.get("origin"))
        service = request.app.state.auth_service
        secure = service.settings.secure_cookie
        access = request.cookies.get(session_cookie_name(secure))
        csrf = request.headers.get("x-woonari-csrf", "")
        if not access or not _CSRF.fullmatch(csrf) or not hmac.compare_digest(csrf, csrf_for(access)):
            raise DomainError("csrf_invalid", "로그인 화면을 다시 확인한 뒤 요청해 주세요.", 403)
        await service.logout_browser(access)
        clear_session_cookie(response, secure=secure)
        return LogoutResult()

    return router
