"""Offline contract checks for the temporary Lambda connectivity probe."""

import socket
from contextlib import contextmanager

import fck_nat_probe as probe
import pytest


def test_handler_only_contacts_fixed_endpoints(monkeypatch):
    discovery = {
        "issuer": "https://nid.naver.com",
        "authorization_endpoint": "https://nid.naver.com/oauth2/authorize",
        "token_endpoint": "https://nid.naver.com/oauth2/token",
        "jwks_uri": "https://nid.naver.com/oauth2/jwks",
    }
    json_checks = {
        ("nid.naver.com", "/.well-known/openid-configuration"): discovery,
        ("nid.naver.com", "/oauth2/jwks"): {
            "keys": [
                {"kty": "RSA", "kid": "fixture", "n": "abc", "e": "AQAB"},
            ]
        },
    }
    visited = []

    def get(host, path, context, *, read_json):
        assert context.check_hostname
        visited.append((host, path))
        if read_json:
            return 200, json_checks[(host, path)]
        assert (host, path) == ("openapi.naver.com", "/v1/nid/me")
        return 401, None

    @contextmanager
    def tls(host, context, *, private):
        assert private and context.check_hostname
        visited.append((host, 443))
        yield None

    monkeypatch.setattr(probe, "_get", get)
    monkeypatch.setattr(probe, "_tls_connection", tls)
    assert probe.handler({"url": "https://example.com"}, None) == {
        "ok": False,
        "error": "empty_event_required",
    }
    assert visited == []
    assert probe.handler({}, None) == {
        "ok": True,
        "checks": {
            "naver_discovery": {"ok": True, "status": 200},
            "naver_jwks": {"ok": True, "status": 200},
            "naver_userinfo": {"ok": True, "status": 401},
            "bedrock": {"ok": True, "private_ipv4_tls": True},
            "bedrock_runtime": {"ok": True, "private_ipv4_tls": True},
        },
    }
    assert visited == [
        ("nid.naver.com", "/.well-known/openid-configuration"),
        ("nid.naver.com", "/oauth2/jwks"),
        ("openapi.naver.com", "/v1/nid/me"),
        ("bedrock.ap-southeast-2.amazonaws.com", 443),
        ("bedrock-runtime.ap-southeast-2.amazonaws.com", 443),
    ]


@pytest.mark.parametrize(("address", "private"), [("10.0.1.2", False), ("8.8.8.8", True)])
def test_dns_route_class_must_match_before_connecting(monkeypatch, address, private):
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda *args: [
            (socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", (address, 443)),
        ],
    )

    def unexpected_socket(*args):
        pytest.fail("The probe must reject an unexpected address before connecting")

    monkeypatch.setattr(socket, "socket", unexpected_socket)
    with pytest.raises(ValueError), probe._tls_connection("example.com", None, private=private):
        pass


def test_unexpected_metadata_and_network_error_are_sanitized(monkeypatch):
    def get(host, path, context, *, read_json):
        if path == "/.well-known/openid-configuration":
            return 200, {"issuer": "https://untrusted.example"}
        if path == "/oauth2/jwks":
            return 200, {"keys": []}
        raise OSError("private exception data")

    @contextmanager
    def tls(host, context, *, private):
        raise TimeoutError("private connection data")
        yield

    monkeypatch.setattr(probe, "_get", get)
    monkeypatch.setattr(probe, "_tls_connection", tls)
    assert probe.handler({}, None) == {
        "ok": False,
        "checks": {
            "naver_discovery": {"ok": False, "status": 200},
            "naver_jwks": {"ok": False, "status": 200},
            "naver_userinfo": {"ok": False, "status": None},
            "bedrock": {"ok": False, "private_ipv4_tls": False},
            "bedrock_runtime": {"ok": False, "private_ipv4_tls": False},
        },
    }
