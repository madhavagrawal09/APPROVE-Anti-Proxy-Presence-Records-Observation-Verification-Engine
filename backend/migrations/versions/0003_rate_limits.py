"""Shared, bounded request counters for login and roster previews."""
from alembic import op
import sqlalchemy as sa

revision = "0003_rate_limits"
down_revision = "0002_faculty_sessions"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "rate_limit_buckets",
        sa.Column("scope", sa.String(24), primary_key=True),
        sa.Column("slot", sa.Integer, primary_key=True),
        sa.Column("window_end", sa.BigInteger, nullable=False),
        sa.Column("attempts", sa.Integer, nullable=False),
    )


def downgrade():
    op.drop_table("rate_limit_buckets")
