"""
AgentLink API — /nodes router

Handles node enrollment, registry, heartbeats, capability publication,
and per-node agent/capability queries.

Milestone 3 implementation:
  POST /nodes/enroll               → enroll/re-enroll, receive JWT token
  POST /nodes/{id}/heartbeat       → authenticated heartbeat (Bearer JWT)
  POST /nodes/{id}/capabilities    → publish capability + agent inventory (Bearer JWT)
  GET  /nodes                      → list enrolled nodes
  GET  /nodes/{id}                 → get a specific node
  GET  /nodes/{id}/capabilities    → get a node's capability summary
  GET  /nodes/{id}/agents          → list agents discovered on this node

Authentication:
  All POST endpoints requiring node identity use require_node_auth (Bearer JWT).
  The JWT's sub claim must match the node_id path parameter.

TODO (Phase 4 — trust and linking):
  - Add invite / trust-link endpoints here
  - Lock down GET /nodes and GET /nodes/{id}/agents to auth with visibility policy

TODO (post-MVP hardening):
  - Validate public_key PEM format on enrollment
  - Rate-limit enrollment per IP
  - Emit AuditEvent for enrollment, re-enrollment, heartbeat, and capability publication
"""

import uuid
from datetime import datetime, timezone
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import OperatorContext, optional_operator_auth, require_auth_or_demo, require_node_auth, require_operator_auth
from app.database import get_db
from app.db.repository import AgentRepository, AuditRepository, NodeRepository, TaskRepository
from app.models.agent import AgentCard, CapabilityPublishAck, CapabilityPublishRequest
from app.models.enums import AuditAction, NodeStatus
from app.services import audit as audit_svc
from app.models.node import (
    CapabilitySummary,
    Capability,
    HeartbeatRequest,
    Node,
    NodeActivity,
    NodeEnrollmentRequest,
    NodeEnrollmentResponse,
    NodeQueueHealth,
)
from app.models.task import Task as TaskModel

router = APIRouter()


# ── Response shapes ───────────────────────────────────────────────────────────


class NodeListResponse(BaseModel):
    nodes: list[Node]
    total: int


class HeartbeatAck(BaseModel):
    ack: bool
    node_id: str
    server_time: datetime
    # TODO (Phase 4+): populate from control plane pending action queue
    # pending_actions: list[dict] = []


# ── Repository dependencies ───────────────────────────────────────────────────


def get_node_repo(session: Annotated[AsyncSession, Depends(get_db)]) -> NodeRepository:
    return NodeRepository(session)


def get_agent_repo(session: Annotated[AsyncSession, Depends(get_db)]) -> AgentRepository:
    return AgentRepository(session)


def get_audit_repo(session: Annotated[AsyncSession, Depends(get_db)]) -> AuditRepository:
    return AuditRepository(session)


# ── Enrollment ────────────────────────────────────────────────────────────────


@router.post("/enroll", response_model=NodeEnrollmentResponse, status_code=201)
async def enroll_node(
    request: NodeEnrollmentRequest,
    repo: Annotated[NodeRepository, Depends(get_node_repo)],
    audit_repo: Annotated[AuditRepository, Depends(get_audit_repo)],
) -> NodeEnrollmentResponse:
    """
    Register (or re-register) a node with the control plane.

    Local-first identity:
      The node sends its locally-generated node_id.
      The API uses it (not generates it), preserving device identity ownership.

    Idempotent: re-enrolling an existing node_id updates the record and
    issues a fresh JWT.
    """
    from app.auth import create_node_token  # avoid circular import at module level

    now = datetime.now(timezone.utc)
    node_id = request.node_id or str(uuid.uuid4())

    existing = await repo.get(node_id)
    is_re_enrollment = existing is not None

    if existing is not None:
        updated = existing.model_copy(
            update={
                "device_name": request.device_name,
                "platform": request.platform,
                "hardware_profile": request.hardware_profile,
                "privacy_mode": request.privacy_mode,
                "installed_adapters": request.installed_adapters,
                "version": request.version,
                "status": NodeStatus.online,
                "updated_at": now,
            }
        )
        await repo.upsert(updated, public_key=request.public_key)
    else:
        node = Node(
            node_id=node_id,
            # TODO (Phase 4): Replace with authenticated user_id from session.
            owner_id="local",
            device_name=request.device_name,
            platform=request.platform,
            hardware_profile=request.hardware_profile,
            status=NodeStatus.online,
            privacy_mode=request.privacy_mode,
            installed_adapters=request.installed_adapters,
            capabilities=CapabilitySummary(
                capabilities=[],
                last_updated=now,
            ),
            version=request.version,
            created_at=now,
            updated_at=now,
        )
        await repo.upsert(node, public_key=request.public_key)

    token, expires_at = create_node_token(node_id)

    await audit_svc.emit(
        audit_repo,
        action=AuditAction.node_linked,
        actor_id=node_id,
        actor_type="node",
        node_id=node_id,
        resource_id=node_id,
        resource_type="node",
        description=(
            f"Node {node_id!r} {'re-enrolled' if is_re_enrollment else 'enrolled'} "
            f"from device {request.device_name!r}"
        ),
        metadata={
            "device_name": request.device_name,
            "platform": request.platform,
            "version": request.version,
            "is_re_enrollment": is_re_enrollment,
        },
    )

    return NodeEnrollmentResponse(
        node_id=node_id,
        enrollment_token=token,
        token_expires_at=expires_at,
    )


# ── Heartbeat ─────────────────────────────────────────────────────────────────


@router.post("/{node_id}/heartbeat", response_model=HeartbeatAck)
async def receive_heartbeat(
    node_id: str,
    heartbeat: HeartbeatRequest,
    auth_node_id: Annotated[str, Depends(require_node_auth)],
    repo: Annotated[NodeRepository, Depends(get_node_repo)],
) -> HeartbeatAck:
    """
    Accept an authenticated heartbeat from a registered node.

    Validates:
      1. Bearer JWT is valid and not expired (done by require_node_auth)
      2. JWT sub claim matches the node_id path parameter
      3. Body node_id matches path node_id
      4. Node is enrolled in the registry

    Updates last_heartbeat and sets node status to online.
    The stale-node detector (background task) will mark the node offline
    if heartbeats stop arriving.
    """
    if auth_node_id != node_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Token node_id does not match path node_id",
        )

    if heartbeat.node_id != node_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="node_id in body must match node_id in path",
        )

    if not await repo.exists(node_id):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Node {node_id!r} is not enrolled. Call POST /nodes/enroll first.",
        )

    now = datetime.now(timezone.utc)
    adapter_statuses_raw = (
        [s.model_dump() for s in heartbeat.adapter_statuses]
        if heartbeat.adapter_statuses
        else None
    )
    updated = await repo.update_heartbeat(node_id, now, adapter_statuses=adapter_statuses_raw)

    if updated is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Heartbeat update failed unexpectedly",
        )

    return HeartbeatAck(ack=True, node_id=node_id, server_time=now)


# ── Capability publication ────────────────────────────────────────────────────


@router.post("/{node_id}/capabilities", response_model=CapabilityPublishAck)
async def publish_capabilities(
    node_id: str,
    payload: CapabilityPublishRequest,
    auth_node_id: Annotated[str, Depends(require_node_auth)],
    node_repo: Annotated[NodeRepository, Depends(get_node_repo)],
    agent_repo: Annotated[AgentRepository, Depends(get_agent_repo)],
    audit_repo: Annotated[AuditRepository, Depends(get_audit_repo)],
) -> CapabilityPublishAck:
    """
    Receive and store a node's full capability + agent inventory.

    Posted by the node daemon after adapter initialization completes.
    Replaces the node's previous capability summary and replaces all agent cards.

    The full agent list is replaced on each publication (not appended) so
    stale agents from removed or restarted adapters are cleaned up automatically.

    TODO (Phase 4): Only allow agents whose privacy_class permits exposure
      to the current requesting context.
    """
    if auth_node_id != node_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Token node_id does not match path node_id",
        )

    if not await node_repo.exists(node_id):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Node {node_id!r} is not enrolled. Call POST /nodes/enroll first.",
        )

    now = datetime.now(timezone.utc)

    # Normalise the capabilities list (handles both dict and Capability objects)
    capabilities_list = [
        Capability(**c) if isinstance(c, dict) else c
        for c in payload.capabilities
    ]
    capability_summary = CapabilitySummary(
        capabilities=capabilities_list,
        last_updated=now,
    )
    await node_repo.update_capabilities(node_id, capability_summary)

    # Full replace: delete existing agents for this node, then upsert new ones.
    # delete_for_node() returns the count of removed records (M11 — agents_removed).
    agents_removed = await agent_repo.delete_for_node(node_id)

    # Use published_at from the request as last_discovered_at so freshness
    # reflects when the node actually ran discovery, not when the API received it.
    last_discovered_at = payload.published_at

    agents_stored = 0
    for agent_data in payload.agents:
        card = AgentCard(**agent_data) if isinstance(agent_data, dict) else agent_data
        await agent_repo.upsert(card, node_id=node_id, last_discovered_at=last_discovered_at)
        agents_stored += 1

    agent_ids = [
        (a["agent_id"] if isinstance(a, dict) else a.agent_id)
        for a in payload.agents
    ]
    await audit_svc.emit(
        audit_repo,
        action=AuditAction.agent_exposed,
        actor_id=node_id,
        actor_type="node",
        node_id=node_id,
        resource_id=node_id,
        resource_type="node",
        description=(
            f"Node {node_id!r} published {agents_stored} agent(s)"
            + (f", removed {agents_removed}" if agents_removed else "")
        ),
        metadata={
            "agents_stored": agents_stored,
            "agents_removed": agents_removed,
            "capabilities_stored": len(capabilities_list),
            "agent_ids": agent_ids,
        },
    )

    return CapabilityPublishAck(
        node_id=node_id,
        capabilities_stored=len(capabilities_list),
        agents_stored=agents_stored,
        agents_removed=agents_removed,
        server_time=now,
    )


# ── Registry queries ──────────────────────────────────────────────────────────


@router.get("", response_model=NodeListResponse)
async def list_nodes(
    repo: Annotated[NodeRepository, Depends(get_node_repo)],
    auth_operator: Annotated[OperatorContext | None, Depends(require_auth_or_demo)] = None,
) -> NodeListResponse:
    """
    List enrolled nodes, ordered by creation time.
    Requires auth unless REQUIRE_AUTH_FOR_READS=false (demo mode).
    When authenticated, results are scoped to the operator's org.
    """
    org_id = auth_operator.org_id if auth_operator else None
    nodes = await repo.list_all(org_id=org_id)
    return NodeListResponse(nodes=nodes, total=len(nodes))


# ── Live connections (M8) ─────────────────────────────────────────────────────
# NOTE: This route MUST be registered before /{node_id} to prevent Starlette
# from matching the literal string "connections" as a node_id path parameter.


class NodeConnectionsResponse(BaseModel):
    connected_node_ids: list[str]
    count: int


@router.get("/connections", response_model=NodeConnectionsResponse)
async def list_connected_nodes(
    request: Request,
    auth_operator: Annotated[OperatorContext, Depends(require_operator_auth)],
) -> NodeConnectionsResponse:
    """
    Return the list of node IDs currently connected via WebSocket.

    Useful for observability: shows which nodes have an active live
    dispatch channel open (M8).  Not a liveness signal — nodes can be
    online (sending heartbeats) without a live WS connection.

    Requires operator auth.
    """
    manager = request.app.state.connection_manager
    ids = manager.connected_node_ids()
    return NodeConnectionsResponse(connected_node_ids=ids, count=len(ids))


@router.get("/{node_id}", response_model=Node)
async def get_node(
    node_id: str,
    repo: Annotated[NodeRepository, Depends(get_node_repo)],
    auth: Annotated[OperatorContext | None, Depends(require_auth_or_demo)] = None,
) -> Node:
    """Get a specific enrolled node by ID. Requires auth unless demo mode."""
    node = await repo.get(node_id)
    if node is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Node {node_id!r} not found",
        )
    if auth and node.org_id and node.org_id != auth.org_id:
        raise HTTPException(status_code=404, detail=f"Node {node_id!r} not found")
    return node


@router.get("/{node_id}/capabilities", response_model=CapabilitySummary)
async def get_node_capabilities(
    node_id: str,
    repo: Annotated[NodeRepository, Depends(get_node_repo)],
    auth: Annotated[OperatorContext | None, Depends(require_auth_or_demo)] = None,
) -> CapabilitySummary:
    """Return a node's current capability summary. Requires auth unless demo mode."""
    node = await repo.get(node_id)
    if node is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Node {node_id!r} not found",
        )
    if auth and node.org_id and node.org_id != auth.org_id:
        raise HTTPException(status_code=404, detail=f"Node {node_id!r} not found")
    return node.capabilities


@router.get("/{node_id}/agents", response_model=list[AgentCard])
async def list_node_agents(
    node_id: str,
    node_repo: Annotated[NodeRepository, Depends(get_node_repo)],
    agent_repo: Annotated[AgentRepository, Depends(get_agent_repo)],
    auth: Annotated[OperatorContext | None, Depends(require_auth_or_demo)] = None,
) -> list[AgentCard]:
    """
    List all agents discovered on a specific node.

    Returns public-facing AgentCard objects (no private runtime details).

    TODO (Phase 4): Require auth. Enforce per-agent visibility policy.
    """
    if not await node_repo.exists(node_id):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Node {node_id!r} not found",
        )
    # list_for_node() now returns AgentCard directly (includes last_discovered_at). (M11)
    return await agent_repo.list_for_node(node_id)


# ── Node task poll ─────────────────────────────────────────────────────────────


def get_task_repo(
    session: Annotated[AsyncSession, Depends(get_db)],
) -> TaskRepository:
    return TaskRepository(session)


@router.get("/{node_id}/tasks", response_model=list[TaskModel])
async def list_node_tasks(
    node_id: str,
    auth_node_id: Annotated[str, Depends(require_node_auth)],
    node_repo: Annotated[NodeRepository, Depends(get_node_repo)],
    task_repo: Annotated[TaskRepository, Depends(get_task_repo)],
) -> list[TaskModel]:
    """
    Return all pending tasks assigned to this node.

    Called by the node daemon's task poller on a fixed interval.
    Only the authenticated node may fetch its own task queue.

    The node should claim each returned task (POST /tasks/{id}/claim) before
    executing it to prevent duplicate execution across concurrent poll cycles.
    """
    if auth_node_id != node_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You may only poll tasks for your own node.",
        )

    if not await node_repo.exists(node_id):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Node {node_id!r} not found",
        )

    return await task_repo.list_pending_for_node(node_id)


# ── Node queue-health aggregation (M48) ────────────────────────────────────────


@router.get("/{node_id}/health", response_model=NodeQueueHealth)
async def get_node_queue_health(
    node_id: str,
    node_repo: Annotated[NodeRepository, Depends(get_node_repo)],
    task_repo: Annotated[TaskRepository, Depends(get_task_repo)],
) -> NodeQueueHealth:
    """
    Return aggregated queue-health bucket counts for a node (M48).

    Runs two single-pass SQL queries (one per node relationship direction)
    and returns pre-computed bucket counts for the operator dashboard.

    Replaces the M47 approach of 12 separate limit=1 task queries from
    the browser — all aggregation now happens server-side.

    Response shape:
      {
        node_id:   str,
        targeted:  { total, active, awaiting_retry, failed, completed, cancelled },
        requested: { total, active, awaiting_retry, failed, completed, cancelled },
      }

    targeted  → tasks where target_node_id  == node_id
    requested → tasks where requester_node_id == node_id
    """
    if not await node_repo.exists(node_id):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Node {node_id!r} not found",
        )

    return await task_repo.get_node_queue_health(node_id)


# ── Node activity aggregation (M49) ────────────────────────────────────────────


@router.get("/{node_id}/activity", response_model=NodeActivity)
async def get_node_activity(
    node_id: str,
    node_repo: Annotated[NodeRepository, Depends(get_node_repo)],
    task_repo: Annotated[TaskRepository, Depends(get_task_repo)],
    snapshot_limit: int = 5,
) -> NodeActivity:
    """
    Return combined queue-health + recent task snapshots for a node (M49).

    Single endpoint that replaces three separate browser-side fetches:
      - GET /nodes/{id}/health     (M48 queue-health aggregation)
      - GET /tasks?target_node_id=…&limit=N    (targeted snapshot)
      - GET /tasks?requester_node_id=…&limit=N (requested snapshot)

    Response shape:
      {
        node_id: str,
        health: {
          targeted:  { total, active, awaiting_retry, failed, completed, cancelled },
          requested: { total, active, awaiting_retry, failed, completed, cancelled },
        },
        recent: {
          targeted:  Task[],   # newest-first, bounded to snapshot_limit
          requested: Task[],   # newest-first, bounded to snapshot_limit
        },
      }

    snapshot_limit — number of recent tasks to include per direction (default 5).
    """
    if not await node_repo.exists(node_id):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Node {node_id!r} not found",
        )

    return await task_repo.get_node_activity(node_id, snapshot_limit=snapshot_limit)
