"""Add artifacts table (M13 — artifact storage abstraction)

Revision ID: 005
Revises: 004
Create Date: 2026-03-14 00:00:00.000000

Adds a dedicated artifacts table to replace storing full artifact payloads
inline in the tasks.artifacts JSON column. Each row may hold either an inline
payload (storage_mode='inline') or a filesystem path (storage_mode='file').

The tasks.artifacts JSON column is retained for backward compatibility but
new result submissions write artifact metadata there as refs only (no payload).
"""
from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "005"
down_revision: Union[str, None] = "004"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "artifacts",
        sa.Column("artifact_id", sa.String(128), primary_key=True),
        sa.Column(
            "task_id",
            sa.String(128),
            sa.ForeignKey("tasks.task_id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("produced_by_node_id", sa.String(64), nullable=False),
        sa.Column("artifact_type", sa.String(64), nullable=False),
        sa.Column("label", sa.String(255), nullable=True),
        sa.Column("mime_type", sa.String(128), nullable=True),
        sa.Column("size_bytes", sa.Integer, nullable=True),
        sa.Column("privacy_class", sa.String(32), nullable=False, server_default="internal"),
        sa.Column("checksum", sa.String(128), nullable=True),
        # 'inline': payload in inline_payload column
        # 'file':   payload at filesystem path in storage_path column
        sa.Column("storage_mode", sa.String(16), nullable=False, server_default="inline"),
        sa.Column("inline_payload", sa.Text, nullable=True),
        sa.Column("storage_path", sa.Text, nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_artifacts_task_id", "artifacts", ["task_id"])


def downgrade() -> None:
    op.drop_index("ix_artifacts_task_id", table_name="artifacts")
    op.drop_table("artifacts")
