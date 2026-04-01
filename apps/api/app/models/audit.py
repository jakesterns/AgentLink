"""
AgentLink API — AuditEvent Pydantic models

Mirrors packages/protocol/src/audit.ts.

AuditEvents are immutable records of meaningful system actions written at
every task lifecycle transition, operator action, and policy decision.
They must never be deleted or modified after creation.

actor_type values used in M6:
  "user"      — end-user who submitted a task (identified by requester_user_id)
  "operator"  — human operator who approved/rejected via the API key
  "node"      — enrolled node that claimed/completed/failed a task
  "system"    — internal background process (e.g. stale-node detector)

TODO (Phase 7):
  - Add per-operator identity once user sessions replace the shared API key
"""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel

from .enums import AuditAction


class AuditEvent(BaseModel):
    """Immutable audit record. Mirrors protocol/src/audit.ts AuditEvent."""

    event_id: str
    action: AuditAction
    node_id: str
    actor_id: str
    # M27: constrained to known actor types.
    actor_type: Literal["node", "user", "operator", "system"]
    resource_id: str | None = None
    # M28/Phase 4: constrained to known resource types.
    # "task" — task lifecycle events
    # "node" — node/agent inventory events
    # "org" — organization lifecycle events
    # "membership" — membership changes
    # "invite" — invite lifecycle events
    # "trust_link" — trust link events
    # None — system events with no associated resource
    resource_type: Literal["task", "node", "org", "membership", "invite", "trust_link"] | None = None
    # M27: constrained to known outcome values; mirrors TypeScript union.
    outcome: Literal["success", "denied", "error"]
    description: str | None = None
    metadata: dict[str, Any] | None = None
    occurred_at: datetime
    correlation_id: str | None = None


class AuditEventPage(BaseModel):
    """
    M30/M75 — paginated audit event response envelope.

    Returned by GET /audit/events. Includes the page of events plus
    the total count of matching rows (before applying limit/offset),
    enabling accurate page indicators and "has next page" logic in the UI.

    Pagination modes
    ────────────────
    Current (M30, offset-based):
      Callers advance pages by incrementing offset by limit.
      next_cursor is always None while offset pagination is active.

    Future (keyset/cursor-based, M75 contract — not yet active):
      When keyset pagination is activated, next_cursor will carry an opaque
      string encoding the sort position of the last event on this page
      ((occurred_at, event_id) in occurred_at DESC, event_id DESC order).
      Callers pass it as the `cursor` query parameter on the next request
      instead of computing offset + limit, eliminating insertion drift.

    Keyset ordering contract (M73/M75):
      The cursor encodes a position in the (occurred_at DESC, event_id DESC)
      ordering established in M73.  Any activation of keyset pagination MUST
      preserve this ordering so the visible page sequence is unchanged.

    Backward compatibility:
      next_cursor defaults to None.  Existing clients that ignore it continue
      to work unchanged.  Clients reading it must treat None as "no cursor —
      use offset pagination".
    """

    events: list[AuditEvent]
    # Total number of events matching the current filters (before limit/offset).
    total: int
    # The limit used for this page (mirrors the query param, capped at 200).
    limit: int
    # The offset used for this page (mirrors the query param).
    offset: int
    # M75 — keyset cursor for the next page.  Currently always None (offset mode active).
    # When keyset pagination is activated in a future milestone this will carry an opaque
    # string encoding (occurred_at, event_id) at the last row of this page.
    # Optional so that existing serialised responses that lack the field remain valid.
    next_cursor: str | None = None
