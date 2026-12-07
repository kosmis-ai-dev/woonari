"""CR-032 / T-053: browser-cookie handoff, bound redirects and Origin/CSRF checks."""

import asyncio
import re
from contextlib import contextmanager
from http.cookies import SimpleCookie
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from fastapi.testclient import TestClient
from test_social_auth import FakeOAuthGateway, configured_settings

from app.auth_browser import csrf_for, refresh_cookie_name, session_cookie_name
from app.auth_models import SocialProvider
from app.auth_providers import SocialOAuthGateway
from app.auth_settings import AuthSettings
from app.auth_store import SQLiteAuthStore
from app.config import Settings
from app.errors import DomainError
from app.main import create_app

ORIGINS = (
    "http://127.0.0.1:5178", "http://localhost:5178",
    "https://woonari.com", "https://www.woonari.com"
)


@pytest.fixture
def browser_context(tmp_path):
    @contextmanager
    def context(*, api="http://127.0.0.1:9090", enabled=True, configured=True, auth_base=None):
        clock = [1_800_000_000]
        gateway = FakeOAuthGateway()
        store = SQLiteAuthStore(tmp_path / "auth/sessions.sqlite3")
        store.initialize()
        auth = configured_settings(auth_public_base_url=auth_base or api) if configured else AuthSettings(
            auth_public_base_url=auth_base or api
        )
        app = create_app(
            Settings(
                _env_file=None, woonari_env="test", woonari_auth_enabled=enabled,
                woonari_state_dir=tmp_path, woonari_cors_origins=ORIGINS,
                openai_api_key=None, openai_model="", api_key=None
            ),
            auth_settings=auth, auth_store=store, oauth_gateway=gateway, auth_clock=lambda: clock[0]
        )
        with TestClient(app, base_url=api, follow_redirects=False) as client:
            yield client, gateway, clock, app
    return context


def begin(client, *, provider="kakao", origin=ORIGINS[0]):
    response = client.get(f"/v1/auth/browser/{provider}/login", params={"frontend_origin": origin})
    assert response.status_code == 302, response.text
    query = parse_qs(urlsplit(response.headers["location"]).query)
    cookie = client.cookies.get(f"woonari_oauth_{provider}")
    return query["state"][0], query, cookie


def login(client, *, provider="kakao", origin=ORIGINS[0]):
    state, query, _ = begin(client, provider=provider, origin=origin)
    response = client.get(f"/v1/auth/{provider}/callback", params={"state": state, "code": "unit-code"})
    assert response.status_code == 303, response.text
    assert response.headers["location"] == origin + "/my-saju.html?login=success"
    return response, query


def session(client, origin=ORIGINS[0]):
    response = client.get("/v1/auth/browser/session", headers={"Origin": origin})
    assert response.status_code == 200, response.text
    return response.json()


@pytest.mark.parametrize("enabled,configured", [(True, True), (True, False), (False, True), (False, False)])
def test_public_provider_readiness_is_truthful_and_contains_no_credentials(browser_context, enabled, configured):
    with browser_context(enabled=enabled, configured=configured) as (client, gateway, _, _):
        response = client.get("/v1/auth/browser/providers")
        assert response.status_code == 200
        items = response.json()["items"]
        assert len(items) == 3
        for item in items:
            assert set(item) == {"provider", "name", "configured", "login_path"}
            assert item["configured"] is (enabled and configured)
            assert item["login_path"] == f"/v1/auth/browser/{item['provider']}/login"
        assert "unit-" not in response.text and "client_secret" not in response.text
        assert "no-store" in response.headers["cache-control"]
        assert session(client) == {"authenticated": False, "user": None, "csrf_token": None, "refresh_available": False, "requires_birth_registration": False}
        assert not gateway.calls
        if not enabled:
            assert client.get("/v1/auth/browser/kakao/login", params={"frontend_origin": ORIGINS[0]}).status_code == 404
            assert client.post("/v1/auth/browser/logout").status_code == 404
            assert client.get("/v1/auth/me").status_code == 404


@pytest.mark.parametrize("provider", list(SocialProvider))
def test_all_provider_callbacks_handoff_only_http_only_session_cookie(browser_context, provider):
    with browser_context() as (client, gateway, _, _):
        response, query = login(client, provider=provider)
        assert response.content == b""
        assert "wn_at_" not in response.headers["location"] + response.text
        assert "wn_rt_" not in response.headers["location"] + response.text
        assert "access_token" not in response.text and "refresh_token" not in response.text
        cookies = SimpleCookie()
        for header in response.headers.get_list("set-cookie"):
            cookies.load(header)
        cookie = cookies[session_cookie_name(False)]
        assert cookie.value.startswith("wn_at_")
        assert cookie["httponly"] and cookie["samesite"] == "lax"
        assert cookie["path"] == "/" and cookie["domain"] == ""
        assert cookie["max-age"] == "1800" and not cookie["secure"]
        assert f"woonari_oauth_{provider}" not in client.cookies
        value = session(client)
        assert value["authenticated"] is True
        assert value["user"]["providers"] == [provider]
        assert re.fullmatch(r"[a-f0-9]{64}", value["csrf_token"])
        assert cookie.value not in str(value)
        assert value["csrf_token"] == csrf_for(cookie.value)
        assert value["refresh_available"] and value["requires_birth_registration"]
        assert cookies[refresh_cookie_name(False)]["max-age"] == "172800"
        assert cookies[refresh_cookie_name(False)]["httponly"]
        assert gateway.calls[0][1]["redirect_uri"] == query["redirect_uri"][0]


@pytest.mark.parametrize("api,origin,configured_base", [
    ("http://127.0.0.1:9090", ORIGINS[0], "http://localhost:9090"),
    ("http://localhost:9090", ORIGINS[1], "http://127.0.0.1:9090"),
    ("https://api.woonari.com", ORIGINS[2], "https://api.woonari.com"),
    ("https://api.woonari.com", ORIGINS[3], "https://api.woonari.com")
])
def test_allowed_frontend_mapping_pins_callback_and_return_host(browser_context, api, origin, configured_base):
    with browser_context(api=api, auth_base=configured_base) as (client, _, _, _):
        response, query = login(client, origin=origin)
        assert query["redirect_uri"] == [api + "/v1/auth/kakao/callback"]
        name = session_cookie_name(api.startswith("https"))
        assert client.cookies.get(name)
        if api.startswith("https"):
            cookies = SimpleCookie()
            for header in response.headers.get_list("set-cookie"):
                cookies.load(header)
            assert cookies[name]["secure"] and cookies[name]["httponly"]
            assert cookies[name]["path"] == "/" and not cookies[name]["domain"]
            assert name.startswith("__Host-")
        assert session(client, origin)["authenticated"]


@pytest.mark.parametrize("api,origin,canonical_api,canonical_origin,prefix", [
    ("http://localhost:9090", ORIGINS[1], "http://127.0.0.1:9090", ORIGINS[0], "wnb_ip_"),
    ("http://127.0.0.1:9090", ORIGINS[0], "http://localhost:9090", ORIGINS[1], "wnb_local_")
])
def test_naver_local_alias_hops_before_state_then_keeps_callback_cookie_and_frontend_together(
    browser_context, monkeypatch, api, origin, canonical_api, canonical_origin, prefix
):
    with browser_context(api=api, auth_base=canonical_api) as (client, gateway, _, app):
        created, authorized = [], []
        create_state = app.state.auth_store.create_state
        authorization_url = gateway.authorization_url

        def record_state(**values):
            created.append(values)
            return create_state(**values)

        def record_authorization(*args, **values):
            authorized.append(values)
            return authorization_url(*args, **values)

        monkeypatch.setattr(app.state.auth_store, "create_state", record_state)
        monkeypatch.setattr(gateway, "authorization_url", record_authorization)
        first = client.get("/v1/auth/browser/naver/login", params={"frontend_origin": origin})
        destination = urlsplit(first.headers["location"])
        assert first.status_code == 302
        assert destination.scheme + "://" + destination.netloc == canonical_api
        assert destination.path == "/v1/auth/browser/naver/login"
        assert parse_qs(destination.query) == {"frontend_origin": [canonical_origin]}
        assert "set-cookie" not in first.headers and not client.cookies
        assert not created and not authorized and not gateway.calls
        assert first.headers["cache-control"] == "no-store"

        second = client.get(first.headers["location"])
        assert second.status_code == 302
        query = parse_qs(urlsplit(second.headers["location"]).query)
        assert query["redirect_uri"] == [canonical_api + "/v1/auth/naver/callback"]
        assert len(created) == len(authorized) == 1
        state_cookie = client.cookies.get("woonari_oauth_naver")
        assert state_cookie.startswith(prefix)
        cookies = list(client.cookies.jar)
        assert len(cookies) == 1
        assert not cookies[0].domain_specified
        assert "woonari_oauth_naver=" in client.build_request(
            "GET", canonical_api + "/v1/auth/naver/callback"
        ).headers.get("cookie", "")
        assert "woonari_oauth_naver=" not in client.build_request(
            "GET", api + "/v1/auth/naver/callback"
        ).headers.get("cookie", "")
        callback = client.get(canonical_api + "/v1/auth/naver/callback", params={
            "state": query["state"][0], "code": "unit-code"
        })
        assert callback.status_code == 303
        assert callback.headers["location"] == canonical_origin + "/my-saju.html?login=success"
        assert len(gateway.calls) == 1
        assert gateway.calls[0][1]["redirect_uri"] == canonical_api + "/v1/auth/naver/callback"
        logged_in = client.get(canonical_api + "/v1/auth/browser/session", headers={"Origin": canonical_origin})
        assert logged_in.status_code == 200 and logged_in.json()["authenticated"]
        assert logged_in.json()["user"]["providers"] == ["naver"]
        # The original alias never receives the canonical host's session cookie.
        assert session(client, origin)["authenticated"] is False


@pytest.mark.parametrize("api,origin", [
    ("http://127.0.0.1:9090", ORIGINS[0]),
    ("http://localhost:9090", ORIGINS[1]),
    ("https://api.woonari.com", ORIGINS[2]),
    ("https://api.woonari.com", ORIGINS[3])
])
def test_naver_canonical_or_production_browser_login_does_not_add_a_host_hop(browser_context, api, origin):
    with browser_context(api=api) as (client, _, _, _):
        response, query = login(client, provider="naver", origin=origin)
        assert query["redirect_uri"] == [api + "/v1/auth/naver/callback"]
        assert response.headers["location"] == origin + "/my-saju.html?login=success"


@pytest.mark.parametrize("provider", ["kakao", "google"])
def test_other_providers_keep_the_requested_local_callback_host(browser_context, provider):
    with browser_context(api="http://localhost:9090", auth_base="http://127.0.0.1:9090") as (client, _, _, _):
        response, query = login(client, provider=provider, origin=ORIGINS[1])
        assert query["redirect_uri"] == [f"http://localhost:9090/v1/auth/{provider}/callback"]
        assert response.headers["location"] == ORIGINS[1] + "/my-saju.html?login=success"


@pytest.mark.parametrize("api,origin,configured_base", [
    ("https://api.woonari.com", ORIGINS[0], "https://api.woonari.com"),
    ("http://localhost:9090", ORIGINS[1], "https://api.woonari.com"),
    ("https://api.woonari.com", ORIGINS[2], "http://127.0.0.1:9090")
])
def test_naver_canonical_host_selection_cannot_cross_production_and_loopback(
    browser_context, monkeypatch, api, origin, configured_base
):
    with browser_context(api=api, auth_base=configured_base) as (client, gateway, _, app):
        monkeypatch.setattr(app.state.auth_store, "create_state", lambda **_: pytest.fail("No state may be created"))
        response = client.get("/v1/auth/browser/naver/login", params={"frontend_origin": origin})
        assert response.status_code == 403
        assert "location" not in response.headers and "set-cookie" not in response.headers
        assert not gateway.calls


@pytest.mark.parametrize("origin", ["https://evil.invalid", "http://localhost:5179", "null"])
def test_naver_canonical_host_selection_rejects_unlisted_origins_before_hop(browser_context, origin):
    with browser_context(api="http://localhost:9090", auth_base="http://127.0.0.1:9090") as (client, _, _, _):
        response = client.get("/v1/auth/browser/naver/login", params={"frontend_origin": origin})
        assert response.status_code == 403
        assert "location" not in response.headers and "set-cookie" not in response.headers


def test_naver_missing_keys_still_returns_configuration_error_without_alias_hop(browser_context):
    with browser_context(api="http://localhost:9090", auth_base="http://127.0.0.1:9090", configured=False) as (client, _, _, _):
        response = client.get("/v1/auth/browser/naver/login", params={"frontend_origin": ORIGINS[1]})
        assert response.status_code == 503 and response.json()["error"]["code"] == "social_not_configured"
        assert "location" not in response.headers and "set-cookie" not in response.headers


@pytest.mark.parametrize("origin", [
    "https://woonari.com.evil.invalid", "https://evil.invalid", "null", "",
    "https://woonari.com/", "http://woonari.com", "https://api.woonari.com",
    "http://localhost:5179", "https://woonari.com@evil.invalid"
])
def test_unlisted_frontend_never_starts_oauth_or_sets_cookies(browser_context, origin):
    with browser_context() as (client, gateway, _, _):
        response = client.get("/v1/auth/browser/kakao/login", params={"frontend_origin": origin})
        assert response.status_code == 403
        assert "set-cookie" not in response.headers
        assert not gateway.calls


@pytest.mark.parametrize("api,origin", [
    ("http://127.0.0.1:9090", ORIGINS[1]),
    ("http://localhost:9090", ORIGINS[0]),
    ("https://api.woonari.com", ORIGINS[0]),
    ("http://127.0.0.1:9090", ORIGINS[2])
])
def test_cross_environment_or_cross_loopback_host_login_is_rejected(browser_context, api, origin):
    with browser_context(api=api) as (client, gateway, _, _):
        response = client.get("/v1/auth/browser/kakao/login", params={"frontend_origin": origin})
        assert response.status_code == 403
        assert "set-cookie" not in response.headers
        assert not gateway.calls


def test_frontend_cookie_prefix_is_hash_bound_and_cannot_redirect_before_validation(browser_context):
    with browser_context(api="https://api.woonari.com") as (client, gateway, _, _):
        state, _, cookie = begin(client, origin=ORIGINS[2])
        tampered = cookie.replace("wnb_apex_", "wnb_www_", 1)
        response = client.get("/v1/auth/kakao/callback", params={"state": state, "code": "unit-code"},
                              headers={"Cookie": "woonari_oauth_kakao=" + tampered})
        assert response.status_code == 400
        assert "location" not in response.headers and not gateway.calls
        legitimate = client.get("/v1/auth/kakao/callback", params={"state": state, "code": "unit-code"})
        assert legitimate.status_code == 303
        assert legitimate.headers["location"] == ORIGINS[2] + "/my-saju.html?login=success"
        assert len(gateway.calls) == 1


def test_browser_state_is_single_use_and_never_falls_back_to_json_tokens(browser_context):
    with browser_context() as (client, gateway, _, _):
        state, _, cookie = begin(client)
        params = {"state": state, "code": "unit-code"}
        first = client.get("/v1/auth/kakao/callback", params=params)
        assert first.status_code == 303
        replay = client.get("/v1/auth/kakao/callback", params=params,
                            headers={"Cookie": "woonari_oauth_kakao=" + cookie})
        assert replay.status_code == 400
        assert "location" not in replay.headers
        assert "wn_at_" not in replay.text and "wn_rt_" not in replay.text
        assert len(gateway.calls) == 1


@pytest.mark.parametrize("outcome", ["cancelled", "error"])
def test_cancelled_or_failed_exchange_returns_only_a_fixed_status(browser_context, outcome):
    with browser_context() as (client, gateway, _, _):
        state, _, _ = begin(client)
        params = {"state": state, "code": "unit-code"}
        if outcome == "cancelled":
            params["error"] = "private-provider-error"
        else:
            gateway.failure = DomainError("social_provider_error", "private-provider-error", 502)
        response = client.get("/v1/auth/kakao/callback", params=params)
        assert response.status_code == 303
        assert response.headers["location"] == ORIGINS[0] + "/?login=" + outcome
        assert response.content == b""
        assert "private-provider-error" not in str(response.headers) + response.text
        assert session(client)["authenticated"] is False


@pytest.mark.parametrize("origin", [None, "null", "https://evil.invalid"])
def test_session_and_logout_require_an_exact_origin(browser_context, origin):
    with browser_context() as (client, _, _, _):
        login(client)
        headers = {} if origin is None else {"Origin": origin}
        response = client.get("/v1/auth/browser/session", headers=headers)
        assert response.status_code == 403
        assert "csrf_token" not in response.json()
        assert client.post("/v1/auth/browser/logout", headers=headers).status_code == 403
        assert session(client)["authenticated"]


@pytest.mark.parametrize("proof", ["", "wrong", "a" * 64, "한" * 64])
def test_missing_or_wrong_csrf_never_revokes_session(browser_context, proof):
    with browser_context() as (client, _, _, _):
        login(client)
        # HTTP header values are ASCII; a non-ASCII proof is rejected at the
        # transport boundary as well, so use an escaped safe value in that case.
        proof = proof if proof.isascii() else "non-ascii-proof"
        response = client.post("/v1/auth/browser/logout", headers={"Origin": ORIGINS[0], "X-Woonari-CSRF": proof}, json={})
        assert response.status_code == 403
        assert "set-cookie" not in response.headers
        assert session(client)["authenticated"]


def test_valid_logout_revokes_and_clears_only_the_browser_session(browser_context):
    with browser_context() as (client, _, _, app):
        login(client)
        access = client.cookies.get(session_cookie_name(False))
        csrf = session(client)["csrf_token"]
        response = client.post("/v1/auth/browser/logout", headers={"Origin": ORIGINS[0], "X-Woonari-CSRF": csrf}, json={})
        assert response.status_code == 200 and response.json() == {"logged_out": True}
        assert session_cookie_name(False) not in client.cookies
        assert session(client) == {"authenticated": False, "user": None, "csrf_token": None, "refresh_available": False, "requires_birth_registration": False}
        with pytest.raises(DomainError):
            asyncio.run(app.state.auth_service.me(access))


def test_csrf_proof_cannot_be_reused_for_a_different_cookie_session(browser_context):
    with browser_context() as (client, _, _, _):
        login(client)
        old_proof = session(client)["csrf_token"]
        login(client)
        assert session(client)["csrf_token"] != old_proof
        response = client.post("/v1/auth/browser/logout", headers={"Origin": ORIGINS[0], "X-Woonari-CSRF": old_proof}, json={})
        assert response.status_code == 403
        assert session(client)["authenticated"]


def test_access_expiry_clears_access_and_exposes_only_refresh_availability(browser_context):
    with browser_context() as (client, gateway, clock, _):
        login(client)
        assert session(client)["authenticated"]
        clock[0] += 1801
        value = session(client)
        assert value["authenticated"] is False and value["user"] is None
        assert value["refresh_available"] is True and value["requires_birth_registration"] is False
        assert value["csrf_token"] == csrf_for(client.cookies.get(refresh_cookie_name(False)))
        assert session_cookie_name(False) not in client.cookies
        assert len(gateway.calls) == 1


def test_existing_json_callback_and_bearer_contract_stay_unchanged(browser_context):
    with browser_context() as (client, _, _, _):
        started = client.get("/v1/auth/kakao/authorize")
        query = parse_qs(urlsplit(started.json()["authorization_url"]).query)
        callback = client.get("/v1/auth/kakao/callback", params={"state": query["state"][0], "code": "unit-code"})
        assert callback.status_code == 200
        tokens = callback.json()
        assert tokens["access_token"].startswith("wn_at_") and tokens["refresh_token"].startswith("wn_rt_")
        assert session_cookie_name(False) not in client.cookies
        assert client.get("/v1/auth/me", headers={"Authorization": "Bearer " + tokens["access_token"]}).status_code == 200
        assert session(client)["authenticated"] is False


def test_cookie_cors_requires_exact_origin_and_allows_csrf(browser_context):
    with browser_context() as (client, _, _, _):
        headers = {
            "Origin": ORIGINS[0], "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type,x-woonari-csrf,x-amz-content-sha256"
        }
        response = client.options("/v1/auth/browser/logout", headers=headers)
        assert response.status_code == 200
        assert response.headers["access-control-allow-origin"] == ORIGINS[0]
        assert response.headers["access-control-allow-credentials"] == "true"
        bad = client.options("/v1/auth/browser/logout", headers=headers | {"Origin": "https://evil.invalid"})
        assert bad.status_code == 400
        assert "access-control-allow-origin" not in bad.headers


def test_owned_provider_client_reopens_after_each_lambda_lifespan_close(monkeypatch):
    clients = []

    class Client:
        def __init__(self, **options):
            assert options == {"timeout": 15, "trust_env": False, "follow_redirects": False}
            self.is_closed = False
            clients.append(self)

        async def request(self, *_args, **_kwargs):
            assert not self.is_closed
            return httpx.Response(200, json={"ok": True})

        async def aclose(self):
            self.is_closed = True

    monkeypatch.setattr("app.auth_providers.httpx.AsyncClient", Client)

    async def run():
        gateway = SocialOAuthGateway()
        for _ in range(2):
            assert await gateway._json("GET", "https://kapi.kakao.com/v2/user/me") == {"ok": True}
            await gateway.close()
        assert len(clients) == 2 and all(client.is_closed for client in clients)

    asyncio.run(run())
