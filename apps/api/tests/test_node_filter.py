"""
AgentLink API — node ID task filter tests (Milestone 44)

Tests GET /tasks filtering by:
  - target_node_id    (new M44 explicit param)
  - node_id           (legacy alias — must still work)
  - requester_node_id (new M44 param)
  - AND-composition of multiple node filters

Run: pytest apps/api/tests/test_node_filter.py -v
"""

from __future__ import annotations

import pytest
from httpx import AsyncClient


# ── Fixtures ──────────────────────────────────────────────────────────────────


@pytest.fixture
def node_payload() -> dict:
    return {
        "node_id": "nf-target-node",
        "device_name": "nf-target-machine",
        "platform": "linux",
        "hardware_profile": {},
        "privacy_mode": "internal",
        "installed_adapters": [],
        "version": "0.1.0",
        "public_key": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtest\n-----END PUBLIC KEY-----",
    }


@pytest.fixture
def requester_node_payload() -> dict:
    return {
        "node_id": "nf-requester-node",
        "device_name": "nf-requester-machine",
        "platform": "linux",
        "hardware_profile": {},
        "privacy_mode": "internal",
        "installed_adapters": [],
        "version": "0.1.0",
        "public_key": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtest\n-----END PUBLIC KEY-----",
    }


def task_payload(target_node_id: str, requester_node_id: str, task_type: str = "research") -> dict:
    return {
        "task_type": task_type,
        "priority": 5,
        "requester_node_id": requester_node_id,
        "requester_user_id": "test-user",
        "target_node_id": target_node_id,
        "payload": {
            "instruction": "test instruction",
            "context": {},
        },
    }


async def _enroll_with_agent(client: AsyncClient, payload: dict) -> str:
    """Enroll node and publish an agent. Returns node_id."""
    r = await client.post("/nodes/enroll", json=payload)
    assert r.status_code == 201
    token = r.json()["enrollment_token"]
    node_id = payload["node_id"]
    caps = {
        "capabilities": [],
        "agents": [
            {
                "agent_id": f"{node_id}-agent",
                "node_id": node_id,
                "display_name": f"{node_id} Agent",
                "runtime_type": "generic_rest",
                "capabilities": [],
                "input_modes": ["text"],
                "output_modes": ["text"],
                "supported_task_categories": ["research"],
                "requires_approval": False,
                "status": "available",
            }
        ],
        "published_at": "2026-01-01T00:00:00Z",
    }
    cr = await client.post(
        f"/nodes/{node_id}/capabilities",
        json=caps,
        headers={"Authorization": f"Bearer {token}"},
    )
    assert cr.status_code == 200
    return node_id


# ── Tests ─────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_target_node_id_filter_returns_matching_tasks(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """target_node_id filter returns only tasks assigned to that node."""
    await _enroll_with_agent(async_client, node_payload)
    await _enroll_with_agent(async_client, requester_node_payload)

    # Submit task targeting nf-target-node
    r1 = await async_client.post("/tasks", json=task_payload("nf-target-node", "nf-requester-node"))
    assert r1.status_code == 201

    # Submit task targeting nf-requester-node (different target)
    r2 = await async_client.post("/tasks", json=task_payload("nf-requester-node", "nf-requester-node"))
    assert r2.status_code == 201

    resp = await async_client.get("/tasks", params={"target_node_id": "nf-target-node"})
    assert resp.status_code == 200
    data = resp.json()
    task_ids = {t["task_id"] for t in data["tasks"]}
    assert r1.json()["task_id"] in task_ids
    assert r2.json()["task_id"] not in task_ids


@pytest.mark.asyncio
async def test_node_id_legacy_alias_still_works(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """Legacy node_id param filters by target_node_id (backward compat)."""
    await _enroll_with_agent(async_client, node_payload)
    await _enroll_with_agent(async_client, requester_node_payload)

    r1 = await async_client.post("/tasks", json=task_payload("nf-target-node", "nf-requester-node"))
    assert r1.status_code == 201

    resp = await async_client.get("/tasks", params={"node_id": "nf-target-node"})
    assert resp.status_code == 200
    task_ids = {t["task_id"] for t in resp.json()["tasks"]}
    assert r1.json()["task_id"] in task_ids


@pytest.mark.asyncio
async def test_target_node_id_takes_precedence_over_node_id(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """When both target_node_id and node_id are set, target_node_id wins."""
    await _enroll_with_agent(async_client, node_payload)
    await _enroll_with_agent(async_client, requester_node_payload)

    r1 = await async_client.post("/tasks", json=task_payload("nf-target-node", "nf-requester-node"))
    assert r1.status_code == 201

    # target_node_id=nf-target-node should win over node_id=nf-requester-node
    resp = await async_client.get(
        "/tasks",
        params={"target_node_id": "nf-target-node", "node_id": "nf-requester-node"},
    )
    assert resp.status_code == 200
    task_ids = {t["task_id"] for t in resp.json()["tasks"]}
    assert r1.json()["task_id"] in task_ids


@pytest.mark.asyncio
async def test_requester_node_id_filter_returns_matching_tasks(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """requester_node_id filter returns only tasks from that requesting node."""
    await _enroll_with_agent(async_client, node_payload)
    await _enroll_with_agent(async_client, requester_node_payload)

    # Task requested by nf-requester-node
    r1 = await async_client.post("/tasks", json=task_payload("nf-target-node", "nf-requester-node"))
    assert r1.status_code == 201

    # Task requested by nf-target-node (different requester)
    r2 = await async_client.post("/tasks", json=task_payload("nf-target-node", "nf-target-node"))
    assert r2.status_code == 201

    resp = await async_client.get("/tasks", params={"requester_node_id": "nf-requester-node"})
    assert resp.status_code == 200
    task_ids = {t["task_id"] for t in resp.json()["tasks"]}
    assert r1.json()["task_id"] in task_ids
    assert r2.json()["task_id"] not in task_ids


@pytest.mark.asyncio
async def test_requester_node_id_filter_excludes_non_matching(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """requester_node_id filter returns empty when no tasks match."""
    await _enroll_with_agent(async_client, node_payload)
    await _enroll_with_agent(async_client, requester_node_payload)

    await async_client.post("/tasks", json=task_payload("nf-target-node", "nf-target-node"))

    resp = await async_client.get("/tasks", params={"requester_node_id": "nf-nonexistent-node"})
    assert resp.status_code == 200
    assert resp.json()["tasks"] == []
    assert resp.json()["total"] == 0


@pytest.mark.asyncio
async def test_target_and_requester_node_id_and_composition(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """target_node_id AND requester_node_id filters compose as logical AND."""
    await _enroll_with_agent(async_client, node_payload)
    await _enroll_with_agent(async_client, requester_node_payload)

    # Task that matches BOTH filters
    r_both = await async_client.post(
        "/tasks",
        json=task_payload("nf-target-node", "nf-requester-node"),
    )
    assert r_both.status_code == 201

    # Task that matches only target_node_id
    r_target_only = await async_client.post(
        "/tasks",
        json=task_payload("nf-target-node", "nf-target-node"),
    )
    assert r_target_only.status_code == 201

    resp = await async_client.get(
        "/tasks",
        params={"target_node_id": "nf-target-node", "requester_node_id": "nf-requester-node"},
    )
    assert resp.status_code == 200
    task_ids = {t["task_id"] for t in resp.json()["tasks"]}
    assert r_both.json()["task_id"] in task_ids
    assert r_target_only.json()["task_id"] not in task_ids


@pytest.mark.asyncio
async def test_no_node_filter_returns_all_tasks(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """Without node filters, all tasks are returned."""
    await _enroll_with_agent(async_client, node_payload)
    await _enroll_with_agent(async_client, requester_node_payload)

    r1 = await async_client.post("/tasks", json=task_payload("nf-target-node", "nf-requester-node"))
    r2 = await async_client.post("/tasks", json=task_payload("nf-requester-node", "nf-target-node"))
    assert r1.status_code == r2.status_code == 201

    resp = await async_client.get("/tasks")
    assert resp.status_code == 200
    task_ids = {t["task_id"] for t in resp.json()["tasks"]}
    assert r1.json()["task_id"] in task_ids
    assert r2.json()["task_id"] in task_ids


@pytest.mark.asyncio
async def test_target_node_id_total_count_reflects_filter(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """total field in TaskPage reflects the filtered count, not the global count."""
    await _enroll_with_agent(async_client, node_payload)
    await _enroll_with_agent(async_client, requester_node_payload)

    await async_client.post("/tasks", json=task_payload("nf-target-node", "nf-requester-node"))
    await async_client.post("/tasks", json=task_payload("nf-target-node", "nf-requester-node"))
    await async_client.post("/tasks", json=task_payload("nf-requester-node", "nf-requester-node"))

    resp = await async_client.get("/tasks", params={"target_node_id": "nf-target-node"})
    assert resp.status_code == 200
    data = resp.json()
    assert data["total"] == 2
    assert len(data["tasks"]) == 2


@pytest.mark.asyncio
async def test_requester_node_id_total_count_reflects_filter(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """total field reflects the requester_node_id-filtered count."""
    await _enroll_with_agent(async_client, node_payload)
    await _enroll_with_agent(async_client, requester_node_payload)

    await async_client.post("/tasks", json=task_payload("nf-target-node", "nf-requester-node"))
    await async_client.post("/tasks", json=task_payload("nf-target-node", "nf-target-node"))

    resp = await async_client.get("/tasks", params={"requester_node_id": "nf-requester-node"})
    assert resp.status_code == 200
    data = resp.json()
    assert data["total"] == 1
    assert len(data["tasks"]) == 1
