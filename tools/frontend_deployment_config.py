"""CR-027 / T-047: value-checked JSON for Woonari's static AWS frontend.

These pure builders do not read configuration, credentials, files or AWS state.
The deployment caller verifies account ownership before sending their output.
"""

from __future__ import annotations

import re

DOMAINS = ("woonari.com", "www.woonari.com")
CLOUDFRONT_HOSTED_ZONE_ID = "Z2FDTNDATAQYW2"
_ERROR = "Woonari 프론트 배포 설정의 값·형식을 확인하세요."
_REGION = r"(?:af|ap|ca|eu|il|me|mx|sa|us)-(?:[a-z]+-)+[1-9][0-9]*"
_BUCKET = re.compile(rf"woonari-frontend-([0-9]{{12}})-({_REGION})")
_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")


def _match(pattern: str | re.Pattern, value: object) -> re.Match:
    if not isinstance(value, str):
        raise TypeError(_ERROR)
    matched = re.fullmatch(pattern, value)
    if matched is None:
        raise ValueError(_ERROR)
    return matched


def _region(value: str) -> str:
    _match(_REGION, value)
    if len(value) > 32 or "-gov-" in value or "-iso" in value:
        raise ValueError(_ERROR)
    return value


def _bucket(value: str) -> tuple[str, str]:
    matched = _match(_BUCKET, value)
    if len(value) > 63:
        raise ValueError(_ERROR)
    _region(matched[2])
    return matched[1], matched[2]


def _domains(values) -> list[str]:
    if (
        not isinstance(values, (tuple, list)) or not values
        or any(not isinstance(value, str) or value not in DOMAINS for value in values)
        or len(values) != len(set(values))
    ):
        raise ValueError(_ERROR)
    return list(values)


def bucket_name(account: str, region: str) -> str:
    """Choose a project-specific bucket without consulting another account."""
    _match(r"[0-9]{12}", account)
    _region(region)
    result = f"woonari-frontend-{account}-{region}"
    _bucket(result)
    return result


def bucket_policy(bucket: str, distribution_arn: str) -> dict:
    """Permit only the account-pinned CloudFront distribution and deny HTTP."""
    account, _ = _bucket(bucket)
    distribution = _match(
        r"arn:aws:cloudfront::([0-9]{12}):distribution/([A-Z0-9]{6,32})",
        distribution_arn
    )
    if distribution[1] != account:
        raise ValueError(_ERROR)
    resource = f"arn:aws:s3:::{bucket}"
    return {
        "Version": "2012-10-17",
        "Statement": [
            {
                "Sid": "AllowWoonariCloudFrontReadOnly",
                "Effect": "Allow",
                "Principal": {"Service": "cloudfront.amazonaws.com"},
                "Action": "s3:GetObject",
                "Resource": resource + "/*",
                "Condition": {"StringEquals": {"AWS:SourceArn": distribution_arn}}
            },
            {
                "Sid": "DenyInsecureTransport",
                "Effect": "Deny",
                "Principal": "*",
                "Action": "s3:*",
                "Resource": [resource, resource + "/*"],
                "Condition": {"Bool": {"aws:SecureTransport": "false"}}
            }
        ]
    }


def oac_config() -> dict:
    return {
        "Name": "woonari-frontend",
        "Description": "Signed S3 access for the Woonari static frontend",
        "OriginAccessControlOriginType": "s3",
        "SigningBehavior": "always",
        "SigningProtocol": "sigv4"
    }


def cache_policy_config() -> dict:
    """Honor no-cache HTML while permitting long-lived, hashed static assets."""
    return {
        "Name": "woonari-frontend-static-v1",
        "Comment": "Woonari static assets; honor origin Cache-Control",
        "MinTTL": 0,
        "DefaultTTL": 3600,
        "MaxTTL": 31536000,
        "ParametersInCacheKeyAndForwardedToOrigin": {
            "EnableAcceptEncodingGzip": True,
            "EnableAcceptEncodingBrotli": True,
            "HeadersConfig": {"HeaderBehavior": "none"},
            "CookiesConfig": {"CookieBehavior": "none"},
            "QueryStringsConfig": {"QueryStringBehavior": "none"}
        }
    }


def distribution_config(
    *, bucket: str, region: str, certificate_arn: str, oac_id: str,
    cache_policy_id: str, response_headers_policy_id: str, caller_reference: str,
    domains=DOMAINS
) -> dict:
    account, bucket_region = _bucket(bucket)
    _region(region)
    if region != bucket_region:
        raise ValueError(_ERROR)
    certificate = _match(
        rf"arn:aws:acm:us-east-1:([0-9]{{12}}):certificate/({_UUID.pattern})",
        certificate_arn
    )
    if certificate[1] != account:
        raise ValueError(_ERROR)
    _match(r"[A-Z0-9]{6,64}", oac_id)
    _match(_UUID, cache_policy_id)
    _match(_UUID, response_headers_policy_id)
    _match(r"woonari-frontend-[A-Za-z0-9._:-]{1,111}", caller_reference)
    selected = _domains(domains)
    origin = "woonari-frontend-s3"
    return {
        "CallerReference": caller_reference,
        "Comment": "Woonari static frontend; no API origin",
        "Enabled": True,
        "Aliases": {"Quantity": len(selected), "Items": selected},
        "DefaultRootObject": "index.html",
        "Origins": {
            "Quantity": 1,
            "Items": [{
                "Id": origin,
                "DomainName": f"{bucket}.s3.{region}.amazonaws.com",
                "S3OriginConfig": {"OriginAccessIdentity": ""},
                "OriginAccessControlId": oac_id
            }]
        },
        "DefaultCacheBehavior": {
            "TargetOriginId": origin,
            "ViewerProtocolPolicy": "redirect-to-https",
            "AllowedMethods": {
                "Quantity": 2, "Items": ["GET", "HEAD"],
                "CachedMethods": {"Quantity": 2, "Items": ["GET", "HEAD"]}
            },
            "Compress": True,
            "CachePolicyId": cache_policy_id,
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


def dns_alias_changes(distribution_domain: str, domains=DOMAINS) -> dict:
    """Replace only frontend A/AAAA records; never alter MX/TXT/NS or others."""
    if not isinstance(distribution_domain, str):
        raise TypeError(_ERROR)
    target = distribution_domain.removesuffix(".")
    _match(r"d[a-z0-9]{5,62}\.cloudfront\.net", target)
    selected = _domains(domains)
    return {
        "Comment": "Woonari frontend CloudFront aliases",
        "Changes": [
            {
                "Action": "UPSERT",
                "ResourceRecordSet": {
                    "Name": domain + ".",
                    "Type": record_type,
                    "AliasTarget": {
                        "HostedZoneId": CLOUDFRONT_HOSTED_ZONE_ID,
                        "DNSName": target + ".",
                        "EvaluateTargetHealth": False
                    }
                }
            }
            for domain in selected for record_type in ("A", "AAAA")
        ]
    }
