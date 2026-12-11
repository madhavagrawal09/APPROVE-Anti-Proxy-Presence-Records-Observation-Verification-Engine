"""Register student signing keys and record optional proof of possession."""
import sqlalchemy as sa
from alembic import op

revision = "0009_device_binding"
down_revision = "0008_ble_anchors"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table("student_devices",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("student_id", sa.Integer, sa.ForeignKey("students.id"), nullable=False),
        sa.Column("public_key", sa.String(130), nullable=False, unique=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True)),
        sa.Column("challenge_digest", sa.String(64)),
        sa.Column("challenge_session_id", sa.Integer, sa.ForeignKey("attendance_sessions.id")),
        sa.Column("expires_at", sa.DateTime(timezone=True)))
    active = sa.text("revoked_at IS NULL")
    op.create_index("uq_student_device_active", "student_devices", ["student_id"], unique=True,
                    postgresql_where=active, sqlite_where=active)
    op.create_table("device_evidence",
        sa.Column("session_id", sa.Integer, primary_key=True),
        sa.Column("student_id", sa.Integer, primary_key=True),
        sa.Column("device_id", sa.Integer, sa.ForeignKey("student_devices.id"), nullable=False),
        sa.Column("verified_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["session_id", "student_id"], ["attendance_attempts.session_id", "attendance_attempts.student_id"]))


def downgrade():
    op.drop_table("device_evidence")
    op.drop_table("student_devices")
