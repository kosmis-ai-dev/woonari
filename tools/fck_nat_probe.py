"""CR-042 / T-071: fixed, credential-free connectivity checks from a Lambda subnet."""

import http.client
import ipaddress
import json
import socket
import ssl
from contextlib import contextmanager

_TIMEOUT_SECONDS = 4.0
_MAX_JSON_BYTES = 65_536
_PRIVATE_NETWORKS = tuple(
    ipaddress.IPv4Network(cidr)
    for cidr in (
        "10.0.0.0/8",
        "172.16.0.0/12",
        "192.168.0.0/16",
    )
)
_NAVER_ID = "nid.naver.com"
_NAVER_API = "openapi.naver.com"
_NAVER_ISSUER = f"https://{_NAVER_ID}"
_NAVER_JWKS_PATH = "/oauth2/jwks"
_BEDROCK_ENDPOINTS = {
    "bedrock": "bedrock.ap-southeast-2.amazonaws.com",
    "bedrock_runtime": "bedrock-runtime.ap-southeast-2.amazonaws.com",
}


@contextmanager
def _tls_connection(host, context, *, private):
    address_info = socket.getaddrinfo(host, 443, socket.AF_INET, socket.SOCK_STREAM)
    family, kind, protocol, _, target = address_info[0]
    ip = ipaddress.IPv4Address(target[0])
    if private:
        if not any(ip in network for network in _PRIVATE_NETWORKS):
            raise ValueError("Expected a private endpoint IPv4 address")
    elif not ip.is_global or ip.is_multicast or ip.is_reserved:
        raise ValueError("Expected a public endpoint IPv4 address")
    with socket.socket(family, kind, protocol) as connection:
        connection.settimeout(_TIMEOUT_SECONDS)
        connection.connect(target)
        with context.wrap_socket(connection, server_hostname=host) as tls:
            yield tls


def _get(host, path, context, *, read_json=False):
    # Keep the request fixed, with no proxy, redirects, cookies, or credentials.
    request = (
        f"GET {path} HTTP/1.1\r\nHost: {host}\r\n"
        "Accept: application/json\r\nConnection: close\r\n\r\n"
    )
    with _tls_connection(host, context, private=False) as tls:
        tls.sendall(request.encode("ascii"))
        with http.client.HTTPResponse(tls) as response:
            response.begin()
            value = None
            if read_json and response.status == 200:
                body = response.read(_MAX_JSON_BYTES + 1)
                if len(body) <= _MAX_JSON_BYTES:
                    value = json.loads(body)
            return response.status, value


def _discovery_valid(value):
    expected = {
        "issuer": _NAVER_ISSUER,
        "authorization_endpoint": f"{_NAVER_ISSUER}/oauth2/authorize",
        "token_endpoint": f"{_NAVER_ISSUER}/oauth2/token",
        "jwks_uri": _NAVER_ISSUER + _NAVER_JWKS_PATH,
    }
    return isinstance(value, dict) and all(value.get(key) == item for key, item in expected.items())


def _jwks_valid(value):
    keys = value.get("keys") if isinstance(value, dict) else None
    return isinstance(keys, list) and any(
        isinstance(key, dict)
        and key.get("kty") == "RSA"
        and all(isinstance(key.get(field), str) and key[field] for field in ("kid", "n", "e"))
        for key in keys
    )


def _http_check(host, path, context, expected_status, validate=None):
    try:
        status, value = _get(host, path, context, read_json=validate is not None)
    except (OSError, http.client.HTTPException, ValueError, IndexError, RecursionError):
        return {"ok": False, "status": None}
    return {
        "ok": status == expected_status and (validate is None or validate(value)),
        "status": status,
    }


def _bedrock_check(host, context):
    try:
        with _tls_connection(host, context, private=True):
            return {"ok": True, "private_ipv4_tls": True}
    except (OSError, ValueError, IndexError):
        return {"ok": False, "private_ipv4_tls": False}


def handler(event, _context):
    if event != {}:
        return {"ok": False, "error": "empty_event_required"}
    context = ssl.create_default_context()
    checks = {
        "naver_discovery": _http_check(
            _NAVER_ID,
            "/.well-known/openid-configuration",
            context,
            200,
            _discovery_valid,
        ),
        "naver_jwks": _http_check(_NAVER_ID, _NAVER_JWKS_PATH, context, 200, _jwks_valid),
        "naver_userinfo": _http_check(_NAVER_API, "/v1/nid/me", context, 401),
    }
    for key, host in _BEDROCK_ENDPOINTS.items():
        checks[key] = _bedrock_check(host, context)
    return {"ok": all(result["ok"] for result in checks.values()), "checks": checks}
