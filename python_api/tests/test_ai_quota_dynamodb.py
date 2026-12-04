"""CR-028 / T-048: conditional shared budget without real AWS or AI calls."""

from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from datetime import UTC, datetime
from decimal import Decimal
from threading import RLock
from types import SimpleNamespace

import pytest
from boto3.dynamodb.types import TypeDeserializer, TypeSerializer
from botocore.exceptions import ClientError

from app.ai_quota_dynamodb import SCHEMA, DynamoDBAIQuota
from app.errors import DomainError

LEDGER = "6a0ae6be-2557-443b-aea9-56dd11bfe21a"
OTHER = "01490d20-69c9-4b53-a11a-1a2f3c6de472"
DAY = "2026-12-05"


class ConditionalFailure(ClientError):
    def __init__(self):
        super().__init__({"Error": {"Code": "ConditionalCheckFailedException", "Message": "private-diagnostic"}}, "UpdateItem")


class FakeDynamo:
    exceptions = SimpleNamespace(ConditionalCheckFailedException=ConditionalFailure)

    def __init__(self):
        self.data = {"metadata": {"id": "metadata", "schema": SCHEMA, "ledger_id": LEDGER}}
        self.calls = []
        self.lock = RLock()
        self.serializer = TypeSerializer()
        self.deserializer = TypeDeserializer()
        self.fail_after_reservation = False

    def decode(self, values):
        return {k: self.deserializer.deserialize(v) for k, v in values.items()}

    def encode(self, values):
        return {k: self.serializer.serialize(v) for k, v in values.items()}

    def get_item(self, **arguments):
        with self.lock:
            self.calls.append(("get", deepcopy(arguments)))
            key = self.decode(arguments["Key"])["id"]
            value = self.data.get(key)
            return {} if value is None else {"Item": self.encode(deepcopy(value))}

    def update_item(self, **arguments):
        with self.lock:
            self.calls.append(("update", deepcopy(arguments)))
            key = self.decode(arguments["Key"])["id"]
            values = self.decode(arguments["ExpressionAttributeValues"])
            current = self.data.get(key)
            if key == "metadata":
                if (
                    not current or current.get("ledger_id") != values[":ledger"]
                    or current.get("schema") != values[":schema"]
                    or current.get("latest_day", values[":today"]) > values[":today"]
                ):
                    raise ConditionalFailure()
                current["latest_day"] = values[":today"]
                return {}
            valid = current is None or (
                current.get("ledger_id") == values[":ledger"]
                and type(current.get("used")) is int and current["used"] >= 0
            )
            if ":floor" in values:
                valid = valid and (current is None or current["used"] < values[":floor"])
                new_used = int(values[":floor"])
            else:
                valid = valid and (current is None or current["used"] < values[":limit"])
                new_used = (current["used"] if current else 0) + 1
            if not valid:
                raise ConditionalFailure()
            self.data[key] = {"id": key, "ledger_id": values[":ledger"], "used": new_used}
            if self.fail_after_reservation and ":one" in values:
                raise TimeoutError("private-timeout-after-commit")
            return {"Attributes": self.encode(deepcopy(self.data[key]))}


class Clock:
    instant = datetime(2026, 12, 5, 1, tzinfo=UTC)

    def __call__(self):
        return self.instant


def quota(client=None, **changes):
    values = {"client": client if client is not None else FakeDynamo(), "table_name": "woonari-ai-quota", "ledger_id": LEDGER, "clock": Clock()}
    return DynamoDBAIQuota(**(values | changes))


def expect_unavailable(action):
    with pytest.raises(DomainError) as caught:
        action()
    assert caught.value.status == 503
    assert caught.value.code == "ai_quota_unavailable"
    assert "private" not in str(caught.value)


def test_status_and_reserve_keep_existing_public_contract_and_aggregate_only():
    client = FakeDynamo()
    value = quota(client)
    expected = {"limit": 100, "used": 0, "remaining": 100, "date": DAY,
                "timezone": "Asia/Seoul", "reset_at": "2026-12-06T00:00:00+09:00"}
    assert value.status() == value.status() == expected
    assert value.reserve() == expected | {"used": 1, "remaining": 99}
    assert set(client.data) == {"metadata", "DAY#" + DAY}
    assert set(client.data["DAY#" + DAY]) == {"id", "ledger_id", "used"}
    assert all(call[1]["ConsistentRead"] is True for call in client.calls if call[0] == "get")
    writes = [parameters for operation, parameters in client.calls if operation == "update" and ":one" in parameters["ExpressionAttributeValues"]]
    assert len(writes) == 1
    assert writes[0]["ReturnValues"] == "ALL_NEW"
    assert "#used < :limit" in writes[0]["ConditionExpression"]
    assert "attribute_not_exists(#id)" in writes[0]["ConditionExpression"]


def test_independent_instances_and_concurrent_reservations_never_exceed_hundred():
    client = FakeDynamo()

    def attempt(_):
        try:
            quota(client).reserve()
            return 200
        except DomainError as error:
            assert error.code == "ai_daily_limit_reached"
            return error.status

    with ThreadPoolExecutor(max_workers=16) as pool:
        outcomes = Counter(pool.map(attempt, range(180)))
    assert outcomes == {200: 100, 429: 80}
    assert quota(client).status()["used"] == 100
    assert client.data["DAY#" + DAY]["used"] == 100


def test_committed_timeout_is_not_retried_or_refunded():
    client = FakeDynamo()
    client.fail_after_reservation = True
    expect_unavailable(quota(client).reserve)
    assert client.data["DAY#" + DAY]["used"] == 1
    assert len([v for op, v in client.calls if op == "update" and ":one" in v["ExpressionAttributeValues"]]) == 1
    client.fail_after_reservation = False
    assert quota(client).status()["used"] == 1


def test_midnight_new_day_preserves_previous_counts_and_blocks_clock_rollback():
    client, clock = FakeDynamo(), Clock()
    clock.instant = datetime(2026, 12, 5, 14, 59, tzinfo=UTC)
    value = quota(client, limit=1, clock=clock)
    assert value.reserve()["date"] == DAY
    clock.instant = datetime(2026, 12, 5, 15, tzinfo=UTC)
    assert value.status()["date"] == "2026-12-06"
    assert value.status()["used"] == 0
    assert value.reserve()["used"] == 1
    clock.instant = datetime(2026, 12, 5, 14, tzinfo=UTC)
    for operation in (value.status, value.reserve):
        with pytest.raises(DomainError) as caught:
            operation()
        assert caught.value.code == "ai_quota_clock_rollback"
    assert client.data["DAY#" + DAY]["used"] == client.data["DAY#2026-12-06"]["used"] == 1


@pytest.mark.parametrize("metadata", [None, {}, {"id": "metadata", "schema": SCHEMA, "ledger_id": OTHER},
    {"id": "metadata", "schema": "another-schema", "ledger_id": LEDGER},
    {"id": "metadata", "schema": SCHEMA, "ledger_id": LEDGER, "prompt": "private-content"},
    {"id": "metadata", "schema": SCHEMA, "ledger_id": LEDGER, "latest_day": "2026-2-3"}])
def test_missing_recreated_wrong_or_polluted_ledger_never_resets(metadata):
    client = FakeDynamo()
    client.data.clear()
    if metadata is not None:
        client.data["metadata"] = metadata
    value = quota(client)
    for operation in (value.status, value.reserve, lambda: value.seed_at_least(DAY, 10)):
        expect_unavailable(operation)
    assert "DAY#" + DAY not in client.data
    assert not any(op == "update" for op, _ in client.calls)


@pytest.mark.parametrize("used", [True, -1, 101, "10", Decimal("1.1")])
def test_corrupt_counter_cannot_be_read_or_repaired(used):
    client = FakeDynamo()
    client.data["DAY#" + DAY] = {"id": "DAY#" + DAY, "ledger_id": LEDGER, "used": used}
    value = quota(client)
    expect_unavailable(value.status)
    expect_unavailable(value.reserve)
    expect_unavailable(lambda: value.seed_at_least(DAY, 10))
    assert client.data["DAY#" + DAY]["used"] == used


def test_seed_import_is_monotonic_and_keeps_historical_days():
    client = FakeDynamo()
    value = quota(client)
    assert value.seed_at_least("2026-12-04", 13) == 13
    assert value.seed_at_least(DAY, 19) == 19
    assert value.seed_at_least(DAY, 7) == 19
    assert value.seed_at_least(DAY, 19) == 19
    assert value.seed_at_least(DAY, 23) == 23
    assert value.reserve()["used"] == 24
    assert client.data["DAY#2026-12-04"]["used"] == 13


@pytest.mark.parametrize("day,used", [("2026-12-06", 1), ("2026-12-05T00:00:00", 1), ("2026-2-3", 1), (DAY, -1), (DAY, 101), (DAY, True), (DAY, "3")])
def test_invalid_import_never_changes_any_counts(day, used):
    client = FakeDynamo()
    original = deepcopy(client.data)
    expect_unavailable(lambda: quota(client).seed_at_least(day, used))
    assert client.data == original


@pytest.mark.parametrize("changes", [{"limit": 0}, {"limit": 101}, {"limit": True}, {"table_name": "another-project"},
    {"table_name": "woonari-../../secret"}, {"table_name": None}, {"ledger_id": ""}, {"ledger_id": LEDGER.upper()}])
def test_invalid_settings_fail_without_aws(changes):
    client = FakeDynamo()
    expect_unavailable(lambda: quota(client, **changes))
    assert client.calls == []


def test_cli_bridge_error_shape_is_supported_without_sdk_exception_namespace():
    client = FakeDynamo()
    client.exceptions = None
    value = quota(client, limit=1)
    value.reserve()
    with pytest.raises(DomainError) as caught:
        value.reserve()
    assert caught.value.code == "ai_daily_limit_reached" and caught.value.status == 429


def test_naive_clock_and_service_errors_fail_closed_without_private_details():
    client = FakeDynamo()
    expect_unavailable(quota(client, clock=lambda: datetime(2026, 12, 5)).reserve)

    def fail(**kwargs):
        raise RuntimeError("private-connection-detail")

    client.get_item = fail
    expect_unavailable(quota(client).status)
