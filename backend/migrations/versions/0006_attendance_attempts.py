"""Record one pending check-in per frozen session participant."""
import sqlalchemy as sa
from alembic import op

revision = "0006_attendance_attempts"
down_revision = "0005_append_only_audit"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "attendance_attempts",
        sa.Column("session_id", sa.Integer, primary_key=True),
        sa.Column("student_id", sa.Integer, primary_key=True),
        sa.Column("attempted_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.ForeignKeyConstraint(["session_id", "student_id"],
                                ["session_participants.session_id", "session_participants.student_id"]),
        sa.CheckConstraint("status = 'PENDING_REVIEW'", name="attendance_attempt_pending"),
    )


def downgrade():
    op.drop_table("attendance_attempts")
