"""CR-028 / CR-038·039: deployment checks preserve compatibility, auth and AI budget."""

import copy
import hashlib
import json
import os
import re
import socket
import ssl
import stat
from types import SimpleNamespace

import api_verify as verify
import httpcore
import httpx
import pytest

FUNCTION_URL = "https://" + "a" * 26 + ".lambda-url.ap-southeast-2.on.aws/"
PROSE = "DO-NOT-PRINT-GENERATED-PROSE"
QUOTA = {
    "limit": 100, "used": 4, "remaining": 96, "date": "2026-12-05",
    "timezone": "Asia/Seoul", "reset_at": "2026-12-06T00:00:00+09:00",
}


def document():
    birth = {"year": 1990, "month": 5, "day": 17, "hour": 14, "minute": 30,
             "calendar": "solar", "gender": "male"}
    paths = {path: {method: {} for method in methods} for path, methods in verify.AUTH_SURFACE.items()}
    for path in verify.PATHS:
        example = {"birth": copy.deepcopy(birth), "target_date": "2026-11-18", "include_ai": True}
        if path.startswith("/v1/un/"):
            example["parameters"] = {}
        if path.endswith("/ourgrowthluck"):
            example["partner"] = {**birth, "gender": "female"}
        paths[path] = {"post": {"security": [{"HTTPBearer": []}], "requestBody": {"content": {"application/json": {
            "examples": {"recommended": {"value": example}}
        }}}}}
    paths["/v1/saju"] = {"post": {"security": [{"HTTPBearer": []}]}}
    paths["/v1/saju/preview"] = {"post": {"security": [{"HTTPBearer": []}]}}
    return {"openapi": "3.1.0", "paths": paths}


def mock_client(*, missing_path=None, cors_origin=verify.ORIGIN,
                cors_credentials="true", cors_headers="Content-Type, X-Amz-Content-Sha256, X-Woonari-CSRF",
                cors_methods="GET, POST, OPTIONS", auth_paths=None,
                direct_status=403, remaining=96, naver_ready=True, other_ready=False,
                anonymous_status=401, no_store=True, quota_drift=False, session_user=None):
    calls = []
    schema = document()
    if missing_path:
        del schema["paths"][missing_path]
    if auth_paths is not None:
        schema["paths"] = {path: operations for path, operations in schema["paths"].items() if not path.startswith("/v1/auth")}
        schema["paths"].update(copy.deepcopy(auth_paths))
    quota = {**QUOTA, "remaining": remaining, "used": 100 - remaining}
    usage_calls = 0

    def handle(request):
        nonlocal usage_calls
        calls.append(request)
        assert "authorization" not in request.headers and "cookie" not in request.headers
        assert "x-api-key" not in request.headers and "x-woonari-csrf" not in request.headers
        if request.url.host.endswith(".lambda-url.ap-southeast-2.on.aws"):
            return httpx.Response(direct_status, text="not logged")
        assert request.url.host == "api.woonari.com" and request.url.scheme == "https"
        if request.method == "OPTIONS":
            assert request.headers["origin"] == verify.ORIGIN
            assert "x-woonari-csrf" in request.headers["access-control-request-headers"]
            result_headers = {
                "access-control-allow-origin": cors_origin,
                "access-control-allow-headers": cors_headers,
                "access-control-allow-methods": cors_methods
            }
            if cors_credentials is not None:
                result_headers["access-control-allow-credentials"] = cors_credentials
            return httpx.Response(200, headers=result_headers)
        if request.url.path == "/health":
            return httpx.Response(200, json={"status": "ok", "calendar_backend": "mysql", "ai_configured": True})
        if request.url.path == "/openapi.json":
            return httpx.Response(200, json=schema)
        if request.url.path == "/v1/auth/browser/providers":
            return httpx.Response(200, headers={"cache-control": "no-store"}, json={"items": [
                {"provider": provider, "name": provider, "configured": naver_ready if provider == "naver" else other_ready,
                 "login_path": f"/v1/auth/browser/{provider}/login"} for provider in ("kakao", "google", "naver")
            ]})
        if request.url.path == "/v1/auth/browser/session":
            assert request.headers["origin"] == verify.ORIGIN
            return httpx.Response(200, headers={"cache-control": "no-store"}, json={
                "authenticated": False, "user": session_user, "csrf_token": None,
                "refresh_available": False, "requires_birth_registration": False
            })
        if request.url.path == "/v1/ai-usage":
            usage_calls += 1
            returned = copy.deepcopy(quota)
            if quota_drift and usage_calls > 1:
                returned["used"] += 1
                returned["remaining"] -= 1
            return httpx.Response(200, json=returned)
        payload = json.loads(request.content)
        assert request.headers["x-amz-content-sha256"] == hashlib.sha256(request.content).hexdigest()
        assert request.headers["origin"] == verify.ORIGIN
        assert payload.get("include_ai", False) is False
        return httpx.Response(anonymous_status, headers={
            "cache-control": "no-store" if no_store else "public", "www-authenticate": "Bearer"
        }, json={"error": {"code": "unauthorized", "message": "로그인이 필요합니다."}})

    return httpx.Client(transport=httpx.MockTransport(handle)), calls


def test_all_frontend_services_and_preview_require_login_without_any_ai_calls():
    frontend = (verify.STATE.parents[1] / "front/public/js/services.js").read_text()
    frontend_paths = set(re.findall(r'path: "([^"]+)"', frontend))
    assert frontend_paths <= set(verify.PATHS)
    assert set(verify.PATHS) - frontend_paths == {"/v1/fortunes/weekly", "/v1/fortunes/monthly"}
    client, calls = mock_client()
    with client:
        report = verify.run_verification(client, FUNCTION_URL)
    posts = [request for request in calls if request.method == "POST"]
    assert report["ok"] is True and report["calculation_requests"] == len(posts) == 19
    assert report["ai"] == {"requested": False, "requests": 0}
    assert all(json.loads(request.content).get("include_ai", False) is False for request in posts)
    assert {request.url.path for request in posts} == set(verify.PATHS) | {"/v1/saju", "/v1/saju/preview"}
    assert report["quota_before"] == report["quota_after"]
    assert set(report["status_counts"]) == {"200", "401", "403"}
    assert PROSE not in json.dumps(report) and '"birth"' not in json.dumps(report)


def test_expected_enabled_auth_surface_matches_current_application_openapi(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(verify.STATE.parents[1] / "python_api"))
    from app.config import Settings
    from app.main import create_app

    app = create_app(Settings(_env_file=None, woonari_env="test", woonari_state_dir=tmp_path / "state"))
    assert verify._auth_surface(app.openapi())


def test_retired_ai_mode_never_reads_state_connects_or_calls_a_model(monkeypatch, capsys):
    monkeypatch.setattr(verify, "read_function_url", lambda: pytest.fail("No private state access"))
    monkeypatch.setattr(verify, "make_client", lambda: pytest.fail("No network client"))
    assert verify.main(["--ai"]) == 2
    output = json.loads(capsys.readouterr().out)
    assert output["error"] == "ai_verification_requires_login_ui"
    assert "로그인" in output["message"]
    with pytest.raises(RuntimeError, match="모델을 호출하지 않습니다"):
        verify.run_verification(None, FUNCTION_URL, ai=True)


@pytest.mark.parametrize("changes", [
    {"missing_path": verify.PATHS[-1]}, {"cors_origin": "*"}, {"direct_status": 200},
    {"naver_ready": False}, {"other_ready": True}, {"anonymous_status": 200},
    {"anonymous_status": 503}, {"no_store": False}, {"quota_drift": True}, {"session_user": {"id": "unexpected-member"}}
])
def test_deployment_acceptance_rejects_incorrect_auth_gate_readiness_or_quota(changes):
    client, calls = mock_client(**changes)
    with client:
        report = verify.run_verification(client, FUNCTION_URL)
    assert report["ok"] is False and report["ai"]["requests"] == 0
    assert all(not json.loads(request.content).get("include_ai", False) for request in calls if request.method == "POST")


def test_exhausted_quota_is_still_valid_for_anonymous_rejection_checks():
    client, _ = mock_client(remaining=0)
    with client:
        report = verify.run_verification(client, FUNCTION_URL)
    assert report["ok"] and report["quota_before"]["used"] == 100


@pytest.mark.parametrize("change", [
    "legacy_absent", "missing_session", "extra_read", "extra_write", "readiness_post", "invalid_get", "auth_root", "trailing_slash"
])
def test_enabled_auth_requires_exact_expected_paths_and_methods(change):
    paths = {path: {method: {} for method in methods} for path, methods in verify.AUTH_SURFACE.items()}
    if change == "legacy_absent":
        paths = {path: operations for path, operations in paths.items() if path.startswith("/v1/auth/browser/")}
    elif change == "missing_session":
        del paths["/v1/auth/browser/session"]
    elif change == "readiness_post":
        paths["/v1/auth/browser/providers"]["post"] = {}
    elif change == "invalid_get":
        paths["/v1/auth/browser/session"]["get"] = None
    else:
        path, method = {
            "extra_read": ("/v1/auth/browser/readiness", "get"),
            "extra_write": ("/v1/auth/browser/me/profiles", "delete"),
            "auth_root": ("/v1/auth", "get"),
            "trailing_slash": ("/v1/auth/browser/session/", "get")
        }[change]
        paths.setdefault(path, {})[method] = {}
    client, _ = mock_client(auth_paths=paths)
    with client:
        report = verify.run_verification(client, FUNCTION_URL)
    check = next(item for item in report["checks"] if item["name"] == "member_routes_enabled")
    assert check["ok"] is False and report["ok"] is False


@pytest.mark.parametrize("changes", [
    {"cors_credentials": "false"}, {"cors_credentials": None}, {"cors_credentials": "TRUE"},
    {"cors_origin": "*"}, {"cors_origin": "https://foreign.invalid"},
    {"cors_origin": "http://woonari.com"}, {"cors_origin": "https://woonari.com, https://foreign.invalid"},
    {"cors_headers": "Content-Type"}, {"cors_headers": "Content-Type, X-Amz-Content-Sha256"},
    {"cors_headers": "X-Amz-Content-Sha256, X-Woonari-CSRF"}, {"cors_methods": "GET, OPTIONS"}
])
def test_cors_requires_exact_origin_credentials_json_hash_and_csrf(changes):
    client, _ = mock_client(**changes)
    with client:
        report = verify.run_verification(client, FUNCTION_URL)
    check = next(item for item in report["checks"] if item["name"] == "cors_preflight")
    assert check["ok"] is False and report["ok"] is False


def test_anonymous_requests_strip_client_default_credentials_even_for_unsigned_origin():
    client, calls = mock_client()
    client.headers.update({"Authorization": "Bearer do-not-leak", "Cookie": "private-session=do-not-leak", "X-API-Key": "do-not-leak", "X-Woonari-CSRF": "do-not-leak"})
    client.cookies.set("another-session", "do-not-leak", domain="api.woonari.com")
    client.auth = httpx.BasicAuth("do-not-leak", "do-not-leak")
    with client:
        report = verify.run_verification(client, FUNCTION_URL)
    assert report["ok"] and calls
    assert "do-not-leak" not in json.dumps(report)


def test_openapi_internal_reference_is_supported_without_mutating_source():
    schema = document()
    original = schema["paths"][verify.PATHS[0]]["post"]["requestBody"]
    schema["components"] = {"requestBodies": {"Daily": original}}
    schema["paths"][verify.PATHS[0]]["post"]["requestBody"] = {"$ref": "#/components/requestBodies/Daily"}
    example = verify.calculation_example(schema, verify.PATHS[0])
    assert example["include_ai"] is False
    assert original["content"]["application/json"]["examples"]["recommended"]["value"]["include_ai"] is True
    schema["paths"][verify.PATHS[0]]["post"]["requestBody"] = {"$ref": "https://outside.invalid/schema"}
    with pytest.raises(ValueError):
        verify.calculation_example(schema, verify.PATHS[0])


@pytest.mark.parametrize("value", [
    "http://" + "a" * 26 + ".lambda-url.ap-southeast-2.on.aws/",
    "https://outside.invalid/", FUNCTION_URL + "?query", FUNCTION_URL + "health",
    FUNCTION_URL.replace("ap-southeast-2", "us-east-1"),
])
def test_unsigned_origin_cannot_be_changed_to_another_destination(value):
    with pytest.raises(RuntimeError):
        verify.validate_function_url(value)


def test_deployment_state_is_private_project_scoped_and_not_a_symlink(tmp_path):
    path = tmp_path / "api.json"
    value = {"project": "woonari-api", "domain": "api.woonari.com", "region": "ap-southeast-2", "function_url": FUNCTION_URL}
    path.write_text(json.dumps(value))
    path.chmod(0o600)
    assert verify.read_function_url(path) == FUNCTION_URL
    path.chmod(0o644)
    with pytest.raises(RuntimeError):
        verify.read_function_url(path)
    path.chmod(0o600)
    value["project"] = "another-project"
    path.write_text(json.dumps(value))
    with pytest.raises(RuntimeError):
        verify.read_function_url(path)
    link = tmp_path / "linked.json"
    link.symlink_to(path)
    with pytest.raises(RuntimeError):
        verify.read_function_url(link)


def test_cli_saves_only_metadata_privately_and_prints_compact_summary(tmp_path, monkeypatch, capsys):
    report = {"ok": True, "checks": [{"name": "health", "http_status": 200, "ok": True}],
              "passed_checks": 1, "total_checks": 1, "status_counts": {"200": 1},
              "calculation_requests": 19, "ai": {"requested": False, "requests": 0},
              "quota_before": QUOTA, "quota_after": QUOTA}
    destination = tmp_path / "api-verification.json"
    monkeypatch.setattr(verify, "read_function_url", lambda: FUNCTION_URL)
    monkeypatch.setattr(verify, "EVIDENCE_FILE", destination)
    monkeypatch.setattr(verify, "run_verification", lambda *_args, **_kwargs: report)

    def write(path, content):
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(descriptor, "w") as stream:
            stream.write(content)

    monkeypatch.setattr(verify, "write_private", write)
    assert verify.main([]) == 0
    output = json.loads(capsys.readouterr().out)
    assert "checks" not in output and output["ai"]["requests"] == 0
    assert json.loads(destination.read_text()) == report
    assert stat.S_IMODE(destination.stat().st_mode) == 0o600


def test_no_upstream_exception_or_error_body_is_printed(monkeypatch, capsys):
    def fail():
        raise RuntimeError(PROSE)

    monkeypatch.setattr(verify, "read_function_url", fail)
    assert verify.main([]) == 1
    output = capsys.readouterr().out
    assert PROSE not in output and json.loads(output)["error"] == "verification_setup_failed"


def dns_error():
    error = httpcore.ConnectError("DNS unavailable")
    error.__cause__ = socket.gaierror(8, "negative cache")
    return error


def dns_state(tmp_path):
    shared = {"account_id": "111122223333", "region": "ap-southeast-2", "hosted_zone_id": "ZABC123"}
    front = {**shared, "project": "woonari", "domains": ["woonari.com", "www.woonari.com"],
             "name_servers": ["ns-319.awsdns-39.com", "ns-2.awsdns-02.net"]}
    api = {**shared, "project": "woonari-api", "domain": "api.woonari.com"}
    paths = (tmp_path / "api.json", tmp_path / "frontend.json")
    for path, data in zip(paths, (api, front), strict=True):
        path.write_text(json.dumps(data))
        path.chmod(0o600)
    return paths


def test_authoritative_lookup_uses_only_verified_private_frontend_ns_and_public_ips(tmp_path, monkeypatch):
    paths = dns_state(tmp_path)
    calls = []
    monkeypatch.setattr(verify.shutil, "which", lambda *_args, **_kwargs: "/fixture/dig")

    def run(arguments, **options):
        calls.append((arguments, options))
        return SimpleNamespace(stdout="api.woonari.com.\n127.0.0.1\n10.0.0.5\n169.254.169.254\n3.170.221.117\n224.0.0.1\n3.170.221.117\n")

    monkeypatch.setattr(verify.subprocess, "run", run)
    assert verify.authoritative_api_addresses(*paths) == ("3.170.221.117",)
    assert calls[0][0] == ["/fixture/dig", "@ns-319.awsdns-39.com", "api.woonari.com", "A", "+short", "+time=5", "+tries=1"]
    assert calls[0][1]["check"] is True and calls[0][1]["timeout"] == 15


@pytest.mark.parametrize("change", ["account", "zone", "ns", "domains"])
def test_unverified_or_other_project_dns_state_cannot_trigger_a_lookup(tmp_path, monkeypatch, change):
    paths = dns_state(tmp_path)
    front = json.loads(paths[1].read_text())
    key, value = {"account": ("account_id", "999900001111"), "zone": ("hosted_zone_id", "ZOTHER"),
                  "ns": ("name_servers", ["ns-attacker.invalid"]), "domains": ("domains", ["another.invalid"])}[change]
    front[key] = value
    paths[1].write_text(json.dumps(front))
    monkeypatch.setattr(verify.subprocess, "run", lambda *_args, **_kwargs: pytest.fail("Unexpected DNS lookup"))
    with pytest.raises(RuntimeError):
        verify.authoritative_api_addresses(*paths)


@pytest.mark.parametrize("host,port,error", [
    ("outside.invalid", 443, dns_error()), ("api.woonari.com", 80, dns_error()),
    ("a" * 26 + ".lambda-url.ap-southeast-2.on.aws", 443, dns_error()),
    ("api.woonari.com", 443, httpcore.ConnectError("Connection refused")),
    ("api.woonari.com", 443, httpcore.ConnectTimeout("Timeout")),
])
def test_fallback_is_only_for_api_https_dns_failures(host, port, error):
    delegate = SimpleNamespace(connect_tcp=lambda *_args, **_kwargs: (_ for _ in ()).throw(error))
    backend = verify.ApiDNSBackend(delegate=delegate, resolver=lambda: pytest.fail("Unexpected DNS fallback"))
    with pytest.raises(type(error)):
        backend.connect_tcp(host, port)
    assert backend.used_fallback is False


def test_pinned_tcp_still_preserves_full_hostname_sni_cert_checks_and_http_host():
    class Stream:
        def __init__(self):
            self.data = b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}"
            self.sent = b""
            self.tls = None

        def read(self, _size, timeout=None):
            result, self.data = self.data, b""
            return result

        def write(self, data, timeout=None):
            self.sent += data

        def start_tls(self, ssl_context, server_hostname=None, timeout=None):
            self.tls = (ssl_context, server_hostname)
            return self

        def get_extra_info(self, _name):
            return None

        def close(self):
            pass

    stream, connections = Stream(), []

    def connect(host, port, **options):
        connections.append((host, port))
        if host == "api.woonari.com":
            raise dns_error()
        return stream

    with verify.make_client(resolver=lambda: ("3.170.221.117",)) as client:
        backend = client._transport._pool._network_backend
        backend.delegate = SimpleNamespace(connect_tcp=connect)
        response = client.get(verify.BASE_URL + "/health")
        assert response.status_code == 200
        assert backend.used_fallback is True
    assert connections == [("api.woonari.com", 443), ("3.170.221.117", 443)]
    assert stream.tls[1] == "api.woonari.com"
    assert stream.tls[0].check_hostname is True and stream.tls[0].verify_mode == ssl.CERT_REQUIRED
    assert b"Host: api.woonari.com\r\n" in stream.sent
    assert b"GET /health HTTP/1.1" in stream.sent
