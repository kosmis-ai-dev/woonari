"""CR-066 / T-105: publish main, upload static assets, invalidate CloudFront."""

from __future__ import annotations

import argparse
import hashlib
import ipaddress
import json
import mimetypes
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from frontend_deployment_config import (
    bucket_name,
    bucket_policy,
    cache_policy_config,
    distribution_config,
    dns_alias_changes,
    oac_config,
)
from project_context import (
    ROOT,
    STATE,
    clean_env,
    load_config,
    private_dir,
    write_private,
)

REGION = "ap-southeast-2"
CERTIFICATE_REGION = "us-east-1"
DOMAINS = ("woonari.com", "www.woonari.com")
DIRECTORY = STATE / "deploy"
STATE_FILE = DIRECTORY / "frontend.json"
SERVICES = {"sts", "s3api", "acm", "cloudfront", "route53"}
STATIC_DOCUMENTS = frozenset({"index.html", "my-saju.html"})


class DeploymentError(RuntimeError):
    pass


def aws(service, operation, *arguments, region=REGION):
    if service not in SERVICES:
        raise DeploymentError("프론트 배포 범위 밖의 AWS 서비스입니다.")
    result = subprocess.run(
        [str(ROOT / "woonari"), "aws", service, operation, *map(str, arguments),
         "--region", region, "--output", "json", "--no-cli-pager",
         "--cli-connect-timeout", "5", "--cli-read-timeout", "30"],
        cwd=ROOT, env=clean_env(), text=True, capture_output=True, check=False,
        timeout=70,
    )
    if result.returncode:
        # These operations accept only public resource IDs and static artifacts.
        raise DeploymentError(f"{service}:{operation}: {result.stderr.strip()[:1800]}")
    return json.loads(result.stdout) if result.stdout.strip() else {}


def configuration_file(name, value):
    if not re.fullmatch(r"[a-z0-9-]+\.json", name):
        raise DeploymentError("잘못된 배포 설정 파일 이름입니다.")
    private_dir(DIRECTORY)
    path = DIRECTORY / name
    write_private(path, json.dumps(value, ensure_ascii=False, indent=2) + "\n")
    return "file://" + str(path)


def save(state):
    configuration_file("frontend.json", state)


def read_state():
    account = load_config()["aws"]["account_id"]
    state = {"version": 1, "project": "woonari", "account_id": account,
             "region": REGION, "domains": list(DOMAINS)}
    if STATE_FILE.is_symlink():
        raise DeploymentError("배포 상태에 심볼릭 링크를 사용할 수 없습니다.")
    if STATE_FILE.exists():
        info = STATE_FILE.stat()
        if not STATE_FILE.is_file() or info.st_uid != os.getuid() or info.st_mode & 0o077 or info.st_nlink != 1:
            raise DeploymentError("비공개 배포 상태의 소유자·권한을 확인하세요.")
        saved = json.loads(STATE_FILE.read_text())
        if not isinstance(saved, dict) or any(saved.get(k) != v for k, v in state.items()):
            raise DeploymentError("현재 전용 계정과 배포 상태가 일치하지 않습니다.")
        state = saved
    return state


def ensure_zone(state):
    identity = aws("sts", "get-caller-identity")
    if identity.get("Account") != state["account_id"]:
        raise DeploymentError("Woonari AWS 계정이 일치하지 않습니다.")
    zones = aws("route53", "list-hosted-zones-by-name", "--dns-name", DOMAINS[0])
    matches = [z for z in zones.get("HostedZones", []) if z["Name"] == DOMAINS[0] + "." and not z["Config"]["PrivateZone"]]
    executable = shutil.which("dig", path=clean_env()["PATH"])
    if not executable:
        raise DeploymentError("도메인의 실제 권한 NS를 확인할 dig가 필요합니다.")
    result = subprocess.run([executable, "+short", "NS", DOMAINS[0]],
                            env=clean_env(), text=True, capture_output=True, check=True, timeout=15)
    public_ns = {line.strip().rstrip(".").lower() for line in result.stdout.splitlines() if line.strip()}
    selected = []
    for zone in matches:
        data = aws("route53", "get-hosted-zone", "--id", zone["Id"])
        if public_ns and public_ns == {s.lower().rstrip(".") for s in data["DelegationSet"]["NameServers"]}:
            selected.append(data)
    if len(selected) != 1:
        raise DeploymentError("전용 계정에서 실제 권한 NS와 일치하는 DNS 영역을 하나만 확인해야 합니다.")
    zone_id = selected[0]["HostedZone"]["Id"].split("/")[-1]
    if state.get("hosted_zone_id", zone_id) != zone_id:
        raise DeploymentError("기존 배포의 DNS 영역과 다릅니다.")
    state["hosted_zone_id"] = zone_id
    state["name_servers"] = selected[0]["DelegationSet"]["NameServers"]
    if not (DIRECTORY / "dns-before.json").exists():
        records = aws("route53", "list-resource-record-sets", "--hosted-zone-id", zone_id)
        configuration_file("dns-before.json", records)
    save(state)


def certificate_details(state):
    if not isinstance(state.get("certificate_arn"), str) or not re.fullmatch(
        r"arn:aws:acm:us-east-1:" + re.escape(state["account_id"])
        + r":certificate/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}",
        state["certificate_arn"],
    ):
        raise DeploymentError("인증서의 전용 계정·리전·식별자를 확인하세요.")
    return aws("acm", "describe-certificate", "--certificate-arn", state["certificate_arn"],
               region=CERTIFICATE_REGION)["Certificate"]


def ensure_certificate(state):
    if not state.get("certificate_arn"):
        token = hashlib.sha256((state["account_id"] + DOMAINS[0]).encode()).hexdigest()[:32]
        value = aws("acm", "request-certificate", "--domain-name", DOMAINS[0],
                    "--subject-alternative-names", DOMAINS[1], "--validation-method", "DNS",
                    "--idempotency-token", token, "--tags", "Key=Project,Value=woonari",
                    "Key=Component,Value=frontend", region=CERTIFICATE_REGION)
        state["certificate_arn"] = value["CertificateArn"]
        save(state)
        print("ACM 인증서 요청 완료", flush=True)
    for _ in range(30):
        certificate = certificate_details(state)
        if set(certificate["SubjectAlternativeNames"]) != set(DOMAINS):
            raise DeploymentError("인증서의 도메인이 배포 대상과 다릅니다.")
        records = [v.get("ResourceRecord") for v in certificate.get("DomainValidationOptions", [])]
        if len(records) == len(DOMAINS) and all(records):
            changes = [{"Action": "UPSERT", "ResourceRecordSet": {
                "Name": r["Name"], "Type": r["Type"], "TTL": 300,
                "ResourceRecords": [{"Value": r["Value"]}],
            }} for r in records]
            result = aws("route53", "change-resource-record-sets", "--hosted-zone-id", state["hosted_zone_id"],
                         "--change-batch", configuration_file("certificate-validation.json", {
                             "Comment": "Woonari frontend ACM DNS validation", "Changes": changes,
                         }))
            state["certificate_dns_change_id"] = result["ChangeInfo"]["Id"]
            save(state)
            print("ACM DNS 검증 레코드 등록 완료", flush=True)
            return
        time.sleep(2)
    raise DeploymentError("ACM DNS 검증 레코드 준비가 지연되고 있습니다. 상태를 보존했습니다.")


def wait_certificate(state):
    deadline = time.monotonic() + 1800
    while time.monotonic() < deadline:
        status = certificate_details(state)["Status"]
        print("ACM: " + status, flush=True)
        if status == "ISSUED":
            state["certificate_status"] = status
            save(state)
            return
        if status not in {"PENDING_VALIDATION"}:
            raise DeploymentError("인증서가 발급 대기 상태가 아닙니다: " + status)
        time.sleep(15)
    raise DeploymentError("인증서 검증 대기가 길어 상태를 보존했습니다. 같은 배포 명령으로 재개할 수 있습니다.")


def ensure_bucket(state):
    bucket = bucket_name(state["account_id"], REGION)
    if state.get("bucket", bucket) != bucket:
        raise DeploymentError("전용 프론트 버킷 이름과 배포 상태가 다릅니다.")
    try:
        aws("s3api", "head-bucket", "--bucket", bucket, "--expected-bucket-owner", state["account_id"])
    except DeploymentError as error:
        if "(404)" not in str(error) and "(NoSuchBucket)" not in str(error):
            raise
        aws("s3api", "create-bucket", "--bucket", bucket,
            "--create-bucket-configuration", "LocationConstraint=" + REGION,
            "--object-ownership", "BucketOwnerEnforced")
        print("S3 프론트 버킷 생성 완료", flush=True)
    owner = ("--bucket", bucket, "--expected-bucket-owner", state["account_id"])
    aws("s3api", "put-public-access-block", *owner, "--public-access-block-configuration",
        configuration_file("bucket-public-access.json", {
            "BlockPublicAcls": True, "IgnorePublicAcls": True,
            "BlockPublicPolicy": True, "RestrictPublicBuckets": True,
        }))
    aws("s3api", "put-bucket-encryption", *owner, "--server-side-encryption-configuration",
        configuration_file("bucket-encryption.json", {"Rules": [{
            "ApplyServerSideEncryptionByDefault": {"SSEAlgorithm": "AES256"},
        }]}))
    aws("s3api", "put-bucket-versioning", *owner, "--versioning-configuration", "Status=Enabled")
    aws("s3api", "put-bucket-ownership-controls", *owner, "--ownership-controls",
        configuration_file("bucket-ownership.json", {"Rules": [{"ObjectOwnership": "BucketOwnerEnforced"}]}))
    aws("s3api", "put-bucket-tagging", *owner, "--tagging", configuration_file("bucket-tags.json", {
        "TagSet": [{"Key": "Project", "Value": "woonari"}, {"Key": "Component", "Value": "frontend"}],
    }))
    state["bucket"] = bucket
    save(state)
    print("S3 공개 차단·암호화·버전 관리 적용 완료", flush=True)


def ensure_cloudfront(state):
    if not state.get("oac_id"):
        existing = aws("cloudfront", "list-origin-access-controls")
        matches = [v for v in existing.get("OriginAccessControlList", {}).get("Items", [])
                   if v["Name"] == oac_config()["Name"]]
        if matches:
            if len(matches) != 1 or any(matches[0].get(k) != v for k, v in oac_config().items() if k != "Description"):
                raise DeploymentError("같은 이름의 OAC 구성을 먼저 확인해야 합니다.")
            state["oac_id"] = matches[0]["Id"]
        else:
            result = aws("cloudfront", "create-origin-access-control", "--origin-access-control-config",
                         configuration_file("origin-access-control.json", oac_config()))
            state["oac_id"] = result["OriginAccessControl"]["Id"]
        save(state)
    if not state.get("cache_policy_id"):
        values = aws("cloudfront", "list-cache-policies", "--type", "custom")
        matches = [v["CachePolicy"] for v in values.get("CachePolicyList", {}).get("Items", [])
                   if v["CachePolicy"]["CachePolicyConfig"]["Name"] == cache_policy_config()["Name"]]
        if matches:
            if len(matches) != 1 or matches[0]["CachePolicyConfig"] != cache_policy_config():
                raise DeploymentError("같은 이름의 캐시 정책 구성을 먼저 확인해야 합니다.")
            state["cache_policy_id"] = matches[0]["Id"]
        else:
            result = aws("cloudfront", "create-cache-policy", "--cache-policy-config",
                         configuration_file("cache-policy.json", cache_policy_config()))
            state["cache_policy_id"] = result["CachePolicy"]["Id"]
        save(state)
    if not state.get("response_headers_policy_id"):
        values = aws("cloudfront", "list-response-headers-policies", "--type", "managed")
        matches = [v["ResponseHeadersPolicy"] for v in values["ResponseHeadersPolicyList"]["Items"]
                   if v["ResponseHeadersPolicy"]["ResponseHeadersPolicyConfig"]["Name"]
                   in {"Managed-SecurityHeadersPolicy", "SecurityHeadersPolicy"}]
        if len(matches) != 1:
            raise DeploymentError("CloudFront 관리형 보안 응답 헤더 정책을 찾지 못했습니다.")
        state["response_headers_policy_id"] = matches[0]["Id"]
        save(state)
    if not state.get("distribution_id"):
        state.setdefault("caller_reference", "woonari-frontend-" + uuid.uuid4().hex)
        save(state)
        config = distribution_config(
            bucket=state["bucket"], region=REGION, certificate_arn=state["certificate_arn"],
            oac_id=state["oac_id"], cache_policy_id=state["cache_policy_id"],
            response_headers_policy_id=state["response_headers_policy_id"],
            caller_reference=state["caller_reference"], domains=DOMAINS,
        )
        result = aws("cloudfront", "create-distribution-with-tags", "--distribution-config-with-tags",
                     configuration_file("cloudfront-distribution.json", {
                         "DistributionConfig": config,
                         "Tags": {"Items": [{"Key": "Project", "Value": "woonari"},
                                            {"Key": "Component", "Value": "frontend"}]},
                     }))
        distribution = result["Distribution"]
        state.update({"distribution_id": distribution["Id"], "distribution_arn": distribution["ARN"],
                      "distribution_domain": distribution["DomainName"]})
        save(state)
        print("CloudFront 배포 생성 완료: " + distribution["DomainName"], flush=True)
    policy = bucket_policy(state["bucket"], state["distribution_arn"])
    aws("s3api", "put-bucket-policy", "--bucket", state["bucket"],
        "--expected-bucket-owner", state["account_id"],
        "--policy", configuration_file("bucket-policy.json", policy))
    print("CloudFront 전용 S3 읽기 권한 적용 완료", flush=True)


def build_artifacts():
    npm = shutil.which("npm", path=clean_env()["PATH"])
    if not npm:
        # Reuse npm from the registered system Node installation, without
        # inheriting another project's PATH, app environment or credentials.
        registered_node = STATE / "bin/node"
        if registered_node.is_file():
            candidate = registered_node.resolve().with_name("npm")
            if candidate.is_file() and os.access(candidate, os.X_OK):
                npm = str(candidate)
    if not npm:
        raise DeploymentError("프론트 빌드에 npm이 필요합니다.")
    subprocess.run([npm, "run", "build"], cwd=ROOT / "front", env=clean_env(), check=True)
    dist = ROOT / "front/dist"
    files = sorted((p for p in dist.rglob("*") if p.is_file()),
                   key=lambda p: (p.suffix == ".html", p.name == "index.html", str(p)))
    if dist.is_symlink() or not all((dist / name).is_file() for name in STATIC_DOCUMENTS):
        raise DeploymentError("프론트 빌드 결과가 올바르지 않습니다.")
    for path in dist.rglob("*"):
        if path.is_symlink():
            raise DeploymentError("프론트 배포 파일은 심볼릭 링크를 사용할 수 없습니다.")
    for path in files:
        relative = path.relative_to(dist)
        if any(part.startswith(".") for part in relative.parts):
            raise DeploymentError("숨김 파일·비공개 경로는 업로드하지 않습니다.")
        if relative.as_posix() not in STATIC_DOCUMENTS and (
            relative.parts[0] != "assets" or path.suffix not in {".js", ".css", ".png", ".jpg", ".jpeg", ".webp", ".svg", ".ico", ".woff", ".woff2"}
        ):
            raise DeploymentError("프론트 빌드 외의 파일 업로드를 차단했습니다.")
    return dist, files


def upload_artifacts(state):
    dist, files = build_artifacts()
    manifest = {}
    for path in files:
        key = path.relative_to(dist).as_posix()
        data = path.read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        cache = "no-cache,max-age=0,must-revalidate" if key in STATIC_DOCUMENTS else "public,max-age=31536000,immutable"
        mime = mimetypes.guess_type(key)[0] or "application/octet-stream"
        aws("s3api", "put-object", "--bucket", state["bucket"], "--key", key,
            "--body", path, "--expected-bucket-owner", state["account_id"],
            "--content-type", mime, "--cache-control", cache,
            "--server-side-encryption", "AES256", "--metadata", "sha256=" + digest)
        manifest[key] = {"sha256": digest, "bytes": len(data), "content_type": mime}
        print("S3 업로드: " + key, flush=True)
    state["asset_manifest"] = manifest
    save(state)


def wait_distribution(state):
    deadline = time.monotonic() + 1800
    while time.monotonic() < deadline:
        value = aws("cloudfront", "get-distribution", "--id", state["distribution_id"])["Distribution"]
        if value["ARN"] != state["distribution_arn"] or value["DomainName"] != state["distribution_domain"]:
            raise DeploymentError("CloudFront 배포 상태가 기존 기록과 다릅니다.")
        config = value["DistributionConfig"]
        origins = config["Origins"]["Items"]
        if (
            not value["ARN"].startswith("arn:aws:cloudfront::" + state["account_id"] + ":distribution/")
            or set(config["Aliases"].get("Items", [])) != set(DOMAINS)
            or len(origins) != 1
            or origins[0]["DomainName"] != f"{state['bucket']}.s3.{REGION}.amazonaws.com"
            or origins[0].get("OriginAccessControlId") != state["oac_id"]
            or config["ViewerCertificate"].get("ACMCertificateArn") != state["certificate_arn"]
            or config["DefaultRootObject"] != "index.html"
            or config["DefaultCacheBehavior"]["ViewerProtocolPolicy"] != "redirect-to-https"
        ):
            raise DeploymentError("CloudFront의 도메인·S3 원본·인증서가 프론트 설정과 다릅니다.")
        print("CloudFront: " + value["Status"], flush=True)
        if value["Status"] == "Deployed" and value["DistributionConfig"]["Enabled"]:
            state["distribution_status"] = "Deployed"
            save(state)
            return
        time.sleep(20)
    raise DeploymentError("CloudFront 전파 대기가 길어 상태를 보존했습니다. 같은 명령으로 재개하세요.")


def _validate_static_target(hostname, path, scheme, state):
    own_cdn = state.get("distribution_domain")
    if (
        scheme not in {"http", "https"} or not isinstance(path, str)
        or not path.startswith("/") or path.startswith("//")
        or any(ord(char) < 32 for char in path)
        or (hostname not in DOMAINS and not (
            isinstance(own_cdn, str) and re.fullmatch(r"[a-z0-9]+\.cloudfront\.net", own_cdn)
            and hostname == own_cdn
        ))
    ):
        raise DeploymentError("프론트 외의 정적 응답 검증을 차단했습니다.")


def _dns_response(hostname, path, scheme, state):
    """Use a per-request DNS answer when the OS retains a negative cache.

    curl still validates the URL hostname and certificate. No resolver setting,
    hosts file, proxy, TLS bypass or system cache is changed.
    """
    import httpx

    _validate_static_target(hostname, path, scheme, state)
    environment = clean_env()
    dig = shutil.which("dig", path=environment["PATH"])
    curl = shutil.which("curl", path=environment["PATH"])
    if not dig or not curl:
        raise DeploymentError("로컬 DNS 캐시 확인용 dig와 curl이 필요합니다.")
    nameservers = state.get("name_servers", [])
    if not nameservers or not re.fullmatch(
        r"ns-[0-9]+\.awsdns-[0-9]+\.(?:com|net|org|co\.uk)", nameservers[0]
    ):
        raise DeploymentError("검증된 권한 DNS 기록이 필요합니다. 배포를 재개하세요.")
    # Query the already-verified authoritative server instead of a recursive
    # resolver that may hold the same negative cache as the operating system.
    lookup = subprocess.run([dig, "@" + nameservers[0], hostname, "A", "+short"], env=environment, text=True,
                            capture_output=True, check=True, timeout=15)
    addresses = []
    for line in lookup.stdout.splitlines():
        try:
            address = ipaddress.IPv4Address(line.strip())
        except ipaddress.AddressValueError:
            continue
        if address.is_global and not address.is_multicast and not address.is_reserved:
            addresses.append(str(address))
    if not addresses:
        raise DeploymentError("공개 DNS 주소가 아직 준비되지 않았습니다.")
    private_dir(DIRECTORY)
    with tempfile.TemporaryDirectory(prefix="frontend-verify-", dir=DIRECTORY) as folder:
        body = Path(folder) / "body"
        headers = Path(folder) / "headers"
        port = 443 if scheme == "https" else 80
        result = subprocess.run(
            [curl, "--disable", "--silent", "--show-error", "--noproxy", "*",
             "--proto", "=" + scheme, "--max-time", "30", "--max-filesize", "2097152",
             "--resolve", f"{hostname}:{port}:{addresses[0]}",
             "--dump-header", str(headers), "--output", str(body),
             "--write-out", "%{http_code}", f"{scheme}://{hostname}{path}"],
            env=environment, text=True, capture_output=True, check=False, timeout=35,
        )
        if result.returncode or not result.stdout.strip().isdigit():
            raise DeploymentError("공개 DNS 주소의 TLS·HTTP 응답 확인을 완료하지 못했습니다.")
        parsed = {}
        for line in headers.read_text().splitlines():
            if ":" in line:
                name, value = line.split(":", 1)
                parsed[name.strip().lower()] = value.strip()
        response = httpx.Response(int(result.stdout.strip()), headers=parsed, content=body.read_bytes())
    state["local_dns_cache_fallback"] = True
    return response


def _static_response(client, hostname, path, scheme, state):
    import httpx

    _validate_static_target(hostname, path, scheme, state)
    try:
        return client.get(f"{scheme}://{hostname}{path}")
    except httpx.ConnectError:
        try:
            socket.getaddrinfo(hostname, 443 if scheme == "https" else 80)
        except socket.gaierror:
            return _dns_response(hostname, path, scheme, state)
        # A TLS/connection error with working DNS must retain normal validation.
        raise


def verify_site(hostname, state):
    import httpx

    _validate_static_target(hostname, "/", "https", state)
    with httpx.Client(base_url="https://" + hostname, trust_env=False, follow_redirects=False, timeout=30) as client:
        for key, expected in state["asset_manifest"].items():
            path = "/" if key == "index.html" else "/" + key
            response = _static_response(client, hostname, path, "https", state)
            if response.status_code != 200 or hashlib.sha256(response.content).hexdigest() != expected["sha256"]:
                raise DeploymentError("프론트 정적 응답을 확인하지 못했습니다: " + hostname + path)
            if response.headers.get("content-type", "").split(";")[0] != expected["content_type"]:
                raise DeploymentError("프론트 정적 파일의 Content-Type이 다릅니다.")


def publish_dns(state):
    records = aws("route53", "list-resource-record-sets", "--hosted-zone-id", state["hosted_zone_id"])
    for record in records["ResourceRecordSets"]:
        if (
            record["Name"].rstrip(".") in DOMAINS and record["Type"] in {"A", "AAAA", "CNAME"}
            and record.get("AliasTarget", {}).get("DNSName", "").rstrip(".") != state["distribution_domain"]
        ):
            raise DeploymentError("다른 서비스의 기존 웹 DNS를 자동으로 덮어쓰지 않습니다.")
    result = aws("route53", "change-resource-record-sets", "--hosted-zone-id", state["hosted_zone_id"],
                 "--change-batch", configuration_file("domain-aliases.json", dns_alias_changes(state["distribution_domain"])))
    state["domain_dns_change_id"] = result["ChangeInfo"]["Id"]
    save(state)
    print("woonari.com·www A/AAAA 도메인 별칭 등록 완료", flush=True)


def wait_public_site(state):
    import httpx

    deadline = time.monotonic() + 1800
    while time.monotonic() < deadline:
        try:
            for hostname in DOMAINS:
                verify_site(hostname, state)
            with httpx.Client(trust_env=False, follow_redirects=False, timeout=30) as client:
                for hostname in DOMAINS:
                    response = _static_response(client, hostname, "/", "http", state)
                    if response.status_code not in {301, 302, 307, 308} or response.headers.get("location") != "https://" + hostname + "/":
                        raise DeploymentError("HTTP→HTTPS 이동을 확인하지 못했습니다.")
                direct = client.get(f"https://{state['bucket']}.s3.{REGION}.amazonaws.com/index.html")
                if direct.status_code != 403:
                    raise DeploymentError("S3 직접 공개가 차단됐는지 확인이 필요합니다.")
            state["public_verified"] = True
            state["verified_at_utc"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
            save(state)
            print("완료: https://woonari.com · https://www.woonari.com", flush=True)
            return
        except (httpx.HTTPError, DeploymentError) as error:
            print("DNS·HTTPS 전파 확인 대기: " + type(error).__name__, flush=True)
            time.sleep(20)
    raise DeploymentError("DNS·HTTPS 확인 대기가 길어 상태를 보존했습니다. 같은 배포 명령으로 재개하세요.")


def provision_frontend():
    """Original infrastructure setup. Never used for a frontend-only release."""
    state = read_state()
    ensure_zone(state)
    ensure_certificate(state)
    wait_certificate(state)
    ensure_bucket(state)
    upload_artifacts(state)
    ensure_cloudfront(state)
    wait_distribution(state)
    verify_site(state["distribution_domain"], state)
    publish_dns(state)
    wait_public_site(state)
    return state


def frontend_git(*args):
    result = subprocess.run(
        [str(ROOT / "woonari"), "git", *args], cwd=ROOT, env=clean_env(),
        text=True, capture_output=True, timeout=180, check=False,
    )
    if result.returncode:
        raise DeploymentError(f"전용 Git {args[0]} 실패. S3 업로드를 중단합니다.")
    return result.stdout


def push_frontend():
    # Commit only reviewed files through the normal publication workflow.
    # The source tree used by Vite is separate from the Git checkout.
    if frontend_git("branch", "--show-current").strip() != "main" or frontend_git("status", "--porcelain"):
        raise DeploymentError("전용 main 작업 사본에 검토한 변경을 먼저 커밋하세요.")
    checkout = ROOT / ".publish/woonari"
    tracked = set(frontend_git("ls-files", "-z", "--", "front").split("\0"))
    public = ROOT / "front/public"
    inputs = [ROOT / "front" / name for name in ("package.json", "package-lock.json", "vite.config.js")]
    inputs.extend(p for p in public.rglob("*") if p.name != ".DS_Store" and (p.is_file() or p.is_symlink()))
    if public.is_symlink() or not public.is_dir() or any(public.glob(".env*")):
        raise DeploymentError("공개 프론트 입력 경로와 환경 설정을 확인하세요.")
    paths = {p.relative_to(ROOT).as_posix() for p in inputs}
    if any(name.startswith("front/public/") and name not in paths for name in tracked):
        raise DeploymentError("프론트 삭제 내역을 전용 main에 먼저 반영하세요.")
    for path in inputs:
        name = path.relative_to(ROOT).as_posix()
        copy = checkout / name
        if (name not in tracked or path.is_symlink() or copy.is_symlink()
                or not copy.is_file() or path.read_bytes() != copy.read_bytes()):
            raise DeploymentError("프론트 빌드 입력과 전용 main 커밋이 다릅니다.")
    frontend_git("push", "origin", "main")
    print("Git main 반영 완료", flush=True)


def invalidate_frontend(state):
    distribution = state["distribution_id"]
    result = aws("cloudfront", "create-invalidation", "--distribution-id", distribution, "--paths", "/*")
    request = result.get("Invalidation", {})
    identifier = request.get("Id")
    if not identifier or request.get("Status") not in {"InProgress", "Completed"}:
        raise DeploymentError("CloudFront 무효화 응답을 확인할 수 없습니다.")
    state["invalidation_id"] = identifier
    state["invalidation_status"] = request["Status"]
    save(state)
    deadline = time.monotonic() + 300
    while request["Status"] == "InProgress":
        if time.monotonic() >= deadline:
            raise DeploymentError("CloudFront 무효화가 진행 중입니다. 요청 ID를 배포 기록에 보존했습니다.")
        time.sleep(5)
        result = aws("cloudfront", "get-invalidation", "--distribution-id", distribution, "--id", identifier)
        request = result.get("Invalidation", {})
        if request.get("Id") != identifier or request.get("Status") not in {"InProgress", "Completed"}:
            raise DeploymentError("CloudFront 무효화 상태가 요청과 일치하지 않습니다.")
    state["invalidation_status"] = "Completed"
    state["invalidated_at_utc"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    save(state)
    print("CloudFront /* 무효화 완료", flush=True)


def deploy():
    state = read_state()
    account = state["account_id"]
    distribution = state.get("distribution_id")
    if (state.get("bucket") != bucket_name(account, REGION)
            or not isinstance(distribution, str) or not re.fullmatch(r"[A-Z0-9]{6,32}", distribution)
            or state.get("distribution_arn") != f"arn:aws:cloudfront::{account}:distribution/{distribution}"):
        raise DeploymentError("기존 운아리 S3·CloudFront 배포 기록을 확인하세요.")
    push_frontend()
    configuration_file("frontend-before-release.json", state)
    # The prior public check and invalidation do not describe this upload.
    state["public_verified"] = False
    for key in ("verified_at_utc", "invalidation_id", "invalidated_at_utc"):
        state.pop(key, None)
    state["invalidation_status"] = "NotRequested"
    save(state)
    upload_artifacts(state)
    invalidate_frontend(state)
    return state


def main(arguments=None):
    parser = argparse.ArgumentParser(prog="woonari front")
    parser.add_argument("command", choices=("deploy", "status"))
    options = parser.parse_args(arguments)
    state = deploy() if options.command == "deploy" else read_state()
    print(json.dumps({key: value for key, value in state.items() if key != "asset_manifest"},
                     ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (DeploymentError, OSError, ValueError, subprocess.SubprocessError) as error:
        print("Woonari 프론트 배포: " + str(error), file=sys.stderr)
        raise SystemExit(1) from None
