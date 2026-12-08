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
    paths = {
        "/v1/auth/browser/providers": {"get": {}},
        "/v1/auth/browser/session": {"get": {}},
    }
    for path in verify.PATHS:
        example = {"birth": copy.deepcopy(birth), "target_date": "2026-11-18", "include_ai": True}
        if path.startswith("/v1/un/"):
            example["parameters"] = {}
        if path.endswith("/ourgrowthluck"):
            example["partner"] = {**birth, "gender": "female"}
        paths[path] = {"post": {"requestBody": {"content": {"application/json": {
            "examples": {"recommended": {"value": example}},
        }}}}}
    return {"openapi": "3.1.0", "paths": paths}


def public_result(*, ai=False):
    result = {"kind": "yearly" if ai else "daily", "target_date": "2027-01-01",
              "period_start": "2027-01-01", "period_end": "2027-12-31", "scores": [], "calculations": []}
    if not ai:
        return {"content": None, "interpretation": None, "result": result}
    return {"content": PROSE, "interpretation": {"summary": PROSE,
            "sections": [{"topic": "총평", "text": PROSE}], "practical_advice": [PROSE]}, "result": result}


def mock_client(*, ai_status=200, missing_path=None, cors_origin=verify.ORIGIN,
                cors_credentials="true", cors_headers="Content-Type, X-Amz-Content-Sha256",
                cors_methods="GET, POST, OPTIONS", auth_paths=None,
                direct_status=403, remaining=96, private_routes=False, timeout_ai=False):
    calls = []
    schema = document()
    if missing_path:
        del schema["paths"][missing_path]
    if auth_paths is not None:
        for path in verify.PUBLIC_AUTH_READINESS_PATHS:
            del schema["paths"][path]
        schema["paths"].update(copy.deepcopy(auth_paths))
    if private_routes:
        schema["paths"]["/v1/auth/me"] = {"get": {}}
    quota = {**QUOTA, "remaining": remaining, "used": 100 - remaining}

    def handle(request):
        calls.append(request)
        if request.url.host.endswith(".lambda-url.ap-southeast-2.on.aws"):
            assert "authorization" not in request.headers
            return httpx.Response(direct_status, text="not logged")
        assert request.url.host == "api.woonari.com" and request.url.scheme == "https"
        if request.method == "OPTIONS":
            assert request.headers["origin"] == verify.ORIGIN
            headers = {
                "access-control-allow-origin": cors_origin,
                "access-control-allow-headers": cors_headers,
                "access-control-allow-methods": cors_methods,
            }
            if cors_credentials is not None:
                headers["access-control-allow-credentials"] = cors_credentials
            return httpx.Response(200, headers=headers)
        if request.url.path == "/health":
            return httpx.Response(200, json={"status": "ok", "calendar_backend": "mysql", "ai_configured": True})
        if request.url.path == "/openapi.json":
            return httpx.Response(200, json=schema)
        if request.url.path == "/v1/ai-usage":
            return httpx.Response(200, json=quota)
        payload = json.loads(request.content)
        assert request.headers["x-amz-content-sha256"] == hashlib.sha256(request.content).hexdigest()
        assert "authorization" not in request.headers and "x-api-key" not in request.headers
        if payload["include_ai"]:
            assert request.url.path == verify.YEARLY_PATH
            assert payload["target_date"] == "2027-01-01"
            if timeout_ai:
                raise httpx.ReadTimeout("not logged", request=request)
            return httpx.Response(ai_status, json=public_result(ai=True))
        return httpx.Response(200, json=public_result())

    return httpx.Client(transport=httpx.MockTransport(handle)), calls


def test_all_frontend_services_are_covered_and_default_is_calculation_only():
    assert verify.PUBLIC_AUTH_READINESS_PATHS == {
        "/v1/auth/browser/providers", "/v1/auth/browser/session",
    }
    frontend = (verify.STATE.parents[1] / "front/public/js/services.js").read_text()
    frontend_paths = set(re.findall(r'path: "([^"]+)"', frontend))
    assert frontend_paths <= set(verify.PATHS)
    assert set(verify.PATHS) - frontend_paths == {"/v1/fortunes/weekly", "/v1/fortunes/monthly"}
    client, calls = mock_client()
    with client:
        report = verify.run_verification(client, FUNCTION_URL)
    posts = [request for request in calls if request.method == "POST"]
    assert report["ok"] is True and report["calculation_requests"] == len(posts) == 17
    assert report["ai"]["requests"] == 0 and report["ai"]["requested"] is False
    assert all(json.loads(request.content)["include_ai"] is False for request in posts)
    assert set(report["status_counts"]) == {"200", "403"}
    assert PROSE not in json.dumps(report) and '"birth"' not in json.dumps(report)


def test_explicit_ai_is_exactly_one_2027_annual_request_and_only_lengths_are_saved():
    client, calls = mock_client()
    with client:
        report = verify.run_verification(client, FUNCTION_URL, ai=True)
    ai_calls = [request for request in calls if request.method == "POST" and json.loads(request.content)["include_ai"]]
    assert len(ai_calls) == report["ai"]["requests"] == 1
    assert report["ok"] is True and report["ai"]["content_characters"] == len(PROSE)
    assert report["ai"]["interpretation_characters"] == 3 * len(PROSE)
    assert PROSE not in json.dumps(report) and '"birth"' not in json.dumps(report)


@pytest.mark.parametrize("changes", [{"ai_status": 503}, {"ai_status": 429}, {"timeout_ai": True}])
def test_failed_or_timed_out_ai_is_not_retried(changes):
    client, calls = mock_client(**changes)
    with client:
        report = verify.run_verification(client, FUNCTION_URL, ai=True)
    assert report["ok"] is False and report["ai"]["requests"] == 1
    assert sum(request.method == "POST" for request in calls) == 18


@pytest.mark.parametrize("changes", [
    {"missing_path": verify.PATHS[-1]}, {"cors_origin": "*"},
    {"direct_status": 200}, {"remaining": 0}, {"private_routes": True},
])
def test_failed_acceptance_or_exhausted_quota_skips_ai(changes):
    client, calls = mock_client(**changes)
    with client:
        report = verify.run_verification(client, FUNCTION_URL, ai=True)
    assert report["ok"] is False and report["ai"]["requests"] == 0
    assert all(not json.loads(request.content)["include_ai"] for request in calls if request.method == "POST")


@pytest.mark.parametrize("change", [
    "legacy_absent", "missing_session", "private_read", "extra_readiness", "private_write",
    "readiness_post", "readiness_put", "invalid_get", "auth_root", "trailing_slash",
])
def test_disabled_auth_allows_only_both_exact_readiness_gets_and_never_private_routes(change):
    paths = {
        "/v1/auth/browser/providers": {"get": {}},
        "/v1/auth/browser/session": {"get": {}},
    }
    if change == "legacy_absent":
        paths = {}
    elif change == "missing_session":
        del paths["/v1/auth/browser/session"]
    elif change == "readiness_post":
        paths["/v1/auth/browser/providers"]["post"] = {}
    elif change == "readiness_put":
        paths["/v1/auth/browser/session"]["put"] = {}
    elif change == "invalid_get":
        paths["/v1/auth/browser/session"]["get"] = None
    else:
        path, method = {
            "private_read": ("/v1/auth/browser/me/birth", "get"),
            "extra_readiness": ("/v1/auth/browser/readiness", "get"),
            "private_write": ("/v1/auth/browser/me/profiles", "post"),
            "auth_root": ("/v1/auth", "get"),
            "trailing_slash": ("/v1/auth/browser/session/", "get"),
        }[change]
        paths[path] = {method: {}}
    client, calls = mock_client(auth_paths=paths)
    with client:
        report = verify.run_verification(client, FUNCTION_URL, ai=True)
    check = next(item for item in report["checks"] if item["name"] == "member_routes_disabled")
    assert check["ok"] is False and report["ok"] is False
    assert report["ai"]["requests"] == 0
    assert all(not json.loads(request.content)["include_ai"] for request in calls if request.method == "POST")


@pytest.mark.parametrize("changes", [
    {"cors_credentials": "false"}, {"cors_credentials": None}, {"cors_credentials": "TRUE"},
    {"cors_origin": "*"}, {"cors_origin": "https://foreign.invalid"},
    {"cors_origin": "http://woonari.com"}, {"cors_origin": "https://woonari.com, https://foreign.invalid"},
    {"cors_headers": "Content-Type"}, {"cors_headers": "X-Amz-Content-Sha256"},
    {"cors_methods": "GET, OPTIONS"},
])
def test_cors_requires_the_exact_public_origin_credentials_and_both_json_headers(changes):
    client, calls = mock_client(**changes)
    with client:
        report = verify.run_verification(client, FUNCTION_URL, ai=True)
    check = next(item for item in report["checks"] if item["name"] == "cors_preflight")
    assert check["ok"] is False and report["ok"] is False
    assert report["ai"]["requests"] == 0
    assert all(not json.loads(request.content)["include_ai"] for request in calls if request.method == "POST")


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
    {"result": {"message": "not a calculation"}},
    {"result": []}, {"result": {}}, {"message": PROSE},
    {**public_result(), "internal_diagnostics": {}},
])
def test_placeholder_or_internal_data_cannot_count_as_a_fortune_result(value):
    assert verify._public_result(value) is False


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
              "calculation_requests": 17, "ai": {"requested": False, "requests": 0},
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
