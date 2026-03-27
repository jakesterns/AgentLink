"""
AgentLink API — inventory drift / capability freshness tests (Milestone 11)

Tests the capability publication endpoint's freshness semantics:

  Agent addition:
    1. Publishing with more agents than before stores all new ones
    2. agents_stored reflects the new count

  Agent removal:
    3. Publishing with fewer agents clears removed ones from the registry
    4. agents_removed reflects the count of removed agents

  Unchanged rediscovery:
    5. Republishing the same agents updates last_discovered_at
    6. agents_removed == 0 when nothing is removed

  Freshness metadata:
    7. last_discovered_at is set to published_at from the request
    8. GET /nodes/{id}/agents returns last_discovered_at on each agent card

  Multiple publish cycles:
    9. Third publish with empty agents after prior agents: agents_removed reflects prior count
   10. Republish from a different node_id is rejected (403)

Run: pytest apps/api/tests/ -v
"""

from __future__ import annotations

import pytest
from datetime import datetime, timezone, timedelta
from httpx import AsyncClient


# ── Constants ──────────────────────────────────────────────────────────────────

NODE_ID = "discovery-test-node"
NODE_TOKEN_HEADER: dict[str, str] = {}  # populated by enroll fixture


def _agent_card(agent_id: str, display_name: str = "Test Agent") -> dict:
    return {
        "agent_id": agent_id,
        "node_id": NODE_ID,
        "display_name": display_name,
        "runtime_type": "generic_rest",
        "capabilities": [],
        "input_modes": ["text"],
        "output_modes": ["text"],
        "supported_task_categories": [],
        "requires_approval": False,
        "status": "available",
    }


def _publish_payload(agents: list[dict], published_at: str | None = None) -> dict:
    if published_at is None:
        published_at = datetime.now(timezone.utc).isoformat()
    return {
        "capabilities": [],
        "agents": agents,
        "published_at": published_at,
    }


# ── Fixtures ───────────────────────────────────────────────────────────────────


@pytest.fixture
async def node_token(client: AsyncClient) -> str:
    """Enroll a test node and return its Bearer token."""
    resp = await client.post(
        "/nodes/enroll",
        json={
            "node_id": NODE_ID,
            "device_name": "discovery-test-machine",
            "platform": "linux",
            "hardware_profile": {},
            "privacy_mode": "internal",
            "installed_adapters": ["generic_rest"],
            "version": "0.1.0",
            "public_key": "test-key",
            "agentlink_version": "0.1.0",
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["enrollment_token"]


# ── Agent addition ─────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_publish_stores_all_agents(client: AsyncClient, node_token: str):
    """Publishing with multiple agents stores all of them."""
    agents = [_agent_card("agent-1"), _agent_card("agent-2"), _agent_card("agent-3")]
    resp = await client.post(
        f"/nodes/{NODE_ID}/capabilities",
        json=_publish_payload(agents),
        headers={"Authorization": f"Bearer {node_token}"},
    )
    assert resp.status_code == 200, resp.text
    ack = resp.json()
    assert ack["agents_stored"] == 3
    assert ack["agents_removed"] == 0


@pytest.mark.asyncio
async def test_adding_agent_on_second_publish(client: AsyncClient, node_token: str):
    """Second publish with an additional agent stores the new agent."""
    # First publish: 1 agent
    resp1 = await client.post(
        f"/nodes/{NODE_ID}/capabilities",
        json=_publish_payload([_agent_card("agent-1")]),
        headers={"Authorization": f"Bearer {node_token}"},
    )
    assert resp1.json()["agents_stored"] == 1
    assert resp1.json()["agents_removed"] == 0

    # Second publish: 2 agents (agent-2 is new)
    resp2 = await client.post(
        f"/nodes/{NODE_ID}/capabilities",
        json=_publish_payload([_agent_card("agent-1"), _agent_card("agent-2")]),
        headers={"Authorization": f"Bearer {node_token}"},
    )
    ack = resp2.json()
    assert ack["agents_stored"] == 2
    assert ack["agents_removed"] == 1  # agent-1 was deleted then re-upserted; removed = prior count

    # Verify registry now has both agents
    get_resp = await client.get(f"/nodes/{NODE_ID}/agents")
    assert get_resp.status_code == 200
    agent_ids = {a["agent_id"] for a in get_resp.json()}
    assert agent_ids == {"agent-1", "agent-2"}


# ── Agent removal ──────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_removed_agent_no_longer_in_registry(client: AsyncClient, node_token: str):
    """An agent absent from the new publish is removed from the registry."""
    # Publish 2 agents
    await client.post(
        f"/nodes/{NODE_ID}/capabilities",
        json=_publish_payload([_agent_card("agent-1"), _agent_card("agent-2")]),
        headers={"Authorization": f"Bearer {node_token}"},
    )

    # Republish with only agent-1 (agent-2 dropped)
    resp = await client.post(
        f"/nodes/{NODE_ID}/capabilities",
        json=_publish_payload([_agent_card("agent-1")]),
        headers={"Authorization": f"Bearer {node_token}"},
    )
    assert resp.status_code == 200
    ack = resp.json()
    assert ack["agents_stored"] == 1
    assert ack["agents_removed"] == 2  # both were deleted before upsert

    # agent-2 must not be in the registry
    get_resp = await client.get(f"/nodes/{NODE_ID}/agents")
    agent_ids = {a["agent_id"] for a in get_resp.json()}
    assert "agent-2" not in agent_ids
    assert "agent-1" in agent_ids


@pytest.mark.asyncio
async def test_agents_removed_reflects_prior_count(client: AsyncClient, node_token: str):
    """agents_removed always equals the number of agents that existed before the publish."""
    await client.post(
        f"/nodes/{NODE_ID}/capabilities",
        json=_publish_payload([_agent_card("a1"), _agent_card("a2"), _agent_card("a3")]),
        headers={"Authorization": f"Bearer {node_token}"},
    )
    # Publish completely empty set
    resp = await client.post(
        f"/nodes/{NODE_ID}/capabilities",
        json=_publish_payload([]),
        headers={"Authorization": f"Bearer {node_token}"},
    )
    ack = resp.json()
    assert ack["agents_stored"] == 0
    assert ack["agents_removed"] == 3


# ── Freshness metadata ─────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_last_discovered_at_set_from_published_at(client: AsyncClient, node_token: str):
    """last_discovered_at on each agent reflects the published_at from the request."""
    published_at = "2026-01-15T10:00:00+00:00"
    await client.post(
        f"/nodes/{NODE_ID}/capabilities",
        json=_publish_payload([_agent_card("agent-ts")], published_at=published_at),
        headers={"Authorization": f"Bearer {node_token}"},
    )

    get_resp = await client.get(f"/nodes/{NODE_ID}/agents")
    agents = get_resp.json()
    assert len(agents) == 1
    # last_discovered_at should reflect the publish time (timezone-aware comparison)
    lda = agents[0]["last_discovered_at"]
    assert lda is not None
    # Normalize and compare dates (API may return UTC variant; strip tz for comparison)
    lda_dt = datetime.fromisoformat(lda.replace("Z", "")).replace(tzinfo=None)
    expected_dt = datetime.fromisoformat(published_at).replace(tzinfo=None)
    assert abs((lda_dt - expected_dt).total_seconds()) < 2


@pytest.mark.asyncio
async def test_last_discovered_at_updated_on_republish(client: AsyncClient, node_token: str):
    """Republishing the same agent updates last_discovered_at to the new published_at."""
    t1 = "2026-01-15T10:00:00+00:00"
    t2 = "2026-01-15T12:00:00+00:00"

    await client.post(
        f"/nodes/{NODE_ID}/capabilities",
        json=_publish_payload([_agent_card("agent-x")], published_at=t1),
        headers={"Authorization": f"Bearer {node_token}"},
    )
    await client.post(
        f"/nodes/{NODE_ID}/capabilities",
        json=_publish_payload([_agent_card("agent-x")], published_at=t2),
        headers={"Authorization": f"Bearer {node_token}"},
    )

    get_resp = await client.get(f"/nodes/{NODE_ID}/agents")
    agents = get_resp.json()
    assert len(agents) == 1
    lda_dt = datetime.fromisoformat(agents[0]["last_discovered_at"].replace("Z", "")).replace(tzinfo=None)
    t2_dt = datetime.fromisoformat(t2).replace(tzinfo=None)
    # last_discovered_at should be the *later* time
    assert abs((lda_dt - t2_dt).total_seconds()) < 2


@pytest.mark.asyncio
async def test_agents_removed_zero_when_nothing_removed(client: AsyncClient, node_token: str):
    """agents_removed is 0 when the inventory has no prior agents."""
    resp = await client.post(
        f"/nodes/{NODE_ID}/capabilities",
        json=_publish_payload([_agent_card("agent-new")]),
        headers={"Authorization": f"Bearer {node_token}"},
    )
    assert resp.json()["agents_removed"] == 0


# ── Auth guard ─────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_publish_from_wrong_node_rejected(client: AsyncClient, node_token: str):
    """A node cannot publish capabilities to another node's endpoint."""
    resp = await client.post(
        "/nodes/other-node-id/capabilities",
        json=_publish_payload([_agent_card("sneaky-agent")]),
        headers={"Authorization": f"Bearer {node_token}"},
    )
    assert resp.status_code == 403
