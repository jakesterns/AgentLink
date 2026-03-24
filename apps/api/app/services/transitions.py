"""
AgentLink API — task state transition validator

Defines the canonical set of valid task status transitions.
All endpoints that mutate task status must call can_transition() (in the
router for user-facing errors) and the repository methods check internally.

Valid transitions (M10 active):
  pending_approval  → pending          (POST /approve)
  pending_approval  → failed           (POST /reject)
  pending_approval  → cancelled        (POST /cancel)
  pending           → executing        (POST /claim)
  pending           → cancelled        (POST /cancel)
  executing         → completed        (POST /result)
  executing         → failed           (POST /result)
  executing         → cancel_requested (POST /cancel — cooperative signal to node)
  cancel_requested  → cancelled        (POST /result with status=cancelled — node acknowledges)
  cancel_requested  → completed        (POST /result — race: node finished before noticing cancel)
  cancel_requested  → failed           (POST /result — race: node failed before noticing cancel)

Terminal states (no valid outgoing transitions):
  completed, failed, cancelled, denied

M18 note — retry requeue:
  When a node submits a failed result with failure_class="transient" and
  attempt_count < max_attempts, the repository internally transitions the
  task back to pending (requeue). This is NOT represented here because it
  is a server-side decision made inside TaskRepository.submit_result(),
  invisible to the external transition validation performed in the router.
  The router always sees executing → failed (valid), and the repository
  decides whether to actually store "failed" or redirect to "pending".

M23 note — manual retry:
  POST /tasks/{id}/retry (operator auth) transitions failed → pending.
  This is a deliberate operator-driven override and is NOT represented here
  because failed is normally a terminal state. TaskRepository.manual_retry()
  enforces eligibility (status must be "failed") before performing the
  transition. No can_transition() call is made in the router for this action.

Deferred states (routing, approved, streaming):
  Defined in the enum but not reachable via any active endpoint.
  They map to empty frozensets here so can_transition() returns False for them.

TODO (Phase 11):
  - routing   → pending_approval | pending (async routing queue completes)
  - approved  → pending  (legacy approval model, if ever adopted)
  - executing → cancelled (deadline-based hard cancellation)
  - streaming → completed | failed | cancel_requested (SSE streaming with cancellation)
"""

from __future__ import annotations

from app.models.enums import TaskStatus

# Authoritative transition table.
# Keys = current status; values = set of allowed next statuses.
VALID_TRANSITIONS: dict[TaskStatus, frozenset[TaskStatus]] = {
    TaskStatus.pending_approval: frozenset({TaskStatus.pending, TaskStatus.failed, TaskStatus.cancelled}),
    TaskStatus.pending:          frozenset({TaskStatus.executing, TaskStatus.cancelled}),
    TaskStatus.executing:        frozenset({TaskStatus.completed, TaskStatus.failed, TaskStatus.cancel_requested}),
    TaskStatus.cancel_requested: frozenset({TaskStatus.cancelled, TaskStatus.completed, TaskStatus.failed}),
    # Terminal states — no valid outgoing transitions
    TaskStatus.completed:  frozenset(),
    TaskStatus.failed:     frozenset(),
    TaskStatus.cancelled:  frozenset(),
    TaskStatus.denied:     frozenset(),
    # Deferred states — not reachable via active endpoints
    TaskStatus.routing:   frozenset(),
    TaskStatus.approved:  frozenset(),
    TaskStatus.streaming: frozenset(),
}


def can_transition(current: TaskStatus, next_status: TaskStatus) -> bool:
    """Return True if transitioning from current → next_status is a valid move."""
    return next_status in VALID_TRANSITIONS.get(current, frozenset())
