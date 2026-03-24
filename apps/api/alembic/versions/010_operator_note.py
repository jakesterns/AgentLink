"""010 — add operator_note column to tasks table

M24: operator action traceability. Stores the optional human-readable
note supplied by the operator when manually retrying or cancelling a
task via POST /tasks/{id}/retry or POST /tasks/{id}/cancel.

Set each time an operator-driven action is performed; records the note
from the most recent such action. Null when no note was provided.

Revision ID: 010
Revises: 009
"""

from alembic import op
import sqlalchemy as sa

# revision identifiers
revision = "010"
down_revision = "009"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "tasks",
        sa.Column(
            "operator_note",
            sa.Text,
            nullable=True,
        ),
    )


def downgrade() -> None:
    op.drop_column("tasks", "operator_note")
