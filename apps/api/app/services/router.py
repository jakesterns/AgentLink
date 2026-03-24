"""
AgentLink API — task routing service

Selects a (node_id, agent_id) pair for an incoming task based on
published agent capabilities and current agent availability.

Routing priority:
  1. target_agent_id specified  → direct route to that agent
  2. target_node_id specified   → first available agent on that node
                                   whose supported_task_categories includes task_type
                                   (task_type match is skipped if no agents declare categories)
  3. No target                  → first available agent across all nodes
                                   whose supported_task_categories includes task_type

Returns None if no eligible route is found.

TODO (Phase 5):
  - Score routes by agent priority, node health, and load (active task count)
  - Respect privacy_class when selecting target nodes
  - Implement hard-deny policy check before selecting a route
  - Add round-robin / weighted selection across multiple eligible agents
"""

from __future__ import annotations

from app.db.repository import AgentRepository
from app.models.enums import AgentStatus
from app.models.task import CreateTaskRequest


async def route_task(
    request: CreateTaskRequest,
    agent_repo: AgentRepository,
) -> tuple[str, str] | None:
    """
    Find the best (node_id, agent_id) for the given task request.

    Returns (node_id, agent_id) if a route is found, None otherwise.
    Does not mutate any state — purely a read + select operation.
    """

    # ── 1. Direct agent targeting ────────────────────────────────────────────
    if request.target_agent_id:
        agent = await agent_repo.get(request.target_agent_id)
        if agent is None:
            return None
        if agent.status == AgentStatus.available:
            return (agent.node_id, agent.agent_id)
        # Agent exists but is not available
        return None

    # ── 2. Node-scoped routing ────────────────────────────────────────────────
    if request.target_node_id:
        agents = await agent_repo.list_for_node(request.target_node_id)
        for agent in agents:
            if agent.status != AgentStatus.available:
                continue
            if not request.task_type:
                return (request.target_node_id, agent.agent_id)
            if request.task_type in agent.supported_task_categories:
                return (request.target_node_id, agent.agent_id)
            # No category declared → include as fallback
            if not agent.supported_task_categories:
                return (request.target_node_id, agent.agent_id)
        return None

    # ── 3. Global capability-based routing ───────────────────────────────────
    if request.task_type:
        agents = await agent_repo.list_all(task_category=request.task_type)
        for agent in agents:
            if agent.status == AgentStatus.available:
                return (agent.node_id, agent.agent_id)

    # Fall back: any available agent, no category constraint
    all_agents = await agent_repo.list_all()
    for agent in all_agents:
        if agent.status == AgentStatus.available:
            return (agent.node_id, agent.agent_id)

    return None
