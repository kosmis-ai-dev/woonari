"""CR-032 / T-053: host-only browser sessions alongside the existing Bearer API."""

from __future__ import annotations

import hashlib
import hmac
import re
from dataclasses import dataclass
from urllib.parse import urlencode, urlsplit
from uuid import UUID

from fastapi import APIRouter, Query, Request, Response
from fastapi.responses import JSONResponse, RedirectResponse

from app.auth_models import (
    AuthUser,
    BirthProfilePatch,
    LogoutResult,
    MemberBirthProfile,
    SajuProfile,
    SajuProfileInput,
    SajuProfileList,
    SocialProvider,
)
from app.auth_service import STATE_SECONDS, AuthService, cookie_name, is_refresh_token
from app.errors import DomainError
from app.models import Birth, Model
from app.public_errors import public_error
from app.public_models import PublicSajuResult
from app.public_results import saju_result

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
    refresh_available: bool = False
    requires_birth_registration: bool = False


class BrowserChartError(Model):
    code: str
    message: str


class BrowserMemberOverview(Model):
    session: BrowserSession
    profile: MemberBirthProfile | None = None
    saju: PublicSajuResult | None = None
    saju_error: BrowserChartError | None = None


class BrowserFortuneContext(Model):
    session: BrowserSession
    profile: MemberBirthProfile | None = None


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


def refresh_cookie_name(secure: bool) -> str:
    return "__Host-woonari_browser_refresh" if secure else "woonari_browser_refresh"


def _session_cookie(response: Response, *, secure: bool, value: str, max_age: int) -> None:
    response.set_cookie(
        session_cookie_name(secure), value, max_age=max_age, path="/",
        secure=secure, httponly=True, samesite="lax"
    )


def _refresh_cookie(response: Response, *, secure: bool, value: str, max_age: int) -> None:
    response.set_cookie(
        refresh_cookie_name(secure), value, max_age=max_age, path="/",
        secure=secure, httponly=True, samesite="lax"
    )


def clear_session_cookie(response: Response, *, secure: bool) -> None:
    response.delete_cookie(
        session_cookie_name(secure), path="/", secure=secure, httponly=True, samesite="lax"
    )


def clear_browser_cookies(response: Response, *, secure: bool) -> None:
    clear_session_cookie(response, secure=secure)
    response.delete_cookie(
        refresh_cookie_name(secure), path="/", secure=secure, httponly=True, samesite="lax"
    )


def clear_state_cookie(response: Response, service: AuthService, provider: SocialProvider) -> None:
    response.delete_cookie(
        cookie_name(provider), path="/v1/auth", secure=service.settings.secure_cookie,
        httponly=True, samesite="lax"
    )


def csrf_for(token: str) -> str:
    # The browser cannot read the opaque cookie. This domain-separated proof is
    # returned only to an exact allowed Origin and remains bound to that cookie.
    return hmac.new(token.encode("utf-8"), b"woonari-browser-csrf-v1", hashlib.sha256).hexdigest()


def _cookies(request: Request) -> tuple[str | None, str | None, bool]:
    secure = request.app.state.auth_settings.secure_cookie
    access = request.cookies.get(session_cookie_name(secure))
    refresh = request.cookies.get(refresh_cookie_name(secure))
    return access, refresh if is_refresh_token(refresh) else None, secure


def _require_csrf(request: Request, token: str | None) -> None:
    target_for_origin(request.headers.get("origin"))
    if not _matches_csrf(request, token):
        raise DomainError("csrf_invalid", "로그인 화면을 다시 확인한 뒤 요청해 주세요.", 403)


def _matches_csrf(request: Request, token: str | None) -> bool:
    proof = request.headers.get("x-woonari-csrf", "")
    return bool(token and _CSRF.fullmatch(proof) and hmac.compare_digest(proof, csrf_for(token)))


def browser_access(request: Request, *, write: bool = False) -> str:
    """CR-041: share the exact Origin/access-cookie proof for member operations."""
    target_for_origin(request.headers.get("origin"))
    access, _, _ = _cookies(request)
    if not access:
        raise DomainError("unauthorized", "로그인이 필요합니다.", 401)
    if write:
        _require_csrf(request, access)
    return access


def _unauthorized_response(error: DomainError, *, secure: bool) -> JSONResponse:
    status, body = public_error(error)
    response = JSONResponse(body, status_code=status, headers={"WWW-Authenticate": "Bearer"})
    clear_browser_cookies(response, secure=secure)
    return response


def _set_login_cookies(response: Response, result, *, secure: bool) -> None:
    _session_cookie(response, secure=secure, value=result.access_token, max_age=result.expires_in)
    _refresh_cookie(response, secure=secure, value=result.refresh_token, max_age=result.refresh_expires_in)


def _session_cookies(
    request: Request, response: Response
) -> tuple[AuthService | None, str | None, str | None, bool]:
    target_for_origin(request.headers.get("origin"))
    service = request.app.state.auth_service
    access, refresh, secure = _cookies(request)
    if service is None:
        if access or request.cookies.get(refresh_cookie_name(secure)):
            clear_browser_cookies(response, secure=secure)
        return None, None, None, secure
    if request.cookies.get(refresh_cookie_name(secure)) and refresh is None:
        response.delete_cookie(
            refresh_cookie_name(secure), path="/", secure=secure, httponly=True, samesite="lax"
        )
    return service, access, refresh, secure


def _anonymous_session(refresh: str | None) -> BrowserSession:
    return BrowserSession(refresh_available=refresh is not None, csrf_token=csrf_for(refresh) if refresh else None)


def _member_session(
    user: AuthUser, birth: MemberBirthProfile, access: str, refresh: str | None
) -> BrowserSession:
    return BrowserSession(
        authenticated=True, user=user, csrf_token=csrf_for(access),
        refresh_available=refresh is not None, requires_birth_registration=birth.birth is None
    )


async def _authenticated_session(service: AuthService, access: str, refresh: str | None) -> BrowserSession:
    user, birth = await service.read_fortune_context(access)
    return _member_session(user, birth, access, refresh)


def browser_callback_response(service: AuthService, target: BrowserTarget, provider: SocialProvider, result):
    response = RedirectResponse(target.frontend_origin + "/my-saju.html?login=success", status_code=303)
    _set_login_cookies(response, result, secure=service.settings.secure_cookie)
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
        service, access, refresh, secure = _session_cookies(request, response)
        if service is None or not access:
            return _anonymous_session(refresh)
        try:
            return await _authenticated_session(service, access, refresh)
        except DomainError as error:
            if error.status != 401:
                raise
            clear_session_cookie(response, secure=secure)
            return _anonymous_session(refresh)

    @router.get(
        "/me/fortune-context", response_model=BrowserFortuneContext,
        include_in_schema=enabled, summary="운세 입력 준비 · 로그인 상태와 내 저장 사주"
    )
    async def fortune_context(request: Request, response: Response) -> BrowserFortuneContext:
        service, access, refresh, secure = _session_cookies(request, response)
        if service is None or not access:
            return BrowserFortuneContext(session=_anonymous_session(refresh))
        try:
            user, profile = await service.read_fortune_context(access)
        except DomainError as error:
            if error.status != 401:
                raise
            clear_session_cookie(response, secure=secure)
            return BrowserFortuneContext(session=_anonymous_session(refresh))
        return BrowserFortuneContext(session=_member_session(user, profile, access, refresh), profile=profile)

    @router.get(
        "/me/overview", response_model=BrowserMemberOverview,
        include_in_schema=enabled, summary="내 사주·만세력 첫 화면"
    )
    async def member_overview(request: Request, response: Response) -> BrowserMemberOverview:
        service, access, refresh, secure = _session_cookies(request, response)
        if service is None or not access:
            return BrowserMemberOverview(session=_anonymous_session(refresh))
        try:
            user, profile, chart = await service.read_member_overview(access)
        except DomainError as error:
            if error.status != 401:
                raise
            clear_session_cookie(response, secure=secure)
            return BrowserMemberOverview(session=_anonymous_session(refresh))
        state = _member_session(user, profile, access, refresh)
        if isinstance(chart, DomainError):
            _, body = public_error(chart)
            return BrowserMemberOverview(session=state, profile=profile, saju_error=BrowserChartError(**body["error"]))
        return BrowserMemberOverview(session=state, profile=profile, saju=saju_result(chart) if chart is not None else None)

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
        access, refresh, secure = _cookies(request)
        use_access = _matches_csrf(request, access)
        _require_csrf(request, access if use_access else refresh)
        try:
            # Never validate one session's proof and revoke another cookie's
            # family if two different accounts' cookies have been mixed.
            if use_access:
                await service.logout_browser(access)
            else:
                await service.logout_browser(refresh_token=refresh)
        except DomainError as error:
            if error.status != 401:
                raise
            return _unauthorized_response(error, secure=secure)
        clear_browser_cookies(response, secure=secure)
        return LogoutResult()

    @router.post("/refresh", response_model=BrowserSession, summary="브라우저 로그인 갱신 · 최초 로그인부터48시간")
    async def refresh_session(request: Request, response: Response):
        target_for_origin(request.headers.get("origin"))
        _, refresh, secure = _cookies(request)
        if refresh is None:
            return _unauthorized_response(
                DomainError("unauthorized", "다시 로그인해 주세요.", 401), secure=secure
            )
        # A stale proof from another tab is rejected before touching the store.
        _require_csrf(request, refresh)
        service = request.app.state.auth_service
        try:
            result = await service.refresh(refresh)
        except DomainError as error:
            if error.status != 401:
                raise
            return _unauthorized_response(error, secure=secure)
        try:
            value = await _authenticated_session(service, result.access_token, result.refresh_token)
        except DomainError as error:
            if error.status == 401:
                return _unauthorized_response(error, secure=secure)
            # The refresh rotation already committed. Preserve its new cookies
            # if a later profile read fails, rather than strand the browser with
            # a consumed token that would trip replay protection next time.
            status, body = public_error(error)
            failure = JSONResponse(body, status_code=status)
            _set_login_cookies(failure, result, secure=secure)
            return failure
        _set_login_cookies(response, result, secure=secure)
        return value

    @router.get("/me/birth", response_model=MemberBirthProfile, summary="내 생년월일시 조회 · 브라우저 로그인")
    async def get_birth(request: Request):
        return await request.app.state.auth_service.get_birth(browser_access(request))

    @router.put("/me/birth", response_model=MemberBirthProfile, summary="내 생년월일시 필수 등록·전체 수정")
    async def put_birth(request: Request, body: Birth):
        return await request.app.state.auth_service.put_birth(browser_access(request, write=True), body)

    @router.patch("/me/birth", response_model=MemberBirthProfile, summary="내 생년월일시 일부 수정")
    async def patch_birth(request: Request, body: BirthProfilePatch):
        return await request.app.state.auth_service.patch_birth(browser_access(request, write=True), body)

    @router.get("/me/saju", response_model=PublicSajuResult, summary="내 저장 정보로 만세력 보기")
    async def own_saju(request: Request):
        result = await request.app.state.auth_service.get_saved_saju(browser_access(request))
        return saju_result(result)

    @router.get("/me/profiles", response_model=SajuProfileList, summary="내 가족·지인 사주 목록")
    async def list_profiles(request: Request) -> SajuProfileList:
        return await request.app.state.auth_service.list_saju_profiles(browser_access(request))

    @router.post("/me/profiles", response_model=SajuProfile, status_code=201, summary="가족·지인 사주 추가")
    async def create_profile(request: Request, body: SajuProfileInput) -> SajuProfile:
        return await request.app.state.auth_service.create_saju_profile(browser_access(request, write=True), body)

    @router.get("/me/profiles/{profile_id}", response_model=SajuProfile, summary="내가 등록한 사주 조회")
    async def get_profile(request: Request, profile_id: UUID) -> SajuProfile:
        return await request.app.state.auth_service.get_saju_profile(browser_access(request), str(profile_id))

    @router.put("/me/profiles/{profile_id}", response_model=SajuProfile, summary="가족·지인 사주 전체 수정")
    async def update_profile(request: Request, profile_id: UUID, body: SajuProfileInput) -> SajuProfile:
        return await request.app.state.auth_service.update_saju_profile(browser_access(request, write=True), str(profile_id), body)

    @router.get("/me/profiles/{profile_id}/saju", response_model=PublicSajuResult, summary="등록한 가족·지인의 만세력 보기")
    async def profile_saju(request: Request, profile_id: UUID) -> PublicSajuResult:
        result = await request.app.state.auth_service.get_profile_saju(browser_access(request), str(profile_id))
        return saju_result(result)

    return router
