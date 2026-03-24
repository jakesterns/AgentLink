"""Initial schema: nodes and agents tables

Revision ID: 001
Revises:
Create Date: 2026-03-13 00:00:00.000000
"""
from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "001"
down_revision: Union[str, None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "nodes",
        sa.Column("node_id", sa.String(64), primary_key=True),
        sa.Column("owner_id", sa.String(64), nullable=False),
        sa.Column("org_id", sa.String(64), nullable=True),
        sa.Column("device_name", sa.String(255), nullable=False),
        sa.Column("platform", sa.String(64), nullable=False),
        sa.Column("hardware_profile", sa.JSON(), nullable=True),
        sa.Column("status", sa.String(32), nullable=False, server_default="enrolling"),
        sa.Column("privacy_mode", sa.String(32), nullable=False, server_default="internal"),
        sa.Column("installed_adapters", sa.JSON(), nullable=False, server_default="[]"),
        sa.Column("capabilities", sa.JSON(), nullable=False, server_default="{}"),
        sa.Column("last_heartbeat", sa.DateTime(timezone=True), nullable=True),
        sa.Column("version", sa.String(32), nullable=False),
        sa.Column("public_key", sa.Text(), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_nodes_status", "nodes", ["status"])
    op.create_index("ix_nodes_owner_id", "nodes", ["owner_id"])
    op.create_index("ix_nodes_last_heartbeat", "nodes", ["last_heartbeat"])

    op.create_table(
        "agents",
        sa.Column("agent_id", sa.String(128), primary_key=True),
        sa.Column(
            "node_id",
            sa.String(64),
            sa.ForeignKey("nodes.node_id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("display_name", sa.String(255), nullable=False),
        sa.Column("role", sa.String(255), nullable=True),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("runtime_type", sa.String(64), nullable=False),
        sa.Column("capabilities", sa.JSON(), nullable=False, server_default="[]"),
        sa.Column("input_modes", sa.JSON(), nullable=False, server_default="[]"),
        sa.Column("output_modes", sa.JSON(), nullable=False, server_default="[]"),
        sa.Column(
            "supported_task_categories", sa.JSON(), nullable=False, server_default="[]"
        ),
        sa.Column("privacy_class", sa.String(32), nullable=False, server_default="internal"),
        sa.Column("requires_approval", sa.Boolean(), nullable=False, server_default="false"),
        sa.Column("status", sa.String(32), nullable=False, server_default="available"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_agents_node_id", "agents", ["node_id"])
    op.create_index("ix_agents_status", "agents", ["status"])
    op.create_index("ix_agents_runtime_type", "agents", ["runtime_type"])


def downgrade() -> None:
    op.drop_table("agents")
    op.drop_table("nodes")
