"""CR-041 / T-070: staged Naver rollout cannot silently disable login."""

import sys
from pathlib import Path

import api_deploy as deploy
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python_api"))

from app.config import Settings


def settings(**changes):
    return Settings(_env_file=None, **{
        "naver_client_id": "unit-naver-id", "naver_client_secret": "unit-naver-secret",
        "kakao_client_id": "unit-unused-kakao", "kakao_client_secret": "unit-unused-secret",
        "ai_provider": "bedrock", "bedrock_auth_mode": "api_key",
        "bedrock_account_id": "111122223333", "bedrock_model_id": "unit-profile",
        "aws_bearer_token_bedrock": "unit-only-not-live", **changes,
    })


def ready_state():
    return {"account_id": "755642981869", "quota_ledger_id": "unit-ledger", "social_login": {
        "providers": ["naver"], "callback_registered": True, "outbound_verified": True,
    }}


@pytest.mark.parametrize("change", [
    None, {"providers": ["naver"]},
    {"providers": ["naver"], "callback_registered": False, "outbound_verified": True},
    {"providers": ["naver"], "callback_registered": True, "outbound_verified": False},
    {"providers": ["google"], "callback_registered": True, "outbound_verified": True},
])
def test_callback_and_outbound_readiness_must_be_explicit(change):
    state = ready_state()
    state["social_login"] = change or {}
    with pytest.raises(deploy.DeploymentError, match="콜백"):
        deploy.production_login_environment(settings(), state)


@pytest.mark.parametrize("change", [
    {"naver_client_id": ""}, {"naver_client_secret": ""},
    {"naver_client_id": "", "naver_client_secret": ""},
])
def test_selected_provider_needs_both_values_without_disclosing_them(change):
    with pytest.raises(deploy.DeploymentError) as caught:
        deploy.production_login_environment(settings(**change), ready_state())
    assert "unit-naver" not in str(caught.value)


def test_production_selects_only_naver_and_keeps_local_settings_unchanged(monkeypatch):
    import app.config

    local = settings(auth_public_base_url="http://127.0.0.1:9090")
    before = local.model_dump()
    monkeypatch.setattr(app.config, "get_settings", lambda: local)
    values = deploy.lambda_environment(ready_state())["Variables"]
    assert values["WOONARI_AUTH_ENABLED"] == "true"
    assert values["AUTH_PUBLIC_BASE_URL"] == "https://api.woonari.com"
    assert values["NAVER_CLIENT_ID"] == "unit-naver-id"
    assert values["NAVER_CLIENT_SECRET"] == "unit-naver-secret"
    assert not any(key.startswith(("GOOGLE_", "KAKAO_")) for key in values)
    assert values["AI_QUOTA_BACKEND"] == "dynamodb"
    assert values["AI_QUOTA_LEDGER_ID"] == "unit-ledger"
    assert values["WOONARI_DB_CA_FILE"] == "/var/task/certs/rds-ca.pem"
    assert local.model_dump() == before


def test_missing_login_readiness_stops_before_any_cloud_mutation(monkeypatch):
    calls = []
    monkeypatch.setattr(deploy, "read_state", lambda: {"account_id": "755642981869"})
    monkeypatch.setattr(deploy, "aws", lambda *args: calls.append(args) or {"Account": "755642981869"})
    monkeypatch.setattr(deploy, "lambda_environment", lambda state: (_ for _ in ()).throw(
        deploy.DeploymentError("callback pending")))
    monkeypatch.setattr(deploy, "ensure_certificate", lambda state: pytest.fail("cloud mutation"))
    with pytest.raises(deploy.DeploymentError, match="pending"):
        deploy.deploy()
    assert calls == [("sts", "get-caller-identity")]
