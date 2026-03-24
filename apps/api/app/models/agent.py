"""
AgentLink API — Agent Pydantic models

Mirrors packages/protocol/src/agent.ts.
"""

from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, Field

from .enums import AgentStatus, RuntimeType, PrivacyClass
from .node import Capability


class Agent(BaseModel):
    agent_id: str
    node_id: str
    display_name: str
    role: str | None = None
    description: str | None = None
    runtime_type: RuntimeType
    capabilities: list[Capability] = Field(default_factory=list)
    input_modes: list[str] = Field(default_factory=list)
    output_modes: list[str] = Field(default_factory=list)
    supported_task_categories: list[str] = Field(default_factory=list)
    privacy_class: PrivacyClass
    requires_approval: bool = False
    status: AgentStatus
    created_at: datetime
    updated_at: datetime


class AgentCard(BaseModel):
    """Public-facing agent summary shared during discovery."""
    agent_id: str
    node_id: str
    display_name: str
    role: str | None = None
    description: str | None = None
    runtime_type: RuntimeType
    capabilities: list[Capability] = Field(default_factory=list)
    input_modes: list[str] = Field(default_factory=list)
    output_modes: list[str] = Field(default_factory=list)
    supported_task_categories: list[str] = Field(default_factory=list)
    requires_approval: bool = False
    status: AgentStatus
    # ISO 8601 timestamp of when this agent was last confirmed present by the
    # node's discovery scheduler. Updated on every successful republish. (M11)
    last_discovered_at: datetime | None = None


class CapabilityPublishRequest(BaseModel):
    """
    Mirrors packages/protocol/src/node.ts → CapabilityPublishRequest.

    Sent by the node daemon after adapter initialization completes.
    Contains all capabilities and agent cards aggregated across adapters.
    Lives in agent.py (not node.py) so it can reference AgentCard without
    a circular import — agent.py already imports Capability from node.py.
    """

    capabilities: list[Capability] = Field(default_factory=list)
    agents: list[AgentCard] = Field(default_factory=list)
    published_at: datetime


class CapabilityPublishAck(BaseModel):
    """Acknowledgement returned by POST /nodes/{id}/capabilities."""

    node_id: str
    capabilities_stored: int
    agents_stored: int
    # Number of agent records removed because they were no longer in the
    # published inventory (adapter stopped reporting them). (M11)
    agents_removed: int = 0
    server_time: datetime
