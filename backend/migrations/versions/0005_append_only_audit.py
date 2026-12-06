"""Protect PostgreSQL audit events against in-place changes and removal."""
from alembic import op

revision = "0005_append_only_audit"
down_revision = "0004_first_login"
branch_labels = None
depends_on = None


def upgrade():
    if op.get_context().dialect.name == "postgresql":
        op.execute("""
            CREATE FUNCTION reject_audit_log_mutation() RETURNS trigger
            LANGUAGE plpgsql AS $$
            BEGIN
                RAISE EXCEPTION 'audit_logs is append-only' USING ERRCODE = '42501';
            END;
            $$
        """)
        op.execute("""
            CREATE TRIGGER audit_logs_append_only
            BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_logs
            FOR EACH STATEMENT EXECUTE FUNCTION reject_audit_log_mutation()
        """)


def downgrade():
    if op.get_context().dialect.name == "postgresql":
        op.execute("DROP TRIGGER audit_logs_append_only ON audit_logs")
        op.execute("DROP FUNCTION reject_audit_log_mutation()")
