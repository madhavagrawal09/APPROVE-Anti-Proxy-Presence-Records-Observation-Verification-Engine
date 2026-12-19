"""Shared server-side clock for each admin access/refresh token family."""
from datetime import timedelta, timezone
import secrets

from fastapi import HTTPException
from sqlalchemy import select, update

from app.db import AdminLoginSession, now

IDLE = timedelta(minutes=15)
ABSOLUTE = timedelta(hours=4)


def utc(value):
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def expires(session):
    return min(utc(session.idle_expires_at), utc(session.absolute_expires_at))


def metadata(session):
    return {"admin_session_expires_in": max(0, int((expires(session) - now()).total_seconds()))}


def start(db, user_id):
    stamp = now()
    session = AdminLoginSession(id=secrets.token_hex(24), user_id=user_id,
                                idle_expires_at=stamp + IDLE, absolute_expires_at=stamp + ABSOLUTE)
    db.add(session)
    db.flush()
    return session


def live(db, sid, user_id):
    session = db.get(AdminLoginSession, sid) if isinstance(sid, str) and len(sid) == 48 else None
    if session is None or session.user_id != user_id or session.revoked_at is not None or expires(session) <= now():
        raise HTTPException(401, "Admin session timed out. Sign in again.")
    return session


def touch(db, sid, user_id):
    # Acquire a writer lock before reading the deadline, including on SQLite.
    if db.get_bind().dialect.name == "sqlite":
        db.execute(update(AdminLoginSession).where(AdminLoginSession.id == sid)
                   .values(idle_expires_at=AdminLoginSession.idle_expires_at))
    session = db.scalar(select(AdminLoginSession).where(AdminLoginSession.id == sid)
                        .with_for_update().execution_options(populate_existing=True))
    stamp = now()
    if session is None or session.user_id != user_id or session.revoked_at is not None or expires(session) <= stamp:
        raise HTTPException(401, "Admin session timed out. Sign in again.")
    session.idle_expires_at = min(stamp + IDLE, utc(session.absolute_expires_at))
    db.commit()
    return metadata(session)
