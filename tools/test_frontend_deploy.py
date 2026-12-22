"""CR-027 / T-047: mock-only orchestration and upload isolation checks."""

from __future__ import annotations

import copy
import hashlib
import json
import os
from pathlib import Path
from types import SimpleNamespace

import frontend_deploy as deploy
import httpx
import project_context
import pytest

ACCOUNT = "111122223333"
CERTIFICATE_ARN = "arn:aws:acm:us-east-1:111122223333:certificate/00000000-1111-2222-3333-444444444444"
CF_DOMAIN = "d1234567890123.cloudfront.net"
NAMESERVERS = ("ns-319.awsdns-39.com", "ns-2.awsdns-02.net")


@pytest.fixture(autouse=True)
def private_project(tmp_path, monkeypatch):
    state = tmp_path / ".local/woonari"
    directory = state / "deploy"
    directory.mkdir(parents=True, mode=0o700)
    monkeypatch.setattr(project_context, "ROOT", tmp_path)
    monkeypatch.setattr(deploy, "ROOT", tmp_path)
    monkeypatch.setattr(deploy, "STATE", state)
    monkeypatch.setattr(deploy, "DIRECTORY", directory)
    monkeypatch.setattr(deploy, "STATE_FILE", directory / "frontend.json")
    monkeypatch.setattr(deploy, "load_config", lambda: {"aws": {"account_id": ACCOUNT}})
    monkeypatch.setattr(deploy, "clean_env", lambda: {"PATH": "/fixture/private/bin"})

    def forbidden(*_args, **_kwargs):
        raise AssertionError("Fixture must not invoke AWS, npm, dig or a real process")

    monkeypatch.setattr(deploy, "aws", forbidden)
    monkeypatch.setattr(deploy.subprocess, "run", forbidden)
    monkeypatch.setattr(deploy.shutil, "which", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(deploy.socket, "getaddrinfo", forbidden)

    def private_directory(path):
        assert path.is_relative_to(tmp_path)
        path.mkdir(parents=True, exist_ok=True, mode=0o700)
        return path

    monkeypatch.setattr(deploy, "private_dir", private_directory)
    return tmp_path


def state_value():
    return {
        "version": 1, "project": "woonari", "account_id": ACCOUNT,
        "region": deploy.REGION, "domains": list(deploy.DOMAINS)
    }


def write_state(value):
    deploy.STATE_FILE.write_text(json.dumps(value))
    deploy.STATE_FILE.chmod(0o600)


def release_state():
    return state_value() | {
        "bucket": deploy.bucket_name(ACCOUNT, deploy.REGION),
        "distribution_id": "E123456789",
        "distribution_arn": f"arn:aws:cloudfront::{ACCOUNT}:distribution/E123456789",
        "public_verified": True, "verified_at_utc": "previous",
        "invalidation_id": "OLD", "invalidation_status": "Completed", "invalidated_at_utc": "previous",
    }


@pytest.mark.parametrize("override", [
    {"bucket": "another-bucket"}, {"distribution_id": "E999999999"},
    {"distribution_arn": "arn:aws:cloudfront::000000000000:distribution/E123456789"},
])
def test_release_requires_existing_targets_before_push(override):
    with pytest.raises(deploy.DeploymentError):
        deploy.deploy()
    write_state(release_state() | override)
    with pytest.raises(deploy.DeploymentError):
        deploy.deploy()


@pytest.mark.parametrize("problem", ["branch", "dirty", "changed", "deleted", "new", "push", None])
def test_release_pushes_only_matching_committed_main(private_project, monkeypatch, problem):
    files = ["front/package.json", "front/package-lock.json", "front/vite.config.js", "front/public/index.html"]
    for name in files:
        for base in (private_project, private_project / ".publish/woonari"):
            path = base / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("committed")
    if problem == "changed":
        (private_project / files[-1]).write_text("modified")
    if problem == "deleted":
        files.append("front/public/removed.js")
    if problem == "new":
        (private_project / "front/public/new.js").write_text("untracked")
    calls = []

    def run(command, **kwargs):
        assert command[:2] == [str(private_project / "woonari"), "git"]
        assert kwargs["env"] == deploy.clean_env()
        calls.append(command[2:])
        stdout = {
            "branch": "other" if problem == "branch" else "main\n",
            "status": "dirty" if problem == "dirty" else "",
            "ls-files": "\0".join(files) + "\0", "push": "",
        }[command[2]]
        return SimpleNamespace(returncode=int(command[2] == "push" and problem == "push"), stdout=stdout)

    monkeypatch.setattr(deploy.subprocess, "run", run)
    if problem:
        write_state(release_state())
        with pytest.raises(deploy.DeploymentError):
            deploy.deploy()
        assert deploy.read_state() == release_state()
    else:
        deploy.push_frontend()
    assert (["push", "origin", "main"] in calls) == (problem in {"push", None})


@pytest.mark.parametrize("failure", [None, "put-object", "create-invalidation", "get-invalidation"])
def test_front_only_release_order_and_stop_on_error(private_project, monkeypatch, failure):
    write_state(release_state())
    mock_build(monkeypatch, private_project)
    calls = []
    monkeypatch.setattr(deploy, "push_frontend", lambda: calls.append("push"))
    monkeypatch.setattr(deploy.time, "sleep", lambda _: None)

    def aws(service, operation, *args):
        if service == "s3api" and operation == "put-object":
            calls.append(args[args.index("--key") + 1])
        else:
            assert service == "cloudfront"
            assert operation in ("create-invalidation", "get-invalidation")
            assert args[:2] == ("--distribution-id", "E123456789")
            assert args[2:] == (("--paths", "/*") if operation == "create-invalidation" else ("--id", "I123"))
            calls.append(operation)
        if operation == failure:
            raise deploy.DeploymentError("fixture failure")
        status = "InProgress" if operation == "create-invalidation" else "Completed"
        return {"Invalidation": {"Id": "I123", "Status": status}}

    monkeypatch.setattr(deploy, "aws", aws)
    if failure:
        with pytest.raises(deploy.DeploymentError, match="fixture failure"):
            deploy.deploy()
    else:
        deploy.deploy()
    expected = ["push", "assets/main-unit.js", "assets/mascot-unit.png", "my-saju.html", "index.html",
                "create-invalidation", "get-invalidation"]
    assert calls == expected[:{"put-object": 2, "create-invalidation": 6}.get(failure)]
    state = deploy.read_state()
    assert not state["public_verified"] and "verified_at_utc" not in state
    assert ("invalidated_at_utc" in state) == (failure is None)
    assert state["invalidation_status"] == (
        "Completed" if not failure else "InProgress" if failure == "get-invalidation" else "NotRequested"
    )
    assert json.loads((deploy.DIRECTORY / "frontend-before-release.json").read_text()) == release_state()


def mock_build(monkeypatch, root, *, files=None):
    dist = root / "front/dist"
    dist.mkdir(parents=True)
    values = files if files is not None else {
        "index.html": b"<main>unit frontend</main>",
        "my-saju.html": b"<main>unit member page</main>",
        "assets/main-unit.js": b"unit javascript",
        "assets/mascot-unit.png": b"unit mascot bytes"
    }
    for name, content in values.items():
        path = dist / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
    monkeypatch.setattr(deploy.shutil, "which", lambda *_args, **_kwargs: "/fixture/private/npm")
    commands = []

    def process(command, **kwargs):
        commands.append((command, kwargs))
        return SimpleNamespace(returncode=0)

    monkeypatch.setattr(deploy.subprocess, "run", process)
    return dist, commands


def test_missing_state_uses_only_the_selected_project_account():
    assert deploy.read_state() == state_value()


@pytest.mark.parametrize("override", [
    {"account_id": "999988887777"}, {"project": "other-project"},
    {"region": "us-east-1"}, {"domains": ["other.example.invalid"]},
    {"version": 2}
])
def test_state_for_other_accounts_projects_or_regions_is_rejected_before_any_aws(override):
    write_state(state_value() | override)
    with pytest.raises(deploy.DeploymentError, match="일치하지"):
        deploy.read_state()


def test_world_readable_state_is_rejected():
    write_state(state_value())
    deploy.STATE_FILE.chmod(0o644)
    with pytest.raises(deploy.DeploymentError, match="소유자·권한"):
        deploy.read_state()


def test_state_symlink_does_not_read_its_target(private_project):
    target = private_project / "other-project-state.json"
    target.write_text("not-json-and-must-not-be-read")
    deploy.STATE_FILE.symlink_to(target)
    with pytest.raises(deploy.DeploymentError, match="심볼릭"):
        deploy.read_state()


def test_state_hardlink_is_rejected(private_project):
    write_state(state_value())
    os.link(deploy.STATE_FILE, private_project / "linked-state.json")
    with pytest.raises(deploy.DeploymentError, match="소유자·권한"):
        deploy.read_state()


@pytest.mark.parametrize("arn", [
    CERTIFICATE_ARN.replace(ACCOUNT, "999988887777"),
    CERTIFICATE_ARN.replace("us-east-1", "ap-southeast-2"),
    CERTIFICATE_ARN + "/*", CERTIFICATE_ARN + "\n", "not-an-arn", None
])
def test_certificate_owner_region_and_identifier_are_checked_before_aws(arn):
    with pytest.raises(deploy.DeploymentError, match="전용 계정·리전"):
        deploy.certificate_details(state_value() | {"certificate_arn": arn})


def test_certificate_lookup_uses_only_the_pinned_certificate_region(monkeypatch):
    calls = []

    def aws(*args, **kwargs):
        calls.append((args, kwargs))
        return {"Certificate": {"Status": "ISSUED"}}

    monkeypatch.setattr(deploy, "aws", aws)
    result = deploy.certificate_details(state_value() | {"certificate_arn": CERTIFICATE_ARN})
    assert result["Status"] == "ISSUED"
    assert calls == [(("acm", "describe-certificate", "--certificate-arn", CERTIFICATE_ARN),
                      {"region": "us-east-1"})]


def test_missing_private_npm_does_not_inherit_a_parent_installation(private_project):
    with pytest.raises(deploy.DeploymentError, match="npm"):
        deploy.build_artifacts()
    assert not (private_project / "front/dist").exists()


def test_build_uses_clean_environment_and_upload_order_is_index_last(private_project, monkeypatch):
    dist, calls = mock_build(monkeypatch, private_project)
    actual_dist, files = deploy.build_artifacts()
    assert actual_dist == dist
    assert [path.relative_to(dist).as_posix() for path in files] == [
        "assets/main-unit.js", "assets/mascot-unit.png", "my-saju.html", "index.html"
    ]
    command, options = calls[0]
    assert command == ["/fixture/private/npm", "run", "build"]
    assert options["cwd"] == private_project / "front"
    assert options["env"] == {"PATH": "/fixture/private/bin"}
    assert options["check"] is True


@pytest.mark.parametrize("bad_name", [
    ".env", "api.env", "settings.json", "api/result.py", "assets/source.js.map",
    "assets/config.json", "assets/.env.js", "assets/.local/token.js", "assets/.git/config.js",
    "other.html", "my-saju/index.html", "assets/page.html"
])
def test_build_rejects_secret_hidden_source_and_non_asset_paths_before_upload(
    private_project, monkeypatch, bad_name
):
    dist, _ = mock_build(monkeypatch, private_project)
    bad = dist / bad_name
    bad.parent.mkdir(parents=True, exist_ok=True)
    bad.write_bytes(b"unit-private-marker")
    with pytest.raises(deploy.DeploymentError):
        deploy.build_artifacts()


@pytest.mark.parametrize("link_name", ["index.html", "assets/mascot-link.png", "assets/linked"])
def test_build_rejects_file_and_directory_symlinks(private_project, monkeypatch, link_name):
    dist, _ = mock_build(monkeypatch, private_project)
    link = dist / link_name
    if link.exists():
        link.unlink()
    target = private_project / "external"
    target.mkdir()
    (target / "fixture.png").write_bytes(b"not-a-frontend-asset")
    link.symlink_to(target if link_name.endswith("linked") else target / "fixture.png")
    with pytest.raises(deploy.DeploymentError, match="심볼릭"):
        deploy.build_artifacts()


def test_build_requires_index_and_does_not_upload_an_incomplete_output(private_project, monkeypatch):
    mock_build(monkeypatch, private_project, files={"assets/only.js": b"unit js"})
    with pytest.raises(deploy.DeploymentError, match="빌드 결과"):
        deploy.build_artifacts()


def test_missing_member_entry_is_rejected_before_upload(private_project, monkeypatch):
    mock_build(monkeypatch, private_project, files={"index.html": b"unit main"})
    with pytest.raises(deploy.DeploymentError, match="빌드 결과"):
        deploy.build_artifacts()


def test_upload_sends_only_validated_assets_with_private_owner_and_hashes(private_project, monkeypatch):
    dist, _ = mock_build(monkeypatch, private_project)
    calls = []
    saved = []

    def aws(service, operation, *arguments, **kwargs):
        calls.append((service, operation, arguments, kwargs))
        return {}

    monkeypatch.setattr(deploy, "aws", aws)
    monkeypatch.setattr(deploy, "save", lambda value: saved.append(copy.deepcopy(value)))
    state = state_value() | {"bucket": "woonari-frontend-111122223333-ap-southeast-2"}
    deploy.upload_artifacts(state)
    keys = [args[args.index("--key") + 1] for _, _, args, _ in calls]
    assert keys == ["assets/main-unit.js", "assets/mascot-unit.png", "my-saju.html", "index.html"]
    assert all((service, operation) == ("s3api", "put-object") for service, operation, _, _ in calls)
    for _, _, arguments, _ in calls:
        key = arguments[arguments.index("--key") + 1]
        assert arguments[arguments.index("--expected-bucket-owner") + 1] == ACCOUNT
        assert arguments[arguments.index("--server-side-encryption") + 1] == "AES256"
        assert "--acl" not in arguments
        assert arguments[arguments.index("--body") + 1] == dist / key
        assert arguments[arguments.index("--metadata") + 1] == "sha256=" + hashlib.sha256((dist / key).read_bytes()).hexdigest()
        cache = arguments[arguments.index("--cache-control") + 1]
        assert ("immutable" in cache) == key.startswith("assets/")
        assert ("no-cache" in cache) == (key in {"index.html", "my-saju.html"})
    assert set(state["asset_manifest"]) == set(keys)
    assert saved and saved[0]["asset_manifest"] == state["asset_manifest"]


def test_failed_asset_upload_preserves_the_previous_index_and_manifest(private_project, monkeypatch):
    mock_build(monkeypatch, private_project)
    calls = []
    saved = []

    def aws(_service, _operation, *arguments, **_kwargs):
        calls.append(arguments[arguments.index("--key") + 1])
        raise deploy.DeploymentError("synthetic upload failure")

    monkeypatch.setattr(deploy, "aws", aws)
    monkeypatch.setattr(deploy, "save", lambda value: saved.append(value))
    original = {"index.html": {"sha256": "previous"}}
    state = state_value() | {"bucket": "woonari-frontend-111122223333-ap-southeast-2", "asset_manifest": original}
    with pytest.raises(deploy.DeploymentError, match="synthetic upload"):
        deploy.upload_artifacts(state)
    assert calls == ["assets/main-unit.js"]
    assert state["asset_manifest"] is original and not saved


@pytest.mark.parametrize("foreign_record", [
    {"Name": "woonari.com.", "Type": "A", "ResourceRecords": [{"Value": "192.0.2.10"}]},
    {"Name": "www.woonari.com.", "Type": "CNAME", "ResourceRecords": [{"Value": "another.example.invalid."}]},
    {"Name": "www.woonari.com.", "Type": "AAAA", "AliasTarget": {"DNSName": "other.cloudfront.net."}}
])
def test_existing_foreign_web_dns_is_never_overwritten(monkeypatch, foreign_record):
    calls = []

    def aws(service, operation, *arguments, **kwargs):
        calls.append((service, operation))
        assert (service, operation) == ("route53", "list-resource-record-sets")
        return {"ResourceRecordSets": [foreign_record]}

    monkeypatch.setattr(deploy, "aws", aws)
    state = state_value() | {"hosted_zone_id": "ZUNIT123", "distribution_domain": CF_DOMAIN}
    with pytest.raises(deploy.DeploymentError, match="덮어쓰지"):
        deploy.publish_dns(state)
    assert calls == [("route53", "list-resource-record-sets")]


def test_dns_publish_preserves_mail_and_txt_and_only_upserts_frontend_aliases(monkeypatch):
    records = [
        {"Name": "woonari.com.", "Type": "MX", "ResourceRecords": [{"Value": "10 mail.example.invalid."}]},
        {"Name": "woonari.com.", "Type": "TXT", "ResourceRecords": [{"Value": '"unit-verification"'}]},
        {"Name": "api.woonari.com.", "Type": "A", "ResourceRecords": [{"Value": "192.0.2.11"}]},
        {"Name": "woonari.com.", "Type": "A", "AliasTarget": {"DNSName": CF_DOMAIN + "."}}
    ]
    original = copy.deepcopy(records)
    configurations = []
    saved = []

    def aws(service, operation, *arguments, **_kwargs):
        assert service == "route53"
        if operation == "list-resource-record-sets":
            return {"ResourceRecordSets": records}
        assert operation == "change-resource-record-sets"
        assert arguments[arguments.index("--change-batch") + 1] == "file:///fixture/domain-aliases.json"
        return {"ChangeInfo": {"Id": "/change/UNIT123"}}

    def configuration(name, value):
        configurations.append((name, value))
        return "file:///fixture/" + name

    monkeypatch.setattr(deploy, "aws", aws)
    monkeypatch.setattr(deploy, "configuration_file", configuration)
    monkeypatch.setattr(deploy, "save", lambda value: saved.append(copy.deepcopy(value)))
    state = state_value() | {"hosted_zone_id": "ZUNIT123", "distribution_domain": CF_DOMAIN}
    deploy.publish_dns(state)
    assert records == original
    name, payload = configurations[0]
    assert name == "domain-aliases.json"
    assert len(payload["Changes"]) == 4
    assert all(change["Action"] == "UPSERT" for change in payload["Changes"])
    assert {change["ResourceRecordSet"]["Type"] for change in payload["Changes"]} == {"A", "AAAA"}
    assert {change["ResourceRecordSet"]["Name"] for change in payload["Changes"]} == {"woonari.com.", "www.woonari.com."}
    assert saved[0]["domain_dns_change_id"] == "/change/UNIT123"


def test_wrong_runtime_account_fails_before_dns_discovery(monkeypatch):
    calls = []

    def aws(service, operation, *arguments, **kwargs):
        calls.append((service, operation))
        return {"Account": "999988887777"}

    monkeypatch.setattr(deploy, "aws", aws)
    with pytest.raises(deploy.DeploymentError, match="계정이 일치"):
        deploy.ensure_zone(state_value())
    assert calls == [("sts", "get-caller-identity")]


def test_non_authoritative_zone_is_not_used_for_dns_changes(monkeypatch):
    calls = []

    def aws(service, operation, *arguments, **kwargs):
        calls.append((service, operation))
        if service == "sts":
            return {"Account": ACCOUNT}
        if operation == "list-hosted-zones-by-name":
            return {"HostedZones": [{"Name": "woonari.com.", "Id": "/hostedzone/ZUNIT123", "Config": {"PrivateZone": False}}]}
        assert operation == "get-hosted-zone"
        return {"DelegationSet": {"NameServers": ["ns-different.example.invalid"]}}

    monkeypatch.setattr(deploy, "aws", aws)
    monkeypatch.setattr(deploy.shutil, "which", lambda *_args, **_kwargs: "/fixture/private/dig")
    monkeypatch.setattr(deploy.subprocess, "run", lambda *_args, **_kwargs: SimpleNamespace(stdout="\n".join(NAMESERVERS)))
    with pytest.raises(deploy.DeploymentError, match="실제 권한 NS"):
        deploy.ensure_zone(state_value())
    assert all(operation not in {"change-resource-record-sets", "request-certificate"} for _, operation in calls)


@pytest.mark.parametrize("service", ["iam", "bedrock-runtime", "secretsmanager", "ec2", "s3", "other-service"])
def test_aws_wrapper_rejects_unrelated_services_before_running_a_process(monkeypatch, service):
    # Use the real function even though the default fixture disables every AWS call.
    function = ORIGINAL_AWS
    with pytest.raises(deploy.DeploymentError, match="범위 밖"):
        function(service, "any-operation")


ORIGINAL_AWS = deploy.aws


def fallback_state():
    return state_value() | {"distribution_domain": CF_DOMAIN, "name_servers": [NAMESERVERS[0]]}


def mock_dns_curl(monkeypatch, *, addresses="13.225.79.10\n", status=200,
                  returncode=0, output_status=None, body=b"unit-static-response"):
    calls = []
    monkeypatch.setattr(
        deploy.shutil, "which", lambda name, **_kwargs: "/fixture/private/" + name
    )

    def process(command, **kwargs):
        calls.append((command, kwargs))
        if command[0].endswith("/dig"):
            return SimpleNamespace(stdout=addresses)
        assert command[0].endswith("/curl")
        if returncode == 0 and output_status is None:
            Path(command[command.index("--output") + 1]).write_bytes(body)
            Path(command[command.index("--dump-header") + 1]).write_text(
                f"HTTP/2 {status}\r\ncontent-type: text/plain\r\n"
                "location: https://woonari.com/\r\n\r\n"
            )
        return SimpleNamespace(
            returncode=returncode,
            stdout=str(status) if output_status is None else output_status,
            stderr="unit-private-diagnostic"
        )

    monkeypatch.setattr(deploy.subprocess, "run", process)
    return calls


@pytest.mark.parametrize("scheme,port", [("https", 443), ("http", 80)])
def test_dns_fallback_preserves_url_host_and_tls_and_disables_local_curl_settings(
    monkeypatch, scheme, port
):
    calls = mock_dns_curl(
        monkeypatch,
        addresses="woonari.com.\n127.0.0.1\n10.0.0.5\n169.254.169.254\n13.225.79.10\n"
    )
    state = fallback_state()
    response = deploy._dns_response("woonari.com", "/assets/fixture.png", scheme, state)
    assert response.status_code == 200 and response.content == b"unit-static-response"
    assert state["local_dns_cache_fallback"] is True
    assert len(calls) == 2
    lookup, lookup_options = calls[0]
    assert lookup == ["/fixture/private/dig", "@ns-319.awsdns-39.com", "woonari.com", "A", "+short"]
    assert lookup_options["env"] == {"PATH": "/fixture/private/bin"}
    command, options = calls[1]
    assert command[:2] == ["/fixture/private/curl", "--disable"]
    assert command[command.index("--noproxy") + 1] == "*"
    assert command[command.index("--proto") + 1] == "=" + scheme
    assert command[command.index("--resolve") + 1] == f"woonari.com:{port}:13.225.79.10"
    assert command[-1] == f"{scheme}://woonari.com/assets/fixture.png"
    assert command[command.index("--max-filesize") + 1] == "2097152"
    assert not set(command) & {
        "-k", "--insecure", "--proxy", "--config", "-K", "--cacert", "--capath",
        "--location", "-L", "--netrc", "--user", "--resolve-host"
    }
    assert options["env"] == {"PATH": "/fixture/private/bin"}
    assert options["timeout"] == 35
    assert not list(deploy.DIRECTORY.glob("frontend-verify-*"))


@pytest.mark.parametrize("addresses", [
    "127.0.0.1\n", "10.0.0.1\n", "172.16.1.1\n", "192.168.1.1\n",
    "169.254.169.254\n", "100.64.0.1\n", "192.0.2.10\n", "0.0.0.0\n",
    "224.0.0.1\n", "239.1.2.3\n", "240.0.0.1\n", "::1\n", "not-an-address\n", ""
])
def test_dns_fallback_refuses_private_special_and_multicast_addresses(monkeypatch, addresses):
    calls = mock_dns_curl(monkeypatch, addresses=addresses)
    state = fallback_state()
    with pytest.raises(deploy.DeploymentError, match="공개 DNS 주소"):
        deploy._dns_response("woonari.com", "/", "https", state)
    assert len(calls) == 1 and calls[0][0][0].endswith("/dig")
    assert "local_dns_cache_fallback" not in state


@pytest.mark.parametrize("hostname,path,scheme", [
    ("api.woonari.com", "/", "https"), ("other.example.invalid", "/", "https"),
    ("d9876543210987.cloudfront.net", "/", "https"), ("127.0.0.1", "/", "https"),
    ("169.254.169.254", "/", "http"), ("woonari.com.attacker.invalid", "/", "https"),
    ("woonari.com", "/", "file"), ("woonari.com", "/", "ftp"),
    ("woonari.com", "index.html", "https"), ("woonari.com", "//other.example.invalid", "https"),
    ("woonari.com", "/assets/test\n.js", "https"), ("woonari.com", "/\x00", "https")
])
def test_both_request_paths_reject_non_project_targets_before_any_network(hostname, path, scheme):
    state = fallback_state()

    def get(_url):
        raise AssertionError("An invalid URL must not reach the HTTP client")

    for call in (
        lambda: deploy._dns_response(hostname, path, scheme, state),
        lambda: deploy._static_response(SimpleNamespace(get=get), hostname, path, scheme, state)
    ):
        with pytest.raises(deploy.DeploymentError):
            call()


def test_dns_fallback_accepts_only_the_saved_cloudfront_distribution(monkeypatch):
    calls = mock_dns_curl(monkeypatch)
    state = fallback_state()
    assert deploy._dns_response(CF_DOMAIN, "/", "https", state).status_code == 200
    assert calls[1][0][-1] == f"https://{CF_DOMAIN}/"
    assert calls[1][0][calls[1][0].index("--resolve") + 1] == f"{CF_DOMAIN}:443:13.225.79.10"


@pytest.mark.parametrize("returncode,status", [(60, "000"), (7, ""), (0, "not-a-status")])
def test_failed_curl_keeps_tls_errors_private_and_never_marks_verification(monkeypatch, returncode, status):
    mock_dns_curl(monkeypatch, returncode=returncode, output_status=status)
    state = fallback_state()
    with pytest.raises(deploy.DeploymentError) as failure:
        deploy._dns_response("woonari.com", "/", "https", state)
    assert "unit-private-diagnostic" not in str(failure.value)
    assert "local_dns_cache_fallback" not in state
    assert not list(deploy.DIRECTORY.glob("frontend-verify-*"))


def test_successful_http_response_uses_no_extra_dns_or_fallback(monkeypatch):
    response = httpx.Response(200, content=b"unit-ok")

    def forbidden(*_args, **_kwargs):
        raise AssertionError("A successful response needs no DNS override")

    monkeypatch.setattr(deploy, "_dns_response", forbidden)
    client = SimpleNamespace(get=lambda _url: response)
    state = fallback_state()
    assert deploy._static_response(client, "woonari.com", "/", "https", state) is response


def test_os_negative_cache_can_use_scoped_fallback_after_a_connect_error(monkeypatch):
    calls = []
    response = httpx.Response(200, content=b"unit-fallback")

    def get(url):
        calls.append(("get", url))
        raise httpx.ConnectError("unit-name-resolution-error")

    def lookup(hostname, port):
        calls.append(("lookup", hostname, port))
        raise deploy.socket.gaierror("unit-negative-cache")

    def fallback(*args):
        calls.append(("fallback", *args[:3]))
        return response

    monkeypatch.setattr(deploy.socket, "getaddrinfo", lookup)
    monkeypatch.setattr(deploy, "_dns_response", fallback)
    state = fallback_state()
    result = deploy._static_response(SimpleNamespace(get=get), "woonari.com", "/", "https", state)
    assert result is response
    assert calls == [
        ("get", "https://woonari.com/"), ("lookup", "woonari.com", 443),
        ("fallback", "woonari.com", "/", "https")
    ]


def test_working_dns_does_not_turn_a_tls_failure_into_fallback(monkeypatch):
    def get(_url):
        raise httpx.ConnectError("unit-TLS-certificate-failure")

    def forbidden(*_args):
        raise AssertionError("TLS failures must not trigger the DNS fallback")

    monkeypatch.setattr(deploy.socket, "getaddrinfo", lambda *_args: [(2, 1, 6, "", ("13.225.79.10", 443))])
    monkeypatch.setattr(deploy, "_dns_response", forbidden)
    with pytest.raises(httpx.ConnectError, match="unit-TLS"):
        deploy._static_response(SimpleNamespace(get=get), "woonari.com", "/", "https", state_value())


@pytest.mark.parametrize("error", [httpx.ConnectTimeout, httpx.ReadTimeout, httpx.RemoteProtocolError])
def test_non_connect_errors_do_not_trigger_dns_override(error):
    def get(_url):
        raise error("unit-upstream-failure")

    with pytest.raises(error):
        deploy._static_response(SimpleNamespace(get=get), "woonari.com", "/", "https", state_value())


@pytest.mark.parametrize("nameservers", [
    [], None, "ns-319.awsdns-39.com", ["127.0.0.1"], ["169.254.169.254"],
    ["ns-319.awsdns-39.com.attacker.invalid"], ["ns-319.awsdns-39.com\n"],
    ["https://ns-319.awsdns-39.com"], ["ns-different.example.invalid"]
])
def test_authoritative_fallback_requires_saved_aws_nameservers_before_lookup(monkeypatch, nameservers):
    monkeypatch.setattr(deploy.shutil, "which", lambda name, **_kwargs: "/fixture/private/" + name)
    state = fallback_state() | {"name_servers": nameservers}
    with pytest.raises(deploy.DeploymentError, match="검증된 권한 DNS"):
        deploy._dns_response("woonari.com", "/", "https", state)
    assert "local_dns_cache_fallback" not in state


def test_verified_zone_persists_its_authoritative_nameservers_without_dns_mutation(monkeypatch):
    calls = []
    saved = []
    configurations = []

    def aws(service, operation, *arguments, **kwargs):
        calls.append((service, operation))
        if service == "sts":
            return {"Account": ACCOUNT}
        if operation == "list-hosted-zones-by-name":
            return {"HostedZones": [{"Name": "woonari.com.", "Id": "/hostedzone/ZUNIT123", "Config": {"PrivateZone": False}}]}
        if operation == "get-hosted-zone":
            return {"HostedZone": {"Id": "/hostedzone/ZUNIT123"},
                    "DelegationSet": {"NameServers": list(NAMESERVERS)}}
        assert operation == "list-resource-record-sets"
        return {"ResourceRecordSets": []}

    monkeypatch.setattr(deploy, "aws", aws)
    monkeypatch.setattr(deploy.shutil, "which", lambda *_args, **_kwargs: "/fixture/private/dig")
    monkeypatch.setattr(deploy.subprocess, "run", lambda *_args, **_kwargs: SimpleNamespace(stdout="\n".join(name.upper() + "." for name in NAMESERVERS)))
    monkeypatch.setattr(deploy, "configuration_file", lambda name, value: configurations.append((name, value)))
    monkeypatch.setattr(deploy, "save", lambda value: saved.append(copy.deepcopy(value)))
    state = state_value()
    deploy.ensure_zone(state)
    assert state["hosted_zone_id"] == "ZUNIT123"
    assert state["name_servers"] == list(NAMESERVERS)
    assert saved[0]["name_servers"] == list(NAMESERVERS)
    assert configurations == [("dns-before.json", {"ResourceRecordSets": []})]
    assert all(operation not in {"change-resource-record-sets", "request-certificate"} for _, operation in calls)
