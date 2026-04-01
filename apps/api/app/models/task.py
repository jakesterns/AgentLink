"""
AgentLink API — Task Pydantic models

Mirrors packages/protocol/src/task.ts.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

from .enums import TaskStatus, ArtifactType, PolicyEffect, PrivacyClass


class TaskPayload(BaseModel):
    # M29: 8 000-char ceiling — long enough for complex prompts, tight enough to guard against abuse.
    instruction: str = Field(max_length=8000)
    context: dict[str, Any] | None = None
    input_artifact_ids: list[str] = Field(default_factory=list)


class TaskError(BaseModel):
    code: str
    message: str
    detail: Any | None = None


class ArtifactRef(BaseModel):
    artifact_id: str
    task_id: str
    artifact_type: ArtifactType
    label: str | None = None
    size_bytes: int | None = None
    privacy_class: PrivacyClass
    created_at: datetime


class PolicyDecision(BaseModel):
    policy_id: str
    rule_id: str | None = None
    effect: PolicyEffect
    reason: str
    deny_code: str | None = None


class Task(BaseModel):
    task_id: str
    org_id: str | None = None
    task_type: str
    requester_node_id: str
    requester_user_id: str
    target_node_id: str | None = None
    target_agent_id: str | None = None
    payload: TaskPayload
    privacy_class: PrivacyClass
    priority: int = 5
    budget_hints: dict[str, Any] | None = None
    status: TaskStatus
    policy_decision: PolicyDecision | None = None
    artifacts: list[ArtifactRef] = Field(default_factory=list)
    error: TaskError | None = None
    created_at: datetime
    updated_at: datetime
    deadline: datetime | None = None
    # M18 — bounded retry metadata
    attempt_count: int = 0
    max_attempts: int = 1
    # M27: constrained to known failure classes; None for tasks that have never failed.
    last_failure_class: Literal["transient", "terminal"] | None = None
    # M19 — scheduled retry: earliest claimable time after requeue
    retry_after: datetime | None = None
    # M24 — operator action note: human-readable note from last operator action (retry/cancel)
    operator_note: str | None = None
    # M25 — requeue provenance: "automatic" (system requeue) | "manual" (operator retry) | None
    # Present only while pending/executing after a requeue; cleared on terminal outcomes.
    # M27: constrained to known origins; None while no requeue has occurred or after terminal outcome.
    retry_origin: Literal["automatic", "manual"] | None = None


class Artifact(BaseModel):
    """
    Full artifact with inline payload or file-backed URI.
    Mirrors protocol artifact.ts.

    storage_mode is set by the server; never submitted by nodes:
      "inline" — payload is in the database (payload field populated)
      "file"   — payload is on the filesystem (uri field populated, payload null)
    """
    artifact_id: str
    task_id: str
    produced_by_node_id: str
    artifact_type: ArtifactType
    label: str | None = None
    payload: str | None = None
    uri: str | None = None
    mime_type: str | None = None
    size_bytes: int | None = None
    privacy_class: PrivacyClass
    checksum: str | None = None
    created_at: datetime
    expires_at: datetime | None = None
    # M27: constrained to known storage modes; None for legacy rows pre-M13.
    storage_mode: Literal["inline", "file", "expired"] | None = None


class CreateTaskRequest(BaseModel):
    task_type: str
    target_node_id: str | None = None
    target_agent_id: str | None = None
    payload: TaskPayload
    privacy_class: PrivacyClass = PrivacyClass.internal
    priority: int = Field(default=5, ge=0, le=10)
    deadline: datetime | None = None
    requester_user_id: str = "anonymous"
    requester_node_id: str = "api"
    # M18 — opt-in to bounded retry; default 1 preserves previous no-retry behaviour
    max_attempts: int = Field(default=1, ge=1, le=10)


class TaskResultRequest(BaseModel):
    """
    Posted by a node to submit the result of an executing or cancel_requested task.

    status values:
      completed  — task finished successfully
      failed     — task failed with an error
      cancelled  — node is acknowledging a cancel_requested signal (M10)

    failure_class (M18, present only when status="failed"):
      "transient" — error is likely recoverable; control plane will requeue
                    if attempt_count < max_attempts.
      "terminal"  — error is permanent; no retry will be attempted.
      Omitting failure_class is treated as "terminal" (safe default).
    """
    status: Literal[TaskStatus.completed, TaskStatus.failed, TaskStatus.cancelled]
    artifacts: list[Artifact] = Field(default_factory=list)
    error: TaskError | None = None
    failure_class: Literal["transient", "terminal"] | None = None


class TaskClaimAck(BaseModel):
    """Returned when a node successfully claims a pending task."""
    task_id: str
    status: TaskStatus
    node_id: str


class TaskApprovalRequest(BaseModel):
    """Body for POST /tasks/{task_id}/approve, /reject, /cancel, or /retry (M24)."""
    # M29: 1 000-char ceiling — long enough for a meaningful note, short enough to stay a note.
    reason: str | None = Field(default=None, max_length=1000)


class TaskApprovalAck(BaseModel):
    """Response from POST /tasks/{task_id}/approve or /reject."""
    task_id: str
    status: TaskStatus
    reason: str | None = None


class TaskPage(BaseModel):
    """
    M31 — paginated task list response envelope.

    Returned by GET /tasks. Includes the page of tasks plus the total count
    of matching rows (before applying limit/offset), enabling accurate page
    indicators and "has next page" logic in the UI.
    """

    tasks: list[Task]
    # Total number of tasks matching the current filters (before limit/offset).
    total: int
    # The limit used for this page (mirrors the query param, capped at 200).
    limit: int
    # The offset used for this page (mirrors the query param).
    offset: int
