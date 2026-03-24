"""Add adapter_statuses column to nodes table (M17 — adapter health semantics)

Revision ID: 006
Revises: 005
Create Date: 2026-03-14 00:00:00.000000

Adds adapter_statuses JSON column to the nodes table so the control plane can
store and return per-adapter health state received via heartbeat payloads.

The column is nullable:
  - NULL   → node has not yet sent a heartbeat with adapter_statuses
  - JSON[] → list of AdapterStatusSummary objects from the most recent heartbeat

Each element has the shape:
  {
    "adapter_type": str,       # e.g. "generic_rest"
    "agent_count": int,        # agents returned by last discovery
    "last_status": str,        # "ok" | "failed" | "unknown"
    "last_error": str | null,  # error message if last_status="failed"
    "last_discovery_at": str | null  # ISO 8601 timestamp of last discovery
  }
"""
from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = "006"
down_revision = "005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "nodes",
        sa.Column("adapter_statuses", sa.JSON(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("nodes", "adapter_statuses")
