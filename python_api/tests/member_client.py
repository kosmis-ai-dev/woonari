"""CR-041: API calculations use real sessions in an isolated temporary store."""

import secrets
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory

from fastapi.testclient import TestClient

from app.auth_models import ACCESS_SECONDS, REFRESH_SECONDS, SocialIdentity, SocialProvider
from app.auth_service import token_hash
from app.auth_store import SQLiteAuthStore


@contextmanager
def member_client(application, **options):
    """Authenticate the test client without replacing the login dependency."""
    service = application.state.auth_service
    assert service is not None and application.state.settings.woonari_env != "production"
    previous = application.state.auth_store
    with TemporaryDirectory(prefix="woonari-member-api-") as directory:
        store = SQLiteAuthStore(Path(directory) / "auth.sqlite3")
        store.initialize()
        now = service.clock()
        access = "wn_at_" + secrets.token_urlsafe(32)
        refresh = "wn_rt_" + secrets.token_urlsafe(32)
        store.login(
            SocialIdentity(provider=SocialProvider.naver, subject="isolated-api-test-member"),
            access_hash=token_hash(access), refresh_hash=token_hash(refresh),
            access_expires_at=now + ACCESS_SECONDS, refresh_expires_at=now + REFRESH_SECONDS, now=now
        )
        application.state.auth_store = store
        service.store = store
        try:
            with TestClient(application, **options) as client:
                client.headers["Authorization"] = "Bearer " + access
                yield client
        finally:
            application.state.auth_store = previous
            service.store = previous
