"""008 — add retry_after column to tasks table

M19: scheduled retry with exponential backoff. Requeued tasks are not
claimable until retry_after <= now. Null for tasks that have never been
requeued or for non-retryable tasks.

Revision ID: 008
Revises: 007
"""

from alembic import op
import sqlalchemy as sa

# revision identifiers
revision = "008"
down_revision = "007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "tasks",
        sa.Column(
            "retry_after",
            sa.DateTime(timezone=True),
            nullable=True,
        ),
    )


def downgrade() -> None:
    op.drop_column("tasks", "retry_after")
