"""Add retry metadata columns to tasks table (M18 — bounded retry semantics)

Revision ID: 007
Revises: 006
Create Date: 2026-03-15 00:00:00.000000

Adds three columns to the tasks table to support bounded retry / failure
classification semantics introduced in Milestone 18.

  attempt_count     INTEGER NOT NULL DEFAULT 0
    Incremented each time the task is claimed (transitions pending → executing).
    Allows the control plane and dashboard to know how many execution attempts
    have been made.

  max_attempts      INTEGER NOT NULL DEFAULT 1
    Maximum number of execution attempts before a transient failure is treated as
    terminal (exhausted). Default of 1 preserves existing no-retry behaviour for
    all tasks created prior to M18.

  last_failure_class  VARCHAR(32) NULLABLE
    Stores the failure classification from the most recent failed attempt:
      "transient"  — error is likely recoverable; retry may succeed
      "terminal"   — error is permanent; retry would not help
    NULL while the task is pending / executing / completed.

Retry requeue logic (enforced in TaskRepository.submit_result()):
  - A failed result with failure_class="transient" AND attempt_count < max_attempts
    causes the task to transition back to pending (requeue) rather than to failed.
  - When attempt_count reaches max_attempts, the task transitions to failed with
    last_failure_class="transient" (exhausted marker).
  - failure_class="terminal" is always final — no requeue regardless of max_attempts.
"""
from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = "007"
down_revision = "006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "tasks",
        sa.Column("attempt_count", sa.Integer(), nullable=False, server_default="0"),
    )
    op.add_column(
        "tasks",
        sa.Column("max_attempts", sa.Integer(), nullable=False, server_default="1"),
    )
    op.add_column(
        "tasks",
        sa.Column("last_failure_class", sa.String(32), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("tasks", "last_failure_class")
    op.drop_column("tasks", "max_attempts")
    op.drop_column("tasks", "attempt_count")
