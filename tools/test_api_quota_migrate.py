"""CR-028 / T-048: preserve local history and switch only after shared import."""

import copy
import sqlite3
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID

import api_deploy as deploy
import api_quota_migrate as migration
import isolated_quota
import pytest
from app.ai_quota import DailyAIQuota
from app.ai_quota_dynamodb import SCHEMA
from app.errors import DomainError
from boto3.dynamodb.types import TypeDeserializer, TypeSerializer
from dotenv import dotenv_values

ACCOUNT = "123456789012"


class MemoryDynamo:
    def __init__(self):
        self.items = {}
        self.serializer = TypeSerializer()
        self.deserializer = TypeDeserializer()

    def encode(self, values):
        return {key: self.serializer.serialize(value) for key, value in values.items()}

    def decode(self, values):
        return {key: self.deserializer.deserialize(value) for key, value in values.items()}

    def get_item(self, **arguments):
        item = self.items.get(self.decode(arguments["Key"])["id"])
        return {} if item is None else {"Item": self.encode(copy.deepcopy(item))}

    def update_item(self, **arguments):
        identifier = self.decode(arguments["Key"])["id"]
        values = self.decode(arguments["ExpressionAttributeValues"])
        if identifier == "metadata":
            self.items[identifier]["latest_day"] = values[":today"]
        else:
            old = self.items.get(identifier)
            if old is not None and old["used"] >= values[":floor"]:
                raise isolated_quota.QuotaCLIError("ConditionalCheckFailedException")
            self.items[identifier] = {
                "id": identifier, "used": values[":floor"], "ledger_id": values[":ledger"]
            }
        return {}


@pytest.fixture
def scenario(tmp_path, monkeypatch):
    project = tmp_path / "project"
    project.mkdir(mode=0o700)
    state_dir = project / ".local/woonari"
    quota = DailyAIQuota(state_dir / "ai/usage.sqlite3", private_root=state_dir)
    yesterday = datetime.now(UTC) - timedelta(days=1)
    quota.clock = lambda: yesterday
    historic = quota.reserve()["date"]
    quota.reserve()
    quota.clock = lambda: datetime.now(UTC)
    today = quota.reserve()["date"]
    python = project / "python_api"
    python.mkdir(mode=0o700)
    environment = python / ".env"
    environment.write_text(
        "# retained comment\nAI_PROVIDER=bedrock\n"
        "AWS_BEARER_TOKEN_BEDROCK='synthetic-${not-expanded}'\n"
        "AI_DAILY_CALL_LIMIT=77\nAI_QUOTA_BACKEND=sqlite\nUNRELATED='literal value'\n"
    )
    environment.chmod(0o600)
    monkeypatch.setattr(migration, "ROOT", project)
    monkeypatch.setattr(migration, "STATE", state_dir)
    monkeypatch.setattr(migration, "load_config", lambda: {"aws": {"account_id": ACCOUNT}})
    memory = MemoryDynamo()
    clients = []
    monkeypatch.setattr(isolated_quota, "IsolatedDynamoDBClient", lambda **kwargs: clients.append(kwargs) or memory)
    saved, calls, files = [], [], {}
    monkeypatch.setattr(deploy, "save", lambda state: saved.append(copy.deepcopy(state)))
    monkeypatch.setattr(deploy, "config_file", lambda name, value: files.setdefault(name, value) and "file://" + name)
    state = {"project": "woonari-api", "region": deploy.REGION, "account_id": ACCOUNT}
    table = {
        "TableName": deploy.QUOTA_TABLE,
        "TableArn": f"arn:aws:dynamodb:{deploy.REGION}:{ACCOUNT}:table/{deploy.QUOTA_TABLE}",
        "TableStatus": "ACTIVE", "KeySchema": [{"AttributeName": "id", "KeyType": "HASH"}],
        "AttributeDefinitions": [{"AttributeName": "id", "AttributeType": "S"}],
        "BillingModeSummary": {"BillingMode": "PAY_PER_REQUEST"},
    }

    def aws(service, operation, *arguments, **options):
        calls.append((service, operation, arguments, options))
        assert service == "dynamodb"
        assert options == {"region": deploy.REGION}
        if operation == "describe-table":
            return {"Table": table}
        if operation == "list-tags-of-resource":
            return {"Tags": [{"Key": "Project", "Value": "woonari"}, {"Key": "Component", "Value": "api"}]}
        if operation == "put-item":
            assert arguments[arguments.index("--condition-expression") + 1] == "attribute_not_exists(#id)"
            memory.items["metadata"] = memory.decode(files["api-quota-marker.json"])
            return {}
        raise AssertionError(operation)

    monkeypatch.setattr(deploy, "aws", aws)
    return SimpleNamespace(
        root=project, quota=quota, environment=environment, state=state, memory=memory,
        clients=clients, saved=saved, calls=calls, files=files, table=table,
        historic=historic, today=today, aws=aws,
    )


def test_import_preserves_sqlite_and_literals_and_keeps_higher_shared_counts(scenario):
    s = scenario
    before_db, before_lock = s.quota.path.read_bytes(), s.quota.lock_path.read_bytes()
    identity = s.quota.lock_path.read_text().split()[1]
    ledger = str(UUID(hex=identity))
    s.memory.items["metadata"] = {"id": "metadata", "schema": SCHEMA, "ledger_id": ledger}
    s.memory.items["DAY#" + s.today] = {"id": "DAY#" + s.today, "used": 55, "ledger_id": ledger}
    before_env = dotenv_values(s.environment, interpolate=False)

    assert migration.migrate_quota(s.state) == ledger

    assert s.memory.items["DAY#" + s.historic]["used"] == 2
    assert s.memory.items["DAY#" + s.today]["used"] == 55
    assert s.quota.path.read_bytes() == before_db
    assert s.quota.lock_path.read_bytes() == before_lock
    after = dotenv_values(s.environment, interpolate=False)
    for key, value in before_env.items():
        if key != "AI_QUOTA_BACKEND":
            assert after[key] == value
    assert after["AI_QUOTA_BACKEND"] == "dynamodb"
    assert after["AI_QUOTA_LEDGER_ID"] == ledger
    assert after["WOONARI_AWS_ACCOUNT_ID"] == ACCOUNT
    assert "# retained comment" in s.environment.read_text()
    assert s.environment.stat().st_mode & 0o777 == 0o600
    assert s.state["quota_migrated"] is True
    assert s.state["quota_imported_days"] == 2
    assert s.clients == [{"table_name": deploy.QUOTA_TABLE, "region": deploy.REGION, "account_id": ACCOUNT}]
    assert not any(call[1] == "put-item" for call in s.calls)


def test_missing_table_created_with_project_tag_and_conditional_marker(scenario, monkeypatch):
    s = scenario
    descriptions = 0

    def aws(service, operation, *arguments, **options):
        nonlocal descriptions
        if operation == "describe-table":
            descriptions += 1
            if descriptions == 1:
                raise deploy.DeploymentError("dynamodb:describe-table:ResourceNotFoundException")
        if operation == "create-table":
            s.calls.append((service, operation, arguments, options))
            assert "PAY_PER_REQUEST" in arguments
            assert "Key=Project,Value=woonari" in arguments
            assert "AttributeName=id,KeyType=HASH" in arguments
            return {"TableDescription": s.table}
        return s.aws(service, operation, *arguments, **options)

    monkeypatch.setattr(deploy, "aws", aws)
    ledger = migration.migrate_quota(s.state)
    assert s.memory.items["metadata"]["ledger_id"] == ledger
    assert sum(call[1] == "create-table" for call in s.calls) == 1
    assert sum(call[1] == "put-item" for call in s.calls) == 1


@pytest.mark.parametrize("missing", ["table", "marker"])
def test_completed_migration_never_recreates_missing_remote_state(scenario, monkeypatch, missing):
    s = scenario
    s.state["quota_migrated"] = True
    before = s.environment.read_bytes()
    if missing == "table":
        monkeypatch.setattr(deploy, "aws", lambda *_, **__: (_ for _ in ()).throw(
            deploy.DeploymentError("dynamodb:describe-table:ResourceNotFoundException")
        ))
    with pytest.raises(RuntimeError):
        migration.migrate_quota(s.state)
    assert s.environment.read_bytes() == before
    assert not any(call[1] in {"create-table", "put-item"} for call in s.calls)


@pytest.mark.parametrize("failure", ["missing", "corrupt", "future", "other_identity"])
def test_invalid_source_or_identity_fails_before_aws_and_environment_change(scenario, failure):
    s = scenario
    before = s.environment.read_bytes()
    if failure == "missing":
        s.quota.path.unlink()
    elif failure == "corrupt":
        with sqlite3.connect(s.quota.path) as connection:
            connection.execute("CREATE TABLE unexpected (value TEXT)")
    elif failure == "future":
        s.quota.clock = lambda: datetime.now(UTC) + timedelta(days=2)
        s.quota.reserve()
    else:
        s.state["quota_ledger_id"] = "11111111-1111-4111-8111-111111111111"
    with pytest.raises((FileNotFoundError, DomainError, migration.QuotaMigrationError)):
        migration.migrate_quota(s.state)
    assert s.calls == []
    assert s.environment.read_bytes() == before
    if failure == "missing":
        assert not s.quota.path.exists()


@pytest.mark.parametrize("field,value", [
    ("TableArn", "arn:aws:dynamodb:ap-southeast-2:999999999999:table/woonari-ai-quota"),
    ("BillingModeSummary", {"BillingMode": "PROVISIONED"}),
    ("KeySchema", [{"AttributeName": "user", "KeyType": "HASH"}]),
])
def test_unrelated_existing_table_is_rejected_without_import(scenario, field, value):
    s = scenario
    s.table[field] = value
    before = s.environment.read_bytes()
    with pytest.raises(migration.QuotaMigrationError):
        migration.migrate_quota(s.state)
    assert s.environment.read_bytes() == before
    assert s.memory.items == {}


def test_seed_failure_does_not_switch_environment_and_retains_import_identity(scenario, monkeypatch):
    from app.ai_quota_dynamodb import DynamoDBAIQuota

    s = scenario
    before = s.environment.read_bytes()
    monkeypatch.setattr(DynamoDBAIQuota, "seed_at_least", lambda *args: (_ for _ in ()).throw(
        RuntimeError("synthetic service interruption")
    ))
    with pytest.raises(RuntimeError):
        migration.migrate_quota(s.state)
    assert s.environment.read_bytes() == before
    assert "quota_migrated" not in s.state
    assert s.saved[-1]["quota_ledger_id"] == s.state["quota_ledger_id"]


def test_source_sqlite_is_opened_read_only(scenario, monkeypatch):
    original = sqlite3.connect
    observed = []

    def connect(path, **options):
        observed.append((path, options))
        assert path.endswith("?mode=ro") and options["uri"] is True
        connection = original(path, **options)
        with pytest.raises(sqlite3.OperationalError, match="readonly"):
            connection.execute("UPDATE daily_attempts SET used=0")
        return connection

    monkeypatch.setattr(migration.sqlite3, "connect", connect)
    migration.migrate_quota(scenario.state)
    assert len(observed) == 1


def test_bad_environment_file_cannot_be_replaced(scenario):
    s = scenario
    s.environment.chmod(0o644)
    before = s.environment.read_bytes()
    with pytest.raises(migration.QuotaMigrationError):
        migration.migrate_quota(s.state)
    assert s.environment.read_bytes() == before
    assert "quota_migrated" not in s.state
    assert not list(s.environment.parent.glob(".quota-env-*"))


def test_existing_lowercase_setting_is_updated_without_case_duplicate(scenario):
    s = scenario
    s.environment.write_text(s.environment.read_text().replace("AI_QUOTA_BACKEND=", "ai_quota_backend="))
    migration.migrate_quota(s.state)
    values = dotenv_values(s.environment, interpolate=False)
    assert values["ai_quota_backend"] == "dynamodb"
    assert "AI_QUOTA_BACKEND" not in values


def test_wrong_project_account_rejected_before_local_or_remote_changes(scenario):
    s = scenario
    s.state["account_id"] = "999999999999"
    before = s.environment.read_bytes()
    with pytest.raises(migration.QuotaMigrationError):
        migration.migrate_quota(s.state)
    assert s.calls == []
    assert s.saved == []
    assert s.environment.read_bytes() == before
