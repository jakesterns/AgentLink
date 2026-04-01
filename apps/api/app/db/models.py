"""
AgentLink API — SQLAlchemy ORM models

These models define the database schema for the AgentLink control plane.
They mirror the Pydantic domain models in app/models/ but are optimised
for relational storage (PostgreSQL in production, SQLite for tests).

Schema design notes:
  - node_id / agent_id are user-supplied UUIDs (strings), not serial ints.
    This preserves the local-first identity model: the node owns its ID.
  - Capabilities and related JSON blobs use the SQLAlchemy JSON type.
    This maps to JSONB on PostgreSQL and TEXT/JSON on SQLite — portable
    for testing without sacrificing Postgres query power in production.
  - All timestamps are timezone-aware (UTC).
  - AuditEventRecord uses `metadata_` as the Python attribute name to
    avoid shadowing SQLAlchemy's class-level `Base.metadata` attribute.
    The database column is still named "metadata".

Multi-user models (Phase 4):
  - OrganizationRecord: shared workspace scoping all resources
  - OrgMembershipRecord: ties operators to organizations with RBAC roles
  - OrgInviteRecord: short-lived invite tokens for joining an org
  - TrustLinkRecord: peer-to-peer trust relationships between nodes

  ArtifactRecord (M13): stores artifact metadata and either the inline
    payload or a filesystem path depending on storage_mode.
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, JSON, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


class NodeRecord(Base):
    """Persistent record of an enrolled AgentLink node."""

    __tablename__ = "nodes"

    node_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    owner_id: Mapped[str] = mapped_column(String(64), nullable=False)
    org_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    device_name: Mapped[str] = mapped_column(String(255), nullable=False)
    platform: Mapped[str] = mapped_column(String(64), nullable=False)
    hardware_profile: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # status stored as a plain string to avoid Postgres ENUM type management
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="enrolling")
    privacy_mode: Mapped[str] = mapped_column(String(32), nullable=False, default="internal")
    installed_adapters: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    # capabilities stored as the full CapabilitySummary JSON blob
    capabilities: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    last_heartbeat: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    version: Mapped[str] = mapped_column(String(32), nullable=False)
    # Ed25519 public key PEM — stored for future request-signing verification
    public_key: Mapped[str] = mapped_column(Text, nullable=False, default="")
    # Per-adapter health state from the most recent heartbeat (M17).
    # Null if the node has not yet sent a heartbeat with adapter_statuses.
    adapter_statuses: Mapped[list | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    # One node has many agents
    agents: Mapped[list[AgentRecord]] = relationship(
        "AgentRecord",
        back_populates="node",
        cascade="all, delete-orphan",
        lazy="selectin",
    )

    def __repr__(self) -> str:
        return f"<NodeRecord {self.node_id!r} device={self.device_name!r} status={self.status!r}>"


class AgentRecord(Base):
    """
    Persistent record of an agent discovered on a node.

    Agents are created/updated via the capability publication endpoint.
    They are soft-owned by their node — deleting the node cascades to agents.
    """

    __tablename__ = "agents"

    agent_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    node_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("nodes.node_id", ondelete="CASCADE"), nullable=False
    )
    display_name: Mapped[str] = mapped_column(String(255), nullable=False)
    role: Mapped[str | None] = mapped_column(String(255), nullable=True)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    runtime_type: Mapped[str] = mapped_column(String(64), nullable=False)
    # capabilities, input_modes, output_modes, supported_task_categories as JSON arrays
    capabilities: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    input_modes: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    output_modes: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    supported_task_categories: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    privacy_class: Mapped[str] = mapped_column(String(32), nullable=False, default="internal")
    requires_approval: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="available")
    # ISO 8601 timestamp of when this agent was last seen during rediscovery. (M11)
    last_discovered_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    # Back-reference to parent node
    node: Mapped[NodeRecord] = relationship("NodeRecord", back_populates="agents")

    def __repr__(self) -> str:
        return f"<AgentRecord {self.agent_id!r} node={self.node_id!r} status={self.status!r}>"


class TaskRecord(Base):
    """
    Persistent record of a routed task.

    Tasks are created by the control plane when a client submits work.
    The target node polls for pending tasks, claims them (sets executing),
    then submits a result (sets completed or failed).

    Artifacts are stored inline as a JSON array of full Artifact objects.
    The Task Pydantic response strips payloads to ArtifactRef — callers
    must fetch GET /tasks/{id}/artifacts to retrieve full artifact content.
    """

    __tablename__ = "tasks"

    task_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    org_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    task_type: Mapped[str] = mapped_column(String(128), nullable=False)
    requester_node_id: Mapped[str] = mapped_column(String(64), nullable=False)
    requester_user_id: Mapped[str] = mapped_column(String(128), nullable=False)
    # target_node_id set by routing engine at creation time; null if unroutable
    target_node_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    target_agent_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    # payload stored as the full TaskPayload JSON blob
    payload: Mapped[dict] = mapped_column(JSON, nullable=False)
    privacy_class: Mapped[str] = mapped_column(String(32), nullable=False, default="internal")
    priority: Mapped[int] = mapped_column(Integer, nullable=False, default=5)
    budget_hints: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="pending")
    policy_decision: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # artifacts stored as list of full Artifact dicts (payload included)
    artifacts: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    error: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    deadline: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # M18 — bounded retry semantics
    # attempt_count: incremented each time the task is claimed (pending → executing)
    # max_attempts:  maximum allowed claims before transient failures become terminal
    # last_failure_class: "transient" | "terminal" | null — most recent failure class
    attempt_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    max_attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    last_failure_class: Mapped[str | None] = mapped_column(String(32), nullable=True)
    # M19 — scheduled retry with backoff
    # When a transient failure is requeued, retry_after is set to now + backoff_delay.
    # list_pending_for_node() and claim() refuse to surface this task until retry_after <= now.
    # Null for tasks that have never been requeued or are not eligible for scheduled retry.
    retry_after: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # M24 — operator action note
    # Optional human-readable note supplied by the operator when manually retrying or
    # cancelling a task. Set on each operator-driven action; records the most recent note.
    # Null when no note was provided or no operator action has occurred.
    operator_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    # M25 — requeue provenance
    # "automatic" — control plane requeued after a transient failure (M18 path)
    # "manual"    — operator requeued via POST /tasks/{id}/retry (M23 path)
    # Null while the task has never been requeued or after reaching a terminal outcome.
    retry_origin: Mapped[str | None] = mapped_column(String(16), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    def __repr__(self) -> str:
        return f"<TaskRecord {self.task_id!r} type={self.task_type!r} status={self.status!r}>"


class ArtifactRecord(Base):
    """
    Persistent record of a task artifact (M13/M22).

    Storage modes
    ─────────────
      inline   Small artifacts (≤ ARTIFACT_INLINE_MAX_BYTES). The payload is
               stored directly in the inline_payload column. storage_path is null.

      file     Large artifacts. The payload is written to the filesystem at
               storage_path. inline_payload is null.
               Retrieve via GET /artifacts/{artifact_id}/payload.

      expired  Payload removed by the retention cleanup sweep (M22).
               Both inline_payload and storage_path are null. Metadata is intact.
               GET /artifacts/{id}/payload returns 410 Gone.

    The tasks.artifacts JSON column still holds ArtifactRef dicts (metadata
    only, no payload) for fast task list / detail rendering without joins.
    Full artifact content always lives in this table.
    """

    __tablename__ = "artifacts"

    artifact_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    task_id: Mapped[str] = mapped_column(
        String(128), ForeignKey("tasks.task_id", ondelete="CASCADE"), nullable=False
    )
    produced_by_node_id: Mapped[str] = mapped_column(String(64), nullable=False)
    artifact_type: Mapped[str] = mapped_column(String(64), nullable=False)
    label: Mapped[str | None] = mapped_column(String(255), nullable=True)
    mime_type: Mapped[str | None] = mapped_column(String(128), nullable=True)
    size_bytes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    privacy_class: Mapped[str] = mapped_column(String(32), nullable=False, default="internal")
    checksum: Mapped[str | None] = mapped_column(String(128), nullable=True)
    # 'inline' → inline_payload column holds content
    # 'file'   → storage_path column holds absolute filesystem path
    storage_mode: Mapped[str] = mapped_column(String(16), nullable=False, default="inline")
    inline_payload: Mapped[str | None] = mapped_column(Text, nullable=True)
    storage_path: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    def __repr__(self) -> str:
        return (
            f"<ArtifactRecord {self.artifact_id!r} "
            f"task={self.task_id!r} mode={self.storage_mode!r}>"
        )


class OrganizationRecord(Base):
    """
    Shared workspace that scopes all resources (nodes, tasks, artifacts, audit).

    Every resource belongs to exactly one organization. The default bootstrap
    creates a single 'default' organization for backward compatibility.
    """

    __tablename__ = "organizations"

    org_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    slug: Mapped[str] = mapped_column(String(128), nullable=False, unique=True)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    def __repr__(self) -> str:
        return f"<OrganizationRecord {self.org_id!r} slug={self.slug!r}>"


class OrgMembershipRecord(Base):
    """
    Ties an operator to an organization with a specific RBAC role.

    Roles: owner, admin, operator, viewer.
    An operator can belong to multiple organizations.
    """

    __tablename__ = "org_memberships"

    membership_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    org_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("organizations.org_id", ondelete="CASCADE"), nullable=False
    )
    operator_id: Mapped[str] = mapped_column(String(128), nullable=False)
    role: Mapped[str] = mapped_column(String(32), nullable=False, default="operator")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    def __repr__(self) -> str:
        return f"<OrgMembershipRecord org={self.org_id!r} operator={self.operator_id!r} role={self.role!r}>"


class OrgInviteRecord(Base):
    """
    Short-lived invitation token for joining an organization.

    Lifecycle: pending → accepted | revoked | expired
    The invite_token is a cryptographically random string generated server-side.
    """

    __tablename__ = "org_invites"

    invite_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    org_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("organizations.org_id", ondelete="CASCADE"), nullable=False
    )
    invited_by: Mapped[str] = mapped_column(String(128), nullable=False)
    invite_token: Mapped[str] = mapped_column(String(128), nullable=False, unique=True)
    role: Mapped[str] = mapped_column(String(32), nullable=False, default="operator")
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="pending")
    accepted_by: Mapped[str | None] = mapped_column(String(128), nullable=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    def __repr__(self) -> str:
        return f"<OrgInviteRecord {self.invite_id!r} org={self.org_id!r} status={self.status!r}>"


class TrustLinkRecord(Base):
    """
    Peer-to-peer trust relationship between two nodes.

    Establishes that node_a trusts node_b for cross-node task routing.
    Trust links are directional: node_a → node_b does not imply node_b → node_a.
    """

    __tablename__ = "trust_links"

    link_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    org_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("organizations.org_id", ondelete="CASCADE"), nullable=False
    )
    node_a_id: Mapped[str] = mapped_column(String(64), nullable=False)
    node_b_id: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="active")
    created_by: Mapped[str] = mapped_column(String(128), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    def __repr__(self) -> str:
        return f"<TrustLinkRecord {self.link_id!r} {self.node_a_id!r}→{self.node_b_id!r}>"


class AuditEventRecord(Base):
    """
    Immutable record of a meaningful system action.

    Rows in this table must never be deleted or modified after insertion.
    The `metadata_` attribute maps to the "metadata" database column;
    the Python name is `metadata_` to avoid shadowing `Base.metadata`.
    """

    __tablename__ = "audit_events"

    event_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    org_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    action: Mapped[str] = mapped_column(String(64), nullable=False)
    node_id: Mapped[str] = mapped_column(String(64), nullable=False, default="control_plane")
    actor_id: Mapped[str] = mapped_column(String(128), nullable=False)
    actor_type: Mapped[str] = mapped_column(String(32), nullable=False)
    resource_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    resource_type: Mapped[str | None] = mapped_column(String(32), nullable=True)
    outcome: Mapped[str] = mapped_column(String(16), nullable=False, default="success")
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Named `metadata_` in Python to avoid collision with SQLAlchemy Base.metadata
    metadata_: Mapped[dict | None] = mapped_column("metadata", JSON, nullable=True)
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    correlation_id: Mapped[str | None] = mapped_column(String(128), nullable=True)

    def __repr__(self) -> str:
        return f"<AuditEventRecord {self.event_id!r} action={self.action!r}>"
