"""CR-028 / T-048: FastAPI on Lambda with a shared, role-scoped AI budget.

Importing this module performs no settings, credential, filesystem or AWS work.
Only an invocation from the configured function/account may create the SDK client.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
from collections.abc import Callable, Mapping

from app.config import Settings, get_settings
from app.errors import DomainError


def validate_lambda_context(settings: Settings, context, environment: Mapping[str, str] | None = None):
    values = os.environ if environment is None else environment
    account = settings.woonari_aws_account_id
    region = settings.ai_quota_region
    function = settings.woonari_lambda_function_name
    try:
        if (
            settings.woonari_env != "production"
            or settings.woonari_db_backend != "mysql"
            or settings.ai_quota_backend != "dynamodb"
            or settings.woonari_auth_enabled
            or not re.fullmatch(r"[0-9]{12}", account)
            or not re.fullmatch(r"[a-z]{2}(?:-[a-z]+)+-[0-9]+", region)
            or values.get("AWS_REGION") != region
            or values.get("AWS_LAMBDA_FUNCTION_NAME") != function
            or not values.get("AWS_EXECUTION_ENV", "").startswith("AWS_Lambda_python3.")
            or getattr(context, "function_name", None) != function
            or not re.fullmatch(
                rf"arn:aws:lambda:{re.escape(region)}:{account}:function:{re.escape(function)}(?::(?:\$LATEST|[A-Za-z0-9_-]+))?",
                getattr(context, "invoked_function_arn", ""),
            )
        ):
            raise ValueError
    except (AttributeError, TypeError, ValueError):
        raise RuntimeError("Lambda 전용 계정·함수·리전과 운세 API 설정을 확인하세요.") from None


def lambda_dynamodb_client(settings: Settings, context, *, environment=None, session_factory=None):
    """Use only Lambda's temporary role credentials, never desktop providers."""
    values = os.environ if environment is None else environment
    validate_lambda_context(settings, context, values)
    credentials = tuple(values.get(name, "") for name in (
        "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN"
    ))
    if any(not isinstance(value, str) or not value for value in credentials):
        raise RuntimeError("Lambda 실행 역할의 임시 인증 연결을 확인하세요.")
    import boto3
    import certifi
    from botocore.config import Config
    from botocore.session import Session

    sdk_session = Session()
    sdk_session.set_config_variable("config_file", os.devnull)
    sdk_session.set_config_variable("credentials_file", os.devnull)
    sdk_session.set_config_variable("profile", None)
    session = (session_factory or boto3.Session)(
        botocore_session=sdk_session,
        aws_access_key_id=credentials[0], aws_secret_access_key=credentials[1],
        aws_session_token=credentials[2], region_name=settings.ai_quota_region,
    )
    return session.client(
        "dynamodb", region_name=settings.ai_quota_region,
        endpoint_url=f"https://dynamodb.{settings.ai_quota_region}.amazonaws.com",
        verify=certifi.where(),
        config=Config(
            retries={"total_max_attempts": 1, "mode": "standard"},
            connect_timeout=3, read_timeout=5, max_pool_connections=8, proxies={},
        ),
    )


def create_lambda_application(settings: Settings, context):
    from app.ai_quota_dynamodb import DynamoDBAIQuota
    from app.main import create_app

    client = lambda_dynamodb_client(settings, context)
    quota = DynamoDBAIQuota(
        client, settings.ai_quota_table, settings.ai_quota_ledger_id,
        limit=settings.ai_daily_call_limit,
    )
    return create_app(settings, ai_quota=quota)


class LambdaApplication:
    """Reuse the adapter/event loop while running explicit ASGI lifespan per call."""

    def __init__(
        self, *, settings_factory: Callable[[], Settings] = get_settings,
        application_factory=create_lambda_application, adapter_factory=None, environment=None
    ):
        self.settings_factory = settings_factory
        self.application_factory = application_factory
        self.adapter_factory = adapter_factory
        self.environment = environment
        self.settings = None
        self.adapter = None
        self.loop = None

    def __call__(self, event, context):
        request_context = event.get("requestContext") if isinstance(event, dict) else None
        if (
            not isinstance(event, dict) or event.get("version") != "2.0"
            or not isinstance(request_context, dict) or not isinstance(request_context.get("http"), dict)
        ):
            raise RuntimeError("Lambda HTTP v2 요청이 필요합니다.")
        settings = self.settings if self.settings is not None else self.settings_factory()
        validate_lambda_context(settings, context, self.environment)
        if self.adapter is None:
            from mangum import Mangum

            application = self.application_factory(settings, context)
            self.adapter = (self.adapter_factory or Mangum)(application, lifespan="on")
            self.settings = settings
            logging.getLogger("mangum").setLevel(logging.WARNING)
        if self.loop is None or self.loop.is_closed():
            self.loop = asyncio.new_event_loop()
        asyncio.set_event_loop(self.loop)
        return self.adapter(event, context)


_application = LambdaApplication()


def handler(event, context):
    try:
        return _application(event, context)
    except DomainError as error:
        status, code, message = error.status, error.code, error.message
    except Exception as error:
        # Events/settings/credentials and upstream exception text are never logged.
        logging.getLogger(__name__).error("Lambda API unavailable: %s", type(error).__name__)
        status, code, message = 503, "api_unavailable", "API 실행 설정을 확인할 수 없어 요청을 중단했습니다."
    return {
        "statusCode": status,
        "headers": {"content-type": "application/json", "cache-control": "no-store"},
        "body": json.dumps({"error": {"code": code, "message": message}}, ensure_ascii=False),
        "isBase64Encoded": False,
    }
