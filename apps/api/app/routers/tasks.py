"""
AgentLink API — /tasks router

Handles task creation, routing, policy evaluation, approval gating,
status tracking, and result submission.

Endpoint summary:
  POST /tasks                          → create + route + policy-gate a new task
  GET  /tasks                          → list tasks (filters: node_id, status, task_type, retry_origin, failure_class, requester_user_id, limit, offset)
  GET  /tasks/pending-approval         → list tasks awaiting human approval (operator auth)
  GET  /tasks/{task_id}                → get task with status + artifact refs
  GET  /tasks/{task_id}/artifacts      → get full artifact payloads
  POST /tasks/{task_id}/approve        → approve a pending_approval task (operator auth)
  POST /tasks/{task_id}/reject         → reject a pending_approval task (operator auth)
  POST /tasks/{task_id}/cancel         → cancel a pending/pending_approval task (operator auth)
  POST /tasks/{task_id}/retry          → manually requeue a failed task (operator auth, M23)
  POST /tasks/{task_id}/claim          → node claims a pending task (node Bearer auth)
  POST /tasks/{task_id}/result         → node submits task result (node Bearer auth)

Auth:
  - Task creation and listing are currently unauthenticated.
    TODO (Phase 8): Require user session for creation.
  - Approve, reject, cancel, and pending-approval queue require a valid
    operator session JWT (M7). Obtain one via POST /operator/login.
  - Claim and result submission require a valid node JWT. The authenticated
    node_id must match the task's target_node_id.

Audit (M6):
  - Every lifecycle transition emits an AuditEvent via audit_svc.emit().
  - Events are best-effort: audit failures do not abort task operations.

Routing + Policy (M5/M9):
  - Routing is synchronous at creation time.
  - If no eligible agent is found, creation fails with 422.
  - Policy is evaluated immediately after routing (M9 deny-capable rules):
      privacy_class=restricted        → denied (PRIVACY_CLASS_RESTRICTED)
      task_type in blocked_task_types → denied (TASK_TYPE_BLOCKED)
      anonymous + priority > 7        → denied (ANONYMOUS_HIGH_PRIORITY)
      agent.requires_approval=True    → task placed in pending_approval
      default                         → task placed in pending (ready to claim)
  - Denied tasks are stored in DB with status=denied (terminal, never claimable).
  - "approved" and "routing" statuses are deferred to Phase 7.

State transitions (enforced via services.transitions.can_transition):
  pending_approval → pending    (approve)
  pending_approval → failed     (reject)
  pending_approval → cancelled  (cancel)
  pending          → executing  (claim)
  pending          → cancelled  (cancel)
  executing        → completed  (result)
  executing        → failed     (result)

TODO (Phase 8):
  - Add deadline-based task cancellation (executing → cancelled)
  - Add streaming status updates via SSE
  - Require user auth on task creation
"""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import OperatorContext, optional_operator_auth, require_auth_or_demo, require_node_auth, require_operator_auth
from app.database import get_db
from app.db.repository import AgentRepository, ArtifactRepository, AuditRepository, TaskRepository
from app.models.enums import AuditAction, PolicyEffect, TaskStatus
from app.models.task import (
    Artifact,
    CreateTaskRequest,
    Task,
    TaskApprovalAck,
    TaskApprovalRequest,
    TaskClaimAck,
    TaskPage,
    TaskResultRequest,
)
from app.services import audit as audit_svc
from app.services.artifact_store import ArtifactStore, get_artifact_store, INLINE
from app.services.policy import evaluate_policy
from app.services.router import route_task
from app.services.transitions import can_transition

router = APIRouter()


# ── Org-check helpers ────────────────────────────────────────────────────────


def _check_task_org(task: Task, auth: OperatorContext) -> None:
    """Raise 404 if the task belongs to a different org than the operator."""
    if task.org_id and task.org_id != auth.org_id:
        raise HTTPException(status_code=404, detail=f"Task {task.task_id!r} not found")


# ── Dependency helpers ────────────────────────────────────────────────────────


def get_task_repo(
    session: Annotated[AsyncSession, Depends(get_db)],
) -> TaskRepository:
    return TaskRepository(session)


def get_agent_repo(
    session: Annotated[AsyncSession, Depends(get_db)],
) -> AgentRepository:
    return AgentRepository(session)


def get_audit_repo(
    session: Annotated[AsyncSession, Depends(get_db)],
) -> AuditRepository:
    return AuditRepository(session)


def get_artifact_repo(
    session: Annotated[AsyncSession, Depends(get_db)],
) -> ArtifactRepository:
    return ArtifactRepository(session)


# ── Create task ───────────────────────────────────────────────────────────────


@router.post("", response_model=Task, status_code=201)
async def create_task(
    http_request: Request,
    request: CreateTaskRequest,
    task_repo: Annotated[TaskRepository, Depends(get_task_repo)],
    agent_repo: Annotated[AgentRepository, Depends(get_agent_repo)],
    audit_repo: Annotated[AuditRepository, Depends(get_audit_repo)],
) -> Task:
    """
    Create, route, and policy-gate a new task.

    Synchronously routes to an available agent, then evaluates policy:
      - If agent.requires_approval: task lands in pending_approval status.
      - Otherwise: task lands in pending status (immediately claimable).

    Emits a task_created audit event on success.
    Fails with 422 if no eligible agent is found.
    """
    # ── 1. Route ──────────────────────────────────────────────────────────────
    route = await route_task(request, agent_repo)
    if route is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=(
                "No eligible agent found for this task. "
                "Ensure at least one node is enrolled, its adapter has published agents, "
                "and the target agent/node is available."
            ),
        )
    target_node_id, target_agent_id = route

    # ── 2. Fetch target agent for policy evaluation ───────────────────────────
    target_agent = await agent_repo.get(target_agent_id)
    if target_agent is None:
        # Race condition: agent disappeared between routing and policy eval.
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Target agent disappeared during routing — please retry.",
        )

    # ── 3. Policy evaluation ──────────────────────────────────────────────────
    policy = evaluate_policy(request, target_agent)

    now = datetime.now(timezone.utc)
    task_id = str(uuid.uuid4())

    if policy.effect == PolicyEffect.deny:
        # Store a denied task record so the decision is durable and auditable.
        # The task is created in terminal `denied` status — it will never be claimed.
        denied_task = Task(
            task_id=task_id,
            task_type=request.task_type,
            requester_node_id=request.requester_node_id,
            requester_user_id=request.requester_user_id,
            target_node_id=target_node_id,
            target_agent_id=target_agent_id,
            payload=request.payload,
            privacy_class=request.privacy_class,
            priority=request.priority,
            budget_hints=None,
            status=TaskStatus.denied,
            policy_decision=policy,
            artifacts=[],
            error=None,
            created_at=now,
            updated_at=now,
            deadline=request.deadline,
        )
        await task_repo.create(denied_task)
        await audit_svc.emit(
            audit_repo,
            action=AuditAction.policy_denied,
            actor_id=request.requester_user_id,
            actor_type="user",
            resource_id=task_id,
            resource_type="task",
            outcome="denied",
            description=f"Task blocked by policy: {policy.reason}",
            correlation_id=task_id,
            metadata={
                "task_type": request.task_type,
                "policy_id": policy.policy_id,
                "deny_code": policy.deny_code,
            },
        )
        return denied_task

    initial_status = (
        TaskStatus.pending_approval
        if policy.effect == PolicyEffect.require_approval
        else TaskStatus.pending
    )

    # ── 4. Build and persist task ─────────────────────────────────────────────
    task = Task(
        task_id=task_id,
        task_type=request.task_type,
        requester_node_id=request.requester_node_id,
        requester_user_id=request.requester_user_id,
        target_node_id=target_node_id,
        target_agent_id=target_agent_id,
        payload=request.payload,
        privacy_class=request.privacy_class,
        priority=request.priority,
        budget_hints=None,
        status=initial_status,
        policy_decision=policy,
        artifacts=[],
        error=None,
        created_at=now,
        updated_at=now,
        deadline=request.deadline,
        # M18 — propagate caller-specified retry budget (default 1 = no retry)
        max_attempts=request.max_attempts,
    )

    await task_repo.create(task)

    # ── 5. Notify connected node via live dispatch channel (M8) ───────────────
    if initial_status == TaskStatus.pending:
        manager = http_request.app.state.connection_manager
        await manager.notify_node(
            target_node_id,
            {"type": "task_available", "task_id": task.task_id, "node_id": target_node_id},
        )

    # ── 6. Emit audit event ───────────────────────────────────────────────────
    await audit_svc.emit(
        audit_repo,
        action=AuditAction.task_created,
        actor_id=task.requester_user_id,
        actor_type="user",
        resource_id=task.task_id,
        resource_type="task",
        description=(
            f"Task '{task.task_type}' created and routed to agent {target_agent_id} "
            f"(status: {initial_status.value})"
        ),
        correlation_id=task.task_id,
        metadata={
            "task_type": task.task_type,
            "initial_status": initial_status.value,
            "target_node_id": target_node_id,
            "target_agent_id": target_agent_id,
            "policy_effect": policy.effect.value,
        },
    )

    return task


# ── List tasks ────────────────────────────────────────────────────────────────


@router.get("", response_model=TaskPage)
async def list_tasks(
    node_id: str | None = None,
    target_node_id: str | None = None,
    task_status: TaskStatus | None = None,
    task_type: str | None = None,
    retry_origin: Literal["automatic", "manual"] | None = None,
    failure_class: Literal["transient", "terminal"] | None = None,
    requester_user_id: str | None = None,
    requester_node_id: str | None = None,
    limit: int = 50,
    offset: int = 0,
    task_repo: Annotated[TaskRepository, Depends(get_task_repo)] = ...,
    auth_operator: Annotated[OperatorContext | None, Depends(require_auth_or_demo)] = None,
) -> TaskPage:
    """
    List tasks with server-side filters and pagination.
    Requires auth (401) unless REQUIRE_AUTH_FOR_READS=false (demo mode).
    When authenticated, results are scoped to the operator's org.
    """
    effective_node_id = target_node_id or node_id
    org_id = auth_operator.org_id if auth_operator else None
    return await task_repo.list_tasks_page(
        node_id=effective_node_id,
        status=task_status,
        task_type=task_type,
        retry_origin=retry_origin,
        failure_class=failure_class,
        requester_user_id=requester_user_id,
        requester_node_id=requester_node_id,
        limit=min(limit, 200),
        offset=offset,
        org_id=org_id,
    )


# ── Pending-approval queue ────────────────────────────────────────────────────
# NOTE: This route MUST be registered before /{task_id} to avoid FastAPI
# treating "pending-approval" as a task_id path parameter.


@router.get("/pending-approval", response_model=list[Task])
async def list_pending_approval_tasks(
    auth_operator: Annotated[OperatorContext, Depends(require_operator_auth)],
    task_repo: Annotated[TaskRepository, Depends(get_task_repo)],
) -> list[Task]:
    """
    Return all tasks awaiting human approval, highest-priority first.

    These tasks were routed to an agent with requires_approval=True.
    Use POST /tasks/{id}/approve or /reject to act on them.

    Requires operator session JWT (POST /operator/login).
    """
    return await task_repo.list_pending_approval(org_id=auth_operator.org_id)


# ── Get task ──────────────────────────────────────────────────────────────────


@router.get("/{task_id}", response_model=Task)
async def get_task(
    task_id: str,
    task_repo: Annotated[TaskRepository, Depends(get_task_repo)],
    auth: Annotated[OperatorContext | None, Depends(require_auth_or_demo)] = None,
) -> Task:
    """Get a task by ID. Requires auth unless demo mode. Org-scoped when authenticated."""
    task = await task_repo.get(task_id)
    if task is None:
        raise HTTPException(status_code=404, detail=f"Task {task_id!r} not found")
    # Org scoping: if authenticated, verify the task belongs to the operator's org
    if auth and task.org_id and task.org_id != auth.org_id:
        raise HTTPException(status_code=404, detail=f"Task {task_id!r} not found")
    return task


# ── Get full artifacts ────────────────────────────────────────────────────────


@router.get("/{task_id}/artifacts", response_model=list[Artifact])
async def get_task_artifacts(
    task_id: str,
    task_repo: Annotated[TaskRepository, Depends(get_task_repo)],
    artifact_repo: Annotated[ArtifactRepository, Depends(get_artifact_repo)],
    auth: Annotated[OperatorContext | None, Depends(require_auth_or_demo)] = None,
) -> list[Artifact]:
    """
    Return full Artifact objects for a completed task (M13).
    Requires auth unless demo mode. Org-scoped through the parent task.
    """
    task = await task_repo.get(task_id)
    if task is None:
        raise HTTPException(status_code=404, detail=f"Task {task_id!r} not found")
    if auth and task.org_id and task.org_id != auth.org_id:
        raise HTTPException(status_code=404, detail=f"Task {task_id!r} not found")
    return await task_repo.get_artifacts(task_id)


# ── Approve task ──────────────────────────────────────────────────────────────


@router.post("/{task_id}/approve", response_model=TaskApprovalAck)
async def approve_task(
    task_id: str,
    http_request: Request,
    body: TaskApprovalRequest,
    auth_operator: Annotated[OperatorContext, Depends(require_operator_auth)],
    task_repo: Annotated[TaskRepository, Depends(get_task_repo)],
    audit_repo: Annotated[AuditRepository, Depends(get_audit_repo)],
) -> TaskApprovalAck:
    """
    Approve a pending_approval task, moving it to pending (ready to claim).

    Requires operator Bearer auth (OPERATOR_API_KEY).
    Only valid for tasks in pending_approval status.
    Returns 404 if not found, 409 if the task is not awaiting approval.
    Emits an approval_granted audit event on success.
    """
    task = await task_repo.get(task_id)
    if task is None:
        raise HTTPException(status_code=404, detail=f"Task {task_id!r} not found")
    _check_task_org(task, auth_operator)

    if not can_transition(task.status, TaskStatus.pending):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"Task cannot be approved: current status is {task.status!r}. "
                "Only pending_approval tasks can be approved."
            ),
        )

    updated = await task_repo.approve(task_id)
    if updated is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Approval failed — task status may have changed concurrently.",
        )

    # Notify the target node via live dispatch channel (M8)
    if updated.target_node_id:
        manager = http_request.app.state.connection_manager
        await manager.notify_node(
            updated.target_node_id,
            {"type": "task_available", "task_id": task_id, "node_id": updated.target_node_id},
        )

    await audit_svc.emit(
        audit_repo,
        action=AuditAction.approval_granted,
        actor_id=auth_operator.operator_id,
        actor_type="operator",
        resource_id=task_id,
        resource_type="task",
        description=(
            f"Task '{task.task_type}' approved by operator"
            + (f": {body.reason}" if body.reason else "")
        ),
        correlation_id=task_id,
        metadata={"task_type": task.task_type, "reason": body.reason},
    )

    return TaskApprovalAck(
        task_id=updated.task_id,
        status=updated.status,
        reason=body.reason,
    )


# ── Reject task ───────────────────────────────────────────────────────────────


@router.post("/{task_id}/reject", response_model=TaskApprovalAck)
async def reject_task(
    task_id: str,
    body: TaskApprovalRequest,
    auth_operator: Annotated[OperatorContext, Depends(require_operator_auth)],
    task_repo: Annotated[TaskRepository, Depends(get_task_repo)],
    audit_repo: Annotated[AuditRepository, Depends(get_audit_repo)],
) -> TaskApprovalAck:
    """
    Reject a pending_approval task, moving it to failed.

    Requires operator Bearer auth (OPERATOR_API_KEY).
    Only valid for tasks in pending_approval status.
    Returns 404 if not found, 409 if the task is not awaiting approval.
    Emits an approval_denied audit event on success.
    """
    task = await task_repo.get(task_id)
    if task is None:
        raise HTTPException(status_code=404, detail=f"Task {task_id!r} not found")
    _check_task_org(task, auth_operator)

    # Reject is specifically an approval-gate action — only pending_approval tasks
    # can be rejected via this endpoint (executing → failed goes through /result).
    if task.status != TaskStatus.pending_approval:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"Task cannot be rejected: current status is {task.status!r}. "
                "Only pending_approval tasks can be rejected via this endpoint."
            ),
        )

    reason = body.reason or "Task rejected by administrator."
    updated = await task_repo.reject(task_id, reason)
    if updated is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Rejection failed — task status may have changed concurrently.",
        )

    await audit_svc.emit(
        audit_repo,
        action=AuditAction.approval_denied,
        actor_id=auth_operator.operator_id,
        actor_type="operator",
        resource_id=task_id,
        resource_type="task",
        description=f"Task '{task.task_type}' rejected by operator: {reason}",
        correlation_id=task_id,
        metadata={"task_type": task.task_type, "reason": reason},
    )

    return TaskApprovalAck(
        task_id=updated.task_id,
        status=updated.status,
        reason=reason,
    )


# ── Cancel task ───────────────────────────────────────────────────────────────


@router.post("/{task_id}/cancel", response_model=TaskApprovalAck)
async def cancel_task(
    task_id: str,
    http_request: Request,
    body: TaskApprovalRequest,
    auth_operator: Annotated[OperatorContext, Depends(require_operator_auth)],
    task_repo: Annotated[TaskRepository, Depends(get_task_repo)],
    audit_repo: Annotated[AuditRepository, Depends(get_audit_repo)],
) -> TaskApprovalAck:
    """
    Cancel or request cancellation of a task.

    Behaviour depends on the task's current status:

      pending / pending_approval → immediately cancelled (terminal).
        Node is not involved; no cooperative signal needed.

      executing → cancel_requested (cooperative cancellation signal).
        The node will observe the status change on its next check or via WS
        notification and submit a final result with status=cancelled.
        Race-condition results (completed/failed) are still accepted.

    Requires operator session JWT (POST /operator/login).
    Returns 404 if not found, 409 if the task is in a non-cancellable state
    (i.e. already terminal: completed, failed, cancelled, denied).
    Emits task_cancelled (immediate) or task_cancel_requested (deferred) audit event.
    """
    task = await task_repo.get(task_id)
    if task is None:
        raise HTTPException(status_code=404, detail=f"Task {task_id!r} not found")
    _check_task_org(task, auth_operator)

    reason = body.reason or "Task cancelled by operator."

    # ── Executing task: cooperative cancellation request ──────────────────────
    if task.status == TaskStatus.executing:
        updated = await task_repo.request_cancel(task_id, reason, note=body.reason)  # M24
        if updated is None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Cancellation request failed — task status may have changed concurrently.",
            )

        # Notify the node via live dispatch channel (M10)
        if updated.target_node_id:
            manager = http_request.app.state.connection_manager
            await manager.notify_node(
                updated.target_node_id,
                {
                    "type": "cancel_requested",
                    "task_id": task_id,
                    "node_id": updated.target_node_id,
                },
            )

        await audit_svc.emit(
            audit_repo,
            action=AuditAction.task_cancel_requested,
            actor_id=auth_operator.operator_id,
            actor_type="operator",
            resource_id=task_id,
            resource_type="task",
            description=f"Cancellation requested for task '{task.task_type}' by {auth_operator.operator_id}: {reason}",
            correlation_id=task_id,
            metadata={
                "task_type": task.task_type,
                "reason": reason,
                "operator_note": body.reason,  # M24 — raw user note (None if not provided)
                "prior_status": task.status.value,
            },
        )

        return TaskApprovalAck(
            task_id=updated.task_id,
            status=updated.status,
            reason=reason,
        )

    # ── Queued task: immediate cancellation ───────────────────────────────────
    if not can_transition(task.status, TaskStatus.cancelled):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"Task cannot be cancelled: current status is {task.status!r}. "
                "Only pending, pending_approval, or executing tasks can be cancelled."
            ),
        )

    updated = await task_repo.cancel(task_id, reason, note=body.reason)  # M24
    if updated is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cancellation failed — task status may have changed concurrently.",
        )

    await audit_svc.emit(
        audit_repo,
        action=AuditAction.task_cancelled,
        actor_id=auth_operator.operator_id,
        actor_type="operator",
        resource_id=task_id,
        resource_type="task",
        description=f"Task '{task.task_type}' cancelled by {auth_operator.operator_id}: {reason}",
        correlation_id=task_id,
        metadata={
            "task_type": task.task_type,
            "reason": reason,
            "operator_note": body.reason,  # M24 — raw user note (None if not provided)
            "prior_status": task.status.value,
        },
    )

    return TaskApprovalAck(
        task_id=updated.task_id,
        status=updated.status,
        reason=reason,
    )


# ── Node: claim task ──────────────────────────────────────────────────────────


@router.post("/{task_id}/claim", response_model=TaskClaimAck)
async def claim_task(
    task_id: str,
    auth_node_id: Annotated[str, Depends(require_node_auth)],
    task_repo: Annotated[TaskRepository, Depends(get_task_repo)],
    audit_repo: Annotated[AuditRepository, Depends(get_audit_repo)],
) -> TaskClaimAck:
    """
    Node claims a pending task and transitions it to `executing`.

    Only tasks in `pending` status can be claimed (not pending_approval).
    The authenticated node_id must match the task's target_node_id.
    Returns 409 if the task is in the wrong state or already claimed.
    Returns 403 if the node is not the intended target.
    Emits a task_claimed audit event on success.
    """
    task = await task_repo.get(task_id)
    if task is None:
        raise HTTPException(status_code=404, detail=f"Task {task_id!r} not found")

    if task.target_node_id != auth_node_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="This task is not assigned to your node.",
        )

    if not can_transition(task.status, TaskStatus.executing):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"Task cannot be claimed: current status is {task.status!r}. "
                "Only 'pending' tasks can be claimed. "
                + (
                    "This task is awaiting human approval first."
                    if task.status == TaskStatus.pending_approval
                    else "It may already be executing or completed."
                )
            ),
        )

    updated = await task_repo.claim(task_id, auth_node_id)
    if updated is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Task claim failed — it may have been claimed by another process.",
        )

    await audit_svc.emit(
        audit_repo,
        action=AuditAction.task_claimed,
        actor_id=auth_node_id,
        actor_type="node",
        node_id=auth_node_id,
        resource_id=task_id,
        resource_type="task",
        description=f"Task '{task.task_type}' claimed by node {auth_node_id}",
        correlation_id=task_id,
        metadata={"task_type": task.task_type, "node_id": auth_node_id},
    )

    return TaskClaimAck(
        task_id=updated.task_id,
        status=updated.status,
        node_id=auth_node_id,
    )


# ── Node: submit result ───────────────────────────────────────────────────────


@router.post("/{task_id}/result", response_model=Task)
async def submit_task_result(
    task_id: str,
    http_request: Request,
    body: TaskResultRequest,
    auth_node_id: Annotated[str, Depends(require_node_auth)],
    task_repo: Annotated[TaskRepository, Depends(get_task_repo)],
    artifact_repo: Annotated[ArtifactRepository, Depends(get_artifact_repo)],
    audit_repo: Annotated[AuditRepository, Depends(get_audit_repo)],
    artifact_store: Annotated[ArtifactStore, Depends(get_artifact_store)],
) -> Task:
    """
    Node submits the result of a task it was executing or acknowledges cancellation.

    Allowed terminal statuses:
      completed  — task finished successfully (from executing or cancel_requested)
      failed     — task failed (from executing or cancel_requested)
      cancelled  — node acknowledges cancellation signal (from cancel_requested only)

    The authenticated node_id must match the task's target_node_id.
    Tasks in `executing` or `cancel_requested` status are accepted (the latter
    allows race-condition completions alongside cancellation acknowledgements).
    Emits task_completed, task_failed, or task_cancelled audit event on success.
    """
    task = await task_repo.get(task_id)
    if task is None:
        raise HTTPException(status_code=404, detail=f"Task {task_id!r} not found")

    if task.target_node_id != auth_node_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="This task is not assigned to your node.",
        )

    terminal_status = TaskStatus(body.status)  # coerce Literal str → TaskStatus enum
    if not can_transition(task.status, terminal_status):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"Result rejected: task is in {task.status!r} status, "
                f"which does not accept a '{terminal_status.value}' result. "
                "Expected executing or cancel_requested."
            ),
        )

    # ── Persist artifacts to dedicated table (M13) ───────────────────────────
    # ArtifactRepository.store_from_result() determines inline vs file storage
    # for each artifact based on payload size and returns ArtifactRef metadata.
    # The task record's artifacts JSON column is updated with these refs (no payload).
    artifact_refs = await artifact_repo.store_from_result(
        task_id=task_id,
        node_id=auth_node_id,
        artifacts=body.artifacts,
        store=artifact_store,
    )
    artifact_ref_dicts = [
        {
            "artifact_id": r.artifact_id,
            "task_id": r.task_id,
            "artifact_type": r.artifact_type.value if hasattr(r.artifact_type, "value") else str(r.artifact_type),
            "label": r.label,
            "size_bytes": r.size_bytes,
            "privacy_class": r.privacy_class.value if hasattr(r.privacy_class, "value") else str(r.privacy_class),
            "created_at": r.created_at.isoformat() if r.created_at else None,
        }
        for r in artifact_refs
    ]
    # ── Emit artifact_transferred audit event if any artifacts were stored ───
    if body.artifacts:
        inline_count = sum(
            1 for a in body.artifacts
            if artifact_store.storage_mode(a.payload) == INLINE
        )
        file_count = len(body.artifacts) - inline_count
        total_bytes = sum(
            len(a.payload.encode("utf-8")) if a.payload else 0
            for a in body.artifacts
        )
        await audit_svc.emit(
            audit_repo,
            action=AuditAction.artifact_transferred,
            actor_id=auth_node_id,
            actor_type="node",
            node_id=auth_node_id,
            resource_id=task_id,
            resource_type="task",
            description=(
                f"{len(body.artifacts)} artifact(s) stored for task {task_id!r} "
                f"({inline_count} inline, {file_count} file-backed, {total_bytes} bytes)"
            ),
            correlation_id=task_id,
            metadata={
                "task_id": task_id,
                "artifact_count": len(body.artifacts),
                "inline_count": inline_count,
                "file_count": file_count,
                "total_bytes": total_bytes,
            },
        )

    error_dict = body.error.model_dump() if body.error else None

    updated = await task_repo.submit_result(
        task_id=task_id,
        node_id=auth_node_id,
        status=terminal_status,
        artifacts=artifact_ref_dicts,
        error=error_dict,
        failure_class=body.failure_class,  # M18 — forward classification to repo
    )

    if updated is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Result submission failed.",
        )

    # ── M18 — fork audit based on actual outcome status ───────────────────────
    # submit_result() may have requeued (→ pending) instead of failing, so we
    # derive the audit action from updated.status, not terminal_status.
    if updated.status == TaskStatus.pending:
        # Task was requeued — transient failure with attempts remaining.
        audit_action = AuditAction.task_retried
        audit_desc = (
            f"Task '{task.task_type}' requeued for retry on node {auth_node_id} "
            f"(attempt {updated.attempt_count}/{updated.max_attempts})"
        )
        audit_meta: dict = {
            "task_type": task.task_type,
            "attempt_count": updated.attempt_count,
            "max_attempts": updated.max_attempts,
            "failure_class": body.failure_class,
            "error_code": body.error.code if body.error else None,
            # M19 — include scheduled retry time so operators can see backoff window
            "retry_after": updated.retry_after.isoformat() if updated.retry_after else None,
            # M26 — requeue provenance for audit trail
            "retry_origin": updated.retry_origin,          # "automatic" (M25 sets this)
            "prior_retry_origin": task.retry_origin,       # what it was before requeue (e.g. None or "manual")
        }
    elif (
        updated.status == TaskStatus.failed
        and updated.last_failure_class == "transient"
    ):
        # Transient failure that exhausted all retry attempts.
        audit_action = AuditAction.task_retry_exhausted
        audit_desc = (
            f"Task '{task.task_type}' retry exhausted on node {auth_node_id} "
            f"(attempt {updated.attempt_count}/{updated.max_attempts})"
        )
        audit_meta = {
            "task_type": task.task_type,
            "attempt_count": updated.attempt_count,
            "max_attempts": updated.max_attempts,
            "failure_class": "transient",
            "error_code": body.error.code if body.error else None,
            # M26 — provenance cleared on terminal outcome; record what it was before
            "retry_origin": None,                          # cleared by M25 on terminal
            "prior_retry_origin": task.retry_origin,       # last known origin before exhaustion
        }
    else:
        # Normal terminal outcome: completed, failed (terminal), or cancelled.
        audit_action = {
            TaskStatus.completed: AuditAction.task_completed,
            TaskStatus.failed: AuditAction.task_failed,
            TaskStatus.cancelled: AuditAction.task_cancelled,
        }.get(updated.status, AuditAction.task_failed)
        audit_desc = (
            f"Task '{task.task_type}' {updated.status.value} on node {auth_node_id} "
            f"({len(body.artifacts)} artifact(s))"
        )
        audit_meta = {
            "task_type": task.task_type,
            "terminal_status": updated.status.value,
            "artifact_count": len(body.artifacts),
            "error_code": body.error.code if body.error else None,
            "failure_class": body.failure_class,
            "prior_status": task.status.value,
        }

    await audit_svc.emit(
        audit_repo,
        action=audit_action,
        actor_id=auth_node_id,
        actor_type="node",
        node_id=auth_node_id,
        resource_id=task_id,
        resource_type="task",
        description=audit_desc,
        correlation_id=task_id,
        metadata=audit_meta,
    )

    # ── M18/M19 — notify node if task was requeued and immediately available ───
    # Only send task_available if retry_after is null (no backoff) or already
    # elapsed. When retry_after is in the future, the node will pick up the
    # task on its next regular poll cycle once the window has passed.
    if (
        updated.status == TaskStatus.pending
        and updated.target_node_id
        and (
            updated.retry_after is None
            or updated.retry_after <= datetime.now(timezone.utc).replace(tzinfo=None)
        )
    ):
        manager = http_request.app.state.connection_manager
        await manager.notify_node(
            updated.target_node_id,
            {
                "type": "task_available",
                "task_id": task_id,
                "node_id": updated.target_node_id,
            },
        )

    return updated


# ── Operator: manual retry ─────────────────────────────────────────────────────


@router.post("/{task_id}/retry", response_model=Task)
async def retry_task(
    task_id: str,
    http_request: Request,
    body: TaskApprovalRequest,
    auth_operator: Annotated[OperatorContext, Depends(require_operator_auth)],
    task_repo: Annotated[TaskRepository, Depends(get_task_repo)],
    audit_repo: Annotated[AuditRepository, Depends(get_audit_repo)],
) -> Task:
    """
    Operator-driven manual requeue of a failed task (M23/M24).

    Transitions the task from `failed` back to `pending`, incrementing
    max_attempts by 1 to authorise the extra execution attempt.

    Eligibility: status must be exactly "failed". This covers:
      - Terminal failures (failure_class="terminal" or omitted)
      - Retry-exhausted transient failures (M18)
      - Approval-rejected tasks that wound up in failed (POST /reject)

    NOT eligible (return 409):
      - cancelled   — cancellation was operator intent; not an execution failure
      - denied      — blocked by policy; a retry won't clear the policy decision
      - completed   — already succeeded
      - pending / executing / cancel_requested — not yet terminal

    Effect on task fields:
      - status        → pending  (immediately claimable by the node)
      - max_attempts  += 1       (authorises this additional attempt)
      - retry_after   = null     (no backoff — immediately eligible for polling)
      - attempt_count unchanged  (preserves execution history for audit)
      - last_failure_class unchanged (preserves cause of original failure)
      - operator_note = body.reason (M24 — stored for task detail display)

    Request body (M24): { "reason": "optional note" } — all fields optional.
    Requires operator session JWT (POST /operator/login).
    Returns the updated Task on success.
    Returns 404 if the task does not exist.
    Returns 409 if the task is not in `failed` status.
    Emits a task_manually_retried audit event on success.
    """
    task = await task_repo.get(task_id)
    if task is None:
        raise HTTPException(status_code=404, detail=f"Task {task_id!r} not found")
    _check_task_org(task, auth_operator)

    if task.status != TaskStatus.failed:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"Task cannot be retried: current status is {task.status!r}. "
                "Only failed tasks can be manually retried. "
                "Cancelled and denied tasks are not eligible."
            ),
        )

    updated = await task_repo.manual_retry(task_id, note=body.reason)
    if updated is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Retry failed — task status may have changed concurrently.",
        )

    # Notify the target node via live dispatch so it can claim immediately
    if updated.target_node_id:
        manager = http_request.app.state.connection_manager
        await manager.notify_node(
            updated.target_node_id,
            {
                "type": "task_available",
                "task_id": task_id,
                "node_id": updated.target_node_id,
            },
        )

    description = f"Task '{task.task_type}' manually requeued by operator {auth_operator.operator_id}"
    if body.reason:
        description += f": {body.reason}"

    await audit_svc.emit(
        audit_repo,
        action=AuditAction.task_manually_retried,
        actor_id=auth_operator.operator_id,
        actor_type="operator",
        resource_id=task_id,
        resource_type="task",
        description=description,
        correlation_id=task_id,
        metadata={
            "task_type": task.task_type,
            "attempt_count": task.attempt_count,
            "max_attempts_before": task.max_attempts,
            "max_attempts_after": updated.max_attempts,
            "last_failure_class": task.last_failure_class,
            "operator_note": body.reason,  # M24
            # M26 — requeue provenance for audit trail
            "retry_origin": updated.retry_origin,          # "manual" (M25 sets this)
            "prior_retry_origin": task.retry_origin,       # what it was before (e.g. None or "automatic")
        },
    )

    return updated
