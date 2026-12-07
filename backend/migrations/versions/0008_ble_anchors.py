"""Register room anchors and attach optional BLE evidence to existing attempts."""
from alembic import op
import sqlalchemy as sa

revision = "0008_ble_anchors"
down_revision = "0007_session_qr"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "room_anchors",
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("room_id", sa.Integer, sa.ForeignKey("rooms.id"), nullable=False),
        sa.Column("credential_digest", sa.String(64), unique=True, nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True)),
        sa.Column("last_issued_at", sa.DateTime(timezone=True)),
        sa.Column("session_id", sa.Integer, sa.ForeignKey("attendance_sessions.id")),
        sa.Column("payload_digest", sa.String(64), unique=True),
        sa.Column("expires_at", sa.DateTime(timezone=True)),
    )
    op.create_table(
        "ble_evidence",
        sa.Column("session_id", sa.Integer, primary_key=True),
        sa.Column("student_id", sa.Integer, primary_key=True),
        sa.Column("anchor_id", sa.Integer, sa.ForeignKey("room_anchors.id"), nullable=False),
        sa.Column("verified_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["session_id", "student_id"],
                                ["attendance_attempts.session_id", "attendance_attempts.student_id"]),
    )


def downgrade():
    op.drop_table("ble_evidence")
    op.drop_table("room_anchors")
