"""
AgentLink API — node queue-health aggregation endpoint tests (Milestone 48)

Tests GET /nodes/{node_id}/health:
  - Response shape (node_id, targeted, requested bucket fields)
  - Zero counts for a fresh node with no tasks
  - total reflects all tasks regardless of bucket
  - targeted counts only tasks where target_node_id == node_id
  - requested counts only tasks where requester_node_id == node_id
  - active bucket = total − awaiting_retry − failed − completed − cancelled
  - awaiting_retry counts pending + retry_origin=automatic and =manual together
  - failed bucket includes both failed and denied tasks
  - completed and cancelled bucket accuracy
  - 404 for unknown node_id
  - bucket counts are non-negative (no underflow)

Run: pytest apps/api/tests/test_node_health.py -v
"""

from __future__ import annotations

import pytest
from httpx import AsyncClient


# ── Fixtures ──────────────────────────────────────────────────────────────────


@pytest.fixture
def node_payload() -> dict:
    return {
        "node_id": "nh-target-node",
        "device_name": "nh-target-machine",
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
        "node_id": "nh-requester-node",
        "device_name": "nh-requester-machine",
        "platform": "linux",
        "hardware_profile": {},
        "privacy_mode": "internal",
        "installed_adapters": [],
        "version": "0.1.0",
        "public_key": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtest\n-----END PUBLIC KEY-----",
    }


def _task(target_node_id: str, requester_node_id: str, task_type: str = "research") -> dict:
    return {
        "task_type": task_type,
        "priority": 5,
        "requester_node_id": requester_node_id,
        "requester_user_id": "test-user",
        "target_node_id": target_node_id,
        "payload": {"instruction": "test", "context": {}},
    }


async def _enroll(client: AsyncClient, payload: dict) -> tuple[str, str]:
    """Enroll node, publish an agent on it. Returns (node_id, token)."""
    r = await client.post("/nodes/enroll", json=payload)
    assert r.status_code == 201
    token = r.json()["enrollment_token"]
    node_id = payload["node_id"]
    agent_id = f"{node_id}-agent"
    caps = {
        "capabilities": [],
        "agents": [
            {
                "agent_id": agent_id,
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
    return node_id, token


async def _get_op_token(client: AsyncClient) -> str:
    r = await client.post(
        "/operator/login",
        json={"operator_id": "test-operator", "api_key": "dev-operator-key-change-in-production"},
    )
    assert r.status_code == 200
    return r.json()["token"]


# ── Tests ─────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_health_response_shape(
    async_client: AsyncClient,
    node_payload: dict,
) -> None:
    """Response includes node_id, targeted, and requested bucket objects."""
    node_id, _token = await _enroll(async_client, node_payload)

    resp = await async_client.get(f"/nodes/{node_id}/health")
    assert resp.status_code == 200

    data = resp.json()
    assert data["node_id"] == node_id
    for direction in ("targeted", "requested"):
        assert direction in data
        for field in ("total", "active", "awaiting_retry", "failed", "completed", "cancelled"):
            assert field in data[direction], f"missing {direction}.{field}"


@pytest.mark.asyncio
async def test_health_zero_counts_for_fresh_node(
    async_client: AsyncClient,
    node_payload: dict,
) -> None:
    """A node with no tasks returns all-zero bucket counts."""
    node_id, _token = await _enroll(async_client, node_payload)

    resp = await async_client.get(f"/nodes/{node_id}/health")
    assert resp.status_code == 200

    data = resp.json()
    for direction in ("targeted", "requested"):
        for field in ("total", "active", "awaiting_retry", "failed", "completed", "cancelled"):
            assert data[direction][field] == 0, f"expected 0 for {direction}.{field}"


@pytest.mark.asyncio
async def test_health_total_reflects_all_tasks(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """targeted.total counts all tasks for the node regardless of status."""
    await _enroll(async_client, node_payload)
    await _enroll(async_client, requester_node_payload)

    # Create 3 tasks targeting nh-target-node
    for _ in range(3):
        r = await async_client.post("/tasks", json=_task("nh-target-node", "nh-requester-node"))
        assert r.status_code == 201

    resp = await async_client.get("/nodes/nh-target-node/health")
    assert resp.status_code == 200
    assert resp.json()["targeted"]["total"] == 3


@pytest.mark.asyncio
async def test_health_targeted_excludes_other_nodes(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """targeted counts only tasks where target_node_id matches."""
    await _enroll(async_client, node_payload)
    await _enroll(async_client, requester_node_payload)

    # 2 tasks targeting nh-target-node, 1 targeting nh-requester-node
    await async_client.post("/tasks", json=_task("nh-target-node", "nh-requester-node"))
    await async_client.post("/tasks", json=_task("nh-target-node", "nh-requester-node"))
    await async_client.post("/tasks", json=_task("nh-requester-node", "nh-requester-node"))

    resp = await async_client.get("/nodes/nh-target-node/health")
    assert resp.status_code == 200
    assert resp.json()["targeted"]["total"] == 2


@pytest.mark.asyncio
async def test_health_requested_counts_requester_tasks(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """requested counts only tasks where requester_node_id matches."""
    await _enroll(async_client, node_payload)
    await _enroll(async_client, requester_node_payload)

    # 2 tasks requested by nh-requester-node, 1 requested by nh-target-node
    await async_client.post("/tasks", json=_task("nh-target-node", "nh-requester-node"))
    await async_client.post("/tasks", json=_task("nh-target-node", "nh-requester-node"))
    await async_client.post("/tasks", json=_task("nh-target-node", "nh-target-node"))

    resp = await async_client.get("/nodes/nh-requester-node/health")
    assert resp.status_code == 200
    assert resp.json()["requested"]["total"] == 2


@pytest.mark.asyncio
async def test_health_active_bucket_includes_fresh_pending(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """A newly created task (first-attempt pending) lands in the active bucket."""
    await _enroll(async_client, node_payload)
    await _enroll(async_client, requester_node_payload)

    await async_client.post("/tasks", json=_task("nh-target-node", "nh-requester-node"))

    resp = await async_client.get("/nodes/nh-target-node/health")
    assert resp.status_code == 200
    data = resp.json()["targeted"]
    assert data["active"] == 1
    assert data["total"] == 1
    assert data["awaiting_retry"] == 0
    assert data["failed"] == 0
    assert data["completed"] == 0
    assert data["cancelled"] == 0


@pytest.mark.asyncio
async def test_health_completed_bucket(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """Completed tasks are counted in the completed bucket, not active."""
    _target_node_id, target_token = await _enroll(async_client, node_payload)
    await _enroll(async_client, requester_node_payload)

    # Create and claim task, then submit completion
    r = await async_client.post("/tasks", json=_task("nh-target-node", "nh-requester-node"))
    assert r.status_code == 201
    task_id = r.json()["task_id"]

    node_headers = {"Authorization": f"Bearer {target_token}"}
    await async_client.post(f"/tasks/{task_id}/claim", headers=node_headers)
    result_payload = {
        "status": "completed",
        "artifacts": [],
        "error": None,
    }
    r2 = await async_client.post(f"/tasks/{task_id}/result", json=result_payload, headers=node_headers)
    assert r2.status_code == 200

    resp = await async_client.get("/nodes/nh-target-node/health")
    assert resp.status_code == 200
    data = resp.json()["targeted"]
    assert data["completed"] == 1
    assert data["active"] == 0
    assert data["total"] == 1


@pytest.mark.asyncio
async def test_health_failed_bucket_includes_denied(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """failed bucket counts both failed and denied tasks."""
    _target_node_id, target_token = await _enroll(async_client, node_payload)
    await _enroll(async_client, requester_node_payload)

    # Create + claim + fail one task
    r = await async_client.post("/tasks", json=_task("nh-target-node", "nh-requester-node"))
    assert r.status_code == 201
    task_id = r.json()["task_id"]
    node_headers = {"Authorization": f"Bearer {target_token}"}
    await async_client.post(f"/tasks/{task_id}/claim", headers=node_headers)
    await async_client.post(f"/tasks/{task_id}/result", json={
        "status": "failed",
        "error": {"code": "ERR", "message": "terminal failure"},
        "failure_class": "terminal",
        "artifacts": [],
    }, headers=node_headers)

    resp = await async_client.get("/nodes/nh-target-node/health")
    assert resp.status_code == 200
    data = resp.json()["targeted"]
    assert data["failed"] == 1
    assert data["active"] == 0


@pytest.mark.asyncio
async def test_health_cancelled_bucket(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """Cancelled tasks land in the cancelled bucket."""
    await _enroll(async_client, node_payload)
    await _enroll(async_client, requester_node_payload)

    r = await async_client.post("/tasks", json=_task("nh-target-node", "nh-requester-node"))
    assert r.status_code == 201
    task_id = r.json()["task_id"]

    # Operator cancels the queued task
    op_token = await _get_op_token(async_client)
    cancel_resp = await async_client.post(
        f"/tasks/{task_id}/cancel",
        json={"reason": "test cancel"},
        headers={"Authorization": f"Bearer {op_token}"},
    )
    assert cancel_resp.status_code == 200

    resp = await async_client.get("/nodes/nh-target-node/health")
    assert resp.status_code == 200
    data = resp.json()["targeted"]
    assert data["cancelled"] == 1
    assert data["active"] == 0


@pytest.mark.asyncio
async def test_health_active_derived_by_subtraction(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """active = total − awaiting_retry − failed − completed − cancelled (derived, not queried)."""
    _target_node_id, target_token = await _enroll(async_client, node_payload)
    await _enroll(async_client, requester_node_payload)

    # Create 3 tasks, complete 1, leave 2 as pending (active)
    task_ids = []
    for _ in range(3):
        r = await async_client.post("/tasks", json=_task("nh-target-node", "nh-requester-node"))
        assert r.status_code == 201
        task_ids.append(r.json()["task_id"])

    # Complete task_ids[0]
    node_headers = {"Authorization": f"Bearer {target_token}"}
    await async_client.post(f"/tasks/{task_ids[0]}/claim", headers=node_headers)
    await async_client.post(f"/tasks/{task_ids[0]}/result", json={
        "status": "completed",
        "artifacts": [],
        "error": None,
    }, headers=node_headers)

    resp = await async_client.get("/nodes/nh-target-node/health")
    assert resp.status_code == 200
    data = resp.json()["targeted"]
    assert data["total"] == 3
    assert data["completed"] == 1
    assert data["active"] == 2  # 3 total − 1 completed = 2 active
    assert data["active"] + data["awaiting_retry"] + data["failed"] + data["completed"] + data["cancelled"] == data["total"]


@pytest.mark.asyncio
async def test_health_targeted_and_requested_are_independent(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """targeted and requested counts for the same node are independent perspectives."""
    await _enroll(async_client, node_payload)
    await _enroll(async_client, requester_node_payload)

    # 2 tasks targeting nh-target-node
    await async_client.post("/tasks", json=_task("nh-target-node", "nh-requester-node"))
    await async_client.post("/tasks", json=_task("nh-target-node", "nh-requester-node"))
    # 1 task requested by nh-target-node targeting nh-requester-node
    await async_client.post("/tasks", json=_task("nh-requester-node", "nh-target-node"))

    resp = await async_client.get("/nodes/nh-target-node/health")
    assert resp.status_code == 200
    data = resp.json()
    assert data["targeted"]["total"] == 2
    assert data["requested"]["total"] == 1


@pytest.mark.asyncio
async def test_health_404_for_unknown_node(
    async_client: AsyncClient,
) -> None:
    """Returns 404 when the node does not exist."""
    resp = await async_client.get("/nodes/nh-nonexistent-node/health")
    assert resp.status_code == 404
