"""
AgentLink API — /audit router (M16/M30/M75/M77)

Provides queryable access to the durable audit event log.

Endpoint summary:
  GET /audit/events        — list audit events with server-side filters
                             and offset-based pagination

Filters supported (M16/M28):
  resource_id   — affected resource (task_id, node_id, agent_id)
  actor_id      — who performed the action
  action        — AuditAction enum value
  actor_type    — "node" | "operator" | "user" | "system"
  resource_type — "task" | "node" (M28: constrained to emitted values; 422 on unknown)
  from_dt       — earliest occurred_at to include (ISO 8601 UTC)
  to_dt         — latest occurred_at to include (ISO 8601 UTC)

Pagination (M16/M30):
  limit      — default 50, max 200
  offset     — default 0; advance by `limit` per page
  page_size  — alias for limit (either may be used; limit takes precedence)
  page       — 1-based page number convenience param (M77); computes
               offset = (page - 1) * effective_limit; takes precedence
               over raw `offset` when provided

Response (M30/M75):
  The endpoint returns an AuditEventPage envelope:
    { events: [...], total: N, limit: N, offset: N, next_cursor: null }
  `total` is the count of matching rows before limit/offset — enables
  accurate page counts and "has next page" logic without a second request.
  `next_cursor` is always null while offset pagination is active (M75).

Ordering (M73):
  Events are returned ORDER BY occurred_at DESC, event_id DESC.
  The event_id tie-break ensures stable pagination for equal timestamps.

Cursor / keyset mode (M78 — active):
  When `cursor` is present and non-empty, the endpoint runs in keyset mode:
    — cursor is decoded into (occurred_at, event_id) as the page seek position
    — a compound WHERE predicate replaces OFFSET, eliminating insertion drift
    — next_cursor carries an opaque cursor when more rows exist, else null
    — `offset` is ignored; `page` is forbidden (mixed-mode guardrail, M77)

  When `cursor` is absent or empty, offset mode is unchanged (M30).

Mixed-mode guardrail (M77 — enforced):
  `cursor` and `page` cannot be combined in the same request → HTTP 400.
  `cursor` and raw `offset` are allowed — offset is just ignored in keyset mode.
  Empty/whitespace cursor is normalised to absent → treated as offset mode.

Invalid cursor:
  A cursor that cannot be decoded returns HTTP 400 with a descriptive message.

Auth:
  - Audit queries require operator session JWT (M7).
    Obtain a token via POST /operator/login.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import OperatorContext, require_operator_auth
from app.database import get_db
from app.db.repository import AuditRepository
from app.models.audit import AuditEventPage
from app.models.enums import AuditAction

router = APIRouter()


def get_audit_repo(
    session: Annotated[AsyncSession, Depends(get_db)],
) -> AuditRepository:
    return AuditRepository(session)


@router.get("/events", response_model=AuditEventPage)
async def list_audit_events(
    auth_operator: Annotated[OperatorContext, Depends(require_operator_auth)],
    resource_id: str | None = None,
    actor_id: str | None = None,
    action: AuditAction | None = None,
    actor_type: Literal["node", "user", "operator", "system"] | None = None,
    # M28/Phase 4: constrained; FastAPI returns 422 for any value not in this set.
    resource_type: Literal["task", "node", "org", "membership", "invite", "trust_link"] | None = None,
    from_dt: datetime | None = None,
    to_dt: datetime | None = None,
    limit: int = 50,
    # M30: page_size is a convenience alias for limit (limit takes precedence when both are set).
    page_size: int | None = None,
    offset: int = 0,
    # M77: 1-based page number convenience param.  Computes offset = (page-1) * effective_limit.
    # Takes precedence over raw `offset` when provided.
    # Incompatible with `cursor` — mixed use is rejected with HTTP 400 (M77 guardrail).
    page: int | None = Query(default=None, ge=1),
    # M76: cursor accepted for forward compatibility; currently inactive.
    # When keyset is activated: replaces OFFSET with a sort-position predicate.
    # Empty string is normalised to absent (M77).
    # Cannot be combined with `page` — rejected with HTTP 400 (M77 guardrail).
    cursor: str | None = None,
    audit_repo: Annotated[AuditRepository, Depends(get_audit_repo)] = ...,
) -> AuditEventPage:
    """
    Return audit events newest-first with optional server-side filtering
    and offset-based pagination.

    Filters:
      resource_id   — affected resource (e.g. task_id, node_id)
      actor_id      — actor identity string
      action        — AuditAction enum value (e.g. task_created)
      actor_type    — "node" | "operator" | "user" | "system"
      resource_type — "task" | "node" (M28: 422 on unknown values)
      from_dt       — ISO 8601 lower bound on occurred_at (inclusive)
      to_dt         — ISO 8601 upper bound on occurred_at (inclusive)

    Pagination (M30/M77 — offset mode active):
      limit     — max rows (default 50, capped at 200); page_size is an alias
      offset    — raw rows to skip (default 0); advance by limit per page
      page      — 1-based page number; computes offset = (page-1) * limit (M77)

    Cursor (M78 — active):
      cursor    — opaque keyset cursor from AuditEventPage.next_cursor.
                  When present: keyset mode runs; offset is ignored; next_cursor
                  is non-null when more rows exist past this page.
                  When absent: offset mode runs unchanged.

    Mixed-mode guardrail (M77):
      cursor + page in the same request is rejected with HTTP 400.
      cursor + offset (without page) is accepted — offset is ignored in keyset mode.
      Empty cursor string is treated as absent (offset mode).

    Invalid cursor:
      A cursor that cannot be decoded is rejected with HTTP 400.

    Response (M30/M75/M78):
      { events: [...], total: N, limit: N, offset: N, next_cursor: <str|null> }
      total reflects the full count of matching rows before limit/cursor.
      next_cursor is non-null in keyset mode when more rows exist, else null.
    """
    # M77: normalise empty/whitespace cursor to absent.
    effective_cursor: str | None = cursor.strip() if cursor else None
    effective_cursor = effective_cursor or None

    # M77: mixed-mode guardrail.
    if effective_cursor is not None and page is not None:
        raise HTTPException(
            status_code=400,
            detail=(
                "Pagination mode conflict: 'cursor' and 'page' cannot be combined. "
                "Use 'cursor' (with optional 'page_size') for keyset mode, "
                "or 'page' / 'offset' (with optional 'page_size') for offset mode."
            ),
        )

    effective_limit = min(page_size if page_size is not None and page_size != limit else limit, 200)

    # M77: page takes precedence over raw offset when provided.
    effective_offset = (page - 1) * effective_limit if page is not None else offset

    # M78: pass cursor to the repository; it dispatches to keyset or offset mode
    # internally.  ValueError from cursor decoding surfaces as HTTP 400.
    try:
        return await audit_repo.list_events_page(
            resource_id=resource_id,
            actor_id=actor_id,
            action=action,
            actor_type=actor_type,
            resource_type=resource_type,
            from_dt=from_dt,
            to_dt=to_dt,
            limit=effective_limit,
            offset=effective_offset,
            cursor=effective_cursor,
            org_id=auth_operator.org_id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
