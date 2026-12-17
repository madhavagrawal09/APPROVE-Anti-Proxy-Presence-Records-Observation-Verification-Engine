"""Queue student-submitted keys without granting device registration."""
from alembic import op
import sqlalchemy as sa

revision = "0011_device_enrollment_queue"
down_revision = "0010_faculty_review"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "student_device_requests",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("student_id", sa.Integer, sa.ForeignKey("students.id"), nullable=False, unique=True),
        sa.Column("public_key", sa.String(130), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade():
    op.drop_table("student_device_requests")
