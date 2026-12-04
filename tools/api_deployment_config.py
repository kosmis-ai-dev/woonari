"""CR-028 / T-048: pure, account-pinned configuration for the Woonari API.

The deployment caller obtains resource identifiers from the isolated account.
These builders perform no AWS calls, environment reads or credential access.
"""

from __future__ import annotations

import re
from urllib.parse import urlsplit

API_DOMAIN = "api.woonari.com"
REGION = "ap-southeast-2"
CLOUDFRONT_HOSTED_ZONE_ID = "Z2FDTNDATAQYW2"
_ERROR = "Woonari API 배포 설정의 값·형식을 확인하세요."
_UUID = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
_FUNCTION_NAME = r"woonari-api(?:-[A-Za-z0-9_-]+)?"


def _match(pattern: str, value: object) -> re.Match:
    if not isinstance(value, str):
        raise TypeError(_ERROR)
    result = re.fullmatch(pattern, value)
    if result is None:
        raise ValueError(_ERROR)
    return result


def _scope(account: str, region: str) -> None:
    _match(r"[0-9]{12}", account)
    if region != REGION:
        raise ValueError(_ERROR)


def _function(function_arn: str) -> tuple[str, str]:
    result = _match(
        rf"arn:aws:lambda:{REGION}:([0-9]{{12}}):function:({_FUNCTION_NAME})",
        function_arn
    )
    if len(result[2]) > 64:
        raise ValueError(_ERROR)
    return result[1], result[2]


def _origin(function_url: str, region: str) -> str:
    if not isinstance(function_url, str):
        raise TypeError(_ERROR)
    try:
        parsed = urlsplit(function_url)
        port = parsed.port
    except ValueError:
        raise ValueError(_ERROR) from None
    if (
        parsed.scheme != "https" or parsed.username or parsed.password
        or parsed.path not in {"", "/"} or parsed.query or parsed.fragment
        or port is not None or any(ord(char) < 33 for char in function_url)
    ):
        raise ValueError(_ERROR)
    hostname = parsed.hostname or ""
    _match(rf"[a-z0-9]{{20,64}}\.lambda-url\.{re.escape(region)}\.on\.aws", hostname)
    return hostname


def api_oac_config() -> dict:
    return {
        "Name": "woonari-api-lambda",
        "Description": "Signed access to the Woonari Lambda function URL",
        "OriginAccessControlOriginType": "lambda",
        "SigningBehavior": "always",
        "SigningProtocol": "sigv4"
    }


def execution_role_trust() -> dict:
    """Lambda assumes its execution role; the role is not an invocation grant."""
    return {
        "Version": "2012-10-17",
        "Statement": [{
            "Effect": "Allow",
            "Principal": {"Service": "lambda.amazonaws.com"},
            "Action": "sts:AssumeRole"
        }]
    }


def execution_role_policy(
    *, account: str, region: str, function_name: str, quota_table_name: str
) -> dict:
    """Scope the explicitly required quota and log APIs to this deployment."""
    _scope(account, region)
    _match(_FUNCTION_NAME, function_name)
    _match(r"woonari-[A-Za-z0-9_-]{1,240}", quota_table_name)
    if len(function_name) > 64 or len(quota_table_name) > 255:
        raise ValueError(_ERROR)
    return {
        "Version": "2012-10-17",
        "Statement": [
            {
                "Sid": "SharedDailyAIQuota",
                "Effect": "Allow",
                "Action": ["dynamodb:GetItem", "dynamodb:UpdateItem"],
                "Resource": f"arn:aws:dynamodb:{region}:{account}:table/{quota_table_name}"
            },
            {
                "Sid": "OwnFunctionLogs",
                "Effect": "Allow",
                "Action": ["logs:CreateLogStream", "logs:PutLogEvents"],
                "Resource": f"arn:aws:logs:{region}:{account}:log-group:/aws/lambda/{function_name}:*"
            }
        ]
    }


def vpc_execution_policy(
    *, account: str, region: str, function_name: str,
    protect_function_code: bool = True
) -> dict:
    """Allow Lambda ENI management while denying it to application code.

    Lambda requires these six EC2 actions on all resources. Its service-side
    ENI calls omit lambda:SourceFunctionArn; application SDK calls contain it.
    The unqualified ARN therefore protects the function without blocking ENIs.
    See https://docs.aws.amazon.com/lambda/latest/dg/configuration-vpc.html
    """
    _scope(account, region)
    _match(_FUNCTION_NAME, function_name)
    if len(function_name) > 64:
        raise ValueError(_ERROR)
    if not isinstance(protect_function_code, bool):
        raise TypeError(_ERROR)
    actions = [
        "ec2:CreateNetworkInterface", "ec2:DescribeNetworkInterfaces",
        "ec2:DescribeSubnets", "ec2:DeleteNetworkInterface",
        "ec2:AssignPrivateIpAddresses", "ec2:UnassignPrivateIpAddresses"
    ]
    statements = [{
        "Sid": "LambdaServiceENIManagement",
        "Effect": "Allow",
        "Action": actions,
        "Resource": "*"
    }]
    if protect_function_code:
        statements.append({
            "Sid": "DenyApplicationENIManagement",
            "Effect": "Deny",
            "Action": [*actions, "ec2:DetachNetworkInterface"],
            "Resource": "*",
            "Condition": {
                "ArnEquals": {
                    "lambda:SourceFunctionArn":
                        f"arn:aws:lambda:{region}:{account}:function:{function_name}"
                }
            }
        })
    return {"Version": "2012-10-17", "Statement": statements}


def function_url_permissions(*, function_arn: str, distribution_arn: str) -> list[dict]:
    """Return the two AddPermission payloads needed by an IAM Function URL."""
    account, _ = _function(function_arn)
    distribution = _match(
        r"arn:aws:cloudfront::([0-9]{12}):distribution/[A-Z0-9]{6,64}",
        distribution_arn
    )
    if distribution[1] != account:
        raise ValueError(_ERROR)
    shared = {
        "FunctionName": function_arn,
        "Principal": "cloudfront.amazonaws.com",
        "SourceArn": distribution_arn
    }
    return [
        {
            **shared,
            "StatementId": "AllowWoonariCloudFrontInvokeFunctionUrl",
            "Action": "lambda:InvokeFunctionUrl",
            "FunctionUrlAuthType": "AWS_IAM"
        },
        {
            **shared,
            "StatementId": "AllowWoonariCloudFrontInvokeFunctionViaUrl",
            "Action": "lambda:InvokeFunction",
            "InvokedViaFunctionUrl": True
        }
    ]


def api_distribution_config(
    *, account: str, region: str, function_arn: str, function_url: str,
    certificate_arn: str, oac_id: str, cache_policy_id: str,
    origin_request_policy_id: str, response_headers_policy_id: str,
    caller_reference: str
) -> dict:
    """Build an uncached HTTPS API origin with sufficient AI response time.

    The caller supplies the discovered CachingDisabled and
    AllViewerExceptHostHeader managed policy identifiers, not guessed IDs.
    POST/PUT clients must send the exact body hash in x-amz-content-sha256.
    """
    _scope(account, region)
    function_account, _ = _function(function_arn)
    certificate = _match(
        rf"arn:aws:acm:us-east-1:([0-9]{{12}}):certificate/{_UUID}",
        certificate_arn
    )
    if function_account != account or certificate[1] != account:
        raise ValueError(_ERROR)
    hostname = _origin(function_url, region)
    _match(r"[A-Z0-9]{6,64}", oac_id)
    for identifier in (cache_policy_id, origin_request_policy_id, response_headers_policy_id):
        _match(_UUID, identifier)
    _match(r"woonari-api-[A-Za-z0-9._:-]{1,115}", caller_reference)
    origin = "woonari-api-lambda"
    return {
        "CallerReference": caller_reference,
        "Comment": "Woonari API Lambda; uncached responses and signed origin",
        "Enabled": True,
        "Aliases": {"Quantity": 1, "Items": [API_DOMAIN]},
        "DefaultRootObject": "",
        "Origins": {
            "Quantity": 1,
            "Items": [{
                "Id": origin,
                "DomainName": hostname,
                "OriginAccessControlId": oac_id,
                "ConnectionAttempts": 1,
                "ConnectionTimeout": 10,
                "CustomOriginConfig": {
                    "HTTPPort": 80,
                    "HTTPSPort": 443,
                    "OriginProtocolPolicy": "https-only",
                    "OriginSslProtocols": {"Quantity": 1, "Items": ["TLSv1.2"]},
                    "OriginReadTimeout": 120,
                    "OriginKeepaliveTimeout": 5
                }
            }]
        },
        "DefaultCacheBehavior": {
            "TargetOriginId": origin,
            "ViewerProtocolPolicy": "redirect-to-https",
            "AllowedMethods": {
                "Quantity": 7,
                "Items": ["GET", "HEAD", "OPTIONS", "PUT", "PATCH", "POST", "DELETE"],
                "CachedMethods": {"Quantity": 3, "Items": ["GET", "HEAD", "OPTIONS"]}
            },
            "Compress": True,
            "CachePolicyId": cache_policy_id,
            "OriginRequestPolicyId": origin_request_policy_id,
            "ResponseHeadersPolicyId": response_headers_policy_id
        },
        "CacheBehaviors": {"Quantity": 0},
        "CustomErrorResponses": {"Quantity": 0},
        "ViewerCertificate": {
            "ACMCertificateArn": certificate_arn,
            "SSLSupportMethod": "sni-only",
            "MinimumProtocolVersion": "TLSv1.2_2021"
        },
        "PriceClass": "PriceClass_All",
        "HttpVersion": "http2and3",
        "IsIPV6Enabled": True,
        "Restrictions": {"GeoRestriction": {"RestrictionType": "none", "Quantity": 0}}
    }
