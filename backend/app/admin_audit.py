"""Admin-visible allowlist of operational audit events, not a raw log export."""
import json
from datetime import timezone

from sqlalchemy import and_, or_, select

from app.db import AuditLog, User

EVENTS = {
    "roster.confirm": ("Roster imported", "roster_import"),
    "directory.name.correct": ("Name corrected", ("student", "faculty")),
    "directory.enrollment.transfer": ("Student transferred", "student"),
    "directory.enrollment.end": ("Student de-enrolled", "student"),
    "teaching_assignment.create": ("Teaching assignment added", "teaching_assignment"),
    "attendance.review": ("Attendance corrected", "attendance_outcome"),
}
FIELDS = {
    "directory.name.correct": ("previous_name", "full_name"),
    "directory.enrollment.transfer": ("from_section", "to_section"),
    "directory.enrollment.end": ("from_section",),
    "attendance.review": ("previous", "status", "session_id", "student_id"),
}


def history(db, *, action=None, before_id=None):
    query = select(AuditLog, User.username).outerjoin(User, User.id == AuditLog.actor_user_id)
    allowed = ((action, EVENTS[action]),) if action is not None else EVENTS.items()
    query = query.where(or_(*(and_(AuditLog.action == key,
        AuditLog.entity_type.in_(kinds if isinstance(kinds, tuple) else (kinds,)))
        for key, (_, kinds) in allowed)))
    if before_id is not None:
        query = query.where(AuditLog.id < before_id)
    rows = db.execute(query.order_by(AuditLog.id.desc()).limit(51)).all()
    items = []
    for row, username in rows[:50]:
        label, _ = EVENTS[row.action]
        try:
            details = json.loads(row.details or "{}")
        except (TypeError, ValueError):
            details = {}
        if not isinstance(details, dict):
            details = {}
        fields = {k: details[k] for k in FIELDS.get(row.action, ())
                  if type(details.get(k)) in (int, str)}
        reason = details.get("reason")
        stamp = row.created_at
        items.append({
            "id": row.id, "action": row.action, "label": label, "actor": username,
            "actor_user_id": row.actor_user_id, "entity_type": row.entity_type, "entity_id": row.entity_id,
            "created_at": stamp if stamp.tzinfo else stamp.replace(tzinfo=timezone.utc),
            "reason": reason if isinstance(reason, str) and row.action != "roster.confirm" else None,
            "changes": fields,
        })
    return {"items": items, "before_id": rows[49][0].id if len(rows) > 50 else None}
