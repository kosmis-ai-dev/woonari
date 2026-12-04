"""CR-027 / T-047: deployment boundaries without AWS or credential access."""

import json

import frontend_deployment_config as config
import pytest

ACCOUNT = "111122223333"
REGION = "ap-southeast-2"
BUCKET = "woonari-frontend-111122223333-ap-southeast-2"
DISTRIBUTION_ARN = "arn:aws:cloudfront::111122223333:distribution/EUNIT123456789"
CERTIFICATE_ARN = "arn:aws:acm:us-east-1:111122223333:certificate/00000000-1111-2222-3333-444444444444"
POLICY = "00000000-1111-2222-3333-444444444444"


def distribution(**overrides):
    values = {
        "bucket": BUCKET, "region": REGION, "certificate_arn": CERTIFICATE_ARN,
        "oac_id": "EUNIT123456789", "cache_policy_id": POLICY,
        "response_headers_policy_id": POLICY,
        "caller_reference": "woonari-frontend-unit-20261204"
    }
    return config.distribution_config(**(values | overrides))


def test_bucket_name_encodes_the_explicit_account_and_region():
    assert config.bucket_name(ACCOUNT, REGION) == BUCKET
    assert config.bucket_name("999988887777", REGION) != BUCKET
    assert config.bucket_name(ACCOUNT, "us-east-1") != BUCKET


@pytest.mark.parametrize("account", [
    "", "11112222333", "1111222233334", "11112222333x", " 111122223333",
    "111122223333\n", "${AWS_ACCOUNT}", 111122223333, None
])
def test_invalid_account_does_not_select_another_bucket(account):
    with pytest.raises((ValueError, TypeError)):
        config.bucket_name(account, REGION)


@pytest.mark.parametrize("region", [
    "", "ap-southeast-2/other", "ap-southeast-2.amazonaws.com", "AP-SOUTHEAST-2",
    "ap-southeast-2\n", "ap-southeast-0", "cn-north-1", "us-gov-west-1",
    "us-iso-east-1", "us-isob-east-1", "a1-southeast-2", None, 1
])
def test_region_cannot_change_partition_or_inject_an_endpoint(region):
    with pytest.raises((ValueError, TypeError)):
        config.bucket_name(ACCOUNT, region)


def test_bucket_policy_gives_only_one_distribution_object_reads():
    result = config.bucket_policy(BUCKET, DISTRIBUTION_ARN)
    grants = [statement for statement in result["Statement"] if statement["Effect"] == "Allow"]
    assert len(grants) == 1
    grant = grants[0]
    assert grant["Principal"] == {"Service": "cloudfront.amazonaws.com"}
    assert grant["Action"] == "s3:GetObject"
    assert grant["Resource"] == f"arn:aws:s3:::{BUCKET}/*"
    assert grant["Condition"] == {"StringEquals": {"AWS:SourceArn": DISTRIBUTION_ARN}}
    # An account is already present in the exact ARN; no unsupported source keys.
    assert "SourceAccount" not in json.dumps(grant)
    deny = next(statement for statement in result["Statement"] if statement["Effect"] == "Deny")
    assert deny["Principal"] == "*" and deny["Action"] == "s3:*"
    assert deny["Resource"] == [f"arn:aws:s3:::{BUCKET}", f"arn:aws:s3:::{BUCKET}/*"]
    assert deny["Condition"] == {"Bool": {"aws:SecureTransport": "false"}}


@pytest.mark.parametrize("bucket,arn", [
    ("other-project-bucket", DISTRIBUTION_ARN),
    (BUCKET + "/index.html", DISTRIBUTION_ARN),
    (BUCKET + "\n", DISTRIBUTION_ARN),
    (BUCKET, DISTRIBUTION_ARN.replace(ACCOUNT, "999988887777")),
    (BUCKET, DISTRIBUTION_ARN + "/*"),
    (BUCKET, DISTRIBUTION_ARN.replace("arn:aws:", "arn:aws-us-gov:")),
    (BUCKET, DISTRIBUTION_ARN.replace("distribution/", "distribution/*")),
    (BUCKET, DISTRIBUTION_ARN + "\n"),
    (BUCKET, None)
])
def test_policy_refuses_other_buckets_accounts_and_wildcard_sources(bucket, arn):
    with pytest.raises((ValueError, TypeError)):
        config.bucket_policy(bucket, arn)


def test_oac_signs_every_s3_request():
    result = config.oac_config()
    assert result["OriginAccessControlOriginType"] == "s3"
    assert result["SigningBehavior"] == "always"
    assert result["SigningProtocol"] == "sigv4"


def test_cache_respects_html_headers_and_does_not_forward_user_state():
    result = config.cache_policy_config()
    assert result["MinTTL"] == 0 < result["DefaultTTL"] <= result["MaxTTL"]
    forwarded = result["ParametersInCacheKeyAndForwardedToOrigin"]
    assert forwarded["HeadersConfig"] == {"HeaderBehavior": "none"}
    assert forwarded["CookiesConfig"] == {"CookieBehavior": "none"}
    assert forwarded["QueryStringsConfig"] == {"QueryStringBehavior": "none"}
    assert forwarded["EnableAcceptEncodingGzip"] and forwarded["EnableAcceptEncodingBrotli"]


def test_distribution_only_exposes_the_signed_regional_static_origin():
    result = distribution()
    assert result["Enabled"] is True and result["IsIPV6Enabled"] is True
    assert result["DefaultRootObject"] == "index.html"
    assert result["HttpVersion"] == "http2and3"
    assert result["PriceClass"] == "PriceClass_All"
    assert result["Aliases"] == {"Quantity": 2, "Items": list(config.DOMAINS)}
    assert result["Origins"]["Quantity"] == 1
    origin, = result["Origins"]["Items"]
    assert origin["DomainName"] == f"{BUCKET}.s3.{REGION}.amazonaws.com"
    assert origin["OriginAccessControlId"] == "EUNIT123456789"
    assert origin["S3OriginConfig"] == {"OriginAccessIdentity": ""}
    assert "CustomOriginConfig" not in origin
    behavior = result["DefaultCacheBehavior"]
    assert behavior["TargetOriginId"] == origin["Id"]
    assert behavior["ViewerProtocolPolicy"] == "redirect-to-https"
    assert behavior["AllowedMethods"]["Items"] == ["GET", "HEAD"]
    assert behavior["AllowedMethods"]["CachedMethods"]["Items"] == ["GET", "HEAD"]
    assert behavior["Compress"] is True
    assert behavior["CachePolicyId"] == POLICY and behavior["ResponseHeadersPolicyId"] == POLICY
    assert "ForwardedValues" not in behavior and "OriginRequestPolicyId" not in behavior
    assert result["CacheBehaviors"] == {"Quantity": 0}
    assert result["CustomErrorResponses"] == {"Quantity": 0}
    assert result["ViewerCertificate"] == {
        "ACMCertificateArn": CERTIFICATE_ARN, "SSLSupportMethod": "sni-only",
        "MinimumProtocolVersion": "TLSv1.2_2021"
    }


@pytest.mark.parametrize("override", [
    {"bucket": "other-project-bucket"},
    {"region": "ap-northeast-2"},
    {"region": "ap-southeast-2.attacker.invalid"},
    {"certificate_arn": CERTIFICATE_ARN.replace("us-east-1", "ap-southeast-2")},
    {"certificate_arn": CERTIFICATE_ARN.replace(ACCOUNT, "999988887777")},
    {"certificate_arn": CERTIFICATE_ARN + "/*"},
    {"certificate_arn": "https://certificate.example.invalid"},
    {"oac_id": "EUNIT123456789\n"}, {"oac_id": "EUNIT*"}, {"oac_id": None},
    {"cache_policy_id": "not-a-policy-id"},
    {"response_headers_policy_id": POLICY + "/other"},
    {"caller_reference": "other-project-reference"},
    {"caller_reference": "woonari-frontend-unit\n"},
    {"caller_reference": "woonari-frontend-" + "x" * 112},
    {"domains": ("api.woonari.com",)}, {"domains": ("woonari.com.attacker.invalid",)},
    {"domains": ("*.woonari.com",)}, {"domains": ("https://woonari.com",)},
    {"domains": ("woonari.com", "woonari.com")}, {"domains": "woonari.com"},
    {"domains": ()}, {"domains": (None,)}, {"domains": None}
])
def test_distribution_refuses_scope_changes_and_malformed_values(override):
    with pytest.raises((ValueError, TypeError)):
        distribution(**override)


def test_distribution_can_limit_aliases_to_the_apex_without_changing_other_domains():
    result = distribution(domains=("woonari.com",))
    assert result["Aliases"] == {"Quantity": 1, "Items": ["woonari.com"]}


def test_dns_changes_only_replace_approved_frontend_a_and_aaaa_records():
    result = config.dns_alias_changes("d1234567890123.cloudfront.net")
    records = result["Changes"]
    assert len(records) == 4
    assert {(item["ResourceRecordSet"]["Name"], item["ResourceRecordSet"]["Type"]) for item in records} == {
        ("woonari.com.", "A"), ("woonari.com.", "AAAA"),
        ("www.woonari.com.", "A"), ("www.woonari.com.", "AAAA")
    }
    for change in records:
        assert change["Action"] == "UPSERT"
        record = change["ResourceRecordSet"]
        assert "TTL" not in record and "ResourceRecords" not in record
        assert record["AliasTarget"] == {
            "HostedZoneId": "Z2FDTNDATAQYW2",
            "DNSName": "d1234567890123.cloudfront.net.",
            "EvaluateTargetHealth": False
        }


@pytest.mark.parametrize("target", [
    "", "https://d1234567890123.cloudfront.net", "d1234567890123.cloudfront.net/",
    "d1234567890123.cloudfront.net:443", "d1234567890123.cloudfront.net.attacker.invalid",
    "other-bucket.s3.ap-southeast-2.amazonaws.com", "d1234567890123.cloudfront.net\n",
    "d1234567890123.cloudfront.net..", None, 12
])
def test_dns_refuses_non_cloudfront_targets(target):
    with pytest.raises((ValueError, TypeError)):
        config.dns_alias_changes(target)


def test_dns_allows_an_existing_trailing_dot_and_a_single_approved_name():
    result = config.dns_alias_changes("d1234567890123.cloudfront.net.", ("www.woonari.com",))
    assert len(result["Changes"]) == 2
    assert all(item["ResourceRecordSet"]["Name"] == "www.woonari.com." for item in result["Changes"])


@pytest.mark.parametrize("domains", [
    ("api.woonari.com",), ("woonari.com", "api.woonari.com"), ("woonari.com", "woonari.com"),
    ("woonari.com.",), ("*.woonari.com",), "woonari.com", (), None
])
def test_dns_cannot_change_unrelated_names_or_record_types(domains):
    with pytest.raises((ValueError, TypeError)):
        config.dns_alias_changes("d1234567890123.cloudfront.net", domains)


def test_builders_return_independent_json_serializable_values():
    builders = [
        config.oac_config, config.cache_policy_config, distribution,
        lambda: config.bucket_policy(BUCKET, DISTRIBUTION_ARN),
        lambda: config.dns_alias_changes("d1234567890123.cloudfront.net")
    ]
    for builder in builders:
        first = builder()
        assert json.loads(json.dumps(first)) == first
        first.clear()
        assert builder()


def test_validation_errors_do_not_include_supplied_connection_or_secret_values():
    marker = "unit-private-value-must-not-appear"
    calls = [
        lambda: config.bucket_name(marker, REGION),
        lambda: config.bucket_policy(BUCKET, marker),
        lambda: distribution(certificate_arn=marker),
        lambda: config.dns_alias_changes(marker)
    ]
    for call in calls:
        with pytest.raises(ValueError) as failure:
            call()
        assert marker not in str(failure.value)
