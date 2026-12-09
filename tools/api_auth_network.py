"""CR-041 / T-070: deterministic network plan only; never calls AWS or changes resources.

Read an infrastructure-only snapshot and print a reviewable JSON plan. No credentials,
application settings, OAuth secrets, subprocesses, SDK clients or apply command are used.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from copy import deepcopy
from dataclasses import asdict, dataclass
from decimal import Decimal, InvalidOperation
from ipaddress import IPv4Network, ip_network
from pathlib import Path
from typing import Any

ACCOUNT_ID = "755642981869"
REGION = "ap-southeast-2"
VPC_ID = "vpc-0661ff97566281032"
VPC_CIDR = "10.0.0.0/16"
FUNCTION_NAME = "woonari-api"
LAMBDA_SECURITY_GROUP = "sg-0257111bc3546b35c"
DEFAULT_PRIVATE_CIDRS = ("10.0.48.0/24", "10.0.49.0/24")
SCHEMA = "woonari-api-auth-network-plan-v1"
SOURCES = {
    "lambda_internet": "https://docs.aws.amazon.com/lambda/latest/dg/configuration-vpc-internet.html",
    "gateway_routes": "https://docs.aws.amazon.com/vpc/latest/privatelink/gateway-endpoints.html",
    "pricing": "https://aws.amazon.com/vpc/pricing/",
}


class PlanError(ValueError):
    """Snapshot drift, unsafe scope or invalid cost input requires a new review."""


def _decimal(value: Any, *, optional: bool = False) -> Decimal | None:
    if optional and value is None:
        return None
    if isinstance(value, bool):
        raise PlanError("Cost values must be finite nonnegative decimals.")
    try:
        result = Decimal(str(value))
    except (InvalidOperation, TypeError, ValueError) as exc:
        raise PlanError("Cost values must be finite nonnegative decimals.") from exc
    if not result.is_finite() or result < 0:
        raise PlanError("Cost values must be finite nonnegative decimals.")
    return result


@dataclass(frozen=True)
class CostInputs:
    """Supply current Sydney USD rates; no price is guessed or fetched by this tool."""

    hours: str = "730"
    nat_gb: str = "0"
    cross_az_billed_gb: str = "0"
    internet_egress_gb: str = "0"
    nat_hourly_usd: str | None = None
    nat_processing_per_gb_usd: str | None = None
    public_ipv4_hourly_usd: str | None = None
    cross_az_per_gb_usd: str | None = None
    internet_egress_per_gb_usd: str | None = None


def estimate_cost(inputs: CostInputs) -> dict:
    values = asdict(inputs)
    parsed = {key: _decimal(value, optional=key.endswith("usd")) for key, value in values.items()}
    values = {key: str(value) if value is not None else None for key, value in parsed.items()}
    if parsed["hours"] <= 0:
        raise PlanError("Cost projection hours must be positive.")
    rates = [key for key in parsed if key.endswith("usd")]
    missing = [key for key in rates if parsed[key] is None]
    fixed = None
    if parsed["nat_hourly_usd"] is not None and parsed["public_ipv4_hourly_usd"] is not None:
        fixed = parsed["hours"] * (parsed["nat_hourly_usd"] + parsed["public_ipv4_hourly_usd"])
    total = None
    if not missing:
        total = (
            fixed
            + parsed["nat_gb"] * parsed["nat_processing_per_gb_usd"]
            + parsed["cross_az_billed_gb"] * parsed["cross_az_per_gb_usd"]
            + parsed["internet_egress_gb"] * parsed["internet_egress_per_gb_usd"]
        )
    return {
        "currency": "USD",
        "priced": not missing,
        "missing_rates": missing,
        "inputs": values,
        "new_nat_count": 1,
        "new_public_ipv4_count": 1,
        "fixed_usd": str(fixed.quantize(Decimal("0.01"))) if fixed is not None else None,
        "estimated_total_usd": str(total.quantize(Decimal("0.01"))) if total is not None else None,
        "formula": "hours*(1*NAT_hourly+1*IPv4_hourly)+NAT_GB*processing+cross_AZ_billed_GB*rate+internet_egress_GB*rate",
        "assumptions": [
            "One zonal public NAT gateway and one Elastic IP incur fixed charges even when no one logs in.",
            "NAT_GB includes processed request and response bytes; cross_AZ_billed_GB is the aggregate billable transfer quantity, not a presumed free allowance.",
            "The second Lambda AZ uses the first AZ's NAT; cross-AZ transfer and single-AZ egress failure exposure remain.",
            "Taxes, exchange rates and existing Lambda/DB/endpoint/log charges are excluded. No S3 or DynamoDB traffic should be routed through NAT in this Region.",
            "Rates and volumes require independent review before cost approval; missing prices are not treated as zero.",
        ],
        "source": SOURCES["pricing"],
    }


def _fingerprint(value: Any) -> str:
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def _network(value: Any) -> IPv4Network:
    try:
        result = ip_network(value, strict=True)
    except (ValueError, TypeError) as exc:
        raise PlanError("A canonical IPv4 CIDR is required.") from exc
    if not isinstance(result, IPv4Network):
        raise PlanError("Only the reviewed IPv4 plan is supported.")
    return result


def _table_for(subnet_id: str, tables: list[dict]) -> dict:
    matches = [
        table
        for table in tables
        if any(item.get("SubnetId") == subnet_id for item in table.get("Associations", []))
    ]
    if not matches:
        matches = [
            table
            for table in tables
            if any(item.get("Main") is True for item in table.get("Associations", []))
        ]
    if len(matches) != 1:
        raise PlanError("Each existing subnet must resolve to one route table.")
    return matches[0]


def _public_gateway(table: dict) -> str | None:
    defaults = [
        route
        for route in table.get("Routes", [])
        if route.get("DestinationCidrBlock") == "0.0.0.0/0"
    ]
    if len(defaults) == 1 and defaults[0].get("State") == "active":
        target = defaults[0].get("GatewayId", "")
        if target.startswith("igw-"):
            return target
    return None


def _supports_https(group: dict) -> bool:
    for rule in group.get("IpPermissionsEgress", []):
        internet = any(item.get("CidrIp") == "0.0.0.0/0" for item in rule.get("IpRanges", []))
        if internet and (
            rule.get("IpProtocol") == "-1"
            or rule.get("IpProtocol") in {"tcp", "6"}
            and rule.get("FromPort", 65536) <= 443 <= rule.get("ToPort", -1)
        ):
            return True
    return False


def build_plan(
    snapshot: dict,
    *,
    private_cidrs=DEFAULT_PRIVATE_CIDRS,
    public_subnet_id: str | None = None,
    costs: CostInputs | None = None,
) -> dict:
    """Return a declarative plan with unresolved refs; never execute its API operations."""
    if not isinstance(snapshot, dict) or any(
        snapshot.get(key) != value
        for key, value in {
            "account_id": ACCOUNT_ID,
            "region": REGION,
            "vpc_id": VPC_ID,
        }.items()
    ):
        raise PlanError("Account, Sydney region and VPC must match the reviewed Woonari pins.")
    subnets = snapshot.get("subnets", [])
    tables = snapshot.get("route_tables", [])
    endpoints = snapshot.get("endpoints", [])
    if any(
        not isinstance(values, list)
        or not values
        or not all(isinstance(item, dict) for item in values)
        for values in [subnets, tables, endpoints]
    ):
        raise PlanError("A complete subnet/route-table/endpoint inventory is required.")
    for resource in [*subnets, *tables, *endpoints]:
        if resource.get("VpcId") != VPC_ID or resource.get("OwnerId") != ACCOUNT_ID:
            raise PlanError("A snapshot resource belongs to another account or VPC.")
    if len({item.get("SubnetId") for item in subnets}) != len(subnets):
        raise PlanError("Duplicate subnet IDs are unsafe.")
    local_cidrs = {
        _network(route["DestinationCidrBlock"])
        for table in tables
        for route in table.get("Routes", [])
        if route.get("GatewayId") == "local" and "DestinationCidrBlock" in route
    }
    if local_cidrs != {_network(VPC_CIDR)}:
        raise PlanError("The reviewed VPC IPv4 CIDR must be proven by the local routes.")
    old_ids = snapshot.get("lambda_subnet_ids", [])
    lookup = {item["SubnetId"]: item for item in subnets}
    if (
        not isinstance(old_ids, list)
        or len(old_ids) != 2
        or len(set(old_ids)) != 2
        or any(item not in lookup for item in old_ids)
    ):
        raise PlanError("Exactly two existing Lambda subnets must be recorded.")
    old = [lookup[item] for item in old_ids]
    if len({item.get("AvailabilityZone") for item in old}) != 2:
        raise PlanError("Existing Lambda subnets must span two Sydney availability zones.")
    for item in old:
        if item.get("State") != "available" or item.get("MapPublicIpOnLaunch") is not False:
            raise PlanError("The original Lambda subnets must remain private and available.")
        if not item.get("AvailabilityZone", "").startswith(REGION):
            raise PlanError("Lambda availability zones must remain in Sydney.")
        routes = _table_for(item["SubnetId"], tables).get("Routes", [])
        if any(
            route.get("DestinationCidrBlock") == "0.0.0.0/0"
            or route.get("DestinationIpv6CidrBlock") == "::/0"
            for route in routes
        ):
            raise PlanError(
                "The original no-default-route assumption changed; re-review the scope."
            )
    if any(item.get("State") != "deleted" for item in snapshot.get("nat_gateways", [])):
        raise PlanError("An existing NAT gateway changes the reviewed inventory and cost scope.")
    if not isinstance(private_cidrs, (list, tuple)):
        raise PlanError("Choose exactly two explicit private subnet CIDRs.")
    proposed = tuple(_network(value) for value in private_cidrs)
    if len(proposed) != 2 or any(
        item.prefixlen != 24 or not item.subnet_of(_network(VPC_CIDR)) for item in proposed
    ):
        raise PlanError("Choose two reviewed /24 subnets within the existing VPC CIDR.")
    existing = [_network(item["CidrBlock"]) for item in subnets]
    if proposed[0].overlaps(proposed[1]) or any(
        new.overlaps(used) for new in proposed for used in existing
    ):
        raise PlanError("The proposed private CIDRs overlap existing or proposed subnets.")
    public = [
        item
        for item in subnets
        if item.get("State") == "available"
        and item.get("AvailableIpAddressCount", 0) > 0
        and _public_gateway(_table_for(item["SubnetId"], tables))
    ]
    if public_subnet_id is None:
        public = [
            item for item in public if item.get("AvailabilityZone") == old[0]["AvailabilityZone"]
        ]
    else:
        public = [item for item in public if item["SubnetId"] == public_subnet_id]
    if len(public) != 1:
        raise PlanError("Choose one existing public subnet with an active IGW default route.")
    public = public[0]
    group = snapshot.get("lambda_security_group", {})
    if (
        group.get("GroupId") != LAMBDA_SECURITY_GROUP
        or group.get("VpcId") != VPC_ID
        or group.get("OwnerId") != ACCOUNT_ID
        or not _supports_https(group)
    ):
        raise PlanError("The same Lambda security group must already permit outbound HTTPS.")
    gateways = []
    for service in ["s3", "dynamodb"]:
        found = [
            item
            for item in endpoints
            if item.get("ServiceName") == f"com.amazonaws.{REGION}.{service}"
            and item.get("VpcEndpointType") == "Gateway"
            and item.get("State") == "available"
        ]
        if len(found) != 1 or not found[0].get("RouteTableIds"):
            raise PlanError("Both existing S3 and DynamoDB gateway endpoints are required.")
        gateways.append(found[0])
    bedrock = [
        item
        for item in endpoints
        if item.get("ServiceName")
        in {f"com.amazonaws.{REGION}.bedrock", f"com.amazonaws.{REGION}.bedrock-runtime"}
    ]
    if len(bedrock) != 2 or any(
        item.get("VpcEndpointType") != "Interface"
        or item.get("State") != "available"
        or item.get("PrivateDnsEnabled") is not True
        for item in bedrock
    ):
        raise PlanError(
            "Both existing Bedrock private-DNS interface endpoints must remain available."
        )

    new_subnets = [
        {
            "ref": f"private_{index}",
            "cidr": str(cidr),
            "availability_zone": old[index]["AvailabilityZone"],
            "map_public_ip_on_launch": False,
        }
        for index, cidr in enumerate(proposed)
    ]
    new_tables = [
        {
            "ref": f"route_table_{index}",
            "subnet_ref": item["ref"],
            "default_route": {"destination": "0.0.0.0/0", "nat_ref": "nat_gateway"},
        }
        for index, item in enumerate(new_subnets)
    ]
    refs = [f"${{{item['ref']}.id}}" for item in new_tables]
    subnet_refs = [f"${{{item['ref']}.id}}" for item in new_subnets]
    operations = [
        {"id": "allocate_eip", "api": "ec2:AllocateAddress", "parameters": {"Domain": "vpc"}},
        {
            "id": "create_private_subnets",
            "api": "ec2:CreateSubnet",
            "each": new_subnets,
            "parameters": {"VpcId": VPC_ID},
            "postcondition": "MapPublicIpOnLaunch=false; no public IPv4 or IPv6 assignment",
        },
        {
            "id": "create_private_route_tables",
            "api": "ec2:CreateRouteTable",
            "each": new_tables,
            "parameters": {"VpcId": VPC_ID},
        },
        {
            "id": "associate_only_new_subnets",
            "api": "ec2:AssociateRouteTable",
            "each": [
                {"SubnetId": subnet_ref, "RouteTableId": table_ref}
                for subnet_ref, table_ref in zip(subnet_refs, refs, strict=True)
            ],
        },
        {
            "id": "create_nat",
            "api": "ec2:CreateNatGateway",
            "parameters": {
                "SubnetId": public["SubnetId"],
                "AllocationId": "${allocate_eip.AllocationId}",
                "ConnectivityType": "public",
            },
            "wait_for": "available before adding private default routes",
        },
        {
            "id": "extend_gateway_associations",
            "api": "ec2:ModifyVpcEndpoint",
            "each": [
                {
                    "VpcEndpointId": item["VpcEndpointId"],
                    "AddRouteTableIds": refs,
                    "preserve_route_table_ids": deepcopy(item["RouteTableIds"]),
                }
                for item in gateways
            ],
        },
        {
            "id": "create_only_new_default_routes",
            "api": "ec2:CreateRoute",
            "each": [
                {
                    "RouteTableId": ref,
                    "DestinationCidrBlock": "0.0.0.0/0",
                    "NatGatewayId": "${create_nat.NatGatewayId}",
                }
                for ref in refs
            ],
        },
        {
            "id": "verify_before_cutover",
            "api": "read-only",
            "checks": [
                "new subnet associations, NAT available, IGW active, S3/DDB routes present, old routes unchanged",
                "DNS/NACL/SG and unchanged DB/Bedrock endpoint reachability prerequisites reviewed",
            ],
        },
        {
            "id": "move_only_woonari_lambda",
            "api": "lambda:UpdateFunctionConfiguration",
            "parameters": {
                "FunctionName": FUNCTION_NAME,
                "RevisionId": "${fresh_function_configuration.RevisionId}",
                "VpcConfig": {
                    "SubnetIds": subnet_refs,
                    "SecurityGroupIds": [LAMBDA_SECURITY_GROUP],
                },
            },
            "wait_for": "LastUpdateStatus=Successful and State=Active",
        },
        {
            "id": "acceptance",
            "api": "read-only",
            "checks": [
                "MySQL health; S3/DDB gateway and Bedrock private DNS still work without model generation",
                "DNS and HTTPS TLS connection to the configured Naver public hosts without app keys or provider tokens",
                "login remains disabled until its separately reviewed application configuration and user login test",
            ],
        },
    ]
    plan = {
        "schema": SCHEMA,
        "mode": "plan-only",
        "executable": False,
        "account_id": ACCOUNT_ID,
        "region": REGION,
        "vpc_id": VPC_ID,
        "snapshot_sha256": _fingerprint(snapshot),
        "inputs": {
            "private_cidrs": [str(item) for item in proposed],
            "public_subnet_id": public["SubnetId"],
        },
        "resources": {
            "new_private_subnets": new_subnets,
            "new_private_route_tables": new_tables,
            "new_nat_gateways": 1,
            "new_elastic_ips": 1,
            "nat_public_subnet_id": public["SubnetId"],
            "nat_availability_zone": public["AvailabilityZone"],
            "existing_internet_gateway_id": _public_gateway(_table_for(public["SubnetId"], tables)),
        },
        "preserve": {
            "original_lambda_subnet_ids": deepcopy(old_ids),
            "lambda_security_group_ids": [LAMBDA_SECURITY_GROUP],
            "route_tables": deepcopy(tables),
            "bedrock_endpoints": deepcopy(bedrock),
            "gateway_original_associations": {
                item["VpcEndpointId"]: deepcopy(item["RouteTableIds"]) for item in gateways
            },
            "unchanged": [
                "DB and its subnet group/security groups",
                "all existing route tables and subnet associations",
                "Bedrock endpoint private DNS, groups and subnets",
                "Lambda role/IAM, code, environment and public front door",
            ],
        },
        "operations": operations,
        "cost": estimate_cost(costs or CostInputs()),
        "preflight_required": [
            "Refresh the inventory and compare snapshot_sha256 before any change; reject unreviewed route/CIDR/account drift.",
            "Confirm VPC DNS support and DNS hostnames; IGW attachment; existing public subnet and new-subnet default NACL HTTPS/return ephemeral traffic.",
            "Confirm current Lambda function ARN/account, original subnet/SG list and RevisionId; confirm existing ENI permissions without altering IAM.",
            "Confirm NAT/EIP/VPC subnet/route-table/endpoint association quotas and current Sydney cost rates; record IDs and Woonari tags only for newly created resources.",
            "This inventory does not prove DNS attributes, NACL behavior, DB ingress rules or IGW attachment state. These remain explicit preconditions, not completed checks.",
        ],
        "rollback": [
            {
                "step": 1,
                "action": "Restore only the Lambda VpcConfig to original_lambda_subnet_ids with the same security group; preserve code/env/IAM and use a fresh RevisionId.",
            },
            {
                "step": 2,
                "action": "Wait for Lambda update success and verified MySQL/DDB/Bedrock health. Wait for new-subnet Lambda Hyperplane ENIs to detach; never force-delete Lambda ENIs.",
            },
            {
                "step": 3,
                "action": "Remove only this plan's new route-table IDs from S3/DDB endpoint associations; preserve original IDs and any unrelated concurrent additions.",
            },
            {
                "step": 4,
                "action": "Delete only default routes created in the two new route tables; no existing routes may be deleted or replaced.",
            },
            {
                "step": 5,
                "action": "Delete only the NAT created by this plan and wait until deleted; release only its recorded EIP after it is unassociated.",
            },
            {
                "step": 6,
                "action": "Disassociate/delete only the new route tables and delete only the two new subnets after confirming no ENIs/other users remain.",
            },
            {
                "step": 7,
                "action": "If creation was partial, clean only recorded resources created by this plan, in dependency order; never select existing resources by name for deletion.",
            },
        ],
        "limitations": [
            "One NAT is an intentional cost/resilience tradeoff, not multi-AZ egress high availability.",
            "This file contains no apply path; a separate explicit approval and implementation are required.",
        ],
        "sources": dict(SOURCES),
    }
    return plan


def validate_plan(plan: dict, snapshot: dict) -> None:
    """Reject changed scope, tampered operations or a stale snapshot before review."""
    try:
        expected = build_plan(
            snapshot,
            private_cidrs=plan["inputs"]["private_cidrs"],
            public_subnet_id=plan["inputs"]["public_subnet_id"],
            costs=CostInputs(**plan["cost"]["inputs"]),
        )
    except (KeyError, TypeError) as exc:
        raise PlanError("The plan shape is invalid.") from exc
    if plan != expected:
        raise PlanError(
            "Plan content or snapshot drift differs from the deterministic reviewed scope."
        )


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot", type=Path, required=True)
    parser.add_argument("--private-cidr", action="append", dest="private_cidrs")
    parser.add_argument("--public-subnet-id")
    for name, field in CostInputs.__dataclass_fields__.items():
        parser.add_argument("--" + name.replace("_", "-"), default=field.default)
    arguments = parser.parse_args(argv)
    try:
        snapshot = json.loads(arguments.snapshot.read_text())
        inputs = CostInputs(
            **{name: getattr(arguments, name) for name in CostInputs.__dataclass_fields__}
        )
        plan = build_plan(
            snapshot,
            private_cidrs=arguments.private_cidrs or DEFAULT_PRIVATE_CIDRS,
            public_subnet_id=arguments.public_subnet_id,
            costs=inputs,
        )
        validate_plan(plan, snapshot)
    except (PlanError, OSError, ValueError) as exc:
        parser.error(str(exc))
    print(json.dumps(plan, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
