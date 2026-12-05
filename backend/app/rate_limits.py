"""Atomic fixed-window quotas shared by API workers through the application database."""
import hmac
import math
from time import time

from fastapi import HTTPException
from sqlalchemy import case, or_
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from app.core import settings
from app.db import RateLimitBucket


def consume(db: Session, seconds: int, quotas: list[tuple[str, str, int]]) -> None:
    current = time()
    end = (int(current) // seconds + 1) * seconds
    insert = sqlite_insert if db.get_bind().dialect.name == "sqlite" else postgres_insert
    for scope, key, limit in quotas:
        # A secret-keyed 16-bit slot caps each scope at 65,536 rows.
        digest = hmac.digest(settings().jwt_secret_key.encode(), key.encode(), "sha256")
        slot = int.from_bytes(digest[:2], "big")
        expired = RateLimitBucket.window_end <= int(current)
        statement = insert(RateLimitBucket).values(scope=scope, slot=slot, window_end=end, attempts=1)
        statement = statement.on_conflict_do_update(
            index_elements=["scope", "slot"],
            set_={"window_end": case((expired, end), else_=RateLimitBucket.window_end),
                  "attempts": case((expired, 1), else_=RateLimitBucket.attempts + 1)},
            where=or_(expired, RateLimitBucket.attempts < limit),
        )
        if db.execute(statement.returning(RateLimitBucket.slot)).scalar_one_or_none() is None:
            bucket_end = db.get(RateLimitBucket, (scope, slot)).window_end
            db.rollback()
            raise HTTPException(429, "Too many requests", headers={
                "Retry-After": str(max(1, math.ceil(bucket_end - current)))})
    # Persist the charge even if password verification or workbook validation fails.
    db.commit()
