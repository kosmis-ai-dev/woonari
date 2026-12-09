"""CR-028 / T-048: isolated Woonari Lambda API deployment (no credential output)."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import time
from ipaddress import IPv4Network
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from project_context import (
    ROOT,
    STATE,
    clean_env,
    load_config,
    private_dir,
    write_private,
)

REGION = "ap-southeast-2"
CERT_REGION = "us-east-1"
DOMAIN = "api.woonari.com"
FUNCTION = "woonari-api"
ROLE = "woonari-api-lambda"
QUOTA_TABLE = "woonari-ai-quota"
GATEWAY_SERVICES = ("s3", "dynamodb")
BEDROCK_SERVICES = ("bedrock", "bedrock-runtime")
DIRECTORY = STATE / "deploy"
STATE_FILE = DIRECTORY / "api.json"
SERVICES = {"sts", "s3api", "lambda", "iam", "dynamodb", "logs", "ec2", "rds", "acm", "cloudfront", "route53"}
SAFE_LAMBDA_QUERY = "{FunctionArn:FunctionArn,FunctionName:FunctionName,State:State,StateReasonCode:StateReasonCode,LastUpdateStatus:LastUpdateStatus,LastUpdateStatusReasonCode:LastUpdateStatusReasonCode,RevisionId:RevisionId,CodeSha256:CodeSha256,Runtime:Runtime,Role:Role,Timeout:Timeout,MemorySize:MemorySize,VpcConfig:VpcConfig,Version:Version}"


class DeploymentError(RuntimeError):
    pass


def aws(service, operation, *arguments, region=REGION):
    if service not in SERVICES:
        raise DeploymentError("API 배포 범위 밖의 AWS 서비스입니다.")
    args = list(map(str, arguments))
    if service == "lambda" and operation in {
        "create-function", "get-function-configuration", "update-function-configuration",
        "update-function-code", "publish-version",
    } and "--query" not in args:
        args += ["--query", SAFE_LAMBDA_QUERY]
    result = subprocess.run(
        [str(ROOT / "woonari"), "aws", service, operation, *args,
         "--region", region, "--output", "json", "--no-cli-pager",
         "--cli-connect-timeout", "5", "--cli-read-timeout", "30"],
        cwd=ROOT, env=clean_env(), capture_output=True, text=True, check=False, timeout=70,
    )
    if result.returncode:
        private_dir(DIRECTORY)
        write_private(DIRECTORY / "api-last-aws-error.txt", result.stderr)
        match = re.search(r"\(([A-Za-z0-9.]+)\) when calling", result.stderr)
        code = match[1] if match else "AWSCommandFailed"
        raise DeploymentError(f"{service}:{operation}:{code} (비공개 오류 기록 보존)")
    return json.loads(result.stdout) if result.stdout.strip() else {}


def config_file(name, data):
    if not re.fullmatch(r"api[a-z0-9-]*\.json", name):
        raise DeploymentError("API 배포 설정 파일 이름을 확인하세요.")
    private_dir(DIRECTORY)
    path = DIRECTORY / name
    write_private(path, json.dumps(data, ensure_ascii=False, indent=2) + "\n")
    return "file://" + str(path)


def save(state):
    config_file("api.json", state)


def read_state():
    identity = {"version": 1, "project": "woonari-api", "account_id": load_config()["aws"]["account_id"],
                "region": REGION, "domain": DOMAIN}
    if STATE_FILE.is_symlink():
        raise DeploymentError("API 배포 상태는 링크를 사용할 수 없습니다.")
    if STATE_FILE.exists():
        info = STATE_FILE.stat()
        if not STATE_FILE.is_file() or info.st_uid != os.getuid() or info.st_mode & 0o077 or info.st_nlink != 1:
            raise DeploymentError("API 배포 상태의 소유자·권한을 확인하세요.")
        state = json.loads(STATE_FILE.read_text())
        if any(state.get(key) != value for key, value in identity.items()):
            raise DeploymentError("API 배포 계정·도메인·리전이 일치하지 않습니다.")
        return state
    return identity


def ensure_certificate(state):
    import frontend_deploy

    front = frontend_deploy.read_state()
    frontend_deploy.ensure_zone(front)
    state["hosted_zone_id"] = front["hosted_zone_id"]
    if not state.get("certificate_arn"):
        result = aws("acm", "request-certificate", "--domain-name", DOMAIN,
                     "--validation-method", "DNS", "--idempotency-token",
                     hashlib.sha256((state["account_id"] + DOMAIN).encode()).hexdigest()[:32],
                     "--tags", "Key=Project,Value=woonari", "Key=Component,Value=api", region=CERT_REGION)
        state["certificate_arn"] = result["CertificateArn"]
        save(state)
    for _ in range(40):
        value = aws("acm", "describe-certificate", "--certificate-arn", state["certificate_arn"], region=CERT_REGION)["Certificate"]
        if set(value["SubjectAlternativeNames"]) != {DOMAIN}:
            raise DeploymentError("API 인증서 도메인이 다릅니다.")
        records = [v.get("ResourceRecord") for v in value.get("DomainValidationOptions", [])]
        if records and all(records):
            changes = [{"Action": "UPSERT", "ResourceRecordSet": {"Name": r["Name"], "Type": "CNAME", "TTL": 300,
                        "ResourceRecords": [{"Value": r["Value"]}]}} for r in records]
            aws("route53", "change-resource-record-sets", "--hosted-zone-id", state["hosted_zone_id"],
                "--change-batch", config_file("api-certificate-validation.json", {"Changes": changes}))
            state["certificate_status"] = value["Status"]
            save(state)
            print("API HTTPS 인증서: " + value["Status"], flush=True)
            return
        time.sleep(2)
    raise DeploymentError("API 인증서 DNS 검증 레코드 준비가 지연되고 있습니다.")


def _group(state, field, name, description):
    if state.get(field):
        return state[field]
    groups = aws("ec2", "describe-security-groups", "--filters", "Name=vpc-id,Values=" + state["vpc_id"],
                 "Name=group-name,Values=" + name)["SecurityGroups"]
    if groups:
        tags = {t["Key"]: t["Value"] for t in groups[0].get("Tags", [])}
        if len(groups) != 1 or tags.get("Project") != "woonari" or tags.get("Component") != "api":
            raise DeploymentError("기존 보안그룹 소유 범위를 확인해야 합니다.")
        identifier = groups[0]["GroupId"]
    else:
        result = aws("ec2", "create-security-group", "--vpc-id", state["vpc_id"], "--group-name", name,
                     "--description", description, "--tag-specifications", config_file("api-group-tags.json", [{
                         "ResourceType": "security-group", "Tags": [{"Key": "Project", "Value": "woonari"},
                         {"Key": "Component", "Value": "api"}, {"Key": "Name", "Value": name}],
                     }]))
        identifier = result["GroupId"]
    state[field] = identifier
    save(state)
    return identifier


def _ingress(group, source, port):
    current = aws("ec2", "describe-security-groups", "--group-ids", group)["SecurityGroups"][0]
    for rule in current["IpPermissions"]:
        if (rule.get("IpProtocol") == "tcp" and rule.get("FromPort") == port and rule.get("ToPort") == port
                and any(item.get("GroupId") == source for item in rule.get("UserIdGroupPairs", []))):
            return
    aws("ec2", "authorize-security-group-ingress", "--group-id", group,
        "--ip-permissions", config_file("api-ingress.json", [{
            "IpProtocol": "tcp", "FromPort": port, "ToPort": port,
            "UserIdGroupPairs": [{"GroupId": source, "Description": "Woonari Lambda API only"}],
        }]))


def _ec2_id(value, prefix):
    return isinstance(value, str) and re.fullmatch(rf"{prefix}-(?:[a-f0-9]{{8}}|[a-f0-9]{{17}})", value) is not None


def _ec2_ids(values, prefix, *, count=None):
    return (isinstance(values, list) and bool(values)
            and (count is None or len(values) == count)
            and all(_ec2_id(value, prefix) for value in values)
            and len(values) == len(set(values)))


def _owned_fck_nat(resource, state):
    tags = {tag["Key"]: tag["Value"] for tag in resource.get("Tags", resource.get("TagSet", []))}
    return (resource.get("VpcId") == state["vpc_id"] and resource.get("OwnerId") == state["account_id"]
            and tags.get("Project") == "woonari" and tags.get("Component") == "fck-nat")


def _validate_fck_nat_routes(state, config, subnets, tables):
    chosen_tables = []
    zones = set()
    for subnet_id, table_id in zip(config["subnet_ids"], config["route_table_ids"], strict=True):
        subnet = next((item for item in subnets if item["SubnetId"] == subnet_id), {})
        zone = subnet.get("AvailabilityZone")
        if (not _owned_fck_nat(subnet, state) or subnet.get("State") != "available"
                or subnet.get("MapPublicIpOnLaunch") is not False
                or not isinstance(zone, str) or zone in zones):
            raise DeploymentError("fck-nat 전용 private 서브넷과 가용 영역을 확인하세요.")
        zones.add(zone)
        matching = [table for table in tables if table["RouteTableId"] == table_id
                    or any(a.get("SubnetId") == subnet_id for a in table["Associations"])]
        if len(matching) != 1 or matching[0]["RouteTableId"] != table_id:
            raise DeploymentError("fck-nat 전용 서브넷과 라우트 테이블 연결이 다릅니다.")
        table = matching[0]
        associations = table["Associations"]
        if (not _owned_fck_nat(table, state) or len(associations) != 1
                or associations[0].get("SubnetId") != subnet_id or associations[0].get("Main") is not False
                or associations[0].get("AssociationState", {}).get("State") != "associated"):
            raise DeploymentError("fck-nat 전용 라우트 테이블에는 승인한 서브넷 하나만 연결해야 합니다.")
        routes = table["Routes"]
        defaults = [route for route in routes if route.get("DestinationCidrBlock") == "0.0.0.0/0"]
        if (len(defaults) != 1 or defaults[0].get("State") != "active"
                or defaults[0].get("NetworkInterfaceId") != config["network_interface_id"]
                or any(route.get("DestinationIpv6CidrBlock") == "::/0" for route in routes)):
            raise DeploymentError("fck-nat 기본 경로가 승인한 활성 ENI를 가리키지 않습니다.")
        try:
            local = [route["DestinationCidrBlock"] for route in routes
                     if route.get("GatewayId") == "local" and route.get("State") == "active"
                     and "DestinationCidrBlock" in route]
            has_local = any(IPv4Network(subnet["CidrBlock"]).subnet_of(IPv4Network(cidr)) for cidr in local)
        except (KeyError, ValueError):
            has_local = False
        if not has_local:
            raise DeploymentError("fck-nat 라우트 테이블의 VPC 로컬 경로를 확인하세요.")
        chosen_tables.append(table)
    return chosen_tables, zones


def _validate_fck_nat_endpoints(state, config, endpoints, tables):
    route_table_ids = set(config["route_table_ids"])
    for service in (*GATEWAY_SERVICES, *BEDROCK_SERVICES):
        name = f"com.amazonaws.{REGION}.{service}"
        matches = [endpoint for endpoint in endpoints
                   if endpoint["ServiceName"] == name and endpoint["State"] != "deleted"]
        if len(matches) != 1:
            raise DeploymentError(f"{service} VPC 엔드포인트는 기존 리소스 한 곳이어야 합니다.")
        endpoint = matches[0]
        identifier = state["vpc_endpoint_ids"][service]
        if (endpoint["VpcEndpointId"] != identifier or endpoint["State"] != "available"
                or endpoint.get("VpcId") != state["vpc_id"] or endpoint.get("OwnerId") != state["account_id"]):
            raise DeploymentError(f"{service} VPC 엔드포인트의 계정·상태·기존 ID를 확인하세요.")
        if service in GATEWAY_SERVICES:
            if (endpoint["VpcEndpointType"] != "Gateway"
                    or not route_table_ids.issubset(endpoint.get("RouteTableIds", []))
                    or not all(any(route.get("GatewayId") == identifier and route.get("State") == "active"
                                   and route.get("DestinationPrefixListId") for route in table["Routes"])
                               for table in tables)):
                raise DeploymentError(f"{service} 게이트웨이 엔드포인트의 전용 라우팅을 확인하세요.")
        elif (endpoint["VpcEndpointType"] != "Interface" or endpoint.get("PrivateDnsEnabled") is not True
              or set(endpoint.get("SubnetIds", [])) != set(config["bedrock_subnet_ids"][service])
              or {group["GroupId"] for group in endpoint.get("Groups", [])} != {state["endpoint_security_group_id"]}):
            raise DeploymentError("기존 Bedrock private DNS·서브넷·접근 그룹을 확인하세요.")


def validate_fck_nat_network(state):
    """CR-042 / T-071: read-only deployment preflight for the recorded network."""
    config = state.get("fck_nat")
    endpoint_ids = state.get("vpc_endpoint_ids")
    if (not isinstance(config, dict) or not _ec2_id(state.get("vpc_id"), "vpc")
            or not _ec2_ids(config.get("subnet_ids"), "subnet", count=2)
            or not _ec2_ids(config.get("route_table_ids"), "rtb", count=2)
            or not _ec2_id(config.get("network_interface_id"), "eni")
            or not _ec2_id(state.get("lambda_security_group_id"), "sg")
            or not _ec2_id(state.get("endpoint_security_group_id"), "sg")
            or not isinstance(endpoint_ids, dict)
            or not _ec2_ids([endpoint_ids.get(service) for service in (*GATEWAY_SERVICES, *BEDROCK_SERVICES)], "vpce")):
        raise DeploymentError("fck-nat의 저장된 배포 리소스 ID를 확인하세요.")
    original = config.get("bedrock_subnet_ids")
    if (not isinstance(original, dict) or set(original) != set(BEDROCK_SERVICES)
            or any(not _ec2_ids(values, "subnet") for values in original.values())):
        raise DeploymentError("fck-nat 전환 전 Bedrock 엔드포인트 서브넷 기록이 필요합니다.")

    vpc_filter = "Name=vpc-id,Values=" + state["vpc_id"]
    subnets = aws("ec2", "describe-subnets", "--filters", vpc_filter)["Subnets"]
    tables = aws("ec2", "describe-route-tables", "--filters", vpc_filter)["RouteTables"]
    chosen_tables, zones = _validate_fck_nat_routes(state, config, subnets, tables)
    interfaces = aws("ec2", "describe-network-interfaces", "--network-interface-ids",
                     config["network_interface_id"])["NetworkInterfaces"]
    if len(interfaces) != 1:
        raise DeploymentError("승인한 fck-nat ENI를 확인할 수 없습니다.")
    interface = interfaces[0]
    if (interface["NetworkInterfaceId"] != config["network_interface_id"] or not _owned_fck_nat(interface, state)
            or interface.get("Status") != "in-use" or interface.get("SourceDestCheck") is not False
            or interface.get("Attachment", {}).get("Status") != "attached"
            or interface.get("SubnetId") in config["subnet_ids"] or interface.get("AvailabilityZone") not in zones):
        raise DeploymentError("fck-nat ENI의 소유권·가용 영역·전달 설정을 확인하세요.")
    endpoints = aws("ec2", "describe-vpc-endpoints", "--filters", vpc_filter)["VpcEndpoints"]
    _validate_fck_nat_endpoints(state, config, endpoints, chosen_tables)
    return list(config["subnet_ids"]), list(config["route_table_ids"])


def ensure_network(state):
    sys.path.insert(0, str(ROOT / "python_api"))
    from app.config import get_settings

    settings = get_settings()
    instances = aws("rds", "describe-db-instances")["DBInstances"]
    selected = [v for v in instances if v.get("Endpoint", {}).get("Address") == settings.woonari_db_host]
    if len(selected) != 1:
        raise DeploymentError("Python 설정의 DB와 일치하는 전용 RDS를 확인해야 합니다.")
    instance = selected[0]
    vpc_id = instance["DBSubnetGroup"]["VpcId"]
    db_groups = [v["VpcSecurityGroupId"] for v in instance["VpcSecurityGroups"]]
    if "fck_nat" in state:
        if state.get("vpc_id") != vpc_id or set(state.get("db_security_group_ids", [])) != set(db_groups):
            raise DeploymentError("fck-nat 배포 전 기존 DB VPC·보안그룹 기록과 실제 구성을 확인하세요.")
        subnets, route_tables = validate_fck_nat_network(state)
        state.update(subnet_ids=subnets, private_route_table_ids=route_tables)
        save(state)
        print("승인한 fck-nat Lambda 서브넷과 기존 VPC 엔드포인트를 확인했습니다.", flush=True)
        return
    state["vpc_id"] = vpc_id
    state["db_security_group_ids"] = db_groups
    tables = aws("ec2", "describe-route-tables", "--filters", "Name=vpc-id,Values=" + state["vpc_id"])["RouteTables"]
    subnets = aws("ec2", "describe-subnets", "--filters", "Name=vpc-id,Values=" + state["vpc_id"])["Subnets"]
    private = []
    for subnet in subnets:
        routes = [r for r in tables if any(a.get("SubnetId") == subnet["SubnetId"] for a in r["Associations"])]
        if not subnet["MapPublicIpOnLaunch"] and len(routes) == 1 and not any(
            r.get("DestinationCidrBlock") == "0.0.0.0/0" for r in routes[0]["Routes"]
        ):
            private.append((subnet, routes[0]))
    private.sort(key=lambda item: item[0]["AvailabilityZone"])
    by_zone = {}
    for item in private:
        by_zone.setdefault(item[0]["AvailabilityZone"], item)
    private = list(by_zone.values())
    if len({item[0]["AvailabilityZone"] for item in private}) < 2:
        raise DeploymentError("Lambda용 두 가용영역의 기존 private subnet이 필요합니다.")
    state["subnet_ids"] = [item[0]["SubnetId"] for item in private[:2]]
    state["private_route_table_ids"] = sorted({item[1]["RouteTableId"] for item in private[:2]})
    save(state)
    function_group = _group(state, "lambda_security_group_id", "woonari-api-lambda", "Woonari Lambda API private access")
    endpoint_group = _group(state, "endpoint_security_group_id", "woonari-api-endpoints", "Woonari private Bedrock endpoints")
    for group in state["db_security_group_ids"]:
        _ingress(group, function_group, settings.woonari_db_port)
    _ingress(endpoint_group, function_group, 443)
    endpoints = aws("ec2", "describe-vpc-endpoints", "--filters", "Name=vpc-id,Values=" + state["vpc_id"])["VpcEndpoints"]
    state.setdefault("vpc_endpoint_ids", {})
    for service in ("dynamodb", *BEDROCK_SERVICES):
        service_name = f"com.amazonaws.{REGION}.{service}"
        matches = [e for e in endpoints if e["ServiceName"] == service_name and e["State"] != "deleted"]
        if matches:
            if len(matches) != 1:
                raise DeploymentError("같은 서비스의 기존 VPC 엔드포인트가 중복됩니다.")
            endpoint = matches[0]
            tags = {tag["Key"]: tag["Value"] for tag in endpoint.get("Tags", [])}
            if tags.get("Project") != "woonari" or tags.get("Component") != "api":
                raise DeploymentError("기존 VPC 엔드포인트의 소유 범위를 확인하세요.")
            if service == "dynamodb":
                if endpoint["VpcEndpointType"] != "Gateway" or not set(state["private_route_table_ids"]).issubset(endpoint.get("RouteTableIds", [])):
                    raise DeploymentError("DynamoDB 게이트웨이의 private 경로를 확인하세요.")
            elif (endpoint["VpcEndpointType"] != "Interface" or not endpoint.get("PrivateDnsEnabled")
                  or endpoint.get("SubnetIds") != [state["subnet_ids"][0]]
                  or {g["GroupId"] for g in endpoint.get("Groups", [])} != {endpoint_group}):
                raise DeploymentError("Bedrock 엔드포인트의 private DNS·서브넷·접근 그룹을 확인하세요.")
            endpoint_id = matches[0]["VpcEndpointId"]
        else:
            arguments = ["--vpc-id", state["vpc_id"], "--service-name", service_name]
            if service == "dynamodb":
                arguments += ["--vpc-endpoint-type", "Gateway", "--route-table-ids", *state["private_route_table_ids"]]
            else:
                arguments += ["--vpc-endpoint-type", "Interface", "--subnet-ids", state["subnet_ids"][0],
                              "--security-group-ids", endpoint_group, "--private-dns-enabled"]
            arguments += ["--tag-specifications", config_file("api-endpoint-tags.json", [{
                "ResourceType": "vpc-endpoint", "Tags": [{"Key": "Project", "Value": "woonari"},
                {"Key": "Component", "Value": "api"}, {"Key": "Name", "Value": "woonari-api-" + service}],
            }])]
            endpoint_id = aws("ec2", "create-vpc-endpoint", *arguments)["VpcEndpoint"]["VpcEndpointId"]
        state["vpc_endpoint_ids"][service] = endpoint_id
        save(state)
        print("API VPC 엔드포인트: " + service, flush=True)
    print("DB는 Lambda 전용 보안그룹으로만 추가 연결했습니다.", flush=True)


def ensure_role(state):
    from api_deployment_config import (
        execution_role_policy,
        execution_role_trust,
        vpc_execution_policy,
    )

    roles = aws("iam", "list-roles")["Roles"]
    selected = [v for v in roles if v["RoleName"] == ROLE]
    if selected:
        role = aws("iam", "get-role", "--role-name", ROLE)["Role"]
        tags = {v["Key"]: v["Value"] for v in role.get("Tags", [])}
        if tags.get("Project") != "woonari" or tags.get("Component") != "api":
            raise DeploymentError("Lambda 실행 역할의 소유 범위를 확인해야 합니다.")
    else:
        role = aws("iam", "create-role", "--role-name", ROLE,
                   "--assume-role-policy-document", config_file("api-role-trust.json", execution_role_trust()),
                   "--tags", "Key=Project,Value=woonari", "Key=Component,Value=api")["Role"]
    state["role_arn"] = role["Arn"]
    base = {"account": state["account_id"], "region": REGION, "function_name": FUNCTION}
    for name, policy in (
        ("woonari-api-runtime", execution_role_policy(**base, quota_table_name=QUOTA_TABLE)),
        ("woonari-api-network", vpc_execution_policy(**base)),
    ):
        aws("iam", "put-role-policy", "--role-name", ROLE, "--policy-name", name,
            "--policy-document", config_file("api-" + name + ".json", policy))
    group = "/aws/lambda/" + FUNCTION
    groups = aws("logs", "describe-log-groups", "--log-group-name-prefix", group)["logGroups"]
    if not any(v["logGroupName"] == group for v in groups):
        aws("logs", "create-log-group", "--log-group-name", group,
            "--tags", "Project=woonari,Component=api")
    aws("logs", "put-retention-policy", "--log-group-name", group, "--retention-in-days", "14")
    save(state)
    print("Lambda 전용 실행 역할·14일 로그 설정 완료", flush=True)


def upload_package(state):
    from api_package import build_package

    package = build_package(root=ROOT)
    path = Path(package["path"])
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    bucket = f"woonari-api-artifacts-{state['account_id']}-{REGION}"
    buckets = aws("s3api", "list-buckets")["Buckets"]
    if not any(v["Name"] == bucket for v in buckets):
        aws("s3api", "create-bucket", "--bucket", bucket, "--create-bucket-configuration", "LocationConstraint=" + REGION)
    aws("s3api", "put-public-access-block", "--bucket", bucket, "--public-access-block-configuration",
        "BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true")
    aws("s3api", "put-bucket-encryption", "--bucket", bucket, "--server-side-encryption-configuration",
        config_file("api-artifact-encryption.json", {"Rules": [{"ApplyServerSideEncryptionByDefault": {"SSEAlgorithm": "AES256"}}]}))
    aws("s3api", "put-bucket-versioning", "--bucket", bucket, "--versioning-configuration", "Status=Enabled")
    aws("s3api", "put-bucket-tagging", "--bucket", bucket, "--tagging", config_file("api-artifact-tags.json", {
        "TagSet": [{"Key": "Project", "Value": "woonari"}, {"Key": "Component", "Value": "api-artifacts"}]}))
    key = "lambda/" + digest + ".zip"
    aws("s3api", "put-object", "--bucket", bucket, "--key", key, "--body", path,
        "--server-side-encryption", "AES256", "--content-type", "application/zip")
    state.update(artifact_bucket=bucket, artifact_key=key, artifact_sha256=digest)
    save(state)
    print("비공개 Lambda 패키지 업로드 완료", flush=True)


def production_login_environment(settings, state):
    """CR-041: activate only the explicitly selected, externally ready provider.

    The readiness record is written by the deployment operator after callback
    registration and outbound verification, never inferred from secret presence.
    """
    from app.auth_settings import AuthSettings, validate_production_auth

    readiness = state.get("social_login", {})
    if (not isinstance(readiness, dict) or readiness.get("providers") != ["naver"]
            or readiness.get("callback_registered") is not True
            or readiness.get("outbound_verified") is not True):
        raise DeploymentError("네이버 운영 콜백 등록과 전용 외부 통신 검증을 먼저 완료하세요.")
    auth = AuthSettings(
        auth_public_base_url="https://" + DOMAIN,
        naver_client_id=settings.naver_client_id,
        naver_client_secret=settings.naver_client_secret,
    )
    try:
        validate_production_auth(settings.model_copy(update={
            "woonari_env": "production", "woonari_auth_enabled": True,
        }), auth)
    except RuntimeError:
        raise DeploymentError("네이버 운영 Client ID·secret 설정을 확인하세요.") from None
    return {
        "WOONARI_AUTH_ENABLED": "true", "AUTH_PUBLIC_BASE_URL": auth.auth_public_base_url,
        "NAVER_CLIENT_ID": auth.naver_client_id.get_secret_value(),
        "NAVER_CLIENT_SECRET": auth.naver_client_secret.get_secret_value(),
    }


def lambda_environment(state):
    sys.path.insert(0, str(ROOT / "python_api"))
    from app.config import get_settings

    settings = get_settings()
    login_values = production_login_environment(settings, state)
    if settings.api_key and settings.api_key.get_secret_value():
        raise DeploymentError("공개 프론트 연결에 사용할 서버 API 키 방식을 별도로 구성해야 합니다.")
    fields = (
        "ai_provider", "bedrock_model_id", "bedrock_auth_mode", "bedrock_account_id", "bedrock_max_tokens",
        "ai_daily_call_limit", "ai_timeout_seconds", "ai_max_concurrency", "aws_bearer_token_bedrock",
        "woonari_db_backend", "woonari_db_host", "woonari_db_port", "woonari_db_name", "woonari_db_user",
        "woonari_db_password",
    )
    values = {}
    for field in fields:
        value = getattr(settings, field)
        if hasattr(value, "get_secret_value"):
            value = value.get_secret_value()
        values[field.upper()] = str(value)
    if values["AI_PROVIDER"] != "bedrock" or values["BEDROCK_AUTH_MODE"] != "api_key":
        raise DeploymentError("승인된 별도 AI 계정의 Bedrock 장기키 모드가 필요합니다.")
    values.update({
        "BEDROCK_REGION": REGION, "WOONARI_ENV": "production", "WOONARI_STATE_DIR": "/tmp/woonari",
        "WOONARI_DB_CA_FILE": "/var/task/certs/rds-ca.pem",
        "AUTH_PUBLIC_BASE_URL": "https://" + DOMAIN, "AI_QUOTA_BACKEND": "dynamodb",
        "AI_QUOTA_TABLE": QUOTA_TABLE, "AI_QUOTA_REGION": REGION,
        "AI_QUOTA_LEDGER_ID": state["quota_ledger_id"], "WOONARI_AWS_ACCOUNT_ID": state["account_id"],
        "WOONARI_LAMBDA_FUNCTION_NAME": FUNCTION, "WOONARI_REQUEST_PAYLOAD_HASH": "true",
        "WOONARI_CORS_ORIGINS": json.dumps([
            "https://woonari.com", "https://www.woonari.com", "http://127.0.0.1:5178", "http://localhost:5178"], separators=(",", ":")),
    })
    values.update(login_values)
    if sum(len(k.encode()) + len(v.encode()) for k, v in values.items()) > 4096:
        raise DeploymentError("Lambda 환경설정 4KB 한도를 초과합니다.")
    return {"Variables": values}


def wait_function():
    for _ in range(120):
        current = aws("lambda", "get-function-configuration", "--function-name", FUNCTION)
        if current["State"] == "Failed" or current.get("LastUpdateStatus") == "Failed":
            raise DeploymentError("Lambda 활성화 실패: " + str(current.get("StateReasonCode") or current.get("LastUpdateStatusReasonCode")))
        if current["State"] == "Active" and current.get("LastUpdateStatus") == "Successful":
            return current
        time.sleep(5)
    raise DeploymentError("Lambda 활성화가 지연되고 있습니다. 재실행하면 상태를 다시 확인합니다.")


def ensure_function(state):
    for _ in range(60):
        endpoints = aws("ec2", "describe-vpc-endpoints", "--vpc-endpoint-ids", *state["vpc_endpoint_ids"].values())["VpcEndpoints"]
        if any(e["State"] in {"failed", "rejected", "deleted"} for e in endpoints):
            raise DeploymentError("VPC 엔드포인트 활성화에 실패했습니다.")
        if all(e["State"] == "available" for e in endpoints):
            break
        time.sleep(5)
    else:
        raise DeploymentError("VPC 엔드포인트가 아직 준비되지 않았습니다.")
    arguments = ["--function-name", FUNCTION, "--role", state["role_arn"], "--runtime", "python3.13",
                 "--handler", "app.lambda_handler.handler", "--timeout", "110", "--memory-size", "1024",
                 "--environment", config_file("api-function-environment.json", lambda_environment(state)),
                 "--vpc-config", config_file("api-function-vpc.json", {
                     "SubnetIds": state["subnet_ids"], "SecurityGroupIds": [state["lambda_security_group_id"]]}),
                 "--ephemeral-storage", "Size=512",
                 "--description", "Woonari fortune API; dedicated MySQL and shared KST AI quota"]
    functions = aws("lambda", "list-functions", "--query", "Functions[].FunctionName")
    if FUNCTION in functions:
        wait_function()
        aws("lambda", "update-function-configuration", *arguments)
        wait_function()
        aws("lambda", "update-function-code", "--function-name", FUNCTION,
            "--s3-bucket", state["artifact_bucket"], "--s3-key", state["artifact_key"])
    else:
        aws("lambda", "create-function", *arguments,
            "--code", f"S3Bucket={state['artifact_bucket']},S3Key={state['artifact_key']}",
            "--architectures", "x86_64", "--tags", "Project=woonari,Component=api")
    active = wait_function()
    state["function_arn"] = active["FunctionArn"]
    urls = aws("lambda", "list-function-url-configs", "--function-name", FUNCTION)["FunctionUrlConfigs"]
    if urls:
        if len(urls) != 1 or urls[0]["AuthType"] != "AWS_IAM":
            raise DeploymentError("Lambda URL의 IAM 인증 범위를 확인하세요.")
        state["function_url"] = urls[0]["FunctionUrl"]
    else:
        state["function_url"] = aws("lambda", "create-function-url-config", "--function-name", FUNCTION,
                                    "--auth-type", "AWS_IAM")["FunctionUrl"]
    save(state)
    print("Lambda Python API 활성화 완료", flush=True)


def verify_function_permission_conflict(policy, permission):
    """Accept an existing statement only when its entire invocation scope matches."""
    message = "기존 Lambda 호출 허용 범위가 다릅니다."
    try:
        if not isinstance(policy, dict) or not isinstance(policy.get("Statement"), list):
            raise TypeError
        statements = [v for v in policy["Statement"]
                      if isinstance(v, dict) and v.get("Sid") == permission["StatementId"]]
        if len(statements) != 1:
            raise ValueError
        statement = statements[0]
        condition = {"ArnLike": {"AWS:SourceArn": permission["SourceArn"]}}
        if permission["Action"] == "lambda:InvokeFunctionUrl" and permission.get("FunctionUrlAuthType") == "AWS_IAM":
            condition["StringEquals"] = {"lambda:FunctionUrlAuthType": "AWS_IAM"}
        elif permission["Action"] == "lambda:InvokeFunction" and permission.get("InvokedViaFunctionUrl") is True:
            condition["Bool"] = {"lambda:InvokedViaFunctionUrl": "true"}
        else:
            raise ValueError
        expected = {
            "Sid": permission["StatementId"], "Effect": "Allow",
            "Principal": {"Service": permission["Principal"]},
            "Action": permission["Action"], "Resource": permission["FunctionName"],
            "Condition": condition,
        }
        if statement != expected:
            raise ValueError
    except (KeyError, TypeError, ValueError):
        raise DeploymentError(message) from None


def ensure_distribution(state):
    from api_deployment_config import (
        api_distribution_config,
        api_oac_config,
        function_url_permissions,
    )

    if not state.get("oac_id"):
        existing = aws("cloudfront", "list-origin-access-controls").get("OriginAccessControlList", {}).get("Items", [])
        matches = [v for v in existing if v["Name"] == "woonari-api-lambda"]
        if matches:
            state["oac_id"] = matches[0]["Id"]
        else:
            state["oac_id"] = aws("cloudfront", "create-origin-access-control", "--origin-access-control-config",
                                   config_file("api-oac.json", api_oac_config()))["OriginAccessControl"]["Id"]
        save(state)
    certificate = aws("acm", "describe-certificate", "--certificate-arn", state["certificate_arn"], region=CERT_REGION)["Certificate"]
    if certificate["Status"] != "ISSUED":
        raise DeploymentError("API HTTPS 인증서가 아직 발급되지 않았습니다.")
    def managed(operation, list_key, item_key, name):
        items = aws("cloudfront", operation, "--type", "managed")[list_key]["Items"]
        return next(v[item_key]["Id"] for v in items if v[item_key][item_key + "Config"]["Name"] == name)
    configuration = api_distribution_config(
        account=state["account_id"], region=REGION, function_arn=state["function_arn"], function_url=state["function_url"],
        certificate_arn=state["certificate_arn"], oac_id=state["oac_id"],
        cache_policy_id=managed("list-cache-policies", "CachePolicyList", "CachePolicy", "Managed-CachingDisabled"),
        origin_request_policy_id=managed("list-origin-request-policies", "OriginRequestPolicyList", "OriginRequestPolicy", "Managed-AllViewerExceptHostHeader"),
        response_headers_policy_id=managed("list-response-headers-policies", "ResponseHeadersPolicyList", "ResponseHeadersPolicy", "Managed-SecurityHeadersPolicy"),
        caller_reference=state.setdefault("caller_reference", "woonari-api-" + str(int(time.time()))),
    )
    if not state.get("distribution_id"):
        existing = aws("cloudfront", "list-distributions").get("DistributionList", {}).get("Items", [])
        if any(DOMAIN in v.get("Aliases", {}).get("Items", []) for v in existing):
            raise DeploymentError("기존 API 배포를 자동 인수하지 않습니다. 배포 상태를 확인하세요.")
        result = aws("cloudfront", "create-distribution", "--distribution-config", config_file("api-distribution.json", configuration))["Distribution"]
        state.update(distribution_id=result["Id"], distribution_arn=result["ARN"], distribution_domain=result["DomainName"])
        save(state)
        aws("cloudfront", "tag-resource", "--resource", result["ARN"], "--tags", config_file("api-distribution-tags.json", {
            "Items": [{"Key": "Project", "Value": "woonari"}, {"Key": "Component", "Value": "api"}]}))
    for permission in function_url_permissions(function_arn=state["function_arn"], distribution_arn=state["distribution_arn"]):
        try:
            args = ["--function-name", permission["FunctionName"], "--statement-id", permission["StatementId"],
                    "--action", permission["Action"], "--principal", permission["Principal"], "--source-arn", permission["SourceArn"]]
            if permission.get("FunctionUrlAuthType"):
                args += ["--function-url-auth-type", permission["FunctionUrlAuthType"]]
            if permission.get("InvokedViaFunctionUrl"):
                args += ["--invoked-via-function-url"]
            aws("lambda", "add-permission", *args)
        except DeploymentError as error:
            if "ResourceConflictException" not in str(error):
                raise
            policy = json.loads(aws("lambda", "get-policy", "--function-name", FUNCTION)["Policy"])
            verify_function_permission_conflict(policy, permission)
    changes = [{"Action": "UPSERT", "ResourceRecordSet": {"Name": DOMAIN, "Type": kind,
                "AliasTarget": {"HostedZoneId": "Z2FDTNDATAQYW2", "DNSName": state["distribution_domain"], "EvaluateTargetHealth": False}}}
               for kind in ("A", "AAAA")]
    aws("route53", "change-resource-record-sets", "--hosted-zone-id", state["hosted_zone_id"],
        "--change-batch", config_file("api-domain.json", {"Changes": changes}))
    print("api.woonari.com HTTPS 라우팅 설정 완료", flush=True)


def deploy():
    state = read_state()
    if aws("sts", "get-caller-identity")["Account"] != state["account_id"]:
        raise DeploymentError("전용 AWS 계정이 일치하지 않습니다.")
    # Fail before uploads or infrastructure writes while OAuth prerequisites
    # are pending. A gated API must never be deployed with authentication off.
    lambda_environment(state)
    ensure_network(state)
    ensure_certificate(state)
    ensure_role(state)
    from api_quota_migrate import migrate_quota
    migrate_quota(state)
    upload_package(state)
    ensure_function(state)
    ensure_distribution(state)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("deploy", "status"))
    arguments = parser.parse_args()
    try:
        if arguments.action == "deploy":
            deploy()
        else:
            state = read_state()
            public = {k: state[k] for k in ("domain", "region", "function_arn", "distribution_id", "distribution_domain", "artifact_sha256") if k in state}
            if state.get("function_arn"):
                public["lambda"] = aws("lambda", "get-function-configuration", "--function-name", FUNCTION)
            if state.get("distribution_id"):
                public["cloudfront_status"] = aws("cloudfront", "get-distribution", "--id", state["distribution_id"])["Distribution"]["Status"]
            print(json.dumps(public, ensure_ascii=False, indent=2))
        return 0
    except (DeploymentError, RuntimeError) as error:
        print(str(error), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
