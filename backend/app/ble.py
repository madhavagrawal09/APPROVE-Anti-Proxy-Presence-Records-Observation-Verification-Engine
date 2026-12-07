"""Compact, opaque advertisement issued to an authenticated online room anchor."""
from datetime import datetime, timezone
import hmac


def advertisement(credential: str, session_id: int, at: datetime) -> tuple[str, datetime]:
    window = int(at.timestamp()) // 30
    message = f"approve/ble/v1:{session_id}:{window}".encode("ascii")
    payload = hmac.digest(credential.encode("ascii"), message, "sha256")[:16]
    return payload.hex(), datetime.fromtimestamp((window + 1) * 30, timezone.utc)
