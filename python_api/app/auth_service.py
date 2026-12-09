"""CR-022 / T-042: social login, one-use attempts and opaque service sessions."""

import hashlib
import re
import secrets
import time
from collections.abc import Callable
from datetime import datetime

from fastapi.concurrency import run_in_threadpool

from app.auth_models import (
    ACCESS_SECONDS,
    REFRESH_SECONDS,
    AuthorizationResult,
    AuthUser,
    BirthProfilePatch,
    LoginResult,
    MemberBirthProfile,
    ProviderInfo,
    ProviderList,
    SajuProfile,
    SajuProfileInput,
    SajuProfileList,
    SocialProvider,
    StoredLogin,
)
from app.auth_providers import SocialOAuthGateway
from app.auth_settings import AuthSettings
from app.auth_store import AuthStore
from app.calendar import KST, calculate_saju, solar_birth
from app.errors import DomainError
from app.models import Birth, SajuResult

STATE_SECONDS = 10 * 60
_OPAQUE = re.compile(r"[A-Za-z0-9_-]{40,128}\Z")
_NAMES = {SocialProvider.kakao: "카카오", SocialProvider.google: "구글", SocialProvider.naver: "네이버"}


def token_hash(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def cookie_name(provider: SocialProvider) -> str:
    return f"woonari_oauth_{provider}"


def _token(prefix: str) -> str:
    return prefix + secrets.token_urlsafe(32)


def _valid_token(value: str, prefix: str) -> bool:
    return value.startswith(prefix) and bool(_OPAQUE.fullmatch(value[len(prefix):]))


def is_refresh_token(value: str | None) -> bool:
    """Check shape only; validity and identity require the stored session."""
    return isinstance(value, str) and _valid_token(value, "wn_rt_")


def _overview_chart(birth: Birth) -> SajuResult | DomainError:
    try:
        return calculate_saju(birth, profile="dotong")
    except DomainError as error:
        # The stored input remains available even when the calendar cannot be read.
        return error


class AuthService:
    def __init__(
        self, settings: AuthSettings, store: AuthStore, gateway: SocialOAuthGateway,
        *, clock: Callable[[], int] | None = None
    ):
        self.settings = settings
        self.store = store
        self.gateway = gateway
        self.clock = clock or (lambda: int(time.time()))

    def providers(self) -> ProviderList:
        return ProviderList(items=[
            ProviderInfo(
                provider=provider, name=_NAMES[provider], configured=self.settings.configured(provider),
                login_path=f"/v1/auth/{provider}/login", authorize_path=f"/v1/auth/{provider}/authorize",
                callback_url=self.settings.callback_url(provider)
            )
            for provider in SocialProvider
        ])

    def _configured(self, provider: SocialProvider) -> tuple[str, str]:
        if not self.settings.configured(provider):
            raise DomainError("social_not_configured", f"{_NAMES[provider]} 로그인 앱 설정이 필요합니다.", 503)
        return self.settings.credentials(provider)

    async def begin(
        self, provider: SocialProvider, *, browser_origin: str | None = None
    ) -> tuple[AuthorizationResult, str]:
        client_id, _ = self._configured(provider)
        state, cookie = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
        if browser_origin is not None:
            from app.auth_browser import target_for_origin

            cookie = target_for_origin(browser_origin).prefix + cookie
        verifier, nonce = secrets.token_urlsafe(48), secrets.token_urlsafe(32)
        now = self.clock()
        url = self.gateway.authorization_url(
            provider, client_id=client_id, redirect_uri=self.settings.callback_url(provider),
            state=state, code_verifier=verifier, nonce=nonce
        )
        await run_in_threadpool(
            self.store.create_state, provider=provider, state_hash=token_hash(state),
            cookie_hash=token_hash(cookie), code_verifier=verifier, nonce=nonce,
            now=now, expires_at=now + STATE_SECONDS
        )
        return AuthorizationResult(authorization_url=url, expires_in=STATE_SECONDS), cookie

    async def callback(
        self, provider: SocialProvider, *, code: str | None, state: str | None,
        cookie: str | None, error: str | None = None
    ) -> LoginResult:
        client_id, client_secret = self._configured(provider)
        if not state or not cookie or not _OPAQUE.fullmatch(state) or not _OPAQUE.fullmatch(cookie):
            raise DomainError("oauth_state_invalid", "로그인 요청이 만료되었거나 유효하지 않습니다. 다시 시작하세요.", 400)
        attempt = await run_in_threadpool(
            self.store.consume_state, provider=provider, state_hash=token_hash(state),
            cookie_hash=token_hash(cookie), now=self.clock()
        )
        if error:
            raise DomainError("social_access_denied", "소셜 로그인이 취소되었거나 허용되지 않았습니다.", 400)
        if not code or len(code) > 4096 or any(ord(char) < 33 for char in code):
            raise DomainError("social_login_failed", "로그인 인증 코드를 확인할 수 없습니다.", 400)
        identity = await self.gateway.exchange(
            provider, client_id=client_id, client_secret=client_secret,
            redirect_uri=self.settings.callback_url(provider), code=code, state=state,
            code_verifier=attempt.code_verifier, nonce=attempt.nonce
        )
        if identity.provider != provider:
            raise DomainError("social_login_failed", "로그인 사용자 정보를 확인할 수 없습니다.", 401)
        now = self.clock()
        access, refresh = _token("wn_at_"), _token("wn_rt_")
        login = await run_in_threadpool(
            self.store.login, identity, access_hash=token_hash(access), refresh_hash=token_hash(refresh),
            access_expires_at=now + ACCESS_SECONDS, refresh_expires_at=now + REFRESH_SECONDS, now=now
        )
        return self._result(login, access, refresh, now)

    def _result(self, login: StoredLogin, access: str, refresh: str, now: int) -> LoginResult:
        return LoginResult(
            access_token=access, refresh_token=refresh,
            expires_in=min(ACCESS_SECONDS, max(0, login.refresh_expires_at - now)),
            refresh_expires_in=max(0, login.refresh_expires_at - now),
            is_new_user=login.is_new_user, user=login.user
        )

    async def me(self, access_token: str) -> AuthUser:
        if not _valid_token(access_token, "wn_at_"):
            raise DomainError("unauthorized", "유효한 로그인 토큰이 필요합니다.", 401)
        return await run_in_threadpool(self.store.authenticate, token_hash(access_token), now=self.clock())

    async def refresh(self, refresh_token: str) -> LoginResult:
        if not _valid_token(refresh_token, "wn_rt_"):
            raise DomainError("unauthorized", "유효한 갱신 토큰이 필요합니다.", 401)
        now = self.clock()
        access, refresh = _token("wn_at_"), _token("wn_rt_")
        login = await run_in_threadpool(
            self.store.rotate_refresh, token_hash(refresh_token), access_hash=token_hash(access),
            new_refresh_hash=token_hash(refresh), access_expires_at=now + ACCESS_SECONDS, now=now
        )
        return self._result(login, access, refresh, now)

    async def logout(self, access_token: str) -> None:
        await self.me(access_token)
        await run_in_threadpool(self.store.logout, token_hash(access_token), now=self.clock())

    async def logout_browser(self, access_token: str | None = None, *, refresh_token: str | None = None) -> None:
        """Revoke this browser session even after its access window expires."""
        if refresh_token is not None:
            if not is_refresh_token(refresh_token):
                raise DomainError("unauthorized", "유효한 로그인 토큰이 필요합니다.", 401)
            await run_in_threadpool(self.store.logout_refresh, token_hash(refresh_token), now=self.clock())
            return
        if not isinstance(access_token, str) or not _valid_token(access_token, "wn_at_"):
            raise DomainError("unauthorized", "유효한 로그인 토큰이 필요합니다.", 401)
        await run_in_threadpool(self.store.logout, token_hash(access_token), now=self.clock())

    def _validate_member_birth(self, birth: Birth) -> None:
        converted = solar_birth(birth)
        today = datetime.fromtimestamp(self.clock(), KST).date()
        if converted.date() > today:
            raise DomainError("future_birth_date", "생년월일은 오늘 이후로 입력할 수 없습니다.", 422)

    async def get_birth(self, access_token: str) -> MemberBirthProfile:
        if not _valid_token(access_token, "wn_at_"):
            raise DomainError("unauthorized", "유효한 로그인 토큰이 필요합니다.", 401)
        return await run_in_threadpool(self.store.get_birth_profile, token_hash(access_token), now=self.clock())

    async def read_member_overview(
        self, access_token: str
    ) -> tuple[AuthUser, MemberBirthProfile, SajuResult | DomainError | None]:
        if not _valid_token(access_token, "wn_at_"):
            raise DomainError("unauthorized", "유효한 로그인 토큰이 필요합니다.", 401)
        return await run_in_threadpool(
            self.store.read_member_overview, token_hash(access_token), now=self.clock(), calculate=_overview_chart
        )

    async def read_fortune_context(self, access_token: str) -> tuple[AuthUser, MemberBirthProfile]:
        """CR-046: authenticate and read the owner's input without loading a chart."""
        if not _valid_token(access_token, "wn_at_"):
            raise DomainError("unauthorized", "유효한 로그인 토큰이 필요합니다.", 401)
        user, profile, _ = await run_in_threadpool(
            self.store.read_member_overview, token_hash(access_token), now=self.clock()
        )
        return user, profile

    async def get_saved_saju(self, access_token: str):
        profile = await self.get_birth(access_token)
        if profile.birth is None:
            raise DomainError("birth_profile_required", "생년월일과 태어난 시각을 먼저 등록해 주세요.", 403)
        return await run_in_threadpool(calculate_saju, profile.birth, profile="dotong")

    async def put_birth(self, access_token: str, birth: Birth) -> MemberBirthProfile:
        await self.me(access_token)
        await run_in_threadpool(self._validate_member_birth, birth)
        return await run_in_threadpool(
            self.store.put_birth_profile, token_hash(access_token), birth, now=self.clock()
        )

    async def patch_birth(self, access_token: str, changes: BirthProfilePatch) -> MemberBirthProfile:
        if not _valid_token(access_token, "wn_at_"):
            raise DomainError("unauthorized", "유효한 로그인 토큰이 필요합니다.", 401)
        return await run_in_threadpool(
            self.store.patch_birth_profile, token_hash(access_token),
            changes.model_dump(exclude_unset=True), now=self.clock(),
            validator=self._validate_member_birth
        )

    async def list_saju_profiles(self, access_token: str) -> SajuProfileList:
        if not _valid_token(access_token, "wn_at_"):
            raise DomainError("unauthorized", "유효한 로그인 토큰이 필요합니다.", 401)
        items = await run_in_threadpool(self.store.list_saju_profiles, token_hash(access_token), now=self.clock())
        return SajuProfileList(items=items)

    async def get_saju_profile(self, access_token: str, profile_id: str) -> SajuProfile:
        if not _valid_token(access_token, "wn_at_"):
            raise DomainError("unauthorized", "유효한 로그인 토큰이 필요합니다.", 401)
        return await run_in_threadpool(
            self.store.get_saju_profile, token_hash(access_token), profile_id, now=self.clock()
        )

    async def create_saju_profile(self, access_token: str, profile: SajuProfileInput) -> SajuProfile:
        own = await self.get_birth(access_token)
        if own.birth is None:
            raise DomainError("birth_profile_required", "내 사주 정보를 먼저 등록해 주세요.", 403)
        await run_in_threadpool(self._validate_member_birth, profile.birth)
        # Reauthenticate inside the write transaction after calendar validation.
        return await run_in_threadpool(
            self.store.create_saju_profile, token_hash(access_token), profile, now=self.clock()
        )

    async def update_saju_profile(self, access_token: str, profile_id: str, profile: SajuProfileInput) -> SajuProfile:
        await self.get_saju_profile(access_token, profile_id)
        await run_in_threadpool(self._validate_member_birth, profile.birth)
        return await run_in_threadpool(
            self.store.update_saju_profile, token_hash(access_token), profile_id, profile, now=self.clock()
        )

    async def get_profile_saju(self, access_token: str, profile_id: str) -> SajuResult:
        profile = await self.get_saju_profile(access_token, profile_id)
        return await run_in_threadpool(calculate_saju, profile.birth, profile="dotong")
