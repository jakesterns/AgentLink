"""Multi-user: organizations, memberships, invites, trust links

Adds the multi-user authorization model:
  - organizations table: shared workspaces scoping all resources
  - org_memberships table: RBAC role bindings (owner/admin/operator/viewer)
  - org_invites table: short-lived invite tokens for org onboarding
  - trust_links table: directional peer trust between nodes
  - org_id columns on tasks and audit_events for org scoping

Revision ID: 012
Revises: 011
Create Date: 2026-03-31 00:00:00.000000
"""
from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "012"
down_revision: Union[str, None] = "011"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # ── Organizations ────────────────────────────────────────────────────────
    op.create_table(
        "organizations",
        sa.Column("org_id", sa.String(64), primary_key=True),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("slug", sa.String(128), nullable=False, unique=True),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_organizations_slug", "organizations", ["slug"], unique=True)

    # ── Organization memberships ─────────────────────────────────────────────
    op.create_table(
        "org_memberships",
        sa.Column("membership_id", sa.String(64), primary_key=True),
        sa.Column(
            "org_id",
            sa.String(64),
            sa.ForeignKey("organizations.org_id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("operator_id", sa.String(128), nullable=False),
        sa.Column("role", sa.String(32), nullable=False, server_default="operator"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_org_memberships_org_id", "org_memberships", ["org_id"])
    op.create_index("ix_org_memberships_operator_id", "org_memberships", ["operator_id"])
    op.create_index(
        "ix_org_memberships_org_operator",
        "org_memberships",
        ["org_id", "operator_id"],
        unique=True,
    )

    # ── Organization invites ─────────────────────────────────────────────────
    op.create_table(
        "org_invites",
        sa.Column("invite_id", sa.String(64), primary_key=True),
        sa.Column(
            "org_id",
            sa.String(64),
            sa.ForeignKey("organizations.org_id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("invited_by", sa.String(128), nullable=False),
        sa.Column("invite_token", sa.String(128), nullable=False, unique=True),
        sa.Column("role", sa.String(32), nullable=False, server_default="operator"),
        sa.Column("status", sa.String(32), nullable=False, server_default="pending"),
        sa.Column("accepted_by", sa.String(128), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_org_invites_org_id", "org_invites", ["org_id"])
    op.create_index("ix_org_invites_token", "org_invites", ["invite_token"], unique=True)
    op.create_index("ix_org_invites_status", "org_invites", ["status"])

    # ── Trust links ──────────────────────────────────────────────────────────
    op.create_table(
        "trust_links",
        sa.Column("link_id", sa.String(64), primary_key=True),
        sa.Column(
            "org_id",
            sa.String(64),
            sa.ForeignKey("organizations.org_id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("node_a_id", sa.String(64), nullable=False),
        sa.Column("node_b_id", sa.String(64), nullable=False),
        sa.Column("status", sa.String(32), nullable=False, server_default="active"),
        sa.Column("created_by", sa.String(128), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_trust_links_org_id", "trust_links", ["org_id"])
    op.create_index("ix_trust_links_node_a", "trust_links", ["node_a_id"])
    op.create_index("ix_trust_links_node_b", "trust_links", ["node_b_id"])

    # ── Add org_id to existing tables ────────────────────────────────────────
    op.add_column("tasks", sa.Column("org_id", sa.String(64), nullable=True))
    op.add_column("audit_events", sa.Column("org_id", sa.String(64), nullable=True))


def downgrade() -> None:
    op.drop_column("audit_events", "org_id")
    op.drop_column("tasks", "org_id")
    op.drop_table("trust_links")
    op.drop_table("org_invites")
    op.drop_table("org_memberships")
    op.drop_table("organizations")
