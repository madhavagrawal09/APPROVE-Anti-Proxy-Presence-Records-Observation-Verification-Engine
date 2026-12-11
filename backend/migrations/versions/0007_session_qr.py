"""Record when a session display payload was first validated for an attempt."""
from alembic import op
import sqlalchemy as sa

revision = "0007_session_qr"
down_revision = "0006_attendance_attempts"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("attendance_attempts", sa.Column("qr_verified_at", sa.DateTime(timezone=True)))


def downgrade():
    op.drop_column("attendance_attempts", "qr_verified_at")
