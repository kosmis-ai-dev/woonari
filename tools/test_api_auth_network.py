"""CR-041 / T-070: offline network plan and scope checks with synthetic inventory."""

import json
from copy import deepcopy
from decimal import Decimal

import api_auth_network as network
import pytest


def snapshot():
    def resource(**values):
        return {"OwnerId": network.ACCOUNT_ID, "VpcId": network.VPC_ID, **values}

    local = {"DestinationCidrBlock": network.VPC_CIDR, "GatewayId": "local", "State": "active"}
    return {
        "account_id": network.ACCOUNT_ID,
        "region": network.REGION,
        "vpc_id": network.VPC_ID,
        "lambda_subnet_ids": ["subnet-private-a", "subnet-private-b"],
        "subnets": [
            resource(
                SubnetId=name,
                CidrBlock=cidr,
                AvailabilityZone=zone,
                State="available",
                MapPublicIpOnLaunch=public,
                AvailableIpAddressCount=200,
            )
            for name, cidr, zone, public in [
                ("subnet-public-a", "10.0.0.0/20", "ap-southeast-2a", True),
                ("subnet-public-b", "10.0.16.0/20", "ap-southeast-2b", True),
                ("subnet-private-a", "10.0.32.0/20", "ap-southeast-2a", False),
                ("subnet-private-b", "10.0.64.0/20", "ap-southeast-2b", False),
            ]
        ],
        "route_tables": [
            resource(
                RouteTableId="rtb-public",
                Associations=[{"SubnetId": "subnet-public-a"}, {"SubnetId": "subnet-public-b"}],
                Routes=[
                    local,
                    {
                        "DestinationCidrBlock": "0.0.0.0/0",
                        "GatewayId": "igw-test",
                        "State": "active",
                    },
                ],
            ),
            resource(RouteTableId="rtb-main", Associations=[{"Main": True}], Routes=[local]),
            resource(
                RouteTableId="rtb-shared-private",
                Associations=[{"SubnetId": "subnet-private-a"}, {"SubnetId": "subnet-private-b"}],
                Routes=[
                    local,
                    {"DestinationPrefixListId": "pl-s3", "GatewayId": "vpce-s3", "State": "active"},
                    {
                        "DestinationPrefixListId": "pl-ddb",
                        "GatewayId": "vpce-ddb",
                        "State": "active",
                    },
                ],
            ),
        ],
        "nat_gateways": [],
        "endpoints": [
            resource(
                VpcEndpointId=f"vpce-{service}",
                VpcEndpointType=kind,
                ServiceName=f"com.amazonaws.{network.REGION}.{service}",
                State="available",
                PrivateDnsEnabled=kind == "Interface",
                RouteTableIds=["rtb-shared-private"] if kind == "Gateway" else [],
                SubnetIds=["subnet-private-a"] if kind == "Interface" else [],
                Groups=[],
            )
            for service, kind in [
                ("s3", "Gateway"),
                ("dynamodb", "Gateway"),
                ("bedrock", "Interface"),
                ("bedrock-runtime", "Interface"),
            ]
        ],
        "lambda_security_group": resource(
            GroupId=network.LAMBDA_SECURITY_GROUP,
            IpPermissionsEgress=[{"IpProtocol": "-1", "IpRanges": [{"CidrIp": "0.0.0.0/0"}]}],
        ),
    }


def test_plan_adds_only_dedicated_private_resources_and_preserves_original_inventory():
    original = snapshot()
    before = deepcopy(original)
    plan = network.build_plan(original)
    assert original == before
    assert plan["mode"] == "plan-only" and plan["executable"] is False
    assert plan["resources"]["new_nat_gateways"] == plan["resources"]["new_elastic_ips"] == 1
    assert [item["cidr"] for item in plan["resources"]["new_private_subnets"]] == [
        "10.0.48.0/24",
        "10.0.49.0/24",
    ]
    assert [item["availability_zone"] for item in plan["resources"]["new_private_subnets"]] == [
        "ap-southeast-2a",
        "ap-southeast-2b",
    ]
    assert all(
        item["map_public_ip_on_launch"] is False
        for item in plan["resources"]["new_private_subnets"]
    )
    assert plan["resources"]["nat_public_subnet_id"] == "subnet-public-a"
    assert plan["preserve"]["route_tables"] == original["route_tables"]
    assert plan["preserve"]["bedrock_endpoints"] == original["endpoints"][2:]
    update = next(
        item for item in plan["operations"] if item["api"] == "lambda:UpdateFunctionConfiguration"
    )
    assert set(update["parameters"]) == {"FunctionName", "RevisionId", "VpcConfig"}
    assert update["parameters"]["VpcConfig"]["SecurityGroupIds"] == [network.LAMBDA_SECURITY_GROUP]
    assert "Environment" not in update["parameters"] and "Role" not in update["parameters"]
    network.validate_plan(plan, original)
    network.validate_plan(json.loads(json.dumps(plan)), original)


def test_existing_endpoint_associations_are_extended_and_never_replaced():
    original = snapshot()
    original["endpoints"][0]["RouteTableIds"].append("rtb-another-consumer")
    plan = network.build_plan(original)
    extend = next(item for item in plan["operations"] if item["api"] == "ec2:ModifyVpcEndpoint")
    assert len(extend["each"]) == 2
    assert extend["each"][0]["preserve_route_table_ids"] == [
        "rtb-shared-private",
        "rtb-another-consumer",
    ]
    assert all(
        len(item["AddRouteTableIds"]) == 2 and "RemoveRouteTableIds" not in item
        for item in extend["each"]
    )
    new_routes = next(item for item in plan["operations"] if item["api"] == "ec2:CreateRoute")
    assert all(item["RouteTableId"].startswith("${route_table_") for item in new_routes["each"])
    assert not any(
        item["api"] in {"ec2:ReplaceRoute", "ec2:DeleteRoute", "ec2:ReplaceRouteTableAssociation"}
        for item in plan["operations"]
    )


@pytest.mark.parametrize(
    "key,value",
    [
        ("account_id", "999988887777"),
        ("account_id", network.ACCOUNT_ID + "\n"),
        ("region", "us-east-1"),
        ("vpc_id", "vpc-other"),
    ],
)
def test_plan_refuses_other_account_region_or_vpc(key, value):
    original = snapshot()
    original[key] = value
    with pytest.raises(network.PlanError):
        network.build_plan(original)


@pytest.mark.parametrize(
    "cidrs",
    [
        ["10.0.32.0/24", "10.0.49.0/24"],
        ["10.0.48.0/24", "10.0.48.0/24"],
        ["10.0.48.1/24", "10.0.49.0/24"],
        ["10.1.48.0/24", "10.0.49.0/24"],
        ["10.0.48.0/23", "10.0.50.0/24"],
        ["2001:db8::/64", "10.0.49.0/24"],
        ["10.0.48.0/24"],
        None,
        "10.0.48.0/24",
    ],
)
def test_plan_refuses_cidr_overlap_noncanonical_or_unreviewed_scope(cidrs):
    with pytest.raises(network.PlanError):
        network.build_plan(snapshot(), private_cidrs=cidrs)


@pytest.mark.parametrize(
    "change",
    [
        lambda data: data["route_tables"][2]["Routes"].append(
            {"DestinationCidrBlock": "0.0.0.0/0", "NatGatewayId": "nat-unreviewed"}
        ),
        lambda data: data["route_tables"][0]["Routes"][1].update(State="blackhole"),
        lambda data: data["subnets"][0].update(VpcId="vpc-other"),
        lambda data: data["lambda_security_group"].update(GroupId="sg-other"),
        lambda data: data["lambda_security_group"].update(IpPermissionsEgress=[]),
        lambda data: data["endpoints"][0].update(State="pending"),
        lambda data: data["endpoints"][2].update(PrivateDnsEnabled=False),
        lambda data: data["nat_gateways"].append({"NatGatewayId": "nat-new", "State": "available"}),
        lambda data: data["lambda_subnet_ids"].pop(),
        lambda data: data["subnets"][3].update(AvailabilityZone="ap-southeast-2a"),
        lambda data: data["route_tables"][1]["Routes"][0].update(
            DestinationCidrBlock="10.1.0.0/16"
        ),
    ],
)
def test_inventory_drift_requires_a_new_review(change):
    original = deepcopy(snapshot())
    change(original)
    with pytest.raises(network.PlanError):
        network.build_plan(original)


def test_an_explicit_other_public_subnet_is_permitted_but_private_or_unknown_is_not():
    assert (
        network.build_plan(snapshot(), public_subnet_id="subnet-public-b")["resources"][
            "nat_availability_zone"
        ]
        == "ap-southeast-2b"
    )
    for value in ["subnet-private-a", "subnet-unknown", "subnet-public-a\n"]:
        with pytest.raises(network.PlanError):
            network.build_plan(snapshot(), public_subnet_id=value)


def test_costs_use_explicit_rates_and_include_nat_ip_processing_and_cross_az():
    # Transfer rates are synthetic arithmetic fixtures, not a live quote.
    costs = network.CostInputs(
        nat_hourly_usd="0.059",
        nat_processing_per_gb_usd="0.059",
        public_ipv4_hourly_usd="0.005",
        cross_az_per_gb_usd="0.01",
        internet_egress_per_gb_usd="0.09",
        nat_gb="10",
        cross_az_billed_gb="2",
        internet_egress_gb="1",
    )
    result = network.estimate_cost(costs)
    assert result["fixed_usd"] == "46.72" and result["estimated_total_usd"] == "47.42"
    assert result["priced"] and not result["missing_rates"]
    assert network.build_plan(snapshot(), costs=costs)["cost"] == result
    assert network.estimate_cost(network.CostInputs())["estimated_total_usd"] is None
    assert (
        network.estimate_cost(network.CostInputs(hours=Decimal(730)))["inputs"]["hours"] == "730"
    )


@pytest.mark.parametrize("value", ["NaN", "Infinity", "-1", True, "bad"])
def test_costs_never_accept_nonfinite_negative_or_boolean_prices(value):
    with pytest.raises(network.PlanError):
        network.estimate_cost(network.CostInputs(nat_hourly_usd=value))


def test_validation_rejects_tampering_and_snapshot_changes():
    original = snapshot()
    plan = network.build_plan(original)
    plan["operations"][0]["api"] = "ec2:DeleteVpc"
    with pytest.raises(network.PlanError):
        network.validate_plan(plan, original)
    plan = network.build_plan(original)
    changed = deepcopy(original)
    changed["route_tables"][1]["Routes"].append(
        {"DestinationCidrBlock": "192.0.2.0/24", "GatewayId": "vgw-test"}
    )
    with pytest.raises(network.PlanError):
        network.validate_plan(plan, changed)


def test_rollback_restores_lambda_first_then_waits_before_nat_and_ip_cleanup():
    plan = network.build_plan(snapshot())
    actions = [item["action"] for item in plan["rollback"]]
    assert "Lambda VpcConfig" in actions[0] and "original_lambda_subnet_ids" in actions[0]
    assert "ENIs" in actions[1] and "never force-delete" in actions[1]
    assert "new route-table IDs" in actions[2] and "preserve original IDs" in actions[2]
    assert "wait until deleted" in actions[4] and "unassociated" in actions[4]
    assert any("single-AZ" in item for item in plan["cost"]["assumptions"])
    assert any("NACL" in item for item in plan["preflight_required"])


def test_cli_only_prints_a_plan_and_does_not_offer_apply(tmp_path, capsys):
    path = tmp_path / "snapshot.json"
    path.write_text(json.dumps(snapshot()))
    assert network.main(["--snapshot", str(path)]) == 0
    assert json.loads(capsys.readouterr().out)["executable"] is False
    with pytest.raises(SystemExit):
        network.main(["--snapshot", str(path), "--apply"])
