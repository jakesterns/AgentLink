"""Add tasks table

Revision ID: 002
Revises: 001
Create Date: 2026-03-13 00:00:00.000000
"""
from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "002"
down_revision: Union[str, None] = "001"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "tasks",
        sa.Column("task_id", sa.String(128), primary_key=True),
        sa.Column("task_type", sa.String(128), nullable=False),
        sa.Column("requester_node_id", sa.String(64), nullable=False),
        sa.Column("requester_user_id", sa.String(128), nullable=False),
        sa.Column("target_node_id", sa.String(64), nullable=True),
        sa.Column("target_agent_id", sa.String(128), nullable=True),
        sa.Column("payload", sa.JSON(), nullable=False),
        sa.Column("privacy_class", sa.String(32), nullable=False, server_default="internal"),
        sa.Column("priority", sa.Integer(), nullable=False, server_default="5"),
        sa.Column("budget_hints", sa.JSON(), nullable=True),
        sa.Column("status", sa.String(32), nullable=False, server_default="pending"),
        sa.Column("policy_decision", sa.JSON(), nullable=True),
        sa.Column("artifacts", sa.JSON(), nullable=False, server_default="[]"),
        sa.Column("error", sa.JSON(), nullable=True),
        sa.Column("deadline", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_tasks_status", "tasks", ["status"])
    op.create_index("ix_tasks_target_node_id", "tasks", ["target_node_id"])
    op.create_index("ix_tasks_target_agent_id", "tasks", ["target_agent_id"])
    op.create_index("ix_tasks_created_at", "tasks", ["created_at"])
    op.create_index("ix_tasks_requester_node_id", "tasks", ["requester_node_id"])


def downgrade() -> None:
    op.drop_table("tasks")
