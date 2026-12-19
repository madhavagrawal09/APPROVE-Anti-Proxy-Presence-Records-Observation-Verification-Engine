from functools import lru_cache
import hashlib, secrets
from datetime import datetime, timedelta, timezone
import jwt
from pwdlib import PasswordHash
from typing import Literal
from pydantic import PositiveInt, model_validator
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError
from pydantic_settings import BaseSettings, SettingsConfigDict

Environment = Literal["development", "test", "pilot", "production"]


class Settings(BaseSettings):
    environment: Environment = "development"
    app_env: Environment | None = None  # Older repository-level template.
    app_name: str = "APPROVE API"
    api_v1_prefix: str = "/api/v1"
    database_url: str = "sqlite:///./approve.db"
    jwt_secret_key: str
    jwt_algorithm: str = "HS256"
    access_token_minutes: int = 15
    roster_preview_ttl_hours: PositiveInt = 24
    activation_ttl_hours: PositiveInt = 24
    activation_peer_limit: PositiveInt = 12
    login_peer_limit: PositiveInt = 120
    login_identity_peer_limit: PositiveInt = 8
    login_window_seconds: PositiveInt = 60
    roster_preview_limit: PositiveInt = 10
    roster_preview_window_seconds: PositiveInt = 60
    refresh_token_days: int = 7
    bootstrap_admin_email: str | None = None
    bootstrap_admin_password: str | None = None
    cors_origins: str = "http://localhost:5173"
    model_config = SettingsConfigDict(env_file=".env", extra="ignore", hide_input_in_errors=True)

    @model_validator(mode="after")
    def validate_deployment(self):
        if self.app_env and "environment" in self.model_fields_set and self.app_env != self.environment:
            raise ValueError("ENVIRONMENT and APP_ENV must agree")
        if (self.app_env or self.environment) not in ("pilot", "production"):
            return self

        try:
            url = make_url(self.database_url)
        except (ArgumentError, ValueError):
            raise ValueError("Invalid pilot DATABASE_URL") from None
        if url.drivername != "postgresql+psycopg" or not url.database:
            raise ValueError("Pilot DATABASE_URL requires postgresql+psycopg and a database name")
        key = self.jwt_secret_key
        placeholders = ("replace-with", "change-me", "changeme", "placeholder", "not-for-production",
                        "not-a-production-secret", "test-only", "fixture-only")
        if (len(key.strip().encode()) < 32 or key != key.strip() or len(set(key)) == 1
                or any(marker in key.lower() for marker in placeholders)):
            raise ValueError("Pilot JWT_SECRET_KEY requires a generated non-placeholder key of at least 32 bytes")
        return self

    @property
    def allowed_origins(self): return [x.strip() for x in self.cors_origins.split(",") if x.strip()]

@lru_cache
def settings(): return Settings()

passwords = PasswordHash.recommended()
def hash_password(value: str) -> str: return passwords.hash(value)
def verify_password(value: str, encoded: str) -> bool: return passwords.verify(value, encoded)
def new_refresh_token() -> str: return secrets.token_urlsafe(48)
def hash_token(value: str) -> str: return hashlib.sha256(value.encode()).hexdigest()
def access_token(user_id: int, roles: list[str], must_change: bool, version: int = 0, *, admin_login_id: str | None = None) -> str:
    cfg=settings(); now=datetime.now(timezone.utc)
    return jwt.encode({"sub":str(user_id),"roles":roles,"version":version,"must_change_password":must_change,
      "iat":now,"exp":now+timedelta(minutes=cfg.access_token_minutes),"type":"access",
      **({"admin_login_id": admin_login_id} if admin_login_id else {})},
      cfg.jwt_secret_key,algorithm=cfg.jwt_algorithm)
def decode_access(value: str):
    cfg=settings(); data=jwt.decode(value,cfg.jwt_secret_key,algorithms=[cfg.jwt_algorithm])
    if data.get("type")!="access" or not data.get("sub"): raise jwt.InvalidTokenError()
    return data
