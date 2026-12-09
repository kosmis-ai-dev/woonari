"""CR-046: fast authenticated birth input without a chart or duplicate auth read."""

from unittest.mock import MagicMock

import pytest
from test_browser_auth import ORIGINS, login, session
from test_browser_auth import browser_context as browser_context
from test_browser_member_sessions import BIRTH, ROOT, headers, mixed_cookies, refresh_with, tokens

from app.auth_browser import csrf_for, refresh_cookie_name, session_cookie_name
from app.auth_models import ACCESS_SECONDS

CONTEXT = ROOT + "/me/fortune-context"


@pytest.mark.parametrize("invalid_access", [False, True])
def test_anonymous_or_malformed_access_does_not_open_member_storage(browser_context, monkeypatch, invalid_access):
    with browser_context() as (client, _, _, app):
        unused = MagicMock(side_effect=AssertionError("Anonymous input must not read member storage"))
        monkeypatch.setattr(app.state.auth_store, "read_member_overview", unused)
        if invalid_access:
            client.cookies.set(session_cookie_name(False), "malformed-access", domain="127.0.0.1", path="/")
        response = client.get(CONTEXT, headers={"Origin": ORIGINS[0]})
        assert response.status_code == 200
        assert response.json()["profile"] is None
        assert not response.json()["session"]["authenticated"]
        assert response.json()["session"]["user"] is None
        assert tokens(client)[0] is None
        unused.assert_not_called()


def test_context_returns_session_and_stored_input_with_one_auth_read_and_no_chart(browser_context, monkeypatch):
    with browser_context() as (client, _, _, app):
        login(client)
        first = client.get(CONTEXT, headers={"Origin": ORIGINS[0]})
        assert first.status_code == 200
        assert first.json()["profile"] == {"birth": None, "updated_at": None}
        assert first.json()["session"]["requires_birth_registration"]
        saved = client.put(ROOT + "/me/birth", json=BIRTH, headers=headers(client))
        assert saved.status_code == 200
        store = app.state.auth_store
        read = MagicMock(wraps=store.read_member_overview)
        unused = MagicMock(side_effect=AssertionError("Must not separately authenticate, read birth, or calculate"))
        monkeypatch.setattr(store, "read_member_overview", read)
        monkeypatch.setattr(store, "authenticate", unused)
        monkeypatch.setattr(store, "get_birth_profile", unused)
        monkeypatch.setattr(store, "_overview_manse_session", unused)
        monkeypatch.setattr("app.auth_service.calculate_saju", unused)

        response = client.get(CONTEXT, headers={"Origin": ORIGINS[0]})

        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        assert response.headers["access-control-allow-origin"] == ORIGINS[0]
        assert response.headers["access-control-allow-credentials"] == "true"
        assert set(response.json()) == {"session", "profile"}
        assert response.json()["profile"] == saved.json()
        assert response.json()["session"]["authenticated"]
        assert not response.json()["session"]["requires_birth_registration"]
        assert read.call_count == 1
        assert "calculate" not in read.call_args.kwargs
        unused.assert_not_called()
        assert all(value not in response.text for value in tokens(client))


def test_existing_session_and_post_refresh_auth_each_use_the_same_joined_read(browser_context, monkeypatch):
    with browser_context() as (client, _, _, app):
        login(client)
        store = app.state.auth_store
        read = MagicMock(wraps=store.read_member_overview)
        unused = MagicMock(side_effect=AssertionError("Duplicate auth/birth read"))
        monkeypatch.setattr(store, "read_member_overview", read)
        monkeypatch.setattr(store, "authenticate", unused)
        monkeypatch.setattr(store, "get_birth_profile", unused)
        assert session(client)["authenticated"]
        assert read.call_count == 1
        _, old_refresh = tokens(client)
        refreshed = refresh_with(client, old_refresh)
        assert refreshed.status_code == 200
        assert refreshed.json()["authenticated"]
        assert read.call_count == 2
        assert tokens(client)[1] != old_refresh
        unused.assert_not_called()


def test_expired_context_clears_only_access_and_never_exposes_saved_member_input(browser_context):
    with browser_context() as (client, _, clock, _):
        login(client)
        client.put(ROOT + "/me/birth", json=BIRTH, headers=headers(client)).raise_for_status()
        _, refresh = tokens(client)
        clock[0] += ACCESS_SECONDS
        response = client.get(CONTEXT, headers={"Origin": ORIGINS[0]})
        assert response.status_code == 200
        assert response.json()["profile"] is None
        value = response.json()["session"]
        assert not value["authenticated"] and value["user"] is None
        assert value["refresh_available"] and value["csrf_token"] == csrf_for(refresh)
        assert tokens(client) == (None, refresh)
        assert "1990" not in response.text


@pytest.mark.parametrize("origin", [None, "https://evil.invalid", ORIGINS[0] + "/", ORIGINS[0] + ".evil.invalid"])
def test_context_rejects_any_unlisted_origin_without_mutating_member_cookies(browser_context, origin):
    with browser_context() as (client, _, _, _):
        login(client)
        before = tokens(client)
        response = client.get(CONTEXT, headers={"Origin": origin} if origin is not None else {})
        assert response.status_code == 403
        assert "set-cookie" not in response.headers
        assert tokens(client) == before
        assert "profile" not in response.json()


def test_anonymous_and_auth_disabled_context_have_no_private_payload_or_hidden_schema_regression(browser_context):
    with browser_context(enabled=False) as (client, _, _, _):
        client.cookies.set(session_cookie_name(False), "wn_at_" + "a" * 43, domain="127.0.0.1", path="/")
        client.cookies.set(refresh_cookie_name(False), "wn_rt_" + "b" * 43, domain="127.0.0.1", path="/")
        response = client.get(CONTEXT, headers={"Origin": ORIGINS[0]})
        assert response.status_code == 200
        assert response.json() == {"session": session(client), "profile": None}
        assert response.json()["session"]["user"] is None
        assert tokens(client) == (None, None)
        paths = client.get("/openapi.json").json()["paths"]
        assert ROOT + "/session" in paths and ROOT + "/providers" in paths
        assert CONTEXT not in paths and ROOT + "/me/overview" not in paths


def test_mixed_cookies_cannot_mix_access_owners_saved_input(browser_context):
    with browser_context() as (client, _, _, _):
        login(client, provider="kakao")
        access_a, refresh_a = tokens(client)
        client.put(ROOT + "/me/birth", json=BIRTH, headers=headers(client)).raise_for_status()
        login(client, provider="google")
        access_b, _ = tokens(client)
        other = BIRTH | {"year": 1994}
        client.put(ROOT + "/me/birth", json=other, headers=headers(client)).raise_for_status()
        response = client.get(CONTEXT, headers={"Origin": ORIGINS[0], "Cookie": mixed_cookies(access_b, refresh_a)})
        assert response.status_code == 200
        assert response.json()["session"]["user"]["providers"] == ["google"]
        assert response.json()["session"]["csrf_token"] == csrf_for(access_b)
        assert response.json()["profile"]["birth"] == other
        first = client.get(CONTEXT, headers={"Origin": ORIGINS[0], "Cookie": session_cookie_name(False) + "=" + access_a})
        assert first.json()["session"]["user"]["providers"] == ["kakao"]
        assert first.json()["profile"]["birth"] == BIRTH


def test_context_storage_failure_preserves_current_cookies_and_hides_driver_details(browser_context, monkeypatch):
    with browser_context() as (client, _, _, app):
        login(client)
        before = tokens(client)

        def unavailable(*_args, **_kwargs):
            raise RuntimeError("private driver details")

        monkeypatch.setattr(app.state.auth_store, "_read_overview_profile", unavailable)
        response = client.get(CONTEXT, headers={"Origin": ORIGINS[0]})
        assert response.status_code == 503
        assert "set-cookie" not in response.headers
        assert tokens(client) == before
        assert "private" not in response.text
        assert response.headers["cache-control"] == "no-store"
