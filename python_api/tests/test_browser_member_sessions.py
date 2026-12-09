"""CR-035 / T-057: absolute browser sessions and owner-only saved manse data."""

from http.cookies import SimpleCookie

import pytest
from test_browser_auth import ORIGINS, login, session
from test_browser_auth import browser_context as browser_context

from app.auth_browser import csrf_for, refresh_cookie_name, session_cookie_name
from app.auth_models import ACCESS_SECONDS, REFRESH_SECONDS
from app.auth_service import token_hash
from app.errors import DomainError

ROOT = "/v1/auth/browser"
OVERVIEW = ROOT + "/me/overview"
BIRTH = {
    "year": 1990, "month": 3, "day": 2, "hour": 8, "minute": 30,
    "gender": "male", "calendar": "solar", "leap_month": False
}


def tokens(client, *, secure=False):
    return client.cookies.get(session_cookie_name(secure)), client.cookies.get(refresh_cookie_name(secure))


def headers(client, *, origin=ORIGINS[0]):
    return {"Origin": origin, "X-Woonari-CSRF": session(client, origin)["csrf_token"]}


def cookie_attributes(response):
    cookies = SimpleCookie()
    for header in response.headers.get_list("set-cookie"):
        cookies.load(header)
    return cookies


def refresh_with(client, refresh, *, origin=ORIGINS[0]):
    return client.post(ROOT + "/refresh", json={}, headers={
        "Origin": origin, "X-Woonari-CSRF": csrf_for(refresh),
        "Cookie": refresh_cookie_name(origin.startswith("https")) + "=" + refresh
    })


def assert_unauthorized(operation, *args, **kwargs):
    with pytest.raises(DomainError) as error:
        operation(*args, **kwargs)
    assert error.value.status == 401


def test_secure_callback_issues_private_30_minute_and_absolute_48_hour_cookies(browser_context):
    with browser_context(api="https://api.woonari.com") as (client, _, _, _):
        response, _ = login(client, origin=ORIGINS[2])
        assert response.headers["location"] == ORIGINS[2] + "/my-saju.html?login=success"
        cookies = cookie_attributes(response)
        for name, lifetime in [(session_cookie_name(True), 1800), (refresh_cookie_name(True), 172800)]:
            cookie = cookies[name]
            assert cookie["secure"] and cookie["httponly"]
            assert cookie["path"] == "/" and not cookie["domain"]
            assert cookie["samesite"] == "lax" and cookie["max-age"] == str(lifetime)
        assert not response.content
        assert "wn_at_" not in response.headers["location"]
        assert "wn_rt_" not in response.headers["location"]


def test_access_expiry_only_exposes_refresh_availability_then_rotation_restores_session(browser_context):
    with browser_context() as (client, _, clock, app):
        login(client)
        original_access, original_refresh = tokens(client)
        user = session(client)["user"]
        clock[0] += ACCESS_SECONDS - 1
        assert session(client)["authenticated"]
        clock[0] += 1
        unavailable = session(client)
        assert unavailable["authenticated"] is False and unavailable["user"] is None
        assert unavailable["refresh_available"] is True
        assert unavailable["requires_birth_registration"] is False
        assert unavailable["csrf_token"] == csrf_for(original_refresh)
        assert tokens(client) == (None, original_refresh)
        assert app.state.auth_store.counts()["woonari_auth_used_refresh"] == 0
        renewed = client.post(ROOT + "/refresh", json={}, headers={
            "Origin": ORIGINS[0], "X-Woonari-CSRF": unavailable["csrf_token"]
        })
        assert renewed.status_code == 200
        assert renewed.json()["authenticated"] and renewed.json()["user"] == user
        assert renewed.json()["requires_birth_registration"]
        new_access, new_refresh = tokens(client)
        assert new_access != original_access and new_refresh != original_refresh
        assert renewed.json()["csrf_token"] == csrf_for(new_access)
        assert new_access not in renewed.text and new_refresh not in renewed.text
        assert app.state.auth_store.counts()["woonari_auth_used_refresh"] == 1
        cookies = cookie_attributes(renewed)
        assert cookies[session_cookie_name(False)]["max-age"] == "1800"
        assert cookies[refresh_cookie_name(False)]["max-age"] == str(REFRESH_SECONDS - ACCESS_SECONDS)
        assert_unauthorized(app.state.auth_store.authenticate, token_hash(original_access), now=clock[0])
        for _ in range(2):
            assert session(client)["authenticated"]
        assert tokens(client) == (new_access, new_refresh)
        assert app.state.auth_store.counts()["woonari_auth_used_refresh"] == 1


def test_rotation_never_extends_initial_deadline_and_final_access_is_capped(browser_context):
    with browser_context() as (client, _, clock, _):
        login(client)
        _, original_refresh = tokens(client)
        clock[0] += REFRESH_SECONDS - 1
        renewed = refresh_with(client, original_refresh)
        assert renewed.status_code == 200
        cookies = cookie_attributes(renewed)
        assert cookies[session_cookie_name(False)]["max-age"] == "1"
        assert cookies[refresh_cookie_name(False)]["max-age"] == "1"
        final_refresh = cookies[refresh_cookie_name(False)].value
        clock[0] += 1
        expired = refresh_with(client, final_refresh)
        assert expired.status_code == 401
        assert expired.json()["error"]["code"] == "refresh_token_invalid"
        cleared = cookie_attributes(expired)
        assert cleared[session_cookie_name(False)]["max-age"] == "0"
        assert cleared[refresh_cookie_name(False)]["max-age"] == "0"


@pytest.mark.parametrize("operation", ["authenticate", "birth", "refresh"])
def test_old_30_day_rows_cannot_cross_48_hours_even_before_a_rotation(browser_context, operation):
    with browser_context() as (client, _, clock, app):
        login(client)
        access, refresh = tokens(client)
        initial = clock[0]
        store = app.state.auth_store
        # Simulate a session issued by the earlier policy without changing DDL.
        with store._transaction() as cursor:
            cursor.execute("UPDATE woonari_auth_sessions SET access_expires_at=%s,refresh_expires_at=%s", (
                initial + 30 * 86400, initial + 30 * 86400
            ))
        clock[0] = initial + REFRESH_SECONDS
        if operation == "authenticate":
            assert_unauthorized(store.authenticate, token_hash(access), now=clock[0])
        elif operation == "birth":
            assert_unauthorized(store.get_birth_profile, token_hash(access), now=clock[0])
        else:
            assert_unauthorized(store.rotate_refresh, token_hash(refresh), access_hash=token_hash("next-access"),
                                new_refresh_hash=token_hash("next-refresh"),
                                access_expires_at=clock[0] + ACCESS_SECONDS, now=clock[0])


def test_old_30_day_row_rotation_shrinks_to_initial_48_hour_deadline(browser_context):
    with browser_context() as (client, _, clock, app):
        login(client)
        _, refresh = tokens(client)
        initial = clock[0]
        with app.state.auth_store._transaction() as cursor:
            cursor.execute("UPDATE woonari_auth_sessions SET refresh_expires_at=%s", (initial + 30 * 86400,))
        clock[0] += REFRESH_SECONDS - 60
        renewed = refresh_with(client, refresh)
        assert renewed.status_code == 200
        cookies = cookie_attributes(renewed)
        assert cookies[session_cookie_name(False)]["max-age"] == "60"
        assert cookies[refresh_cookie_name(False)]["max-age"] == "60"


def test_unknown_refresh_is_only_an_anonymous_challenge_and_never_authentication(browser_context):
    with browser_context() as (client, _, _, app):
        unknown = "wn_rt_" + "a" * 43
        supplied = {"Origin": ORIGINS[0], "Cookie": refresh_cookie_name(False) + "=" + unknown}
        state = client.get(ROOT + "/session", headers=supplied)
        assert state.status_code == 200
        assert state.json()["authenticated"] is False and state.json()["user"] is None
        assert state.json()["refresh_available"] is True
        assert state.json()["csrf_token"] == csrf_for(unknown)
        assert unknown not in state.text
        rejected = refresh_with(client, unknown)
        assert rejected.status_code == 401
        assert app.state.auth_store.counts()["woonari_auth_users"] == 0
        assert all(cookie["max-age"] == "0" for cookie in cookie_attributes(rejected).values())


def test_stale_refresh_proof_rejects_before_store_and_does_not_revoke_fresh_session(browser_context):
    with browser_context() as (client, _, clock, app):
        login(client)
        _, original_refresh = tokens(client)
        clock[0] += ACCESS_SECONDS
        first = refresh_with(client, original_refresh)
        assert first.status_code == 200
        current_access, current_refresh = tokens(client)
        rejected = client.post(ROOT + "/refresh", json={}, headers={
            "Origin": ORIGINS[0], "X-Woonari-CSRF": csrf_for(original_refresh)
        })
        assert rejected.status_code == 403 and rejected.json()["error"]["code"] == "csrf_invalid"
        assert "set-cookie" not in rejected.headers
        assert tokens(client) == (current_access, current_refresh)
        assert session(client)["authenticated"]
        assert app.state.auth_store.counts()["woonari_auth_used_refresh"] == 1


def test_matching_old_refresh_replay_revokes_only_that_family_and_clears_cookies(browser_context):
    with browser_context() as (client, _, _, app):
        login(client)
        _, old_refresh = tokens(client)
        first = refresh_with(client, old_refresh)
        assert first.status_code == 200
        access, current_refresh = tokens(client)
        login(client, provider="google")
        other_access, other_refresh = tokens(client)
        replay = refresh_with(client, old_refresh)
        assert replay.status_code == 401 and replay.json()["error"]["code"] == "token_reused"
        assert_unauthorized(app.state.auth_store.authenticate, token_hash(access), now=app.state.auth_service.clock())
        assert_unauthorized(app.state.auth_store.rotate_refresh, token_hash(current_refresh),
                            access_hash=token_hash("discarded-access"), new_refresh_hash=token_hash("discarded-refresh"),
                            access_expires_at=app.state.auth_service.clock() + ACCESS_SECONDS,
                            now=app.state.auth_service.clock())
        assert app.state.auth_store.authenticate(token_hash(other_access), now=app.state.auth_service.clock())
        assert other_refresh != old_refresh


def test_expired_access_can_logout_using_refresh_challenge_without_rotating(browser_context):
    with browser_context() as (client, _, clock, app):
        login(client)
        _, refresh = tokens(client)
        clock[0] += ACCESS_SECONDS
        proof = session(client)["csrf_token"]
        out = client.post(ROOT + "/logout", json={}, headers={"Origin": ORIGINS[0], "X-Woonari-CSRF": proof})
        assert out.status_code == 200
        assert tokens(client) == (None, None)
        assert app.state.auth_store.counts()["woonari_auth_used_refresh"] == 0
        assert_unauthorized(app.state.auth_store.rotate_refresh, token_hash(refresh), access_hash=token_hash("unused-access"),
                            new_refresh_hash=token_hash("unused-refresh"), access_expires_at=clock[0] + ACCESS_SECONDS,
                            now=clock[0])


def test_legacy_access_only_browser_can_read_and_logout_without_new_refresh_cookie(browser_context):
    with browser_context() as (client, _, _, app):
        login(client)
        access, _ = tokens(client)
        client.cookies.delete(refresh_cookie_name(False))
        value = session(client)
        assert value["authenticated"] and not value["refresh_available"]
        assert value["csrf_token"] == csrf_for(access)
        assert client.post(ROOT + "/logout", json={}, headers=headers(client)).status_code == 200
        assert_unauthorized(app.state.auth_store.authenticate, token_hash(access), now=app.state.auth_service.clock())


def test_registration_is_required_before_saved_manse_and_uses_existing_public_calculation(browser_context):
    with browser_context() as (client, _, _, _):
        login(client)
        assert session(client)["requires_birth_registration"]
        missing = client.get(ROOT + "/me/saju", headers={"Origin": ORIGINS[0]})
        assert missing.status_code == 403 and missing.json()["error"]["code"] == "birth_profile_required"
        assert client.get(ROOT + "/me/birth", headers={"Origin": ORIGINS[0]}).json() == {"birth": None, "updated_at": None}
        saved = client.put(ROOT + "/me/birth", json=BIRTH, headers=headers(client))
        assert saved.status_code == 200 and saved.json()["birth"] == BIRTH
        assert not session(client)["requires_birth_registration"]
        changed = BIRTH | {"hour": 0, "minute": 0, "gender": "female"}
        patched = client.patch(ROOT + "/me/birth", json={"hour": 0, "minute": 0, "gender": "female"}, headers=headers(client))
        assert patched.status_code == 200 and patched.json()["birth"] == changed
        own = client.get(ROOT + "/me/saju", headers={"Origin": ORIGINS[0]})
        reference = client.post("/v1/saju", json={"birth": changed}, headers=headers(client))
        assert own.status_code == reference.status_code == 200
        assert own.json() == reference.json()
        assert set(own.json()) == {"solar_birth", "lunar_birth", "pillars", "day_master", "elements", "solar_term_window"}
        assert own.headers["cache-control"] == "no-store"


def test_overview_returns_one_owners_stored_input_and_public_chart(browser_context):
    with browser_context() as (client, _, clock, _):
        login(client)
        origin = {"Origin": ORIGINS[0]}
        first = client.get(OVERVIEW, headers=origin)
        assert first.status_code == 200
        assert first.json()["session"]["requires_birth_registration"]
        assert first.json()["profile"] == {"birth": None, "updated_at": None}
        assert first.json()["saju"] is None and first.json()["saju_error"] is None
        saved = client.put(ROOT + "/me/birth", json=BIRTH, headers=headers(client))
        assert saved.status_code == 200
        response = client.get(OVERVIEW, headers=origin)
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        contents = response.json()
        assert set(contents) == {"session", "profile", "saju", "saju_error"}
        assert contents["session"] == session(client)
        assert contents["profile"] == saved.json()
        assert contents["saju"] == client.get(ROOT + "/me/saju", headers=origin).json()
        assert contents["saju_error"] is None
        assert all(value not in response.text for value in tokens(client))

        clock[0] += ACCESS_SECONDS
        expired = client.get(OVERVIEW, headers=origin)
        assert expired.status_code == 200
        assert expired.json()["session"]["authenticated"] is False
        assert expired.json()["session"]["refresh_available"] is True
        assert expired.json()["session"]["user"] is None
        assert expired.json()["profile"] is None
        assert expired.json()["saju"] is None and expired.json()["saju_error"] is None
        assert tokens(client)[0] is None


def test_overview_preserves_saved_input_when_calendar_is_unavailable(browser_context, monkeypatch):
    with browser_context() as (client, _, _, _):
        login(client)
        saved = client.put(ROOT + "/me/birth", json=BIRTH, headers=headers(client))
        assert saved.status_code == 200

        def unavailable(*args, **kwargs):
            raise DomainError("manse_unavailable", "원본 달력을 확인할 수 없습니다.", 503)

        monkeypatch.setattr("app.auth_service.calculate_saju", unavailable)
        response = client.get(OVERVIEW, headers={"Origin": ORIGINS[0]})
        assert response.status_code == 200
        value = response.json()
        assert value["session"]["authenticated"] and not value["session"]["requires_birth_registration"]
        assert value["profile"] == saved.json()
        assert value["saju"] is None and value["saju_error"]["code"] == "result_unavailable"


def test_overview_when_authentication_is_disabled_has_no_member_payload(browser_context):
    with browser_context(enabled=False) as (client, _, _, _):
        response = client.get(OVERVIEW, headers={"Origin": ORIGINS[0]})
        assert response.status_code == 200
        assert response.json() == {"session": session(client), "profile": None, "saju": None, "saju_error": None}


@pytest.mark.parametrize("method,path,body", [
    ("GET", "/me/birth", None), ("GET", "/me/saju", None), ("GET", "/me/overview", None),
    ("PUT", "/me/birth", BIRTH), ("PATCH", "/me/birth", {"hour": 0}),
    ("POST", "/refresh", {}), ("POST", "/logout", {})
])
def test_browser_member_requests_reject_unlisted_origin_even_with_valid_cookies(browser_context, method, path, body):
    with browser_context() as (client, _, _, _):
        login(client)
        response = client.request(method, ROOT + path, json=body, headers={
            "Origin": "https://evil.invalid", "X-Woonari-CSRF": session(client)["csrf_token"]
        })
        assert response.status_code == 403
        assert "set-cookie" not in response.headers
        assert session(client)["authenticated"]


@pytest.mark.parametrize("bad", [{"gender": "unknown"}, {"hour": None}, {"year": 2050}, {"user_id": "another-member"}])
def test_invalid_registration_preserves_existing_saved_birth(browser_context, bad):
    with browser_context() as (client, _, _, _):
        login(client)
        client.put(ROOT + "/me/birth", json=BIRTH, headers=headers(client)).raise_for_status()
        rejected = client.put(ROOT + "/me/birth", json=BIRTH | bad, headers=headers(client))
        assert rejected.status_code == 422
        assert client.get(ROOT + "/me/birth", headers={"Origin": ORIGINS[0]}).json()["birth"] == BIRTH


def mixed_cookies(access, refresh):
    return session_cookie_name(False) + "=" + access + "; " + refresh_cookie_name(False) + "=" + refresh


def test_birth_mutation_proof_belongs_to_access_owner_even_when_refresh_cookie_is_another_member(browser_context):
    with browser_context() as (client, _, _, _):
        login(client, provider="kakao")
        access_a, refresh_a = tokens(client)
        client.put(ROOT + "/me/birth", json=BIRTH, headers=headers(client)).raise_for_status()
        login(client, provider="google")
        access_b, _ = tokens(client)
        mixed = {"Origin": ORIGINS[0], "Cookie": mixed_cookies(access_b, refresh_a)}
        current = client.get(ROOT + "/session", headers=mixed).json()
        assert current["authenticated"] and current["user"]["providers"] == ["google"]
        assert current["csrf_token"] == csrf_for(access_b)
        for wrong in [access_a, refresh_a]:
            rejected = client.put(ROOT + "/me/birth", json=BIRTH | {"day": 3}, headers=mixed | {"X-Woonari-CSRF": csrf_for(wrong)})
            assert rejected.status_code == 403
        accepted = client.put(ROOT + "/me/birth", json=BIRTH | {"day": 4}, headers=mixed | {"X-Woonari-CSRF": csrf_for(access_b)})
        assert accepted.status_code == 200 and accepted.json()["birth"]["day"] == 4
        first = client.get(ROOT + "/me/birth", headers={"Origin": ORIGINS[0], "Cookie": session_cookie_name(False) + "=" + access_a})
        assert first.status_code == 200 and first.json()["birth"] == BIRTH


@pytest.mark.parametrize("proof_owner", ["access_b", "refresh_a"])
def test_mixed_cookie_logout_revokes_only_the_proven_credential_family(browser_context, proof_owner):
    with browser_context() as (client, _, clock, app):
        login(client, provider="kakao")
        access_a, refresh_a = tokens(client)
        login(client, provider="google")
        access_b, _ = tokens(client)
        proof = access_b if proof_owner == "access_b" else refresh_a
        response = client.post(ROOT + "/logout", json={}, headers={
            "Origin": ORIGINS[0], "Cookie": mixed_cookies(access_b, refresh_a), "X-Woonari-CSRF": csrf_for(proof)
        })
        assert response.status_code == 200
        revoked, retained = (access_b, access_a) if proof_owner == "access_b" else (access_a, access_b)
        assert_unauthorized(app.state.auth_store.authenticate, token_hash(revoked), now=clock[0])
        assert app.state.auth_store.authenticate(token_hash(retained), now=clock[0])


def test_successful_rotation_keeps_new_cookies_if_following_profile_read_temporarily_fails(browser_context, monkeypatch):
    with browser_context() as (client, _, _, app):
        login(client)
        old_access, old_refresh = tokens(client)
        original = app.state.auth_store.read_member_overview

        def unavailable(*_args, **_kwargs):
            raise DomainError("auth_storage_unavailable", "일시적으로 조회할 수 없습니다.", 503)

        monkeypatch.setattr(app.state.auth_store, "read_member_overview", unavailable)
        response = refresh_with(client, old_refresh)
        assert response.status_code == 503
        new_access, new_refresh = tokens(client)
        assert new_access != old_access and new_refresh != old_refresh
        monkeypatch.setattr(app.state.auth_store, "read_member_overview", original)
        assert session(client)["authenticated"]
        assert app.state.auth_store.counts()["woonari_auth_used_refresh"] == 1
