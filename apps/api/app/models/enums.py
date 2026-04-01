"""
AgentLink API — shared enums

Mirrors packages/protocol/src/enums.ts.
Keep in sync with the TypeScript source when adding values.
"""

from enum import Enum


class NodeStatus(str, Enum):
    online = "online"
    offline = "offline"
    degraded = "degraded"
    enrolling = "enrolling"


class AgentStatus(str, Enum):
    available = "available"
    busy = "busy"
    offline = "offline"
    error = "error"


class TaskStatus(str, Enum):
    """
    Full task lifecycle state machine (mirrors protocol/src/enums.ts):

    M5 active transitions (HTTP polling + approval gate):
        [create+route] → requires_approval=True  → pending_approval
                       → requires_approval=False → pending
        pending_approval ──[POST /approve]──► pending
        pending_approval ──[POST /reject] ──► failed
        pending          ──[POST /claim]  ──► executing
        executing        ──[POST /result] ──► completed | failed

    Deferred states (reserved — not entered in M5):
        routing   — Phase 6: async routing queue
        approved  — Phase 6: richer policy approval model
        streaming — Phase 6: SSE partial result streaming
        cancelled — Phase 6: deadline expiry / explicit cancel
    """
    pending_approval = "pending_approval"
    pending = "pending"
    routing = "routing"
    approved = "approved"
    executing = "executing"
    cancel_requested = "cancel_requested"
    streaming = "streaming"
    completed = "completed"
    failed = "failed"
    cancelled = "cancelled"
    denied = "denied"


class ArtifactType(str, Enum):
    text = "text"
    json = "json"
    markdown = "markdown"
    image = "image"
    log_bundle = "log_bundle"
    archive = "archive"
    dataset = "dataset"
    uri = "uri"


class PolicyEffect(str, Enum):
    allow = "allow"
    deny = "deny"
    require_approval = "require_approval"


class AuditAction(str, Enum):
    node_linked = "node_linked"
    permission_granted = "permission_granted"
    agent_exposed = "agent_exposed"
    # Task lifecycle (M6/M7)
    task_accepted = "task_accepted"
    task_created = "task_created"
    task_claimed = "task_claimed"
    task_completed = "task_completed"
    task_failed = "task_failed"
    task_cancelled = "task_cancelled"
    task_cancel_requested = "task_cancel_requested"
    # Retry lifecycle (M18/M23)
    task_retried = "task_retried"
    task_retry_exhausted = "task_retry_exhausted"
    task_manually_retried = "task_manually_retried"
    # Tool + artifact
    tool_executed = "tool_executed"
    artifact_transferred = "artifact_transferred"
    # Policy
    policy_denied = "policy_denied"
    # Approval gate (M5)
    approval_requested = "approval_requested"
    approval_granted = "approval_granted"
    approval_denied = "approval_denied"
    # Infrastructure
    key_rotated = "key_rotated"
    node_connected = "node_connected"
    node_disconnected = "node_disconnected"
    invite_sent = "invite_sent"
    invite_accepted = "invite_accepted"
    invite_revoked = "invite_revoked"
    invite_failed = "invite_failed"
    member_added = "member_added"
    member_removed = "member_removed"
    member_role_changed = "member_role_changed"
    org_created = "org_created"
    trust_link_created = "trust_link_created"
    trust_link_revoked = "trust_link_revoked"


class OrgRole(str, Enum):
    """Organization membership roles — ordered by privilege level."""
    owner = "owner"
    admin = "admin"
    operator = "operator"
    viewer = "viewer"


class InviteStatus(str, Enum):
    """Lifecycle states for organization invitations."""
    pending = "pending"
    accepted = "accepted"
    revoked = "revoked"
    expired = "expired"


class TrustLinkStatus(str, Enum):
    """Lifecycle states for peer trust links."""
    active = "active"
    revoked = "revoked"


class PrivacyClass(str, Enum):
    public = "public"
    internal = "internal"
    confidential = "confidential"
    restricted = "restricted"


class RuntimeType(str, Enum):
    openclaw = "openclaw"
    generic_rest = "generic_rest"
    generic_websocket = "generic_websocket"
    langgraph = "langgraph"
    custom = "custom"


class CapabilityCategory(str, Enum):
    execute_code = "execute_code"
    browser_research = "browser_research"
    local_llm_inference = "local_llm_inference"
    gpu_acceleration = "gpu_acceleration"
    sql_query = "sql_query"
    file_processing = "file_processing"
    webhook_dispatch = "webhook_dispatch"
    vector_search = "vector_search"
    image_generation = "image_generation"
    shell_tooling = "shell_tooling"
    custom = "custom"
