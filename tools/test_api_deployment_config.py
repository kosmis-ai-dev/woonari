"""CR-028 / T-048: pure API infrastructure boundaries, no cloud calls."""

import json

import api_deployment_config as config
import pytest

ACCOUNT = "111122223333"
REGION = "ap-southeast-2"
FUNCTION_NAME = "woonari-api"
FUNCTION_ARN = f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:{FUNCTION_NAME}"
FUNCTION_URL = "https://abcdefghijklmnopqrstuvwxyz.lambda-url.ap-southeast-2.on.aws/"
CERTIFICATE_ARN = f"arn:aws:acm:us-east-1:{ACCOUNT}:certificate/00000000-1111-2222-3333-444444444444"
DISTRIBUTION_ARN = f"arn:aws:cloudfront::{ACCOUNT}:distribution/EUNIT123456789"
POLICY = "00000000-1111-2222-3333-444444444444"


def distribution(**changes):
    values = {
        "account": ACCOUNT, "region": REGION, "function_arn": FUNCTION_ARN,
        "function_url": FUNCTION_URL, "certificate_arn": CERTIFICATE_ARN,
        "oac_id": "EUNIT123456789", "cache_policy_id": POLICY,
        "origin_request_policy_id": POLICY, "response_headers_policy_id": POLICY,
        "caller_reference": "woonari-api-unit-20261205"
    }
    return config.api_distribution_config(**(values | changes))


def test_api_origin_is_iam_signed_lambda_with_no_static_website_or_api_gateway():
    result = distribution()
    assert result["Aliases"] == {"Quantity": 1, "Items": ["api.woonari.com"]}
    assert result["DefaultRootObject"] == ""
    assert result["Origins"]["Quantity"] == 1
    origin = result["Origins"]["Items"][0]
    assert origin["DomainName"] == FUNCTION_URL.removeprefix("https://").rstrip("/")
    assert origin["OriginAccessControlId"] == "EUNIT123456789"
    assert "S3OriginConfig" not in origin and "OriginCustomHeaders" not in origin
    assert origin["ConnectionAttempts"] == 1
    assert origin["CustomOriginConfig"]["OriginReadTimeout"] == 120
    assert origin["CustomOriginConfig"]["OriginProtocolPolicy"] == "https-only"
    assert origin["CustomOriginConfig"]["OriginSslProtocols"]["Items"] == ["TLSv1.2"]


def test_api_methods_and_managed_policies_preserve_personal_request_boundaries():
    result = distribution()
    behavior = result["DefaultCacheBehavior"]
    assert behavior["AllowedMethods"]["Quantity"] == 7
    assert set(behavior["AllowedMethods"]["Items"]) == {"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"}
    assert behavior["CachePolicyId"] == POLICY
    assert behavior["OriginRequestPolicyId"] == POLICY
    assert behavior["ResponseHeadersPolicyId"] == POLICY
    assert behavior["ViewerProtocolPolicy"] == "redirect-to-https"
    assert "ForwardedValues" not in behavior
    assert result["CacheBehaviors"] == {"Quantity": 0}
    assert result["CustomErrorResponses"] == {"Quantity": 0}
    assert "FunctionAssociations" not in behavior


def test_api_certificate_and_protocol_match_the_private_origin_design():
    result = distribution()
    assert result["Enabled"] and result["IsIPV6Enabled"]
    assert result["HttpVersion"] == "http2and3"
    assert result["ViewerCertificate"] == {
        "ACMCertificateArn": CERTIFICATE_ARN,
        "SSLSupportMethod": "sni-only",
        "MinimumProtocolVersion": "TLSv1.2_2021"
    }
    assert config.api_oac_config()["OriginAccessControlOriginType"] == "lambda"
    assert config.api_oac_config()["SigningBehavior"] == "always"
    assert config.api_oac_config()["SigningProtocol"] == "sigv4"


@pytest.mark.parametrize("changes", [
    {"account": "999988887777"},
    {"account": "11112222333"},
    {"account": ACCOUNT + "\n"},
    {"account": 111122223333},
    {"region": "us-east-1"},
    {"region": "ap-southeast-2\n"},
    {"function_arn": FUNCTION_ARN.replace(ACCOUNT, "999988887777")},
    {"function_arn": FUNCTION_ARN.replace(REGION, "us-east-1")},
    {"function_arn": FUNCTION_ARN + ":prod"},
    {"function_arn": FUNCTION_ARN + "/*"},
    {"function_arn": FUNCTION_ARN.replace("woonari-api", "other-project")},
    {"function_arn": FUNCTION_ARN.replace("arn:aws:", "arn:aws-us-gov:")},
    {"function_arn": FUNCTION_ARN + "\n"},
    {"certificate_arn": CERTIFICATE_ARN.replace(ACCOUNT, "999988887777")},
    {"certificate_arn": CERTIFICATE_ARN.replace("us-east-1", REGION)},
    {"certificate_arn": CERTIFICATE_ARN + "/*"},
    {"certificate_arn": None},
    {"oac_id": "bad/id"},
    {"oac_id": "*"},
    {"cache_policy_id": "bad-policy"},
    {"origin_request_policy_id": POLICY + "\n"},
    {"response_headers_policy_id": "*"},
    {"caller_reference": "other-project-ref"},
    {"caller_reference": "woonari-api-" + "x" * 116},
    {"caller_reference": "woonari-api-unit\n"}
])
def test_distribution_refuses_cross_account_region_and_wildcard_config(changes):
    with pytest.raises((ValueError, TypeError)) as error:
        distribution(**changes)
    assert str(error.value) == config._ERROR


@pytest.mark.parametrize("url", [
    "http://abcdefghijklmnopqrstuvwxyz.lambda-url.ap-southeast-2.on.aws/",
    "https://abcdefghijklmnopqrstuvwxyz.lambda-url.us-east-1.on.aws/",
    "https://abcdefghijklmnopqrstuvwxyz.lambda-url.ap-southeast-2.on.aws.evil.test/",
    "https://abcdefghijklmnopqrstuvwxyz.lambda-url.ap-southeast-2.on.aws/path",
    "https://abcdefghijklmnopqrstuvwxyz.lambda-url.ap-southeast-2.on.aws/?auth=private-value",
    "https://abcdefghijklmnopqrstuvwxyz.lambda-url.ap-southeast-2.on.aws/#private-value",
    "https://unit-user:private-value@abcdefghijklmnopqrstuvwxyz.lambda-url.ap-southeast-2.on.aws/",
    "https://abcdefghijklmnopqrstuvwxyz.lambda-url.ap-southeast-2.on.aws:443/",
    "https://abcdefghijklmnopqrstuvwxyz.lambda-url.ap-southeast-2.on.aws:private-value/",
    "https://[malformed/",
    "https://localhost/",
    "https://other-project.example.test/",
    "https://api.woonari.com/",
    "https://abcdefghijklmnopqrstuvwxyz.lambda-url.ap-southeast-2.on.aws/\n",
    None,
    1
])
def test_origin_url_cannot_change_endpoint_credentials_or_path(url):
    with pytest.raises((ValueError, TypeError)) as error:
        distribution(function_url=url)
    assert str(error.value) == config._ERROR
    assert "private-value" not in str(error.value)


def test_function_url_permissions_grant_only_the_own_distribution_two_actions():
    grants = config.function_url_permissions(function_arn=FUNCTION_ARN, distribution_arn=DISTRIBUTION_ARN)
    assert len(grants) == 2
    assert {grant["Action"] for grant in grants} == {"lambda:InvokeFunctionUrl", "lambda:InvokeFunction"}
    for grant in grants:
        assert grant["FunctionName"] == FUNCTION_ARN
        assert grant["Principal"] == "cloudfront.amazonaws.com"
        assert grant["SourceArn"] == DISTRIBUTION_ARN
        assert "SourceAccount" not in grant
        assert "*" not in json.dumps(grant)
    url = next(grant for grant in grants if grant["Action"] == "lambda:InvokeFunctionUrl")
    invoke = next(grant for grant in grants if grant["Action"] == "lambda:InvokeFunction")
    assert url["FunctionUrlAuthType"] == "AWS_IAM"
    assert invoke["InvokedViaFunctionUrl"] is True


@pytest.mark.parametrize("function,distribution_arn", [
    (FUNCTION_ARN, DISTRIBUTION_ARN.replace(ACCOUNT, "999988887777")),
    (FUNCTION_ARN.replace(REGION, "us-east-1"), DISTRIBUTION_ARN),
    (FUNCTION_ARN + ":prod", DISTRIBUTION_ARN),
    (FUNCTION_ARN, DISTRIBUTION_ARN + "/*"),
    (FUNCTION_ARN, DISTRIBUTION_ARN.replace("distribution/", "distribution/*")),
    (FUNCTION_ARN, DISTRIBUTION_ARN.replace("arn:aws:", "arn:aws-cn:")),
    (FUNCTION_ARN, "*"),
    (None, DISTRIBUTION_ARN)
])
def test_function_url_permissions_do_not_grant_external_or_wildcard_access(function, distribution_arn):
    with pytest.raises((ValueError, TypeError)):
        config.function_url_permissions(function_arn=function, distribution_arn=distribution_arn)


def test_execution_role_has_no_bedrock_secret_iam_or_global_database_access():
    result = config.execution_role_policy(
        account=ACCOUNT, region=REGION, function_name=FUNCTION_NAME,
        quota_table_name="woonari-ai-usage"
    )
    actions = {action for statement in result["Statement"] for action in statement["Action"]}
    assert actions == {"dynamodb:GetItem", "dynamodb:UpdateItem", "logs:CreateLogStream", "logs:PutLogEvents"}
    quota = next(statement for statement in result["Statement"] if "dynamodb:GetItem" in statement["Action"])
    logs = next(statement for statement in result["Statement"] if "logs:PutLogEvents" in statement["Action"])
    assert quota["Resource"] == f"arn:aws:dynamodb:{REGION}:{ACCOUNT}:table/woonari-ai-usage"
    assert logs["Resource"] == f"arn:aws:logs:{REGION}:{ACCOUNT}:log-group:/aws/lambda/woonari-api:*"
    assert all(statement["Effect"] == "Allow" for statement in result["Statement"])
    assert config.execution_role_trust() == {
        "Version": "2012-10-17",
        "Statement": [{"Effect": "Allow", "Principal": {"Service": "lambda.amazonaws.com"}, "Action": "sts:AssumeRole"}]
    }


@pytest.mark.parametrize("changes", [
    {"account": "11112222333"},
    {"account": None},
    {"region": "us-east-1"},
    {"function_name": "other-project-function"},
    {"function_name": "woonari-api/other"},
    {"function_name": "woonari-api\n"},
    {"function_name": "woonari-api-" + "x" * 65},
    {"quota_table_name": "*"},
    {"quota_table_name": "other-project-table"},
    {"quota_table_name": "woonari-ai-usage/index/other"},
    {"quota_table_name": "woonari-ai-usage\n"},
    {"quota_table_name": None}
])
def test_execution_role_resources_cannot_broaden_to_other_projects(changes):
    values = {"account": ACCOUNT, "region": REGION, "function_name": FUNCTION_NAME, "quota_table_name": "woonari-ai-usage"}
    with pytest.raises((ValueError, TypeError)):
        config.execution_role_policy(**(values | changes))


def test_vpc_role_allows_only_the_documented_six_service_eni_actions():
    policy = config.vpc_execution_policy(account=ACCOUNT, region=REGION, function_name=FUNCTION_NAME)
    assert policy["Version"] == "2012-10-17"
    allow, deny = policy["Statement"]
    assert allow["Effect"] == "Allow"
    assert allow["Resource"] == "*"
    assert set(allow["Action"]) == {
        "ec2:CreateNetworkInterface", "ec2:DescribeNetworkInterfaces",
        "ec2:DescribeSubnets", "ec2:DeleteNetworkInterface",
        "ec2:AssignPrivateIpAddresses", "ec2:UnassignPrivateIpAddresses"
    }
    assert "Condition" not in allow
    assert deny["Effect"] == "Deny"
    assert deny["Resource"] == "*"
    assert set(deny["Action"]) == set(allow["Action"]) | {"ec2:DetachNetworkInterface"}
    assert deny["Condition"] == {"ArnEquals": {"lambda:SourceFunctionArn": FUNCTION_ARN}}
    assert "ec2:DetachNetworkInterface" not in allow["Action"]


def test_vpc_code_protection_can_be_explicitly_disabled_without_broadening_the_grant():
    protected = config.vpc_execution_policy(account=ACCOUNT, region=REGION, function_name=FUNCTION_NAME)
    service_only = config.vpc_execution_policy(
        account=ACCOUNT, region=REGION, function_name=FUNCTION_NAME,
        protect_function_code=False
    )
    assert service_only["Statement"] == [protected["Statement"][0]]


@pytest.mark.parametrize("changes", [
    {"account": None},
    {"account": "11112222333"},
    {"account": ACCOUNT + "\n"},
    {"region": "us-east-1"},
    {"function_name": "other-project-function"},
    {"function_name": "woonari-api:prod"},
    {"function_name": "woonari-api/*"},
    {"function_name": "woonari-api\n"},
    {"function_name": "woonari-api-" + "x" * 65},
    {"protect_function_code": None},
    {"protect_function_code": "false"},
    {"protect_function_code": 0}
])
def test_vpc_role_rejects_invalid_scope_or_ambiguous_protection_flag(changes):
    values = {"account": ACCOUNT, "region": REGION, "function_name": FUNCTION_NAME}
    with pytest.raises((ValueError, TypeError)) as error:
        config.vpc_execution_policy(**(values | changes))
    assert str(error.value) == config._ERROR


def test_vpc_role_calls_do_not_share_mutable_allow_or_deny_state():
    first = config.vpc_execution_policy(account=ACCOUNT, region=REGION, function_name=FUNCTION_NAME)
    first["Statement"][0]["Action"].append("ec2:*")
    assert "ec2:*" not in first["Statement"][1]["Action"]
    next_policy = config.vpc_execution_policy(account=ACCOUNT, region=REGION, function_name=FUNCTION_NAME)
    assert "ec2:*" not in json.dumps(next_policy)


def test_calls_do_not_share_mutable_security_policy_or_origin_state():
    first = distribution()
    first["Aliases"]["Items"].append("other-project.example.test")
    first["Origins"]["Items"][0]["CustomOriginConfig"]["OriginReadTimeout"] = 1
    next_config = distribution()
    assert next_config["Aliases"]["Items"] == ["api.woonari.com"]
    assert next_config["Origins"]["Items"][0]["CustomOriginConfig"]["OriginReadTimeout"] == 120
    first = config.execution_role_trust()
    first["Statement"][0]["Principal"]["Service"] = "other-project.example.test"
    assert config.execution_role_trust()["Statement"][0]["Principal"]["Service"] == "lambda.amazonaws.com"
