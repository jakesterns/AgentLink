"""
AgentLink API — Node Pydantic models

Mirrors packages/protocol/src/node.ts.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

from .enums import AgentStatus, NodeStatus, PrivacyClass


class Capability(BaseModel):
    capability_id: str
    category: str
    display_name: str
    description: str | None = None
    version: str
    metadata: dict[str, Any] | None = None


class CapabilitySummary(BaseModel):
    capabilities: list[Capability] = Field(default_factory=list)
    last_updated: datetime


class Node(BaseModel):
    node_id: str
    owner_id: str
    org_id: str | None = None
    device_name: str
    platform: str
    hardware_profile: dict[str, Any] | None = None
    status: NodeStatus
    privacy_mode: PrivacyClass
    installed_adapters: list[str] = Field(default_factory=list)
    capabilities: CapabilitySummary
    last_heartbeat: datetime | None = None
    version: str
    created_at: datetime
    updated_at: datetime
    adapter_statuses: list[AdapterStatusSummary] | None = None


class NodeRef(BaseModel):
    node_id: str
    owner_id: str
    device_name: str
    status: NodeStatus


class NodeEnrollmentRequest(BaseModel):
    """
    Mirrors packages/protocol/src/node.ts → NodeEnrollmentRequest.

    node_id: optional local-first identity claim.
      If provided, the API uses it (local-first design: node owns its identity).
      If absent, the API generates one (cloud-first fallback).
    """

    node_id: str | None = None
    device_name: str
    platform: str
    hardware_profile: dict[str, Any] | None = None
    privacy_mode: PrivacyClass = PrivacyClass.internal
    installed_adapters: list[str] = Field(default_factory=list)
    version: str
    public_key: str


class NodeEnrollmentResponse(BaseModel):
    node_id: str
    enrollment_token: str
    token_expires_at: datetime


class AgentStatusSummary(BaseModel):
    """Mirrors packages/protocol/src/node.ts → AgentStatusSummary."""

    agent_id: str
    # M27: constrained to AgentStatus enum values (mirrors heartbeat.ts AgentStatusSummary).
    status: AgentStatus


class AdapterStatusSummary(BaseModel):
    """
    Per-adapter health state as of the most recent discovery run (M17).

    Mirrors packages/protocol/src/heartbeat.ts → AdapterStatusSummary.

    last_status values:
      ok      → discoverAgents() returned normally (even if empty)
      failed  → discoverAgents() threw; inventory state is unknown
      unknown → no discovery run has completed yet for this adapter
    """

    adapter_type: str
    agent_count: int
    # M27: constrained to known discovery statuses (mirrors heartbeat.ts AdapterStatusSummary).
    last_status: Literal["ok", "failed", "unknown"]
    last_error: str | None = None
    last_discovery_at: str | None = None


class HeartbeatRequest(BaseModel):
    node_id: str
    status: NodeStatus
    agent_statuses: list[AgentStatusSummary] = Field(default_factory=list)
    adapter_statuses: list[AdapterStatusSummary] | None = None
    metrics: dict[str, Any] | None = None
    timestamp: datetime
    version: str


# ── Node queue-health aggregation (M48) ───────────────────────────────────────


class NodeQueueBuckets(BaseModel):
    """
    Aggregated queue-health bucket counts for one node relationship direction
    (either targeted tasks or requested tasks).

    Mirrors packages/protocol/src/node.ts → NodeQueueBuckets.

    active         — first-attempt pending + all in-flight statuses (derived by subtraction)
    awaiting_retry — pending after any requeue (retry_origin set)
    failed         — failed + denied (terminal; needs operator attention)
    completed      — successfully completed
    cancelled      — operator-cancelled
    total          — sum of all tasks (before bucket assignment)
    """

    total: int
    active: int
    awaiting_retry: int
    failed: int
    completed: int
    cancelled: int


class NodeQueueHealth(BaseModel):
    """
    Server-aggregated queue-health summary for a node (M48).

    Both bucket sets are computed in a single SQL pass per direction,
    replacing the M47 12-call HTTP fan-out from the browser.

    Mirrors packages/protocol/src/node.ts → NodeQueueHealth.
    """

    node_id: str
    targeted: NodeQueueBuckets
    requested: NodeQueueBuckets


# ── Node activity aggregation (M49) ───────────────────────────────────────────


class NodeActivityHealth(BaseModel):
    """
    Queue-health bucket counts for both node relationship directions (M49).

    Contained in NodeActivity.health — same bucket semantics as NodeQueueHealth
    but without the redundant node_id field.
    """

    targeted: NodeQueueBuckets
    requested: NodeQueueBuckets


class NodeActivityRecentTask(BaseModel):
    """
    Compact task snapshot item for the node activity recent sections (M69).

    Contains only the fields needed by the /nodes/[id] operator page:
    snapshot row rendering, diff/highlight logic, and task-detail links.

    Replaces full Task records in NodeActivityRecent to reduce the network
    payload for GET /nodes/{node_id}/activity.

    Mirrors packages/protocol/src/node.ts → NodeActivityRecentTask.
    """

    task_id: str
    task_type: str
    status: str
    requester_user_id: str
    target_node_id: str | None = None
    created_at: datetime


class NodeActivityRecent(BaseModel):
    """
    Recent task snapshots for both node relationship directions (M49/M69).

    Both lists are bounded to the snapshot_limit requested by the caller
    and ordered newest-first (M68 tie-break).  Tasks are compact
    NodeActivityRecentTask items rather than full Task records — the web
    layer extracts display fields via buildSnapshotRows().
    """

    targeted: list[NodeActivityRecentTask]
    requested: list[NodeActivityRecentTask]


class NodeActivity(BaseModel):
    """
    Combined queue-health summary + recent task snapshots for a node (M49).

    Replaces the M48-era separate health and snapshot fetches on the node
    detail page.  One server-side endpoint returns everything the operator
    dashboard needs for Queue Health and Task Activity sections.

    Mirrors packages/protocol/src/node.ts → NodeActivity.
    """

    node_id: str
    health: NodeActivityHealth
    recent: NodeActivityRecent
