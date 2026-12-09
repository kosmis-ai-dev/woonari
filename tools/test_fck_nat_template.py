"""CR-042 / T-071: guard the single-instance NAT and Lambda route boundary."""

import json
from pathlib import Path


def template():
    path = Path(__file__).resolve().parents[1] / "infra/woonari-fck-nat.json"
    return json.loads(path.read_text(encoding="utf-8"))


def test_private_routes_belong_only_to_dedicated_lambda_subnets():
    resources = template()["Resources"]
    routes = {
        key: resource["Properties"]
        for key, resource in resources.items()
        if resource["Type"] == "AWS::EC2::Route"
    }
    assert set(routes) == {"DefaultRouteA", "DefaultRouteB"}
    for zone in ("A", "B"):
        subnet = f"PrivateSubnet{zone}"
        route_table = f"RouteTable{zone}"
        assert resources[subnet]["Properties"]["MapPublicIpOnLaunch"] is False
        assert resources[f"RouteAssociation{zone}"]["Properties"] == {
            "SubnetId": {"Ref": subnet},
            "RouteTableId": {"Ref": route_table},
        }
        assert routes[f"DefaultRoute{zone}"]["RouteTableId"] == {"Ref": route_table}
        assert routes[f"DefaultRoute{zone}"]["NetworkInterfaceId"] == {"Ref": "NatInterface"}


def test_replacement_reuses_one_interface_and_public_address_with_no_os_bootstrap():
    resources = template()["Resources"]
    group = resources["NatAutoScalingGroup"]["Properties"]
    launch = resources["NatLaunchTemplate"]["Properties"]["LaunchTemplateData"]
    assert group["AvailabilityZones"] == [{"Ref": "AvailabilityZoneA"}]
    assert "VPCZoneIdentifier" not in group
    assert group["MinSize"] == group["MaxSize"] == group["DesiredCapacity"] == "1"
    assert launch["InstanceType"] == "t4g.micro"
    assert group["InstanceMaintenancePolicy"]["MaxHealthyPercentage"] == 100
    assert resources["NatAutoScalingGroup"]["DependsOn"] == "NatAddressAssociation"
    assert resources["NatInterface"]["Properties"]["SourceDestCheck"] is False
    assert resources["NatAddressAssociation"]["Properties"]["NetworkInterfaceId"] == {"Ref": "NatInterface"}
    assert launch["NetworkInterfaces"] == [
        {"DeviceIndex": 0, "DeleteOnTermination": False, "NetworkInterfaceId": {"Ref": "NatInterface"}},
    ]
    assert "UserData" not in launch


def test_nat_security_group_allows_forwarding_from_only_lambda_on_https():
    group = template()["Resources"]["NatSecurityGroup"]["Properties"]
    ingress = group["SecurityGroupIngress"]
    assert {rule["CidrIp"]["Ref"] for rule in ingress} == {"PrivateCidrA", "PrivateCidrB"}
    assert len(ingress) == 2
    for rule in ingress + group["SecurityGroupEgress"]:
        assert (rule["IpProtocol"], rule["FromPort"], rule["ToPort"]) == ("tcp", 443, 443)
