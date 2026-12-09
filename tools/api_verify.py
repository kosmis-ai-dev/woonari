"""CR-041 / T-067: verify public HTTPS and anonymous calculation rejection.

No credentials, birth values, response prose or upstream errors are printed or
saved. This tool never sends authenticated requests or invokes an AI model.
"""

from __future__ import annotations

import argparse
import copy
import hashlib
import ipaddress
import json
import os
import re
import shutil
import socket
import ssl
import subprocess
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path

import certifi
import httpcore
import httpx
from project_context import STATE, clean_env, write_private

BASE_URL = "https://api.woonari.com"
ORIGIN = "https://woonari.com"
STATE_FILE = STATE / "deploy/api.json"
EVIDENCE_FILE = STATE / "deploy/api-verification.json"
FRONTEND_STATE_FILE = STATE / "deploy/frontend.json"
PATHS = (
    "/v1/fortunes/daily", "/v1/fortunes/weekly", "/v1/fortunes/monthly",
    "/v1/fortunes/yearly", "/v1/fortunes/lifetime", "/v1/fortunes/wealth",
    "/v1/fortunes/love", "/v1/fortunes/biorhythm", "/v1/un/meetluck",
    "/v1/un/sweetluck", "/v1/un/ddiluck", "/v1/un/ourgrowthluck",
    "/v1/un/flowerluck", "/v1/un/jewelryluck", "/v1/un/preluck",
    "/v1/un/studentluck", "/v1/un/humanorganizationmanagement",
)
YEARLY_PATH = "/v1/fortunes/yearly"
AUTH_SURFACE = {
    "/v1/auth/providers": frozenset({"get"}),
    "/v1/auth/me": frozenset({"get"}),
    "/v1/auth/refresh": frozenset({"post"}),
    "/v1/auth/logout": frozenset({"post"}),
    "/v1/auth/me/birth": frozenset({"get", "put", "patch"}),
    **{f"/v1/auth/{provider}/{action}": frozenset({"get"})
       for provider in ("kakao", "google", "naver") for action in ("authorize", "login", "callback")},
    "/v1/auth/browser/providers": frozenset({"get"}),
    "/v1/auth/browser/session": frozenset({"get"}),
    "/v1/auth/browser/{provider}/login": frozenset({"get"}),
    "/v1/auth/browser/logout": frozenset({"post"}),
    "/v1/auth/browser/refresh": frozenset({"post"}),
    "/v1/auth/browser/me/birth": frozenset({"get", "put", "patch"}),
    "/v1/auth/browser/me/saju": frozenset({"get"}),
    "/v1/auth/browser/me/profiles": frozenset({"get", "post"}),
    "/v1/auth/browser/me/profiles/{profile_id}": frozenset({"get", "put"}),
    "/v1/auth/browser/me/profiles/{profile_id}/saju": frozenset({"get"})
}
MAX_JSON_BYTES = 8 * 1024 * 1024


def validate_function_url(value):
    if not isinstance(value, str) or not re.fullmatch(
        r"https://[a-z0-9]{20,64}\.lambda-url\.ap-southeast-2\.on\.aws/", value
    ):
        raise RuntimeError("전용 Lambda Function URL 설정을 확인하세요.")
    return value


def _private_state(path):
    for component in (path, *path.parents):
        if component.is_symlink():
            raise RuntimeError("API 배포 기록은 링크를 사용할 수 없습니다.")
    info = path.stat()
    if not path.is_file() or info.st_uid != os.getuid() or info.st_mode & 0o077 or info.st_nlink != 1:
        raise RuntimeError("API 배포 기록의 소유자·권한을 확인하세요.")
    state = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(state, dict):
        raise TypeError("Woonari 전용 배포 기록이 필요합니다.")
    return state


def read_function_url(path: Path = STATE_FILE):
    state = _private_state(path)
    if (
        not isinstance(state, dict) or state.get("project") != "woonari-api"
        or state.get("domain") != "api.woonari.com" or state.get("region") != "ap-southeast-2"
    ):
        raise RuntimeError("Woonari 전용 API 배포 기록이 필요합니다.")
    return validate_function_url(state.get("function_url"))


def authoritative_api_addresses(api_path=STATE_FILE, frontend_path=FRONTEND_STATE_FILE):
    """Use only the frontend's previously verified authoritative Route53 NS."""
    api, front = _private_state(api_path), _private_state(frontend_path)
    account = api.get("account_id")
    nameservers = front.get("name_servers")
    if (
        api.get("project") != "woonari-api" or api.get("domain") != "api.woonari.com"
        or api.get("region") != "ap-southeast-2" or front.get("project") != "woonari"
        or front.get("region") != "ap-southeast-2"
        or not isinstance(account, str) or not re.fullmatch(r"[0-9]{12}", account)
        or front.get("account_id") != account
        or set(front.get("domains", [])) != {"woonari.com", "www.woonari.com"}
        or not isinstance(api.get("hosted_zone_id"), str)
        or not re.fullmatch(r"Z[A-Z0-9]{2,64}", api["hosted_zone_id"])
        or front.get("hosted_zone_id") != api["hosted_zone_id"]
        or not isinstance(nameservers, list) or not 1 <= len(nameservers) <= 8
        or any(not isinstance(server, str) or not re.fullmatch(
            r"ns-[0-9]+\.awsdns-[0-9]+\.(?:com|net|org|co\.uk)", server
        ) for server in nameservers)
    ):
        raise RuntimeError("전용 프론트와 API의 검증된 권한 DNS 기록을 확인하세요.")
    environment = clean_env()
    dig = shutil.which("dig", path=environment["PATH"])
    if not dig:
        raise RuntimeError("권한 DNS 조회용 dig가 필요합니다.")
    try:
        response = subprocess.run(
            [dig, "@" + nameservers[0], "api.woonari.com", "A", "+short", "+time=5", "+tries=1"],
            env=environment, text=True, capture_output=True, check=True, timeout=15,
        )
    except (OSError, subprocess.SubprocessError):
        raise RuntimeError("API 권한 DNS의 공개 주소를 확인할 수 없습니다.") from None
    addresses = []
    for line in response.stdout.splitlines():
        try:
            address = ipaddress.IPv4Address(line.strip())
        except ipaddress.AddressValueError:
            continue
        if address.is_global and not address.is_multicast and not address.is_reserved:
            addresses.append(str(address))
    if not addresses:
        raise RuntimeError("API 권한 DNS의 공개 IPv4 주소가 아직 준비되지 않았습니다.")
    return tuple(dict.fromkeys(addresses))


def _dns_failure(error):
    seen = set()
    while error is not None and id(error) not in seen:
        seen.add(id(error))
        if isinstance(error, socket.gaierror):
            return True
        error = error.__cause__ or error.__context__
    return False


class ApiDNSBackend(httpcore.SyncBackend):
    """Pin only this client's TCP connection after a genuine API DNS failure.

    httpcore still owns the original URL, HTTP Host and TLS server_hostname.
    No HTTP request has been sent when connect_tcp fails; this is not a retry
    of a POST or model invocation. No system resolver state is modified.
    """

    def __init__(self, *, resolver=authoritative_api_addresses, delegate=None):
        self.resolver = resolver
        self.delegate = delegate or httpcore.SyncBackend()
        self.address = None
        self.used_fallback = False

    def connect_tcp(self, host, port, timeout=None, local_address=None, socket_options=None):
        options = {"timeout": timeout, "local_address": local_address, "socket_options": socket_options}
        if host == "api.woonari.com" and port == 443 and self.address is not None:
            return self.delegate.connect_tcp(self.address, port, **options)
        try:
            return self.delegate.connect_tcp(host, port, **options)
        except httpcore.ConnectError as error:
            if host != "api.woonari.com" or port != 443 or not _dns_failure(error):
                raise
            addresses = self.resolver()
            try:
                candidate = ipaddress.IPv4Address(addresses[0])
            except (IndexError, TypeError, ipaddress.AddressValueError):
                raise RuntimeError("검증할 API 공개 IPv4 주소가 없습니다.") from None
            if not candidate.is_global or candidate.is_multicast or candidate.is_reserved:
                raise RuntimeError("API DNS 우회는 공개 IPv4 주소만 허용합니다.")
            self.address, self.used_fallback = str(candidate), True
            return self.delegate.connect_tcp(self.address, port, **options)


def make_client(*, resolver=authoritative_api_addresses):
    context = ssl.create_default_context(cafile=certifi.where())
    transport = httpx.HTTPTransport(verify=context, trust_env=False, retries=0)
    # httpx 0.28/httpcore 1.0 are pinned. Only the per-client TCP backend changes;
    # the pool's verified SSLContext, URL, SNI, HTTP headers and retries remain.
    transport._pool._network_backend = ApiDNSBackend(resolver=resolver)
    return httpx.Client(transport=transport, trust_env=False, follow_redirects=False, timeout=150)


def _request(client, method, url, *, payload=None, headers=None):
    outgoing = {"Accept": "application/json", "Cache-Control": "no-store", **(headers or {})}
    body = None
    if payload is not None:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
        outgoing.update({"Content-Type": "application/json", "x-amz-content-sha256": hashlib.sha256(body).hexdigest()})
    try:
        request = client.build_request(method, url, content=body, headers=outgoing)
        # Verification stays anonymous even if an in-process caller accidentally
        # supplied a client with default cookies, headers or HTTP authentication.
        for name in ("authorization", "cookie", "x-api-key", "x-woonari-csrf"):
            request.headers.pop(name, None)
        response = client.send(request, auth=None, follow_redirects=False)
    except httpx.HTTPError:
        return None, {}, None
    data = None
    if len(response.content) <= MAX_JSON_BYTES:
        try:
            data = response.json()
        except ValueError:
            pass
    return response.status_code, response.headers, data


def _resolve(document, value):
    for _ in range(8):
        if not isinstance(value, dict) or "$ref" not in value:
            return value
        reference = value["$ref"]
        if not isinstance(reference, str) or not reference.startswith("#/"):
            raise ValueError
        value = document
        for part in reference[2:].split("/"):
            value = value[part.replace("~1", "/").replace("~0", "~")]
    raise ValueError


def calculation_example(document, path):
    """Read only a pinned route's inline/internal OpenAPI example; force AI off."""
    if path not in PATHS:
        raise ValueError
    try:
        operation = document["paths"][path]["post"]
        request = _resolve(document, operation["requestBody"])
        media = request["content"]["application/json"]
        examples = media.get("examples", {})
        ordered = ([examples["calculation_only"]] if "calculation_only" in examples else list(examples.values()))
        values = [_resolve(document, item).get("value") for item in ordered]
        if "example" in media:
            values.append(media["example"])
        value = next(item for item in values if isinstance(item, dict) and isinstance(item.get("birth"), dict))
        result = copy.deepcopy(value)
        if not isinstance(result.get("target_date"), str):
            raise TypeError
        if path == "/v1/un/ourgrowthluck" and not isinstance(result.get("partner"), dict):
            raise ValueError
        result["include_ai"] = False
        return result
    except (KeyError, TypeError, AttributeError, StopIteration):
        raise ValueError("공개 API의 계산 예시를 확인할 수 없습니다.") from None


def _quota(value):
    if not isinstance(value, dict):
        return None
    result = {key: value.get(key) for key in ("limit", "used", "remaining", "date", "timezone", "reset_at")}
    if (
        any(type(result[key]) is not int for key in ("limit", "used", "remaining"))
        or not 1 <= result["limit"] <= 100 or not 0 <= result["used"] <= 100
        or result["remaining"] != max(0, result["limit"] - result["used"])
        or result["timezone"] != "Asia/Seoul"
    ):
        return None
    try:
        if datetime.strptime(result["date"], "%Y-%m-%d").strftime("%Y-%m-%d") != result["date"]:
            return None
        reset = datetime.fromisoformat(result["reset_at"])
        if reset.utcoffset() is None or reset.strftime("%H:%M:%S%z") != "00:00:00+0900":
            return None
    except (ValueError, TypeError):
        return None
    return result


def _auth_surface(document):
    paths = document.get("paths", {}) if isinstance(document, dict) else {}
    actual = {path: operations for path, operations in paths.items()
              if path == "/v1/auth" or path.startswith("/v1/auth/")}
    return set(actual) == set(AUTH_SURFACE) and all(
        isinstance(actual[path], dict) and set(actual[path]) == methods
        and all(isinstance(actual[path][method], dict) for method in methods)
        for path, methods in AUTH_SURFACE.items()
    )


def _naver_only(value):
    items = value.get("items") if isinstance(value, dict) else None
    if not isinstance(items, list) or len(items) != 3:
        return False
    providers = {item.get("provider"): item for item in items
                 if isinstance(item, dict) and isinstance(item.get("provider"), str)}
    return set(providers) == {"kakao", "google", "naver"} and all(
        set(item) == {"provider", "name", "configured", "login_path"}
        and item["configured"] is (provider == "naver")
        and item["login_path"] == f"/v1/auth/browser/{provider}/login"
        and isinstance(item["name"], str) and bool(item["name"].strip())
        for provider, item in providers.items()
    )


def _anonymous_denied(status, headers, data):
    return (status == 401 and headers.get("cache-control") == "no-store"
            and headers.get("www-authenticate") == "Bearer" and isinstance(data, dict)
            and set(data) == {"error"} and isinstance(data["error"], dict)
            and data["error"].get("code") == "unauthorized")


def run_verification(client, function_url, *, ai=False):
    if ai:
        raise RuntimeError("AI 검증은 로그인한 운세 화면에서 진행하세요. 익명 검증 도구는 모델을 호출하지 않습니다.")
    validate_function_url(function_url)
    checks = []
    report = {
        "change": "CR-041", "checked_at": datetime.now(UTC).isoformat(), "base_url": BASE_URL,
        "checks": checks, "calculation_requests": 0,
        "ai": {"requested": False, "requests": 0}
    }

    def record(name, status, valid):
        checks.append({"name": name, "http_status": status, "ok": bool(valid)})

    status, _, health = _request(client, "GET", BASE_URL + "/health")
    record("health", status, status == 200 and isinstance(health, dict) and health.get("status") == "ok"
           and health.get("calendar_backend") == "mysql" and health.get("ai_configured") is True)
    status, _, document = _request(client, "GET", BASE_URL + "/openapi.json")
    schema_valid = status == 200 and isinstance(document, dict) and isinstance(document.get("paths"), dict)
    record("openapi", status, schema_valid)
    record("member_routes_enabled", status, schema_valid and _auth_surface(document))
    status, headers, data = _request(client, "GET", BASE_URL + "/v1/auth/browser/providers")
    record("naver_only_ready", status, status == 200 and _naver_only(data) and headers.get("cache-control") == "no-store")
    status, headers, data = _request(client, "GET", BASE_URL + "/v1/auth/browser/session", headers={"Origin": ORIGIN})
    record("anonymous_session", status, status == 200 and data == {
        "authenticated": False, "user": None, "csrf_token": None,
        "refresh_available": False, "requires_birth_registration": False
    } and headers.get("cache-control") == "no-store")
    status, _, data = _request(client, "GET", BASE_URL + "/v1/ai-usage")
    report["quota_before"] = _quota(data) if status == 200 else None
    record("quota_before", status, report["quota_before"] is not None)
    status, headers, _ = _request(client, "OPTIONS", BASE_URL + PATHS[0], headers={
        "Origin": ORIGIN, "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type,x-amz-content-sha256,x-woonari-csrf"
    })
    allowed_headers = {part.strip().lower() for part in headers.get("access-control-allow-headers", "").split(",")}
    allowed_methods = {part.strip().upper() for part in headers.get("access-control-allow-methods", "").split(",")}
    record("cors_preflight", status, status in {200, 204} and headers.get("access-control-allow-origin") == ORIGIN
           and {"content-type", "x-amz-content-sha256", "x-woonari-csrf"} <= allowed_headers
           and "POST" in allowed_methods and headers.get("access-control-allow-credentials") == "true")
    status, _, _ = _request(client, "GET", function_url + "health")
    record("unsigned_function_url_denied", status, status == 403)

    examples = {}
    for path in PATHS:
        try:
            if not schema_valid:
                raise ValueError
            examples[path] = calculation_example(document, path)
        except ValueError:
            record(path, None, False)
            continue
        report["calculation_requests"] += 1
        status, headers, data = _request(client, "POST", BASE_URL + path, payload=examples[path], headers={"Origin": ORIGIN})
        record(path, status, _anonymous_denied(status, headers, data))
    birth = examples.get(PATHS[0], {}).get("birth")
    for path, payload in (
        ("/v1/saju", {"birth": birth}),
        ("/v1/saju/preview", {"service_id": "daily", "birth": birth})
    ):
        operation = document["paths"].get(path, {}).get("post") if schema_valid else None
        if not isinstance(operation, dict) or not operation.get("security") or not isinstance(birth, dict):
            record(path, None, False)
            continue
        report["calculation_requests"] += 1
        status, headers, data = _request(client, "POST", BASE_URL + path, payload=payload, headers={"Origin": ORIGIN})
        record(path, status, _anonymous_denied(status, headers, data))

    status, _, data = _request(client, "GET", BASE_URL + "/v1/ai-usage")
    report["quota_after"] = _quota(data) if status == 200 else None
    record("quota_after", status, report["quota_after"] is not None)
    before, after = report["quota_before"], report["quota_after"]
    record("quota_unchanged", status, before is not None and after is not None and before == after)
    report["status_counts"] = dict(Counter(str(item["http_status"]) for item in checks))
    report["passed_checks"] = sum(item["ok"] for item in checks)
    report["total_checks"] = len(checks)
    report["ok"] = all(item["ok"] for item in checks)
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ai", action="store_true", help="지원 종료: AI 검증은 로그인한 운세 화면에서 진행합니다.")
    arguments = parser.parse_args(argv)
    if arguments.ai:
        print(json.dumps({"ok": False, "error": "ai_verification_requires_login_ui", "message": "AI 검증은 로그인한 운세 화면에서 진행하세요. 익명 검증 도구는 모델을 호출하지 않습니다."}, ensure_ascii=False))
        return 2
    try:
        function_url = read_function_url()
        with make_client() as client:
            report = run_verification(client, function_url, ai=arguments.ai)
        write_private(EVIDENCE_FILE, json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    except (OSError, RuntimeError, ValueError, TypeError, KeyError, httpx.HTTPError):
        print(json.dumps({"ok": False, "error": "verification_setup_failed"}))
        return 1
    summary = {key: report[key] for key in (
        "ok", "passed_checks", "total_checks", "status_counts", "calculation_requests",
        "ai", "quota_before", "quota_after",
    )}
    print(json.dumps(summary, ensure_ascii=False))
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
