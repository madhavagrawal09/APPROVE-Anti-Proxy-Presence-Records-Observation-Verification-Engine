"""Whole-section teaching assignments and manually closed sessions."""
from alembic import op
import sqlalchemy as sa

revision = "0002_faculty_sessions"
down_revision = "0001_phase1"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "teaching_assignments",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("faculty_id", sa.Integer, sa.ForeignKey("faculty.id"), nullable=False),
        sa.Column("section_id", sa.Integer, sa.ForeignKey("sections.id"), nullable=False),
        sa.Column("subject_id", sa.Integer, sa.ForeignKey("subjects.id"), nullable=False),
        sa.UniqueConstraint("faculty_id", "section_id", "subject_id"),
    )
    op.create_table(
        "attendance_sessions",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("assignment_id", sa.Integer, sa.ForeignKey("teaching_assignments.id"), nullable=False),
        sa.Column("room_id", sa.Integer, sa.ForeignKey("rooms.id"), nullable=False),
        sa.Column("topic", sa.String(200), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("closed_at", sa.DateTime(timezone=True)),
    )
    op.create_table(
        "session_participants",
        sa.Column("session_id", sa.Integer, sa.ForeignKey("attendance_sessions.id"), primary_key=True),
        sa.Column("student_id", sa.Integer, sa.ForeignKey("students.id"), primary_key=True),
    )


def downgrade():
    op.drop_table("session_participants")
    op.drop_table("attendance_sessions")
    op.drop_table("teaching_assignments")
