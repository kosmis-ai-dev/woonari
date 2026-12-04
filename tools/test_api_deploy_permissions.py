"""CR-028 / T-048: permission conflicts must preserve the full OAC boundary."""

from copy import deepcopy

import api_deploy as deploy
import pytest
from api_deployment_config import function_url_permissions

ACCOUNT = "111122223333"
FUNCTION = f"arn:aws:lambda:ap-southeast-2:{ACCOUNT}:function:woonari-api"
DISTRIBUTION = f"arn:aws:cloudfront::{ACCOUNT}:distribution/EUNIT123456789"
PERMISSIONS = function_url_permissions(function_arn=FUNCTION, distribution_arn=DISTRIBUTION)


def existing(permission):
    condition = {"ArnLike": {"AWS:SourceArn": permission["SourceArn"]}}
    if permission["Action"] == "lambda:InvokeFunctionUrl":
        condition["StringEquals"] = {"lambda:FunctionUrlAuthType": "AWS_IAM"}
    else:
        condition["Bool"] = {"lambda:InvokedViaFunctionUrl": "true"}
    return {"Version": "2012-10-17", "Statement": [{
        "Sid": permission["StatementId"], "Effect": "Allow",
        "Principal": {"Service": "cloudfront.amazonaws.com"},
        "Action": permission["Action"], "Resource": permission["FunctionName"],
        "Condition": condition,
    }]}


@pytest.mark.parametrize("permission", PERMISSIONS)
def test_exact_existing_own_cloudfront_url_permission_is_accepted(permission):
    policy = existing(permission)
    before = deepcopy(policy)
    deploy.verify_function_permission_conflict(policy, permission)
    assert policy == before


@pytest.mark.parametrize("permission", PERMISSIONS)
@pytest.mark.parametrize("change", [
    {"Effect": "Deny"}, {"Principal": "*"},
    {"Principal": {"Service": ["cloudfront.amazonaws.com", "s3.amazonaws.com"]}},
    {"Action": "lambda:*"}, {"Action": ["lambda:InvokeFunction", "lambda:InvokeFunctionUrl"]},
    {"Resource": "*"}, {"Resource": FUNCTION + ":other"},
    {"NotPrincipal": {"AWS": "*"}}, {"NotAction": "lambda:DeleteFunction"},
    {"Condition": {"ArnLike": {"AWS:SourceArn": DISTRIBUTION}}},
    {"Condition": {"ArnLike": {"AWS:SourceArn": "arn:aws:cloudfront::*:distribution/*"}}},
])
def test_conflict_cannot_hide_changed_principal_action_resource_or_missing_url_condition(permission, change):
    policy = existing(permission)
    policy["Statement"][0].update(change)
    with pytest.raises(deploy.DeploymentError, match="기존 Lambda 호출 허용 범위가 다릅니다"):
        deploy.verify_function_permission_conflict(policy, permission)


@pytest.mark.parametrize("permission", PERMISSIONS)
def test_source_arn_and_url_auth_restriction_must_both_match(permission):
    policy = existing(permission)
    statement = policy["Statement"][0]
    statement["Condition"]["ArnLike"]["AWS:SourceArn"] = DISTRIBUTION.replace(ACCOUNT, "999988887777")
    with pytest.raises(deploy.DeploymentError):
        deploy.verify_function_permission_conflict(policy, permission)
    policy = existing(permission)
    condition = policy["Statement"][0]["Condition"]
    if permission["Action"] == "lambda:InvokeFunctionUrl":
        condition["StringEquals"]["lambda:FunctionUrlAuthType"] = "NONE"
    else:
        condition["Bool"]["lambda:InvokedViaFunctionUrl"] = "false"
    with pytest.raises(deploy.DeploymentError):
        deploy.verify_function_permission_conflict(policy, permission)


@pytest.mark.parametrize("permission", PERMISSIONS)
@pytest.mark.parametrize("kind", ["duplicate", "missing", "wrong-type", "not-policy"])
def test_malformed_or_ambiguous_statement_set_is_rejected(permission, kind):
    policy = existing(permission)
    if kind == "duplicate":
        policy["Statement"].append(deepcopy(policy["Statement"][0]))
    elif kind == "missing":
        policy["Statement"][0]["Sid"] = "other-permission"
    elif kind == "wrong-type":
        policy["Statement"] = policy["Statement"][0]
    else:
        policy = None
    with pytest.raises(deploy.DeploymentError):
        deploy.verify_function_permission_conflict(policy, permission)
