"""
AgentLink API — audit event emission

Centralised helper for creating and persisting AuditEvent records.

All audit emission is explicit — called from router functions, never
hidden inside repository methods. This keeps audit records visible and
easy to audit in code review.

Usage:
    from app.services import audit as audit_svc

    await audit_svc.emit(
        audit_repo=audit_repo,
        action=AuditAction.task_created,
        actor_id=request.requester_user_id,
        actor_type="user",
        resource_id=task.task_id,
        resource_type="task",
        description="Task created and routed to agent",
        correlation_id=task.task_id,
        metadata={"task_type": task.task_type, "status": task.status.value},
    )

Design:
  - emit() builds an AuditEvent and persists it via AuditRepository.
  - node_id defaults to "control_plane" for server-side events.
  - Failures are logged but do NOT propagate — audit must never break
    the calling task-lifecycle operation.

TODO (Phase 7):
  - Add batched/buffered emission for high-frequency events
  - Forward events to a configurable SIEM/webhook endpoint
"""

from __future__ import annotations

import logging
import uuid
from datetime import datetime, timezone
from typing import Any, Literal

from app.db.repository import AuditRepository
from app.models.audit import AuditEvent
from app.models.enums import AuditAction

logger = logging.getLogger(__name__)


async def emit(
    audit_repo: AuditRepository,
    action: AuditAction,
    actor_id: str,
    # M27: constrained to known actor types (mirrors AuditEvent.actor_type Literal).
    actor_type: Literal["node", "user", "operator", "system"],
    *,
    node_id: str = "control_plane",
    resource_id: str | None = None,
    # M28: constrained to currently emitted resource types (mirrors AuditEvent.resource_type Literal).
    resource_type: Literal["task", "node"] | None = None,
    # M27: constrained to known outcome values (mirrors AuditEvent.outcome Literal).
    outcome: Literal["success", "denied", "error"] = "success",
    description: str | None = None,
    metadata: dict[str, Any] | None = None,
    correlation_id: str | None = None,
) -> None:
    """
    Persist a single audit event.

    Swallows exceptions so an audit failure never breaks the calling operation.
    """
    try:
        event = AuditEvent(
            event_id=str(uuid.uuid4()),
            action=action,
            node_id=node_id,
            actor_id=actor_id,
            actor_type=actor_type,
            resource_id=resource_id,
            resource_type=resource_type,
            outcome=outcome,
            description=description,
            metadata=metadata,
            occurred_at=datetime.now(timezone.utc),
            correlation_id=correlation_id,
        )
        await audit_repo.create(event)
    except Exception:
        logger.exception(
            "Failed to emit audit event (action=%s resource_id=%s)",
            action,
            resource_id,
        )
