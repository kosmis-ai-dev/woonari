"""CR-028 / T-048: canonical launch injects one shared quota, preserves AI auth."""

from types import SimpleNamespace

import isolated_quota
import isolated_runtime as runtime
import pytest


@pytest.mark.parametrize("backend", ["sqlite", "dynamodb"])
def test_canonical_runtime_uses_settings_and_explicitly_injects_only_shared_quota(
    tmp_path, monkeypatch, backend,
):
    from app import config, main

    canonical = tmp_path / ".env"
    canonical.touch(mode=0o600)
    monkeypatch.setattr(runtime, "PYTHON_ENV_FILE", canonical)
    monkeypatch.setattr(runtime, "api_process_environment", lambda: {"PYTHONNOUSERSITE": "1"})
    monkeypatch.setattr(runtime.os, "environ", {})
    monkeypatch.setattr(runtime.sys, "path", list(runtime.sys.path))
    settings = SimpleNamespace(
        ai_quota_backend=backend, ai_provider="bedrock", bedrock_auth_mode="api_key",
        bedrock_account_id="987654321098", woonari_aws_account_id="123456789012",
    )
    monkeypatch.setattr(config, "get_settings", lambda: settings)
    calls = []
    shared = object()

    def quota(configuration):
        assert configuration is settings
        calls.append("quota")
        return shared

    monkeypatch.setattr(isolated_quota, "make_shared_ai_quota", quota)
    application = object()

    def create(configuration, **dependencies):
        assert configuration is settings
        assert configuration.bedrock_auth_mode == "api_key"
        assert configuration.bedrock_account_id == "987654321098"
        assert dependencies == ({"ai_quota": shared} if backend == "dynamodb" else {})
        calls.append("application")
        return application

    monkeypatch.setattr(main, "create_app", create)
    monkeypatch.setattr(runtime, "run_api", lambda app, instance, _: (app, instance))
    assert runtime.serve_api(["--port", "9090", "--instance", "a" * 32]) == (application, "a" * 32)
    assert calls == (["quota", "application"] if backend == "dynamodb" else ["application"])


def test_shared_connection_failure_never_falls_back_to_sqlite(tmp_path, monkeypatch):
    from app import config, main

    canonical = tmp_path / ".env"
    canonical.touch(mode=0o600)
    monkeypatch.setattr(runtime, "PYTHON_ENV_FILE", canonical)
    monkeypatch.setattr(runtime, "api_process_environment", dict)
    monkeypatch.setattr(runtime.os, "environ", {})
    monkeypatch.setattr(runtime.sys, "path", list(runtime.sys.path))
    monkeypatch.setattr(config, "get_settings", lambda: SimpleNamespace(ai_quota_backend="dynamodb"))

    def unavailable(_):
        raise isolated_quota.QuotaCLIError()

    monkeypatch.setattr(isolated_quota, "make_shared_ai_quota", unavailable)
    monkeypatch.setattr(main, "create_app", lambda *_, **__: pytest.fail("Unsafe SQLite fallback"))
    with pytest.raises(isolated_quota.QuotaCLIError):
        runtime.serve_api(["--port", "9090", "--instance", "a" * 32])
