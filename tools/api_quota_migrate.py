"""CR-028 / T-048: explicit, non-destructive migration of the local AI ledger.

Importing this module does no I/O. The deployment owner stops the official local
API, then explicitly calls migrate_quota(state) with the dedicated AWS identity.
"""

from __future__ import annotations

import os
import sqlite3
import stat
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import quote
from uuid import UUID

from project_context import ROOT, STATE, load_config


class QuotaMigrationError(RuntimeError):
    pass


@contextmanager
def _local_snapshot():
    from app.ai_quota import DailyAIQuota

    quota = DailyAIQuota(STATE / "ai/usage.sqlite3", private_root=STATE)
    # A migration must never create an empty allowance when the source is absent.
    quota._file_info(quota.path)
    quota._file_info(quota.lock_path)
    with quota._lock() as (identity, fresh, inode):
        if fresh:
            raise QuotaMigrationError("기존 AI 사용량 기록이 필요합니다.")
        uri = "file:" + quote(str(quota.path), safe="/") + "?mode=ro"
        connection = sqlite3.connect(uri, uri=True, isolation_level=None)
        try:
            connection.execute("PRAGMA trusted_schema=OFF")
            connection.execute("PRAGMA query_only=ON")
            connection.execute("BEGIN")
            metadata = quota._validate(connection, identity)
            if metadata["max_day"] and metadata["max_day"] > quota._today().isoformat():
                raise QuotaMigrationError("AI 사용량 기록보다 현재 날짜가 이전입니다.")
            rows = connection.execute("SELECT day, used FROM daily_attempts ORDER BY day").fetchall()
            info = quota._file_info(quota.path)
            if (info.st_dev, info.st_ino) != inode:
                raise QuotaMigrationError("AI 사용량 기록의 파일이 변경되었습니다.")
            quota._check_sidecars()
            yield str(UUID(hex=identity)), rows
        finally:
            connection.close()


def _ensure_table(deploy, state):
    table_name, region = deploy.QUOTA_TABLE, deploy.REGION
    try:
        result = deploy.aws("dynamodb", "describe-table", "--table-name", table_name, region=region)
    except deploy.DeploymentError as error:
        if ":ResourceNotFoundException" not in str(error) or state.get("quota_migrated"):
            raise
        result = deploy.aws(
            "dynamodb", "create-table", "--table-name", table_name,
            "--attribute-definitions", "AttributeName=id,AttributeType=S",
            "--key-schema", "AttributeName=id,KeyType=HASH", "--billing-mode", "PAY_PER_REQUEST",
            "--tags", "Key=Project,Value=woonari", "Key=Component,Value=api", region=region,
        )
        result = {"Table": result.get("TableDescription", {})}
    for _ in range(30):
        table = result.get("Table", {})
        if table.get("TableStatus") == "ACTIVE":
            break
        if table.get("TableStatus") not in {"CREATING", "UPDATING"}:
            raise QuotaMigrationError("공유 AI 사용량 테이블의 상태를 확인하세요.")
        time.sleep(1)
        result = deploy.aws("dynamodb", "describe-table", "--table-name", table_name, region=region)
    else:
        raise QuotaMigrationError("공유 AI 사용량 테이블 준비가 지연되고 있습니다.")
    arn = f"arn:aws:dynamodb:{region}:{state['account_id']}:table/{table_name}"
    if (
        table.get("TableName") != table_name or table.get("TableArn") != arn
        or table.get("KeySchema") != [{"AttributeName": "id", "KeyType": "HASH"}]
        or table.get("AttributeDefinitions") != [{"AttributeName": "id", "AttributeType": "S"}]
        or table.get("BillingModeSummary", {}).get("BillingMode") != "PAY_PER_REQUEST"
        or table.get("GlobalSecondaryIndexes") or table.get("LocalSecondaryIndexes")
    ):
        raise QuotaMigrationError("기존 테이블의 계정·키·과금 설정이 Woonari 공유 한도와 다릅니다.")
    tags = deploy.aws("dynamodb", "list-tags-of-resource", "--resource-arn", arn, region=region)
    tags = {item["Key"]: item["Value"] for item in tags.get("Tags", [])}
    if tags.get("Project") != "woonari" or tags.get("Component", "api") != "api":
        raise QuotaMigrationError("기존 공유 한도 테이블의 프로젝트 소유 태그를 확인하세요.")


def _write_python_environment(values):
    from app.config import _literal_env_values
    from dotenv import set_key

    path = ROOT / "python_api/.env"
    info = path.lstat()
    if (
        not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
        or stat.S_IMODE(info.st_mode) != 0o600 or info.st_nlink != 1
        or path.parent.is_symlink()
    ):
        raise QuotaMigrationError("Python 환경설정 파일의 소유자·권한600을 확인하세요.")
    existing = _literal_env_values(path)
    names = {key.upper(): key for key in existing}
    descriptor, name = tempfile.mkstemp(prefix=".quota-env-", dir=path.parent)
    temporary = Path(name)
    try:
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(path.read_bytes())
        # Backend is written last, then the complete file replaces the source
        # atomically. Existing unrelated settings and literal values are retained.
        for key, value in values.items():
            result = set_key(temporary, names.get(key, key), value, quote_mode="never")
            if not result[0]:
                raise QuotaMigrationError("공유 AI 한도 환경설정 저장을 확인하세요.")
        current = path.lstat()
        if (current.st_dev, current.st_ino, current.st_mtime_ns) != (
            info.st_dev, info.st_ino, info.st_mtime_ns
        ):
            raise QuotaMigrationError("Python 환경설정이 변경되어 이관을 중단했습니다.")
        temporary.chmod(0o600)
        with temporary.open("rb") as stream:
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def migrate_quota(state):
    """Create/verify the shared ledger, import floors, then switch local settings."""
    import api_deploy as deploy
    from app.ai_quota_dynamodb import SCHEMA, DynamoDBAIQuota
    from isolated_quota import IsolatedDynamoDBClient

    config = load_config()
    if (
        state.get("project") != "woonari-api" or state.get("region") != deploy.REGION
        or state.get("account_id") != config["aws"]["account_id"]
        or len(state.get("account_id", "")) != 12
        or state.get("quota_table", deploy.QUOTA_TABLE) != deploy.QUOTA_TABLE
        or state.get("quota_region", deploy.REGION) != deploy.REGION
    ):
        raise QuotaMigrationError("AI 한도 이관의 전용 프로젝트·계정·리전을 확인하세요.")
    with _local_snapshot() as (ledger_id, rows):
        if state.get("quota_ledger_id", ledger_id) != ledger_id:
            raise QuotaMigrationError("기존 공유 한도와 로컬 사용량 기록의 식별자가 다릅니다.")
        state.update(quota_table=deploy.QUOTA_TABLE, quota_region=deploy.REGION, quota_ledger_id=ledger_id)
        deploy.save(state)
        _ensure_table(deploy, state)
        client = IsolatedDynamoDBClient(
            table_name=deploy.QUOTA_TABLE, region=deploy.REGION, account_id=state["account_id"]
        )
        marker = client.get_item(
            TableName=deploy.QUOTA_TABLE, Key={"id": {"S": "metadata"}}, ConsistentRead=True
        ).get("Item")
        if marker is None:
            if state.get("quota_migrated"):
                raise QuotaMigrationError("기존 공유 한도 식별 기록이 없어 자동 재생성하지 않습니다.")
            try:
                deploy.aws(
                    "dynamodb", "put-item", "--table-name", deploy.QUOTA_TABLE,
                    "--item", deploy.config_file("api-quota-marker.json", {
                        "id": {"S": "metadata"}, "schema": {"S": SCHEMA}, "ledger_id": {"S": ledger_id}
                    }), "--condition-expression", "attribute_not_exists(#id)",
                    "--expression-attribute-names", '{"#id":"id"}', region=deploy.REGION,
                )
            except deploy.DeploymentError as error:
                if ":ConditionalCheckFailedException" not in str(error):
                    raise
        quota = DynamoDBAIQuota(client, deploy.QUOTA_TABLE, ledger_id)
        quota.status()  # Verify the marker before any imported reservation floor.
        for day, used in rows:
            quota.seed_at_least(day, used)
        _write_python_environment({
            "AI_QUOTA_TABLE": deploy.QUOTA_TABLE, "AI_QUOTA_REGION": deploy.REGION,
            "AI_QUOTA_LEDGER_ID": ledger_id, "WOONARI_AWS_ACCOUNT_ID": state["account_id"],
            "AI_QUOTA_BACKEND": "dynamodb",
        })
        state["quota_migrated"] = True
        state["quota_imported_days"] = len(rows)
        deploy.save(state)
        return ledger_id
