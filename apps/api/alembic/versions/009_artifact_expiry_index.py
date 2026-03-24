"""009 — add index on artifacts.expires_at

M22: artifact retention cleanup. The background cleanup task queries
artifacts WHERE expires_at <= now, so an index on this column makes
the cleanup sweep efficient even with large artifact tables.

Revision ID: 009
Revises: 008
"""

from alembic import op

# revision identifiers
revision = "009"
down_revision = "008"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_index("ix_artifacts_expires_at", "artifacts", ["expires_at"])


def downgrade() -> None:
    op.drop_index("ix_artifacts_expires_at", table_name="artifacts")
