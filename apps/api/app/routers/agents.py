"""
AgentLink API — /agents router

Global agent registry queries.

Milestone 3 implementation:
  GET /agents              → list all agents (with optional filtering)
  GET /agents/{agent_id}   → get a specific agent's public card

Per-node agent management (publish, list) lives in /nodes/{id}/agents.
This router provides cross-node views for discovery and routing.

TODO (Phase 4 — task routing):
  - Add GET /agents?capability=<category> for capability-based routing
  - Add POST /agents/route to find the best agent for a given task
  - Enforce visibility policy — only return agents the caller can see

TODO (Phase 4 — trust and linking):
  - Filter results by org membership and trust relationships
"""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.db.repository import AgentRepository
from app.models.agent import AgentCard

router = APIRouter()


def get_agent_repo(
    session: Annotated[AsyncSession, Depends(get_db)],
) -> AgentRepository:
    return AgentRepository(session)


@router.get("", response_model=list[AgentCard])
async def list_agents(
    node_id: str | None = None,
    task_category: str | None = None,
    repo: Annotated[AgentRepository, Depends(get_agent_repo)] = ...,
) -> list[AgentCard]:
    """
    List discoverable agents across all enrolled nodes.

    Supports optional filtering by:
      node_id        — return only agents on a specific node
      task_category  — return only agents that support a specific task category

    Returns public-facing AgentCard objects.

    TODO (Phase 4): Require auth. Apply visibility policy per requesting node.
    """
    agents = await repo.list_all(node_id=node_id, task_category=task_category)
    return [
        AgentCard(
            agent_id=a.agent_id,
            node_id=a.node_id,
            display_name=a.display_name,
            role=a.role,
            description=a.description,
            runtime_type=a.runtime_type,
            capabilities=a.capabilities,
            input_modes=a.input_modes,
            output_modes=a.output_modes,
            supported_task_categories=a.supported_task_categories,
            requires_approval=a.requires_approval,
            status=a.status,
        )
        for a in agents
    ]


@router.get("/{agent_id}", response_model=AgentCard)
async def get_agent(
    agent_id: str,
    repo: Annotated[AgentRepository, Depends(get_agent_repo)] = ...,
) -> AgentCard:
    """
    Get a specific agent's public card by agent_id.

    TODO (Phase 4): Require auth. Enforce per-agent visibility policy.
    """
    agent = await repo.get(agent_id)
    if agent is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Agent {agent_id!r} not found",
        )
    return AgentCard(
        agent_id=agent.agent_id,
        node_id=agent.node_id,
        display_name=agent.display_name,
        role=agent.role,
        description=agent.description,
        runtime_type=agent.runtime_type,
        capabilities=agent.capabilities,
        input_modes=agent.input_modes,
        output_modes=agent.output_modes,
        supported_task_categories=agent.supported_task_categories,
        requires_approval=agent.requires_approval,
        status=agent.status,
    )
