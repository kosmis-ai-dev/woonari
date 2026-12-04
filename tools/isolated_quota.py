"""CR-028 / T-048: shared quota through the dedicated Woonari AWS CLI only."""

from __future__ import annotations

import json
import os
import re
import signal
import subprocess
import tempfile
from contextlib import suppress
from datetime import date
from pathlib import Path

from project_context import ROOT, STATE, clean_env, load_config, private_dir


class QuotaCLIError(RuntimeError):
    """Expose only a service code; CLI output and request data stay private."""

    def __init__(self, code="QuotaConnectionUnavailable"):
        self.response = {"Error": {"Code": code}}
        super().__init__("Woonari 공유 AI 호출 한도 연결을 확인하세요.")


def _write_json(path: Path, value):
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
        json.dump(value, stream, ensure_ascii=True, allow_nan=False, separators=(",", ":"))


def _stop(process):
    if process.poll() is None:
        with suppress(OSError):
            os.killpg(process.pid, signal.SIGKILL)
    with suppress(OSError, subprocess.TimeoutExpired):
        process.communicate(timeout=2)


def _run(command):
    process = None
    try:
        process = subprocess.Popen(
            command, cwd=ROOT, env=clean_env(), stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True,
        )
        stdout, stderr = process.communicate(timeout=45)
        return process.returncode, stdout, stderr
    except (OSError, subprocess.TimeoutExpired):
        # The write may already have committed. Do not repeat the command.
        raise QuotaCLIError() from None
    finally:
        if process is not None and process.poll() is None:
            _stop(process)


class IsolatedDynamoDBClient:
    """A table-scoped, low-level typed-AttributeValue client without SDK auth."""

    def __init__(self, *, table_name: str, region: str, account_id: str):
        try:
            if (
                not isinstance(table_name, str)
                or not re.fullmatch(r"woonari-[A-Za-z0-9_.-]{1,247}", table_name)
                or not isinstance(region, str)
                or not re.fullmatch(r"[a-z]{2}(?:-[a-z]+)+-[0-9]+", region)
                or not isinstance(account_id, str)
                or not re.fullmatch(r"[0-9]{12}", account_id)
                or load_config()["aws"]["account_id"] != account_id
            ):
                raise ValueError
        except (KeyError, TypeError, ValueError, RuntimeError, OSError):
            raise QuotaCLIError() from None
        self.table_name = table_name
        self.region = region

    def _request(self, operation, arguments):
        try:
            required = {"TableName", "Key"}
            optional = set()
            if operation == "get-item":
                required.add("ConsistentRead")
                if arguments.get("ConsistentRead") is not True:
                    raise ValueError
            elif operation == "update-item":
                required |= {
                    "UpdateExpression", "ConditionExpression",
                    "ExpressionAttributeNames", "ExpressionAttributeValues",
                }
                optional.add("ReturnValues")
                if "ReturnValues" in arguments and arguments["ReturnValues"] != "ALL_NEW":
                    raise ValueError
            else:
                raise ValueError
            if not required <= set(arguments) <= required | optional:
                raise ValueError
            if arguments["TableName"] != self.table_name:
                raise ValueError
            key = arguments["Key"]
            if not isinstance(key, dict) or set(key) != {"id"} or set(key["id"]) != {"S"}:
                raise ValueError
            identifier = key["id"]["S"]
            if identifier != "metadata":
                if not isinstance(identifier, str) or not identifier.startswith("DAY#"):
                    raise ValueError
                day = identifier.removeprefix("DAY#")
                if date.fromisoformat(day).isoformat() != day:
                    raise ValueError
            directory = private_dir(STATE / "ai/quota-requests")
            with tempfile.TemporaryDirectory(prefix="quota-", dir=directory) as temporary:
                command = [
                    str(ROOT / "woonari"), "aws", "dynamodb", operation,
                    "--region", self.region, "--table-name", self.table_name,
                    "--output", "json", "--no-cli-pager",
                    "--cli-connect-timeout", "3", "--cli-read-timeout", "5",
                ]
                for name, value in arguments.items():
                    if name == "TableName":
                        continue
                    option = "--" + re.sub(r"(?<!^)(?=[A-Z])", "-", name).lower()
                    if name == "ConsistentRead":
                        command.append(option)
                    elif name in {"Key", "ExpressionAttributeNames", "ExpressionAttributeValues"}:
                        path = Path(temporary) / f"{name}.json"
                        _write_json(path, value)
                        command.extend((option, "file://" + str(path)))
                    elif not isinstance(value, str) or not value or len(value) > 4096:
                        raise ValueError
                    else:
                        command.extend((option, value))
                code, stdout, stderr = _run(command)
            if code:
                if operation == "update-item" and b"(ConditionalCheckFailedException)" in stderr:
                    raise QuotaCLIError("ConditionalCheckFailedException")
                raise QuotaCLIError()
            if len(stdout) > 65536:
                raise ValueError
            # AWS CLI prints no JSON when GetItem has no matching item (and
            # UpdateItem with no return values). Both represent an empty map.
            response = json.loads(stdout) if stdout.strip() else {}
            if not isinstance(response, dict):
                raise TypeError
            return response
        except QuotaCLIError:
            raise
        except (OSError, RuntimeError, TypeError, ValueError, KeyError, RecursionError):
            raise QuotaCLIError() from None

    def get_item(self, **arguments):
        return self._request("get-item", arguments)

    def update_item(self, **arguments):
        return self._request("update-item", arguments)


def make_shared_ai_quota(settings):
    """Pin the desktop account before injecting the common DynamoDB ledger."""
    from app.ai_quota_dynamodb import DynamoDBAIQuota

    if settings.ai_quota_backend != "dynamodb":
        raise QuotaCLIError()
    client = IsolatedDynamoDBClient(
        table_name=settings.ai_quota_table, region=settings.ai_quota_region,
        account_id=settings.woonari_aws_account_id,
    )
    return DynamoDBAIQuota(
        client, settings.ai_quota_table, settings.ai_quota_ledger_id,
        limit=settings.ai_daily_call_limit,
    )
