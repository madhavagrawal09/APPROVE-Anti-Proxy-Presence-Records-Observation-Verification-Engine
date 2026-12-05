"""Initial APPROVE Phase 1 schema."""
from alembic import op
from app.db import Base
import app.db
revision="0001_phase1"
down_revision=None
branch_labels=None
depends_on=None
# This legacy baseline uses ORM metadata. Limit it to the original tables so
# subsequent revisions own their tables on both upgrade and downgrade.
PHASE1_TABLES = [Base.metadata.tables[name] for name in (
    "users", "roles", "user_roles", "departments", "branches", "academic_years",
    "semesters", "sections", "subjects", "rooms", "students", "faculty",
    "student_enrollments", "refresh_sessions", "roster_imports", "roster_import_rows", "audit_logs",
)]


def upgrade(): Base.metadata.create_all(bind=op.get_bind(), tables=PHASE1_TABLES)
def downgrade(): Base.metadata.drop_all(bind=op.get_bind(), tables=PHASE1_TABLES)
