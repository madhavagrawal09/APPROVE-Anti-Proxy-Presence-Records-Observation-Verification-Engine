"""Track activation and credential versions independently of account eligibility."""
from alembic import op
import sqlalchemy as sa

revision = "0004_first_login"
down_revision = "0003_rate_limits"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "credential_states",
        sa.Column("user_id", sa.Integer, sa.ForeignKey("users.id"), primary_key=True),
        sa.Column("version", sa.Integer, nullable=False),
        sa.Column("pending", sa.Boolean, nullable=False),
        sa.Column("code_digest", sa.String(64), unique=True),
        sa.Column("expires_at", sa.DateTime(timezone=True)),
    )


def downgrade():
    op.drop_table("credential_states")
