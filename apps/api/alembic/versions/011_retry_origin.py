"""011 — add retry_origin column to tasks table

M25: requeue provenance. Stores whether the most recent requeue of a task
was triggered automatically by the control plane (transient failure, M18)
or manually by an operator (POST /tasks/{id}/retry, M23).

Values:
  "automatic" — system-initiated requeue after transient failure
  "manual"    — operator-initiated requeue via manual retry endpoint
  NULL        — task has never been requeued, or has reached a terminal outcome

Set when a task transitions back to pending (requeue); cleared when the task
reaches a terminal state (completed, failed, cancelled).

Revision ID: 011
Revises: 010
"""

from alembic import op
import sqlalchemy as sa

# revision identifiers
revision = "011"
down_revision = "010"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "tasks",
        sa.Column(
            "retry_origin",
            sa.String(16),
            nullable=True,
        ),
    )


def downgrade() -> None:
    op.drop_column("tasks", "retry_origin")
