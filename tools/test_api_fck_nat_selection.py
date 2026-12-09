"""CR-042 / T-071: deployment must retain the verified Woonari NAT routes."""

import sys
from ipaddress import IPv4Network
from types import SimpleNamespace

import api_deploy as deploy
import pytest

ACCOUNT = "111122223333"
VPC = "vpc-00000001"
OLD_SUBNET = "subnet-00000001"
OLD_TABLE = "rtb-00000001"
SUBNETS = ["subnet-00000002", "subnet-00000003"]
TABLES = ["rtb-00000002", "rtb-00000003"]
ENI = "eni-00000001"
ENDPOINTS = {"s3": "vpce-00000001", "dynamodb": "vpce-00000002",
             "bedrock": "vpce-00000003", "bedrock-runtime": "vpce-00000004"}
LAMBDA_GROUP = "sg-00000001"
BEDROCK_GROUP = "sg-00000002"
DB_GROUP = "sg-00000003"
VPC_NETWORK = IPv4Network("10.20.0.0/16")
IPV4_DEFAULT = IPv4Network((0, 0))


def owned(**values):
    return dict(values, OwnerId=ACCOUNT, VpcId=VPC, Tags=[
        {"Key": "Project", "Value": "woonari"}, {"Key": "Component", "Value": "fck-nat"},
    ])


@pytest.fixture
def inventory():
    state = {
        "account_id": ACCOUNT, "vpc_id": VPC, "db_security_group_ids": [DB_GROUP],
        "lambda_security_group_id": LAMBDA_GROUP, "endpoint_security_group_id": BEDROCK_GROUP,
        "vpc_endpoint_ids": ENDPOINTS.copy(), "subnet_ids": [OLD_SUBNET],
        "private_route_table_ids": [OLD_TABLE],
        "fck_nat": {"subnet_ids": SUBNETS.copy(), "route_table_ids": TABLES.copy(),
                    "network_interface_id": ENI,
                    "bedrock_subnet_ids": {s: [OLD_SUBNET] for s in deploy.BEDROCK_SERVICES}},
    }
    subnets = [owned(SubnetId=identifier, AvailabilityZone=f"ap-southeast-2{zone}", State="available",
                     MapPublicIpOnLaunch=False, CidrBlock=f"10.20.{index}.0/24")
               for index, (identifier, zone) in enumerate(zip(SUBNETS, ("a", "b"), strict=True), start=2)]
    local = {"DestinationCidrBlock": str(VPC_NETWORK), "GatewayId": "local", "State": "active"}
    tables = [owned(RouteTableId=table, Associations=[{
        "SubnetId": subnet, "Main": False, "AssociationState": {"State": "associated"},
    }], Routes=[local.copy(), {"DestinationCidrBlock": str(IPV4_DEFAULT), "NetworkInterfaceId": ENI, "State": "active"},
                *({"DestinationPrefixListId": f"pl-0000000{index}", "GatewayId": ENDPOINTS[service], "State": "active"}
                  for index, service in enumerate(deploy.GATEWAY_SERVICES, start=1))])
              for subnet, table in zip(SUBNETS, TABLES, strict=True)]
    # Existing route-less network remains present and is never selected in fck-nat mode.
    subnets.append(owned(SubnetId=OLD_SUBNET, AvailabilityZone="ap-southeast-2a", State="available",
                         MapPublicIpOnLaunch=False, CidrBlock=str(IPv4Network("10.20.1.0/24"))))
    tables.append(owned(RouteTableId=OLD_TABLE, Associations=[{"SubnetId": OLD_SUBNET}], Routes=[local.copy()]))
    endpoints = []
    for service, identifier in ENDPOINTS.items():
        common = {"VpcEndpointId": identifier, "VpcId": VPC, "OwnerId": ACCOUNT, "State": "available",
                  "ServiceName": f"com.amazonaws.ap-southeast-2.{service}"}
        if service in deploy.GATEWAY_SERVICES:
            endpoints.append(dict(common, VpcEndpointType="Gateway", RouteTableIds=[OLD_TABLE, *TABLES]))
        else:
            endpoints.append(dict(common, VpcEndpointType="Interface", PrivateDnsEnabled=True,
                                  SubnetIds=[OLD_SUBNET], Groups=[{"GroupId": BEDROCK_GROUP}]))
    interface = owned(NetworkInterfaceId=ENI, Status="in-use", SourceDestCheck=False,
                      Attachment={"Status": "attached"}, SubnetId="subnet-00000004", AvailabilityZone="ap-southeast-2a")
    return state, subnets, tables, endpoints, interface


@pytest.fixture
def read_only_aws(monkeypatch, inventory):
    _, subnets, tables, endpoints, interface = inventory
    response = {
        ("rds", "describe-db-instances"): {"DBInstances": [
            {"Endpoint": {"Address": "woonari-fixture.invalid"}, "DBSubnetGroup": {"VpcId": VPC},
             "VpcSecurityGroups": [{"VpcSecurityGroupId": DB_GROUP}]},
        ]},
        ("ec2", "describe-subnets"): {"Subnets": subnets},
        ("ec2", "describe-route-tables"): {"RouteTables": tables},
        ("ec2", "describe-network-interfaces"): {"NetworkInterfaces": [interface]},
        ("ec2", "describe-vpc-endpoints"): {"VpcEndpoints": endpoints},
    }
    called = []

    def aws(service, action, *_args):
        called.append((service, action))
        return response[service, action]

    monkeypatch.setattr(deploy, "aws", aws)
    return called


def test_ensure_network_uses_verified_private_pairs_and_preserves_existing_endpoints(
    monkeypatch, inventory, read_only_aws,
):
    state, *_ = inventory
    monkeypatch.setitem(sys.modules, "app.config", SimpleNamespace(
        get_settings=lambda: SimpleNamespace(woonari_db_host="woonari-fixture.invalid"),
    ))
    saved = []
    monkeypatch.setattr(deploy, "save", lambda state: saved.append(state.copy()))
    deploy.ensure_network(state)
    assert state["subnet_ids"] == SUBNETS and state["private_route_table_ids"] == TABLES
    assert state["vpc_endpoint_ids"] == ENDPOINTS
    assert state["fck_nat"]["bedrock_subnet_ids"] == {s: [OLD_SUBNET] for s in deploy.BEDROCK_SERVICES}
    assert saved == [state]
    assert ("ec2", "describe-network-interfaces") in read_only_aws


@pytest.mark.parametrize(("target", "update"), [
    ("nat", {"subnet_ids": [SUBNETS[0], SUBNETS[0]]}),
    ("nat", {"route_table_ids": TABLES[::-1]}),
    ("subnet", {"MapPublicIpOnLaunch": True}),
    ("subnet", {"AvailabilityZone": "ap-southeast-2b"}),
    ("table", {"Associations": [{"SubnetId": SUBNETS[0]}, {"SubnetId": OLD_SUBNET}]}),
    ("local", {"GatewayId": "igw-00000001"}),
    ("default", {"State": "blackhole"}),
    ("default", {"NetworkInterfaceId": "eni-00000009"}),
    ("network-interface", {"SourceDestCheck": True}),
    ("network-interface", {"OwnerId": "000000000000"}),
    ("gateway", {"RouteTableIds": [OLD_TABLE, TABLES[0]]}),
    ("gateway-route", {"State": "blackhole"}),
    ("bedrock", {"SubnetIds": SUBNETS}),
    ("bedrock", {"PrivateDnsEnabled": False}),
    ("bedrock", {"State": "pending"}),
])
def test_fck_nat_route_or_endpoint_drift_fails_closed(inventory, read_only_aws, target, update):
    state, subnets, tables, endpoints, interface = inventory
    resources = {"nat": state["fck_nat"], "subnet": subnets[0], "table": tables[0],
                 "local": tables[0]["Routes"][0], "default": tables[0]["Routes"][1],
                 "gateway-route": tables[0]["Routes"][2], "network-interface": interface,
                 "gateway": endpoints[0], "bedrock": endpoints[2]}
    resources[target].update(update)
    with pytest.raises(deploy.DeploymentError):
        deploy.validate_fck_nat_network(state)


def test_ensure_network_rejects_different_database_vpc_without_overwriting_state(monkeypatch, inventory, read_only_aws):
    state, *_ = inventory
    state["vpc_id"] = "vpc-00000002"
    monkeypatch.setitem(sys.modules, "app.config", SimpleNamespace(
        get_settings=lambda: SimpleNamespace(woonari_db_host="woonari-fixture.invalid"),
    ))
    monkeypatch.setattr(deploy, "save", lambda _state: pytest.fail("drift must not be persisted"))
    with pytest.raises(deploy.DeploymentError, match="기존 DB VPC"):
        deploy.ensure_network(state)
    assert state["vpc_id"] == "vpc-00000002"
    assert read_only_aws == [("rds", "describe-db-instances")]
