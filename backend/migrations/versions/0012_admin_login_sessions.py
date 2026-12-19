"""Attach admin refresh tokens to an idle and absolute session deadline."""
from alembic import op
import sqlalchemy as sa

revision = "0012_admin_login_sessions"
down_revision = "0011_device_enrollment_queue"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "admin_login_sessions",
        sa.Column("id", sa.String(48), primary_key=True),
        sa.Column("user_id", sa.Integer, sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("idle_expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("absolute_expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_admin_login_sessions_user_id", "admin_login_sessions", ["user_id"])
    op.create_table(
        "admin_refresh_links",
        sa.Column("refresh_session_id", sa.Integer, sa.ForeignKey("refresh_sessions.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("admin_login_id", sa.String(48), sa.ForeignKey("admin_login_sessions.id", ondelete="CASCADE"), nullable=False),
    )
    op.create_index("ix_admin_refresh_links_admin_login_id", "admin_refresh_links", ["admin_login_id"])


def downgrade():
    op.drop_table("admin_refresh_links")
    op.drop_table("admin_login_sessions")
