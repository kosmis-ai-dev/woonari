"""CR-045: browser overview reads saved birth and chart on one MySQL connection."""

import hashlib
import sqlite3
from unittest.mock import MagicMock

import pytest

from app import manse_store
from app.auth_models import REFRESH_SECONDS, SocialIdentity, SocialProvider
from app.auth_store import MySQLAuthStore, SQLiteAuthStore
from app.calendar import calculate_saju
from app.errors import DomainError
from app.manse_mysql import MySQLManseStore
from app.manse_store import ManseStore
from app.models import Birth

NOW = 200_000
BIRTH = Birth(year=1990, month=5, day=17, hour=14, minute=30, gender="female")


def _digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def _login(store, label, *, access_expires_at=NOW + 100, refresh_expires_at=NOW + 1_000):
    access = _digest(f"access-{label}")
    user = store.login(
        SocialIdentity(SocialProvider.naver, label, nickname=label), access_hash=access,
        refresh_hash=_digest(f"refresh-{label}"), now=NOW,
        access_expires_at=access_expires_at, refresh_expires_at=refresh_expires_at
    ).user
    return access, user


@pytest.fixture
def member_storage(tmp_path):
    storage = SQLiteAuthStore(tmp_path / "auth.sqlite3")
    access, user = _login(storage, "own")
    profile = storage.put_birth_profile(access, BIRTH, now=NOW)
    other_access, other_user = _login(storage, "other")
    other_birth = BIRTH.model_copy(update={"year": 1994})
    other_profile = storage.put_birth_profile(other_access, other_birth, now=NOW)
    return storage, access, user, profile, other_access, other_user, other_profile


class _MySQLCursor:
    def __init__(self, connection):
        self.connection = connection
        self.cursor = connection.sqlite.cursor()

    @property
    def description(self):
        return self.cursor.description

    def execute(self, statement, params=()):
        self.connection.statements.append(statement)
        if statement == "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ":
            assert not self.connection.sqlite.in_transaction
            return
        if statement == "START TRANSACTION READ ONLY":
            self.cursor.execute("BEGIN")
            return
        assert statement.startswith("SELECT ")
        assert self.connection.sqlite.in_transaction
        if "FROM woonari_manse_metadata" in statement:
            if self.connection.fail_manifest:
                raise RuntimeError("private driver details")
            statement = (
                "SELECT json_extract(payload,'$.source_sha256'), json_extract(payload,'$.data_sha256'), "
                "json_extract(payload,'$.row_count'), payload FROM calendar.manse_metadata LIMIT 2"
            )
        self.cursor.execute(statement.replace("%s", "?").replace("MOD(div_name, 2)", "div_name % 2"), params)

    def fetchall(self):
        return self.cursor.fetchall()

    def close(self):
        self.cursor.close()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()


class _MySQLConnection:
    def __init__(self, storage, *, fail_manifest=False):
        self.sqlite = sqlite3.connect(storage.path.as_uri() + "?mode=ro", uri=True)
        self.sqlite.execute("ATTACH DATABASE ? AS calendar", (ManseStore().path.as_uri() + "?mode=ro",))
        self.sqlite.execute("PRAGMA query_only=ON")
        self.statements = []
        self.close_calls = 0
        self.fail_manifest = fail_manifest

    def cursor(self):
        return _MySQLCursor(self)

    def close(self):
        self.close_calls += 1
        self.sqlite.close()


def _mysql_store(monkeypatch, storage, *, fail_manifest=False):
    connections = []

    def connect():
        connection = _MySQLConnection(storage, fail_manifest=fail_manifest)
        connections.append(connection)
        return connection

    mysql = MySQLAuthStore(connect)
    # Production checks authenticated schema readiness at application start.
    mysql._initialized = True
    monkeypatch.setattr(manse_store, "_store_provider", lambda: MySQLManseStore(connect))
    return mysql, connections


def test_member_overview_reuses_tls_read_only_snapshot_and_keeps_owners_separate(monkeypatch, member_storage):
    storage, access, user, profile, other_access, other_user, other_profile = member_storage
    monkeypatch.setattr(manse_store, "_store_provider", ManseStore)
    expected = calculate_saju(BIRTH, profile="dotong")
    mysql, connections = _mysql_store(monkeypatch, storage)

    result = mysql.read_member_overview(access, now=NOW, calculate=lambda birth: calculate_saju(birth, profile="dotong"))

    assert result[:2] == (user, profile)
    chart = result[2]
    assert chart.policy.data_backend == "mysql"
    chart.policy.data_backend = "sqlite"
    assert chart == expected
    assert len(connections) == 1
    connection = connections[0]
    assert connection.close_calls == 1
    assert connection.statements[:2] == [
        "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ", "START TRANSACTION READ ONLY"
    ]
    assert len(connection.statements) == 6
    assert all(statement.startswith("SELECT ") for statement in connection.statements[2:])

    assert mysql.read_member_overview(other_access, now=NOW, calculate=lambda birth: birth.year) == (
        other_user, other_profile, 1994
    )
    assert [connection.close_calls for connection in connections] == [1, 1]


def test_member_overview_returns_registration_without_calendar(monkeypatch, member_storage):
    storage, *_ = member_storage
    access, user = _login(storage, "not-registered")
    mysql, connections = _mysql_store(monkeypatch, storage)
    calculate = MagicMock(side_effect=AssertionError("Must not calculate before registration"))

    returned_user, profile, result = mysql.read_member_overview(access, now=NOW, calculate=calculate)

    assert returned_user == user
    assert profile.birth is None and result is None
    calculate.assert_not_called()
    assert len(connections) == 1
    assert connections[0].close_calls == 1
    assert len(connections[0].statements) == 3


@pytest.mark.parametrize("case", ["unknown", "revoked", "access-expired", "refresh-expired", "login-window"])
def test_invalid_access_never_loads_calendar(monkeypatch, member_storage, case):
    storage, access, *_ = member_storage
    now = NOW
    if case == "unknown":
        access = _digest("not-a-session")
    if case == "revoked":
        storage.logout(access, now=NOW)
    if case == "access-expired":
        now = NOW + 100
    if case == "refresh-expired":
        now = NOW + 200
        access, _ = _login(storage, case, access_expires_at=now + 300, refresh_expires_at=now + 500)
        # Force the stored windows to disagree to exercise the refresh guard independently.
        with sqlite3.connect(storage.path) as connection:
            connection.execute("UPDATE woonari_auth_sessions SET refresh_expires_at=? WHERE access_hash=?", (now, access))
    if case == "login-window":
        now = NOW + REFRESH_SECONDS
        access, _ = _login(storage, case, access_expires_at=now + 20, refresh_expires_at=now + 30)
    mysql, connections = _mysql_store(monkeypatch, storage)
    calculate = MagicMock()

    with pytest.raises(DomainError) as caught:
        mysql.read_member_overview(access, now=now, calculate=calculate)

    assert caught.value.code == "unauthorized"
    calculate.assert_not_called()
    assert len(connections) == 1
    assert len(connections[0].statements) == 3
    assert connections[0].close_calls == 1


def test_chart_driver_failure_preserves_member_data_without_reopening_connection(monkeypatch, member_storage):
    storage, access, user, profile, *_ = member_storage
    mysql, connections = _mysql_store(monkeypatch, storage, fail_manifest=True)

    def calculate(birth):
        for _ in range(2):
            with pytest.raises(DomainError) as caught:
                calculate_saju(birth)
            assert caught.value.code == "manse_unavailable"
            assert "private" not in str(caught.value)
        return "chart-unavailable"

    assert mysql.read_member_overview(access, now=NOW, calculate=calculate) == (user, profile, "chart-unavailable")
    assert len(connections) == 1
    assert len(connections[0].statements) == 4
    assert connections[0].close_calls == 1


def test_sqlite_overview_uses_existing_birth_and_identity_contract(member_storage):
    storage, access, user, profile, *_ = member_storage
    assert storage.read_member_overview(access, now=NOW, calculate=lambda birth: birth) == (user, profile, BIRTH)


def test_fortune_context_uses_only_one_joined_auth_query_without_opening_calendar(monkeypatch, member_storage):
    storage, access, user, profile, *_ = member_storage
    mysql, connections = _mysql_store(monkeypatch, storage)
    calendar_session = MagicMock(side_effect=AssertionError("Fortune context must not load the calendar"))
    monkeypatch.setattr(mysql, "_overview_manse_session", calendar_session)

    assert mysql.read_member_overview(access, now=NOW) == (user, profile, None)

    calendar_session.assert_not_called()
    assert len(connections) == 1
    connection = connections[0]
    assert connection.close_calls == 1
    assert len(connection.statements) == 3
    assert connection.statements[:2] == [
        "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ", "START TRANSACTION READ ONLY"
    ]
    assert "LEFT JOIN woonari_auth_birth_profiles" in connection.statements[2]


def test_sqlite_fortune_context_keeps_original_stored_input_without_a_calculation(member_storage):
    storage, access, user, profile, *_ = member_storage
    assert storage.read_member_overview(access, now=NOW) == (user, profile, None)
