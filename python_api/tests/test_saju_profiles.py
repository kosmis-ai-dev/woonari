"""CR-038 / T-062: owner-scoped family profiles and additive auth schema v3."""

import sqlite3
from concurrent.futures import ThreadPoolExecutor
from uuid import UUID, uuid4

import pytest
from test_auth_store import assert_error, birth, digest
from test_auth_store import login as store_login
from test_auth_store import store as store
from test_browser_auth import ORIGINS, login
from test_browser_auth import browser_context as browser_context
from test_browser_member_sessions import BIRTH, headers, tokens
from test_social_auth import assert_no_cache

from app.auth_models import ACCESS_SECONDS, SajuProfileInput
from app.auth_service import token_hash
from app.auth_store import _TABLES, MySQLAuthStore, SQLiteAuthStore, _Cursor
from app.calendar import calculate_saju
from app.errors import DomainError
from app.models import Birth
from app.public_results import saju_result

PATH = "/v1/auth/browser/me/profiles"
SELF = "/v1/auth/browser/me/birth"
LUNAR = BIRTH | {"year": 2023, "month": 2, "day": 29, "calendar": "lunar", "gender": "female"}
PROFILE = {"relation_text": "배우자", "alias": "MJ", "birth": LUNAR}


def registered(client):
    login(client)
    client.put(SELF, json=BIRTH, headers=headers(client)).raise_for_status()


def create(client, body=None):
    response = client.post(PATH, json=body or PROFILE, headers=headers(client))
    assert response.status_code == 201, response.text
    assert_no_cache(response)
    return response.json()


def test_family_profile_create_read_replace_and_manse_keep_original_lunar_input(browser_context):
    with browser_context() as (client, _, clock, _):
        registered(client)
        saved = create(client, PROFILE | {"relation_text": "  배우자  ", "alias": " MJ "})
        assert set(saved) == {"id", "relation_text", "alias", "birth", "created_at", "updated_at"}
        assert str(UUID(saved["id"])) == saved["id"]
        assert saved == PROFILE | {"id": saved["id"], "created_at": clock[0], "updated_at": clock[0]}
        listing = client.get(PATH, headers={"Origin": ORIGINS[0]})
        assert listing.json() == {"items": [saved]}
        assert_no_cache(listing)
        url = PATH + "/" + saved["id"]
        assert client.get(url, headers=headers(client)).json() == saved
        result = client.get(url + "/saju", headers=headers(client))
        assert result.status_code == 200, result.text
        assert_no_cache(result)
        expected = saju_result(calculate_saju(Birth.model_validate(LUNAR), profile="dotong")).model_dump(mode="json")
        assert result.json() == expected
        clock[0] += 1
        changed = {"relation_text": "형", "birth": BIRTH | {"minute": 0}}
        updated = client.put(url, json=changed, headers=headers(client))
        assert updated.status_code == 200, updated.text
        assert updated.json() == changed | {
            "alias": None, "id": saved["id"], "created_at": saved["created_at"], "updated_at": clock[0]
        }
        assert client.get(SELF, headers=headers(client)).json()["birth"] == BIRTH


@pytest.mark.parametrize("method,suffix", [("get", ""), ("post", ""), ("get", "/id"), ("put", "/id"), ("get", "/id/saju")])
def test_own_birth_is_required_before_any_family_profile_operation(browser_context, method, suffix):
    with browser_context() as (client, _, _, app):
        login(client)
        url = PATH + suffix.replace("id", str(uuid4()))
        arguments = {"headers": headers(client)}
        if method in {"post", "put"}:
            arguments["json"] = PROFILE
        response = getattr(client, method)(url, **arguments)
        assert response.status_code == 403, response.text
        assert response.json()["error"]["code"] == "birth_profile_required"
        assert app.state.auth_store.counts()["woonari_auth_saju_profiles"] == 0


def test_other_members_cannot_list_read_update_or_calculate_a_profile(browser_context):
    with browser_context() as (client, _, _, _):
        registered(client)
        saved = create(client)
        first_cookies = dict(client.cookies)
        login(client, provider="google")
        client.put(SELF, json=BIRTH, headers=headers(client)).raise_for_status()
        own = create(client, PROFILE | {"alias": "other-member"})
        assert client.get(PATH, headers=headers(client)).json() == {"items": [own]}
        url = PATH + "/" + saved["id"]
        for method, suffix in [("get", ""), ("get", "/saju"), ("put", "")]:
            arguments = {"headers": headers(client)}
            if method == "put":
                arguments["json"] = PROFILE | {"alias": "overwritten"}
            response = getattr(client, method)(url + suffix, **arguments)
            assert response.status_code == 404, response.text
            assert response.json()["error"]["code"] == "saju_profile_not_found"
        client.cookies.clear()
        client.cookies.update(first_cookies)
        assert client.get(url, headers=headers(client)).json() == saved


@pytest.mark.parametrize("body", [
    PROFILE | {"relation_text": " "}, PROFILE | {"relation_text": "가" * 33},
    PROFILE | {"relation_text": "형\n동생"}, PROFILE | {"relation_text": None},
    PROFILE | {"alias": " "}, PROFILE | {"alias": "A" * 41}, PROFILE | {"alias": 74},
    PROFILE | {"birth": LUNAR | {"leap_month": True, "day": 30}},
    PROFILE | {"birth": BIRTH | {"year": 2050}}, PROFILE | {"user_id": str(uuid4())},
    PROFILE | {"birth": BIRTH | {"month": 2, "day": 30}}
])
def test_invalid_inputs_do_not_create_or_overwrite_profiles(browser_context, body):
    with browser_context() as (client, _, _, _):
        registered(client)
        saved = create(client)
        for method, url in [("post", PATH), ("put", PATH + "/" + saved["id"])]:
            response = getattr(client, method)(url, json=body, headers=headers(client))
            assert response.status_code == 422, response.text
        assert client.get(PATH, headers=headers(client)).json() == {"items": [saved]}


@pytest.mark.parametrize("method", ["post", "put"])
def test_mutations_require_matching_origin_and_access_csrf(browser_context, method):
    with browser_context() as (client, _, _, _):
        registered(client)
        saved = create(client)
        url = PATH if method == "post" else PATH + "/" + saved["id"]
        for bad_headers in [{"Origin": ORIGINS[0]}, {"Origin": ORIGINS[0], "X-Woonari-CSRF": "0" * 64}, headers(client) | {"Origin": "https://foreign.invalid"}]:
            response = getattr(client, method)(url, json=PROFILE, headers=bad_headers)
            assert response.status_code == 403, response.text
        assert client.get(PATH, headers=headers(client)).json() == {"items": [saved]}


@pytest.mark.parametrize("method", ["post", "put"])
def test_access_expiry_during_calendar_validation_prevents_the_write(browser_context, monkeypatch, method):
    with browser_context() as (client, _, clock, app):
        registered(client)
        saved = create(client)
        valid_headers = headers(client)
        original = app.state.auth_service._validate_member_birth

        def expires(birth):
            original(birth)
            clock[0] += ACCESS_SECONDS

        monkeypatch.setattr(app.state.auth_service, "_validate_member_birth", expires)
        url = PATH if method == "post" else PATH + "/" + saved["id"]
        response = getattr(client, method)(url, json=PROFILE | {"alias": "must-not-save"}, headers=valid_headers)
        assert response.status_code == 401, response.text
        assert app.state.auth_store.counts()["woonari_auth_saju_profiles"] == 1
        login(client)
        assert client.get(PATH, headers=headers(client)).json() == {"items": [saved]}


@pytest.mark.parametrize("state", ["expired", "revoked"])
def test_expired_or_revoked_access_cannot_read_or_calculate_profiles(browser_context, state):
    with browser_context() as (client, _, clock, app):
        registered(client)
        saved = create(client)
        if state == "expired":
            clock[0] += ACCESS_SECONDS
        else:
            access, _ = tokens(client)
            app.state.auth_store.logout(token_hash(access), now=clock[0])
        for suffix in ["", "/" + saved["id"], "/" + saved["id"] + "/saju"]:
            response = client.get(PATH + suffix, headers={"Origin": ORIGINS[0]})
            assert response.status_code == 401, response.text
        assert app.state.auth_store.counts()["woonari_auth_saju_profiles"] == 1


def test_multiple_profiles_can_share_birth_without_overwriting_self_or_each_other(store):
    store_login(store)
    store.put_birth_profile(digest("access-one"), birth(), now=1001)
    profile = SajuProfileInput(relation_text="가족", birth=birth())
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda _: store.create_saju_profile(digest("access-one"), profile, now=1010), range(8)))
    assert len({item.id for item in results}) == 8
    assert len(store.list_saju_profiles(digest("access-one"), now=1011)) == 8
    assert store.get_birth_profile(digest("access-one"), now=1011).birth == birth()


@pytest.mark.parametrize("version", [1, 2])
def test_sqlite_v1_v2_upgrade_preserves_existing_session_self_birth_and_marker(store, version):
    member = store_login(store)
    if version == 2:
        store.put_birth_profile(digest("access-one"), birth(), now=1001)
    with sqlite3.connect(store.path) as connection:
        connection.execute("DROP TABLE woonari_auth_saju_profiles")
        if version == 1:
            connection.execute("DROP TABLE woonari_auth_birth_profiles")
        connection.execute(f"PRAGMA user_version={version}")
        marker = connection.execute("PRAGMA application_id").fetchone()[0]
    upgraded = SQLiteAuthStore(store.path)
    upgraded.initialize()
    assert upgraded.authenticate(digest("access-one"), now=1010).id == member.user.id
    assert upgraded.get_birth_profile(digest("access-one"), now=1010).birth == (birth() if version == 2 else None)
    with sqlite3.connect(store.path) as connection:
        assert connection.execute("PRAGMA user_version").fetchone()[0] == 3
        assert connection.execute("PRAGMA application_id").fetchone()[0] == marker
        assert connection.execute("SELECT COUNT(*) FROM woonari_auth_saju_profiles").fetchone()[0] == 0


def test_modified_v2_schema_is_rejected_before_creating_profile_table(store):
    store_login(store)
    with sqlite3.connect(store.path) as connection:
        connection.execute("DROP TABLE woonari_auth_saju_profiles")
        connection.execute("PRAGMA user_version=2")
        connection.execute("ALTER TABLE woonari_auth_birth_profiles ADD COLUMN unexpected TEXT")
    assert_error("auth_storage_unavailable", SQLiteAuthStore(store.path).initialize)
    with sqlite3.connect(store.path) as connection:
        assert connection.execute("SELECT name FROM sqlite_master WHERE name='woonari_auth_saju_profiles'").fetchone() is None
        assert connection.execute("PRAGMA user_version").fetchone()[0] == 2


class ProfileSchemaCursor:
    def __init__(self, corrupt=None):
        self.corrupt = corrupt
        self.statements = []

    def execute(self, statement, parameters=()):
        self.statements.append(statement)
        if statement.startswith("SELECT TABLE_NAME,ENGINE"):
            names, rows = ["TABLE_NAME", "ENGINE"], [(parameters[0], "InnoDB")]
        elif statement.startswith("SHOW FULL COLUMNS"):
            names = ["Field", "Type", "Collation", "Null", "Extra"]
            types = {"id": "char(36)", "user_id": "char(36)", "relation_text": "varchar(32)", "alias": "varchar(40)", "gender": "varchar(6)", "calendar": "varchar(5)"}
            rows = [(name, types.get(name, "bigint"), "utf8mb4_bin" if name in types else None, "YES" if name == "alias" else "NO", "") for name in _TABLES["woonari_auth_saju_profiles"]]
            if self.corrupt == "alias_type":
                rows[3] = ("alias", "varchar(100)", "utf8mb4_bin", "YES", "")
            elif self.corrupt == "nullable":
                rows[1] = ("user_id", "char(36)", "utf8mb4_bin", "YES", "")
            elif self.corrupt == "collation":
                rows[2] = ("relation_text", "varchar(32)", "utf8mb4_general_ci", "NO", "")
        elif statement.startswith("SHOW INDEX"):
            names = ["Non_unique", "Key_name", "Seq_in_index", "Column_name", "Sub_part"]
            primary = "other_unique" if self.corrupt == "primary" else "PRIMARY"
            rows = [(0, primary, 1, "id", None)]
            rows += [(1, "idx_woonari_auth_saju_profiles_owner", number, column, None) for number, column in enumerate(("user_id", "created_at", "id"), 1)]
            if self.corrupt == "index":
                rows.pop()
            elif self.corrupt == "prefix_index":
                rows[1] = (*rows[1][:4], 12)
            elif self.corrupt == "unique_owner":
                rows.append((0, "wrong_unique", 1, "user_id", None))
        elif statement.startswith("SELECT COLUMN_NAME,REFERENCED_TABLE_NAME"):
            names = ["COLUMN_NAME", "REFERENCED_TABLE_NAME", "REFERENCED_COLUMN_NAME"]
            rows = [] if self.corrupt == "foreign" else [("user_id", "woonari_auth_users", "id")]
        else:
            raise AssertionError("Unexpected schema operation")
        self.description = [(name,) for name in names]
        self.rows = rows

    def fetchall(self):
        return self.rows


@pytest.mark.parametrize("corruption", [None, "alias_type", "nullable", "collation", "primary", "index", "prefix_index", "unique_owner", "foreign"])
def test_mysql_profile_schema_requires_owner_fk_exact_primary_and_listing_index_without_ddl(corruption):
    raw = ProfileSchemaCursor(corruption)
    if corruption:
        assert_error("auth_storage_unavailable", MySQLAuthStore._verify_mysql, _Cursor(raw, True), "woonari_auth_saju_profiles")
    else:
        assert MySQLAuthStore._verify_mysql(_Cursor(raw, True), "woonari_auth_saju_profiles")
    assert not any(statement.startswith(("CREATE ", "ALTER ", "DROP ")) for statement in raw.statements)


@pytest.mark.parametrize("problem", [None, "incompatible_existing", "missing_after_create"])
def test_mysql_management_preflights_six_existing_tables_and_only_creates_missing_seventh(monkeypatch, problem):
    class Connection:
        def __init__(self):
            self.created = False
            self.statements = []
            self.checked = []

        def cursor(self):
            return Cursor(self)

        def commit(self):
            pass

        def rollback(self):
            pass

        def close(self):
            pass

    class Cursor:
        def __init__(self, connection):
            self.connection = connection

        def execute(self, statement, parameters=()):
            self.connection.statements.append(statement)
            if statement.startswith("SELECT DATABASE()"):
                names, rows = ["name"], [("woonari",)]
            elif statement.startswith("SELECT GET_LOCK"):
                names, rows = ["acquired"], [(1,)]
            elif statement.startswith("SELECT RELEASE_LOCK"):
                names, rows = ["released"], [(1,)]
            elif statement.startswith("CREATE TABLE IF NOT EXISTS woonari_auth_saju_profiles "):
                assert self.connection.checked[:7] == list(_TABLES)
                self.connection.created = True
                names, rows = [], []
            elif statement.startswith("SHOW INDEX"):
                table = statement.split()[-1]
                column = "refresh_expires_at" if table.endswith("sessions") else "expires_at"
                names, rows = ["Key_name"], [(f"idx_{table}_{column}",)]
            else:
                raise AssertionError("Unexpected management operation")
            self.description = [(name,) for name in names]
            self.rows = rows

        def fetchall(self):
            return self.rows

        def close(self):
            pass

    connection = Connection()

    def verify(cursor, table):
        connection.checked.append(table)
        if table == "woonari_auth_birth_profiles" and problem == "incompatible_existing":
            raise DomainError("auth_storage_unavailable", "인증 스키마를 확인하세요.", 503)
        return table != "woonari_auth_saju_profiles" or (connection.created and problem != "missing_after_create")

    monkeypatch.setattr(MySQLAuthStore, "_verify_mysql", staticmethod(verify))
    if problem:
        assert_error("auth_storage_unavailable", MySQLAuthStore(lambda: connection).initialize)
    else:
        MySQLAuthStore(lambda: connection).initialize()
    creates = [statement for statement in connection.statements if statement.startswith("CREATE ")]
    assert len(creates) == (0 if problem == "incompatible_existing" else 1)
    assert not any(statement.startswith(("ALTER ", "DROP ", "DELETE ", "UPDATE ")) for statement in connection.statements)


def test_openapi_exposes_only_browser_profile_methods_and_public_saju_shape(browser_context):
    with browser_context() as (client, _, _, _):
        schema = client.get("/openapi.json").json()
        assert set(schema["paths"][PATH]) == {"get", "post"}
        assert set(schema["paths"][PATH + "/{profile_id}"]) == {"get", "put"}
        result = schema["paths"][PATH + "/{profile_id}/saju"]["get"]["responses"]["200"]
        assert result["content"]["application/json"]["schema"]["$ref"].endswith("/PublicSajuResult")
        assert "/v1/auth/me/profiles" not in schema["paths"]
