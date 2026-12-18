from datetime import datetime, timedelta, timezone

from app.session_qr import display_payload


def test_display_rotates_at_fifteen_seconds_without_session_overlap():
    start = datetime(2026, 12, 18, tzinfo=timezone.utc)
    boundary = start + timedelta(seconds=15)
    first, expiry = display_payload(1, start)
    assert expiry == boundary
    assert display_payload(1, boundary - timedelta(milliseconds=1)) == (first, expiry)
    second, next_expiry = display_payload(1, boundary)
    assert second != first
    assert next_expiry == boundary + timedelta(seconds=15)
    assert display_payload(2, boundary)[0] != second
