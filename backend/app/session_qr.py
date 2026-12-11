"""Authenticated classroom display payload for a fixed server-time window."""
import hmac
from datetime import datetime, timezone

from app.core import settings

WINDOW_SECONDS = 30


def display_payload(session_id: int, at: datetime) -> tuple[str, datetime]:
    generation = int(at.timestamp()) // WINDOW_SECONDS
    key = hmac.digest(settings().jwt_secret_key.encode(), b"approve/session-display/v1", "sha256")
    message = f"{session_id}:{generation}".encode("ascii")
    proof = "qr1." + hmac.digest(key, message, "sha256").hex()
    expiry = datetime.fromtimestamp((generation + 1) * WINDOW_SECONDS, timezone.utc)
    return proof, expiry
