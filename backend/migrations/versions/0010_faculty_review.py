"""Track faculty attendance outcomes separately from submitted evidence."""
from alembic import op
import sqlalchemy as sa

revision = "0010_faculty_review"
down_revision = "0009_device_binding"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "attendance_outcomes",
        sa.Column("session_id", sa.Integer, primary_key=True),
        sa.Column("student_id", sa.Integer, primary_key=True),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("version", sa.Integer, nullable=False),
        sa.Column("reviewer_user_id", sa.Integer, sa.ForeignKey("users.id")),
        sa.Column("reason", sa.String(500)),
        sa.Column("reviewed_at", sa.DateTime(timezone=True)),
        sa.ForeignKeyConstraint(["session_id", "student_id"], ["session_participants.session_id", "session_participants.student_id"]),
        sa.CheckConstraint("status IN ('PENDING_REVIEW', 'ABSENT', 'PRESENT')"),
    )
    # Previous code could discard failed QR/BLE submissions, even in sessions still open.
    op.execute("""INSERT INTO attendance_outcomes (session_id, student_id, status, version)
                  SELECT session_id, student_id, 'PENDING_REVIEW', 0 FROM session_participants""")


def downgrade():
    op.drop_table("attendance_outcomes")
