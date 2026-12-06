import secrets

import pytest
from pydantic import ValidationError

from app.core import Settings


@pytest.mark.parametrize("override,field", [
    ({"database_url": "sqlite://"}, "DATABASE_URL"),
    ({"database_url": "postgresql+psycopg://user:sensitive@host:bad/db"}, "DATABASE_URL"),
    ({"jwt_secret_key": "short-sensitive"}, "JWT_SECRET_KEY"),
    ({"jwt_secret_key": "replace-with-a-long-random-secret"}, "JWT_SECRET_KEY"),
    ({"jwt_secret_key": " " * 40}, "JWT_SECRET_KEY"),
    ({"environment": "piolt"}, "environment"),
    ({"app_env": "development"}, "must agree"),
])
def test_reject_invalid_pilot_settings(override, field):
    values = dict(environment="pilot", database_url="postgresql+psycopg://db/pilot",
                  jwt_secret_key=secrets.token_urlsafe(48))
    with pytest.raises(ValidationError) as error:
        Settings(_env_file=None, **(values | override))
    assert field in str(error.value)
    assert "sensitive" not in str(error.value)
    assert values["jwt_secret_key"] not in str(error.value)


def test_missing_secret_redacts_database_credentials(monkeypatch):
    monkeypatch.delenv("JWT_SECRET_KEY", raising=False)
    with pytest.raises(ValidationError) as error:
        Settings(_env_file=None, environment="pilot", database_url="postgresql+psycopg://user:sensitive@db/pilot")
    assert "jwt_secret_key" in str(error.value)
    assert "sensitive" not in str(error.value)


@pytest.mark.parametrize("mode", ["pilot", "production"])
def test_protected_modes(mode):
    Settings(_env_file=None, environment=mode, database_url="postgresql+psycopg://db/pilot",
             jwt_secret_key=secrets.token_urlsafe(48))
