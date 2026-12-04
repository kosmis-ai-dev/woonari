"""CR-028 / T-048: one atomic KST daily budget shared by every API instance.

The injected low-level client may be the Lambda SDK client or the dedicated
desktop CLI bridge. This module never discovers credentials or creates tables.
"""

from __future__ import annotations

import re
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Callable, Protocol
from uuid import UUID
from zoneinfo import ZoneInfo

from app.errors import DomainError

KST = ZoneInfo("Asia/Seoul")
SCHEMA = "woonari-ai-quota-v1"


class DynamoClient(Protocol):
    def get_item(self, **arguments) -> dict: ...

    def update_item(self, **arguments) -> dict: ...


def _unavailable() -> DomainError:
    return DomainError(
        "ai_quota_unavailable", "AI 호출 한도 기록을 확인할 수 없어 호출을 중단했습니다.", 503
    )


def _canonical_day(value: str) -> str:
    if not isinstance(value, str) or date.fromisoformat(value).isoformat() != value:
        raise ValueError
    return value


class DynamoDBAIQuota:
    """Reserve exactly once using conditional writes; failures are not retried."""

    def __init__(
        self, client: DynamoClient, table_name: str, ledger_id: str, *, limit: int = 100,
        clock: Callable[[], datetime] | None = None
    ):
        try:
            if (
                not isinstance(table_name, str)
                or not re.fullmatch(r"woonari-[A-Za-z0-9_.-]{1,247}", table_name)
                or str(UUID(ledger_id)) != ledger_id
                or type(limit) is not int or not 1 <= limit <= 100
            ):
                raise ValueError
            from boto3.dynamodb.types import TypeDeserializer, TypeSerializer

            self._serializer = TypeSerializer()
            self._deserializer = TypeDeserializer()
        except (ValueError, TypeError, AttributeError, ImportError):
            raise _unavailable() from None
        self.client = client
        self.table_name = table_name
        self.ledger_id = ledger_id
        self.limit = limit
        self.clock = clock or (lambda: datetime.now(UTC))

    def _encode(self, values):
        return {key: self._serializer.serialize(value) for key, value in values.items()}

    def _decode(self, values):
        if not isinstance(values, dict):
            raise ValueError
        return {key: self._deserializer.deserialize(value) for key, value in values.items()}

    def _get(self, key):
        response = self.client.get_item(
            TableName=self.table_name, Key=self._encode({"id": key}), ConsistentRead=True
        )
        if not isinstance(response, dict):
            raise ValueError
        return self._decode(response["Item"]) if "Item" in response else None

    def _conditional_failure(self, error):
        exception = getattr(getattr(self.client, "exceptions", None), "ConditionalCheckFailedException", None)
        if isinstance(exception, type) and isinstance(error, exception):
            return True
        # The isolated CLI bridge exposes the same safe service-error shape,
        # without requiring a desktop SDK credential provider.
        response = getattr(error, "response", {})
        return isinstance(response, dict) and response.get("Error", {}).get("Code") == "ConditionalCheckFailedException"

    def _today(self):
        instant = self.clock()
        if not isinstance(instant, datetime) or instant.tzinfo is None or instant.utcoffset() is None:
            raise ValueError
        return instant.astimezone(KST).date()

    def _metadata(self):
        value = self._get("metadata")
        if (
            not value or value.get("id") != "metadata" or value.get("schema") != SCHEMA
            or value.get("ledger_id") != self.ledger_id
            or set(value) - {"id", "schema", "ledger_id", "latest_day"}
        ):
            raise ValueError
        if "latest_day" in value:
            _canonical_day(value["latest_day"])
        return value

    def _touch(self, today):
        metadata = self._metadata()
        day = today.isoformat()
        if metadata.get("latest_day", day) > day:
            raise DomainError("ai_quota_clock_rollback", "AI 호출 한도의 날짜 기록을 확인해 주세요.", 503)
        try:
            self.client.update_item(
                TableName=self.table_name, Key=self._encode({"id": "metadata"}),
                UpdateExpression="SET #latest = :today",
                ConditionExpression=(
                    "#schema = :schema AND #ledger = :ledger AND "
                    "(attribute_not_exists(#latest) OR (attribute_type(#latest, :string) AND #latest <= :today))"
                ),
                ExpressionAttributeNames={"#latest": "latest_day", "#schema": "schema", "#ledger": "ledger_id"},
                ExpressionAttributeValues=self._encode({
                    ":today": day, ":schema": SCHEMA, ":ledger": self.ledger_id, ":string": "S"
                }),
            )
        except Exception as error:
            if self._conditional_failure(error):
                current = self._metadata()
                if current.get("latest_day", day) > day:
                    raise DomainError("ai_quota_clock_rollback", "AI 호출 한도의 날짜 기록을 확인해 주세요.", 503) from None
            raise _unavailable() from None

    def _used(self, day, value):
        if value is None:
            return 0
        used = value.get("used")
        if (
            value.get("id") != "DAY#" + day or value.get("ledger_id") != self.ledger_id
            or set(value) != {"id", "used", "ledger_id"}
            or isinstance(used, bool) or not isinstance(used, (int, Decimal))
            or not 0 <= used <= 100 or int(used) != used
        ):
            raise ValueError
        return int(used)

    def _result(self, today, used):
        return {
            "limit": self.limit, "used": used, "remaining": max(0, self.limit - used),
            "date": today.isoformat(), "timezone": "Asia/Seoul",
            "reset_at": datetime.combine(today + timedelta(days=1), datetime.min.time(), KST).isoformat()
        }

    def status(self):
        try:
            today = self._today()
            self._touch(today)
            return self._result(today, self._used(today.isoformat(), self._get("DAY#" + today.isoformat())))
        except DomainError:
            raise
        except Exception:
            raise _unavailable() from None

    def reserve(self):
        try:
            today = self._today()
            day = today.isoformat()
            self._touch(today)
            try:
                response = self.client.update_item(
                    TableName=self.table_name, Key=self._encode({"id": "DAY#" + day}),
                    UpdateExpression="SET #ledger = :ledger ADD #used :one",
                    ConditionExpression=(
                        "attribute_not_exists(#id) OR (#ledger = :ledger AND "
                        "attribute_type(#used, :number) AND #used >= :zero AND #used < :limit)"
                    ),
                    ExpressionAttributeNames={"#id": "id", "#ledger": "ledger_id", "#used": "used"},
                    ExpressionAttributeValues=self._encode({
                        ":ledger": self.ledger_id, ":one": 1, ":number": "N", ":zero": 0, ":limit": self.limit
                    }), ReturnValues="ALL_NEW",
                )
            except Exception as error:
                if not self._conditional_failure(error):
                    raise
                used = self._used(day, self._get("DAY#" + day))
                if used >= self.limit:
                    raise DomainError(
                        "ai_daily_limit_reached", f"오늘 AI 호출 한도({self.limit}회)를 모두 사용했습니다. 한국시간 자정 이후 다시 시도해 주세요.", 429
                    ) from None
                raise _unavailable() from None
            used = self._used(day, self._decode(response["Attributes"]))
            if used < 1 or used > self.limit:
                raise ValueError
            return self._result(today, used)
        except DomainError:
            raise
        except Exception:
            # A timeout may follow a committed increment. Never retry/refund it.
            raise _unavailable() from None

    def seed_at_least(self, day: str, used: int):
        """Raise an imported day's count without erasing a larger shared count."""
        try:
            day = _canonical_day(day)
            if type(used) is not int or not 0 <= used <= 100:
                raise ValueError
            today = self._today()
            if day > today.isoformat():
                raise ValueError
            self._touch(today)
            try:
                self.client.update_item(
                    TableName=self.table_name, Key=self._encode({"id": "DAY#" + day}),
                    UpdateExpression="SET #ledger = :ledger, #used = :floor",
                    ConditionExpression=(
                        "attribute_not_exists(#id) OR (#ledger = :ledger AND "
                        "attribute_type(#used, :number) AND #used >= :zero AND #used < :floor)"
                    ),
                    ExpressionAttributeNames={"#id": "id", "#ledger": "ledger_id", "#used": "used"},
                    ExpressionAttributeValues=self._encode({
                        ":ledger": self.ledger_id, ":floor": used, ":number": "N", ":zero": 0
                    }),
                )
            except Exception as error:
                if not self._conditional_failure(error):
                    raise
            result = self._used(day, self._get("DAY#" + day))
            if result < used:
                raise ValueError
            return result
        except DomainError:
            raise
        except Exception:
            raise _unavailable() from None
