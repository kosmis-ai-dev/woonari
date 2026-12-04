"""CR-028 / T-048: account isolation and a single private CLI quota attempt."""

import json
import signal
import stat
import subprocess
from pathlib import Path
from types import SimpleNamespace

import isolated_quota as bridge
import pytest

ACCOUNT = "123456789012"
TABLE = "woonari-ai-quota"
REGION = "ap-southeast-2"


@pytest.fixture
def private_state(tmp_path, monkeypatch):
    monkeypatch.setattr(bridge, "STATE", tmp_path)
    monkeypatch.setattr(bridge, "load_config", lambda: {"aws": {"account_id": ACCOUNT}})

    def private(path):
        path.mkdir(mode=0o700, parents=True, exist_ok=True)
        path.chmod(0o700)
        return path

    monkeypatch.setattr(bridge, "private_dir", private)
    return tmp_path


def client():
    return bridge.IsolatedDynamoDBClient(table_name=TABLE, region=REGION, account_id=ACCOUNT)


def get_arguments():
    return {"TableName": TABLE, "Key": {"id": {"S": "metadata"}}, "ConsistentRead": True}


def update_arguments():
    return {
        "TableName": TABLE, "Key": {"id": {"S": "DAY#2026-12-05"}},
        "UpdateExpression": "ADD #used :one", "ConditionExpression": "#used < :limit",
        "ExpressionAttributeNames": {"#used": "used"},
        "ExpressionAttributeValues": {":one": {"N": "1"}, ":limit": {"N": "100"}},
        "ReturnValues": "ALL_NEW",
    }


def test_typed_json_is_private_and_only_the_dedicated_cli_is_used(private_state, monkeypatch):
    observed = {}

    def run(command):
        observed["command"] = command
        for option, expected in (
            ("--key", update_arguments()["Key"]),
            ("--expression-attribute-names", update_arguments()["ExpressionAttributeNames"]),
            ("--expression-attribute-values", update_arguments()["ExpressionAttributeValues"]),
        ):
            path = Path(command[command.index(option) + 1].removeprefix("file://"))
            assert stat.S_IMODE(path.stat().st_mode) == 0o600
            assert stat.S_IMODE(path.parent.stat().st_mode) == 0o700
            assert json.loads(path.read_text()) == expected
        return 0, b'{"Attributes":{"used":{"N":"1"}}}', b""

    monkeypatch.setattr(bridge, "_run", run)
    assert client().update_item(**update_arguments()) == {"Attributes": {"used": {"N": "1"}}}
    command = observed["command"]
    assert command[:4] == [str(bridge.ROOT / "woonari"), "aws", "dynamodb", "update-item"]
    assert command[command.index("--region") + 1] == REGION
    assert command[command.index("--table-name") + 1] == TABLE
    assert '"N":"100"' not in " ".join(command)
    assert list((private_state / "ai/quota-requests").iterdir()) == []


@pytest.mark.parametrize("stdout", [b"{}", b"", b"\n"])
def test_get_is_consistent_and_accepts_cli_missing_item_response(private_state, monkeypatch, stdout):
    commands = []
    monkeypatch.setattr(bridge, "_run", lambda args: (commands.append(args) or 0, stdout, b""))
    assert client().get_item(**get_arguments()) == {}
    assert "--consistent-read" in commands[0]
    assert "True" not in commands[0]


@pytest.mark.parametrize("field,value", [
    ("account_id", "999999999999"), ("account_id", ""),
    ("region", "https://untrusted.invalid"), ("table_name", "other-ai-quota"),
])
def test_bad_target_rejected_before_any_aws_command(private_state, monkeypatch, field, value):
    monkeypatch.setattr(bridge, "_run", lambda _: pytest.fail("Unverified AWS request"))
    values = {"table_name": TABLE, "region": REGION, "account_id": ACCOUNT, field: value}
    with pytest.raises(bridge.QuotaCLIError):
        bridge.IsolatedDynamoDBClient(**values)


@pytest.mark.parametrize("changes", [
    {"TableName": "woonari-other"}, {"ConsistentRead": False},
    {"Key": {"id": {"S": "PERSON#private-user"}}},
    {"Key": {"id": {"S": "DAY#2026-13-05"}}},
    {"Key": {"id": {"S": "DAY#20261205"}}},
    {"Key": {"id": {"S": "metadata"}, "user": {"S": "private-user"}}},
    {"ProjectionExpression": "private-value"},
])
def test_invalid_read_does_not_create_request_files_or_call_aws(private_state, monkeypatch, changes):
    monkeypatch.setattr(bridge, "_run", lambda _: pytest.fail("Invalid AWS request"))
    with pytest.raises(bridge.QuotaCLIError) as error:
        client().get_item(**(get_arguments() | changes))
    assert "private" not in str(error.value)
    assert not (private_state / "ai/quota-requests").exists()


@pytest.mark.parametrize("code,stdout,stderr,expected", [
    (255, b"private-output", b"An error occurred (ConditionalCheckFailedException) private-error", "ConditionalCheckFailedException"),
    (255, b"private-output", b"AccessDeniedException private-error", "QuotaConnectionUnavailable"),
    (0, b"private-invalid-json", b"", "QuotaConnectionUnavailable"),
    (0, b"[]", b"", "QuotaConnectionUnavailable"),
    (0, b"x" * 65537, b"", "QuotaConnectionUnavailable"),
])
def test_errors_are_safe_and_never_retry(private_state, monkeypatch, capsys, code, stdout, stderr, expected):
    commands = []
    monkeypatch.setattr(bridge, "_run", lambda args: (commands.append(args) or code, stdout, stderr))
    with pytest.raises(bridge.QuotaCLIError) as error:
        client().update_item(**update_arguments())
    assert error.value.response["Error"]["Code"] == expected
    assert "private" not in str(error.value)
    assert len(commands) == 1
    assert list((private_state / "ai/quota-requests").iterdir()) == []
    assert "private" not in capsys.readouterr().out + capsys.readouterr().err


def test_subprocess_environment_has_no_parent_credentials_or_app_keys(monkeypatch):
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", "synthetic-other-project-key")
    monkeypatch.setenv("AWS_BEARER_TOKEN_BEDROCK", "synthetic-other-ai-key")
    monkeypatch.setenv("OPENAI_API_KEY", "synthetic-other-app-key")
    observed = {}
    process = SimpleNamespace(returncode=0, poll=lambda: 0, communicate=lambda **_: (b"{}", b""))

    def spawn(command, **options):
        observed.update(command=command, **options)
        return process

    monkeypatch.setattr(bridge.subprocess, "Popen", spawn)
    assert bridge._run(["dedicated-command"]) == (0, b"{}", b"")
    assert not any(key.startswith(("AWS_", "OPENAI_")) for key in observed["env"])
    assert observed["cwd"] == bridge.ROOT
    assert observed["stdin"] == subprocess.DEVNULL
    assert observed["start_new_session"] is True


def test_timeout_kills_only_owned_process_group_and_does_not_retry(monkeypatch):
    calls, killed = [], []

    def communicate(timeout):
        calls.append(timeout)
        if len(calls) == 1:
            raise subprocess.TimeoutExpired(["private-command"], timeout, output=b"private-output")
        return b"private-output", b"private-error"

    process = SimpleNamespace(pid=432123, poll=lambda: None, communicate=communicate)
    spawned = []
    monkeypatch.setattr(bridge.subprocess, "Popen", lambda *args, **_: spawned.append(args) or process)
    monkeypatch.setattr(bridge.os, "killpg", lambda *args: killed.append(args))
    with pytest.raises(bridge.QuotaCLIError) as error:
        bridge._run(["dedicated-command"])
    assert len(spawned) == 1
    assert calls == [45, 2]
    assert killed == [(432123, signal.SIGKILL)]
    assert "private" not in str(error.value)


def test_shared_factory_pins_dedicated_account_and_ledger(private_state, monkeypatch):
    from app.ai_quota_dynamodb import DynamoDBAIQuota

    settings = SimpleNamespace(
        ai_quota_backend="dynamodb", ai_quota_table=TABLE, ai_quota_region=REGION,
        ai_quota_ledger_id="12345678-1234-4234-9234-123456789012",
        ai_daily_call_limit=77, woonari_aws_account_id=ACCOUNT,
    )
    quota = bridge.make_shared_ai_quota(settings)
    assert isinstance(quota, DynamoDBAIQuota)
    assert quota.limit == 77
    assert quota.ledger_id == settings.ai_quota_ledger_id
    assert isinstance(quota.client, bridge.IsolatedDynamoDBClient)
