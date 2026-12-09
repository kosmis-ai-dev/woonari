"""CR-028 / T-048: Lambda roles, event adapter, auth-off and browser CORS."""

import asyncio
import json
import logging
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import app.lambda_runtime as runtime
from app.config import Settings
from app.errors import DomainError
from app.main import create_app

ACCOUNT = "111122223333"
REGION = "ap-southeast-2"
FUNCTION = "woonari-api"
LEDGER = "6a0ae6be-2557-443b-aea9-56dd11bfe21a"
CONTEXT = SimpleNamespace(function_name=FUNCTION,
    invoked_function_arn=f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:{FUNCTION}")
ENVIRONMENT = {
    "AWS_REGION": REGION, "AWS_LAMBDA_FUNCTION_NAME": FUNCTION,
    "AWS_EXECUTION_ENV": "AWS_Lambda_python3.13",
    "AWS_ACCESS_KEY_ID": "unit-temporary-role-id", "AWS_SECRET_ACCESS_KEY": "unit-temporary-role-secret",
    "AWS_SESSION_TOKEN": "unit-temporary-role-session"
}


def settings(**changes):
    values = dict(woonari_env="production", woonari_db_backend="mysql", woonari_auth_enabled=False,
        ai_quota_backend="dynamodb", ai_quota_table="woonari-ai-quota", ai_quota_region=REGION,
        ai_quota_ledger_id=LEDGER, woonari_aws_account_id=ACCOUNT, woonari_lambda_function_name=FUNCTION)
    return Settings(_env_file=None, **(values | changes))


def event(path="/health"):
    return {
        "version": "2.0", "routeKey": "$default", "rawPath": path, "rawQueryString": "",
        "headers": {"host": "api.woonari.com", "x-forwarded-proto": "https"},
        "requestContext": {
            "accountId": ACCOUNT, "apiId": "unit-api", "domainName": "api.woonari.com",
            "http": {"method": "GET", "path": path, "protocol": "HTTP/1.1", "sourceIp": "192.0.2.1"},
            "requestId": "unit-request", "routeKey": "$default", "stage": "$default",
            "timeEpoch": 1,
        },
        "isBase64Encoded": False,
    }


def test_valid_lambda_context_allows_qualified_function_and_requires_no_sts():
    runtime.validate_lambda_context(settings(), CONTEXT, ENVIRONMENT)
    qualified = SimpleNamespace(function_name=FUNCTION, invoked_function_arn=CONTEXT.invoked_function_arn + ":live")
    runtime.validate_lambda_context(settings(), qualified, ENVIRONMENT)
    qualified.invoked_function_arn = CONTEXT.invoked_function_arn + ":$LATEST"
    runtime.validate_lambda_context(settings(), qualified, ENVIRONMENT)


@pytest.mark.parametrize("changes", [
    {"woonari_env": "development"}, {"woonari_db_backend": "sqlite"},
    {"ai_quota_backend": "sqlite"},
    {"woonari_aws_account_id": "444455556666"}, {"ai_quota_region": "us-east-1"},
    {"woonari_lambda_function_name": "woonari-other"},
])
def test_wrong_execution_config_rejected_before_client_creation(changes):
    with pytest.raises(RuntimeError, match="Lambda 전용"):
        runtime.validate_lambda_context(settings(**changes), CONTEXT, ENVIRONMENT)


@pytest.mark.parametrize("key,value", [
    ("AWS_REGION", "us-east-1"), ("AWS_LAMBDA_FUNCTION_NAME", "another-project"),
    ("AWS_EXECUTION_ENV", "desktop-python"), ("AWS_EXECUTION_ENV", ""),
])
def test_desktop_or_wrong_service_environment_cannot_use_role_client(key, value):
    environment = ENVIRONMENT | {key: value}
    with pytest.raises(RuntimeError):
        runtime.lambda_dynamodb_client(settings(), CONTEXT, environment=environment,
            session_factory=lambda **_: pytest.fail("No client may be created"))


@pytest.mark.parametrize("context", [None, SimpleNamespace(function_name=FUNCTION),
    SimpleNamespace(function_name="another", invoked_function_arn=CONTEXT.invoked_function_arn),
    SimpleNamespace(function_name=FUNCTION, invoked_function_arn=CONTEXT.invoked_function_arn.replace(ACCOUNT, "444455556666"))])
def test_missing_or_foreign_aws_context_never_uses_desktop_provider(context):
    with pytest.raises(RuntimeError):
        runtime.validate_lambda_context(settings(), context, ENVIRONMENT)


@pytest.mark.parametrize("key", ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN"])
def test_every_temporary_credential_is_required_without_default_chain(key):
    environment = ENVIRONMENT | {key: ""}
    with pytest.raises(RuntimeError, match="임시 인증"):
        runtime.lambda_dynamodb_client(settings(), CONTEXT, environment=environment,
            session_factory=lambda **_: pytest.fail("No session may be created"))


@pytest.mark.parametrize("auth_enabled", [False, True])
def test_sdk_session_pins_role_region_endpoint_ca_and_one_attempt(auth_enabled):
    recorded = {}
    expected_client = object()

    class Session:
        def __init__(self, **values):
            recorded["session"] = values

        def client(self, service, **values):
            recorded["service"] = service
            recorded["client"] = values
            return expected_client

    result = runtime.lambda_dynamodb_client(settings(woonari_auth_enabled=auth_enabled), CONTEXT, environment=ENVIRONMENT,
        session_factory=Session)
    assert result is expected_client
    values = recorded["session"]
    assert values["aws_access_key_id"] == ENVIRONMENT["AWS_ACCESS_KEY_ID"]
    assert values["aws_secret_access_key"] == ENVIRONMENT["AWS_SECRET_ACCESS_KEY"]
    assert values["aws_session_token"] == ENVIRONMENT["AWS_SESSION_TOKEN"]
    assert values["region_name"] == REGION
    sdk = values["botocore_session"]
    assert sdk.get_config_variable("config_file") == "/dev/null"
    assert sdk.get_config_variable("credentials_file") == "/dev/null"
    assert sdk.get_config_variable("profile") is None
    assert recorded["service"] == "dynamodb"
    values = recorded["client"]
    assert values["endpoint_url"] == "https://dynamodb.ap-southeast-2.amazonaws.com"
    assert values["verify"].endswith("cacert.pem")
    assert values["config"].retries == {"total_max_attempts": 1, "mode": "standard"}
    assert values["config"].proxies == {}
    assert values["config"].connect_timeout == 3 and values["config"].read_timeout == 5


def test_import_entrypoint_does_not_construct_settings_or_credentials():
    import importlib

    module = importlib.import_module("app.lambda_handler")
    assert callable(module.handler)
    assert runtime._application.adapter is None and runtime._application.settings is None


def test_lazy_handler_reuses_app_and_adapter_but_checks_each_context():
    calls = []

    def application(config, context):
        calls.append(("app", config, context))
        return object()

    class Adapter:
        def __init__(self, app, **options):
            calls.append(("adapter", options))

        def __call__(self, incoming, context):
            calls.append(("request", incoming))
            return {"statusCode": 200}

    value = runtime.LambdaApplication(settings_factory=settings, application_factory=application,
        adapter_factory=Adapter, environment=ENVIRONMENT)
    try:
        assert value(event(), CONTEXT) == {"statusCode": 200}
        assert value(event("/docs"), CONTEXT) == {"statusCode": 200}
        assert [name for name, *_ in calls].count("app") == 1
        assert [name for name, *_ in calls].count("adapter") == 1
        assert calls[1] == ("adapter", {"lifespan": "on"})
        with pytest.raises(RuntimeError):
            value(event(), SimpleNamespace(function_name="another", invoked_function_arn=CONTEXT.invoked_function_arn))
        assert [name for name, *_ in calls].count("request") == 2
    finally:
        value.loop.close()
        asyncio.set_event_loop(None)


@pytest.mark.parametrize("incoming", [None, [], {}, {"version": "1.0"}, {"version": "2.0", "requestContext": None},
    {"version": "2.0", "requestContext": {"http": "invalid"}}])
def test_bad_events_do_not_construct_app_or_log_body(incoming):
    value = runtime.LambdaApplication(settings_factory=lambda: pytest.fail("No settings read"))
    with pytest.raises(RuntimeError, match="HTTP v2"):
        value(incoming, CONTEXT)


def test_real_mangum_v2_adapter_starts_and_closes_lifespan_without_aws():
    from contextlib import asynccontextmanager

    calls = []

    @asynccontextmanager
    async def lifespan(app):
        calls.append("start")
        yield
        calls.append("stop")

    def application(config, context):
        app = FastAPI(lifespan=lifespan)

        @app.get("/health")
        def health():
            return {"status": "ok"}

        return app

    value = runtime.LambdaApplication(settings_factory=settings, application_factory=application,
        environment=ENVIRONMENT)
    try:
        for _ in range(2):
            response = value(event(), CONTEXT)
            assert response["statusCode"] == 200
            assert json.loads(response["body"]) == {"status": "ok"}
        assert calls == ["start", "stop", "start", "stop"]
    finally:
        value.loop.close()
        asyncio.set_event_loop(None)


def test_handler_sanitizes_startup_exception_and_does_not_log_events(monkeypatch, caplog):
    def fail(event, context):
        raise RuntimeError("private-credential-diagnostic")

    monkeypatch.setattr(runtime, "_application", fail)
    with caplog.at_level(logging.ERROR):
        response = runtime.handler({"body": "private-birth-body"}, CONTEXT)
    assert response["statusCode"] == 503
    assert "private" not in response["body"] + caplog.text
    assert "RuntimeError" in caplog.text


def test_handler_retains_public_quota_exhaustion_contract(monkeypatch):
    def fail(event, context):
        raise DomainError("ai_daily_limit_reached", "오늘 AI 호출 한도를 모두 사용했습니다.", 429)

    monkeypatch.setattr(runtime, "_application", fail)
    response = runtime.handler(event(), CONTEXT)
    assert response["statusCode"] == 429
    assert json.loads(response["body"])["error"]["code"] == "ai_daily_limit_reached"


def test_explicit_auth_off_exposes_only_browser_availability_and_anonymous_session(tmp_path):
    config = Settings(_env_file=None, woonari_auth_enabled=False, woonari_state_dir=tmp_path / "state")
    app = create_app(config)
    assert app.state.auth_service is None
    with TestClient(app) as client:
        schema = client.get("/openapi.json").json()
        assert {path for path in schema["paths"] if path.startswith("/v1/auth/")} == {
            "/v1/auth/browser/providers", "/v1/auth/browser/session",
        }
        assert client.get("/v1/auth/providers").status_code == 404
        assert client.get("/v1/auth/me/birth").status_code == 404
        providers = client.get("/v1/auth/browser/providers").json()["items"]
        assert len(providers) == 3 and all(not item["configured"] for item in providers)
        session = client.get("/v1/auth/browser/session", headers={"Origin": "https://woonari.com"})
        assert session.status_code == 200
        assert session.json() == {"authenticated": False, "user": None, "csrf_token": None,
                                 "refresh_available": False, "requires_birth_registration": False}
        assert client.get("/v1/fortunes").status_code == 200
        assert client.get("/health").status_code == 200


def test_dynamodb_mode_requires_injected_connection_instead_of_ambient_sdk(tmp_path):
    with pytest.raises(RuntimeError, match="명시적으로 주입"):
        create_app(Settings(_env_file=None, ai_quota_backend="dynamodb", woonari_state_dir=tmp_path / "state"))
    assert not (tmp_path / "state").exists()


@pytest.mark.parametrize("origin", ["https://woonari.com", "https://www.woonari.com", "http://127.0.0.1:5178", "http://localhost:5178"])
def test_dedicated_frontend_cors_allows_json_payload_hash(origin, tmp_path):
    config = Settings(_env_file=None, woonari_auth_enabled=False, woonari_state_dir=tmp_path / "state",
        woonari_cors_origins=(origin,))
    with TestClient(create_app(config)) as client:
        response = client.options("/v1/fortunes/daily", headers={
            "Origin": origin, "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type,x-amz-content-sha256",
        })
        assert response.status_code == 200
        assert response.headers["access-control-allow-origin"] == origin
        assert "x-amz-content-sha256" in response.headers["access-control-allow-headers"].lower()
        assert response.headers["access-control-allow-credentials"] == "true"
        invalid = client.post("/v1/fortunes/daily", json={}, headers={"Origin": origin})
        assert invalid.status_code == 503 and invalid.headers["access-control-allow-origin"] == origin
        assert invalid.json()["error"]["code"] == "login_unavailable"


@pytest.mark.parametrize("origins", [("*",), ("https://another.example",), ("http://woonari.com",),
    ("https://woonari.com", "https://woonari.com")])
def test_unrelated_or_wildcard_origins_are_not_configurable(origins):
    with pytest.raises(ValueError):
        Settings(_env_file=None, woonari_cors_origins=origins)


def test_swagger_hash_interceptor_only_enabled_for_lambda_signed_payloads(tmp_path):
    for enabled in (False, True):
        config = Settings(_env_file=None, woonari_auth_enabled=False, woonari_state_dir=tmp_path / "state",
            woonari_request_payload_hash=enabled)
        with TestClient(create_app(config)) as client:
            response = client.get("/docs")
            assert response.status_code == 200
            assert ("requestInterceptor: async function" in response.text) == enabled
            if enabled:
                assert "crypto.subtle.digest('SHA-256'" in response.text
                assert "x-amz-content-sha256" in response.text
                assert "new TextEncoder().encode(body)" in response.text
                assert response.text.count("SwaggerUIBundle({") == 1
