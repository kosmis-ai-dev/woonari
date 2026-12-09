"""CR-041 / T-067: every calculation requires a real, valid member session."""

from unittest.mock import AsyncMock, Mock

import pytest
from pydantic import SecretStr
from test_browser_auth import ORIGINS, login
from test_browser_auth import browser_context as browser_context
from test_browser_member_sessions import BIRTH, headers, tokens

from app.auth_models import ACCESS_SECONDS
from app.auth_service import token_hash
from app.fortunes import analyze
from app.legacy_catalog import services
from app.models import FortuneKind, FortuneRequest
from app.public_results import saju_result
from app.service_engine import analyze_service
from app.service_models import ServiceRequest

FORTUNE = {"birth": BIRTH, "target_date": "2026-11-02", "include_ai": False}
PREVIEW = {"service_id": "daily", "birth": BIRTH}
PAIR_PREVIEW = {"service_id": "ourgrowthluck", "birth": BIRTH, "partner": BIRTH | {"gender": "female", "hour": 23}}


def calculations():
    return sorted({
        "/v1/saju", "/v1/saju/preview", "/v1/saju/preview-pair", "/v1/un/unlisted-test-service",
        *[f"/v1/fortunes/{kind.value}" for kind in FortuneKind],
        *[f"/v1/un/{item['id']}" for item in services()]
    })


def test_every_known_and_hidden_calculation_rejects_anonymous_before_any_work(browser_context, monkeypatch):
    with browser_context() as (client, _, _, app):
        spies = []
        for name in ("calculate_saju", "analyze", "analyze_service"):
            spy = Mock(side_effect=AssertionError("Anonymous calculations must not execute"))
            monkeypatch.setattr("app.main." + name, spy)
            spies.append(spy)
        interpreter = AsyncMock()
        monkeypatch.setattr(app.state.interpreter, "interpret", interpreter)
        quota = Mock(side_effect=AssertionError("Anonymous requests must not reserve calls"))
        monkeypatch.setattr(app.state.ai_quota, "reserve", quota)
        for path in calculations():
            response = client.post(path, json={})
            assert response.status_code == 401, (path, response.text)
            assert response.json()["error"]["code"] == "unauthorized"
            assert response.headers["www-authenticate"] == "Bearer"
            assert response.headers["cache-control"] == "no-store"
        for spy in spies:
            spy.assert_not_called()
        interpreter.assert_not_awaited()
        quota.assert_not_called()


def test_api_key_and_sigv4_are_not_member_authentication(browser_context):
    with browser_context() as (client, _, _, app):
        app.state.settings.api_key = SecretStr("test-api-key")
        response = client.post("/v1/fortunes/daily", json=FORTUNE, headers={
            "X-API-Key": "test-api-key", "Authorization": "AWS4-HMAC-SHA256 infrastructure-only"
        })
        assert response.status_code == 401
        assert response.json()["error"]["code"] == "unauthorized"


@pytest.mark.parametrize("path,body", [
    ("/v1/saju", {"birth": BIRTH}), ("/v1/saju/preview", PREVIEW),
    ("/v1/fortunes/daily", FORTUNE), ("/v1/un/todayluck", FORTUNE | {"parameters": {}})
])
def test_disabled_login_is_fail_closed_even_with_tokens_and_api_key(browser_context, path, body):
    with browser_context(enabled=False) as (client, _, _, app):
        app.state.settings.api_key = SecretStr("test-api-key")
        response = client.post(path, json=body, headers={
            "X-API-Key": "test-api-key", "Authorization": "Bearer wn_at_" + "A" * 43,
            "Origin": ORIGINS[0], "X-Woonari-CSRF": "0" * 64
        })
        assert response.status_code == 503, response.text
        assert response.json()["error"]["code"] == "login_unavailable"


@pytest.mark.parametrize("path,body", [
    ("/v1/saju", {"birth": BIRTH}), ("/v1/saju/preview", PREVIEW),
    ("/v1/saju/preview-pair", PAIR_PREVIEW),
    ("/v1/fortunes/daily", FORTUNE), ("/v1/un/todayluck", FORTUNE | {"parameters": {}})
])
def test_browser_cookie_requires_exact_origin_and_csrf_with_oac_header_supported(browser_context, path, body):
    with browser_context() as (client, _, _, _):
        login(client)
        valid = headers(client)
        for invalid in [
            {}, {"Origin": ORIGINS[0]}, valid | {"Origin": "https://foreign.invalid"},
            valid | {"X-Woonari-CSRF": "0" * 64}
        ]:
            response = client.post(path, json=body, headers=invalid)
            assert response.status_code == 403, response.text
        response = client.post(path, json=body, headers=valid | {
            "Authorization": "AWS4-HMAC-SHA256 infrastructure-only"
        })
        assert response.status_code == 200, response.text
        assert response.headers["cache-control"] == "no-store"


def test_pair_preview_matches_both_protected_single_previews_without_ai(browser_context, monkeypatch):
    with browser_context() as (client, _, _, app):
        login(client)
        proof = headers(client)
        ai = AsyncMock(side_effect=AssertionError("Pair preview must not invoke AI"))
        quota = Mock(side_effect=AssertionError("Pair preview must not reserve calls"))
        monkeypatch.setattr(app.state.interpreter, "interpret", ai)
        monkeypatch.setattr(app.state.ai_quota, "reserve", quota)
        body = PAIR_PREVIEW | {
            "partner": BIRTH | {
                "year": 2023, "month": 2, "day": 29, "hour": 23, "minute": 45,
                "calendar": "lunar", "leap_month": True, "gender": "female"
            }
        }
        combined = client.post("/v1/saju/preview-pair", json=body, headers=proof)
        assert combined.status_code == 200, combined.text
        for response_key, request_key in (("saju", "birth"), ("partner_saju", "partner")):
            single = client.post(
                "/v1/saju/preview", json={"service_id": body["service_id"], "birth": body[request_key]}, headers=proof
            )
            assert single.status_code == 200, single.text
            assert combined.json()[response_key] == single.json()
        ai.assert_not_awaited()
        quota.assert_not_called()


def test_explicit_invalid_bearer_never_falls_back_to_a_valid_browser_cookie(browser_context):
    with browser_context() as (client, _, _, _):
        login(client)
        for value in ("Bearer invalid", "Bearer"):
            response = client.post("/v1/saju/preview", json=PREVIEW, headers=headers(client) | {"Authorization": value})
            assert response.status_code == 401, response.text


def test_real_bearer_works_without_cookies_origin_or_csrf_and_preview_never_calls_ai(browser_context, monkeypatch):
    with browser_context() as (client, _, _, app):
        login(client)
        access, _ = tokens(client)
        client.cookies.clear()
        ai = AsyncMock(side_effect=AssertionError("Preview must not invoke AI"))
        quota = Mock(side_effect=AssertionError("Preview must not reserve AI calls"))
        monkeypatch.setattr(app.state.interpreter, "interpret", ai)
        monkeypatch.setattr(app.state.ai_quota, "reserve", quota)
        response = client.post("/v1/saju/preview", json=PREVIEW, headers={"Authorization": "Bearer " + access})
        assert response.status_code == 200, response.text
        assert response.json()["pillars"]
        ai.assert_not_awaited()
        quota.assert_not_called()


@pytest.mark.parametrize("state", ["expired", "revoked"])
def test_cookie_and_bearer_reject_expired_or_revoked_sessions(browser_context, state):
    with browser_context() as (client, _, clock, app):
        login(client)
        proof = headers(client)
        access, _ = tokens(client)
        if state == "expired":
            clock[0] += ACCESS_SECONDS
        else:
            app.state.auth_store.logout(token_hash(access), now=clock[0])
        response = client.post("/v1/saju/preview", json=PREVIEW, headers=proof)
        assert response.status_code == 401, response.text
        client.cookies.clear()
        response = client.post("/v1/fortunes/daily", json=FORTUNE, headers={"Authorization": "Bearer " + access})
        assert response.status_code == 401, response.text


@pytest.mark.parametrize("service_id", ["daily", "weekly", "monthly", "yearly", "todayluck", "2014yearluck", "sweetluck"])
@pytest.mark.parametrize("birth", [
    BIRTH | {"hour": 23, "minute": 45},
    BIRTH | {"year": 2023, "month": 2, "day": 29, "hour": 23, "minute": 45, "calendar": "lunar", "leap_month": True}
])
def test_preview_matches_actual_service_calculation_for_lunar_and_late_night(browser_context, service_id, birth):
    with browser_context() as (client, _, _, _):
        login(client)
        response = client.post("/v1/saju/preview", json={"service_id": service_id, "birth": birth}, headers=headers(client))
        assert response.status_code == 200, response.text
        values = FORTUNE | {"birth": birth}
        if service_id in {kind.value for kind in FortuneKind}:
            actual = analyze(FortuneKind(service_id), FortuneRequest.model_validate(values)).saju
        else:
            actual = analyze_service(service_id, ServiceRequest.model_validate(values)).saju
        assert actual is not None
        assert response.json() == saju_result(actual).model_dump(mode="json")


@pytest.mark.parametrize("body,status,code", [
    ({"service_id": "unlisted-test-service", "birth": BIRTH}, 404, "unknown_service"),
    ({"service_id": "daily", "birth": BIRTH | {"year": 2050}}, 422, "future_birth_date"),
    ({"service_id": "daily", "birth": BIRTH | {"month": 2, "day": 30}}, 422, "invalid_request"),
    ({"service_id": "daily", "birth": BIRTH | {"year": 2023, "month": 2, "day": 30, "calendar": "lunar", "leap_month": True}}, 422, "invalid_lunar_date")
])
def test_preview_rejects_unknown_future_and_invalid_birth(browser_context, body, status, code):
    with browser_context() as (client, _, _, _):
        login(client)
        response = client.post("/v1/saju/preview", json=body, headers=headers(client))
        assert response.status_code == status, response.text
        assert response.json()["error"]["code"] == code


def test_public_metadata_docs_and_login_status_do_not_require_a_member(browser_context):
    with browser_context() as (client, _, _, _):
        for path in ["/health", "/docs", "/openapi.json", "/v1/fortunes", "/v1/un-services", "/v1/ai-usage", "/v1/auth/browser/providers"]:
            assert client.get(path).status_code == 200, path
        response = client.get("/v1/auth/browser/session", headers={"Origin": ORIGINS[0]})
        assert response.status_code == 200 and not response.json()["authenticated"]
        schema = client.get("/openapi.json").json()
        assert schema["paths"]["/v1/saju/preview"]["post"]["security"]
        assert not schema["paths"]["/v1/fortunes"]["get"].get("security")
