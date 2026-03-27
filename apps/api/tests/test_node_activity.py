"""
AgentLink API — node activity aggregation endpoint tests (Milestone 49 / M68 / M69 / M70)

Tests GET /nodes/{node_id}/activity:
  - Response shape (node_id, health.{targeted,requested}, recent.{targeted,requested})
  - health counts identical to M48 semantics (zero fresh node; accurate after tasks)
  - recent.targeted is bounded, newest-first, and isolated to target_node_id
  - recent.requested is bounded, newest-first, and isolated to requester_node_id
  - snapshot_limit query param is respected
  - targeted/requested independence (different counts for the same node)
  - 404 for unknown node_id
  - health.targeted.total and recent.targeted total consistency
  - recent snapshot order is stable across repeated requests (M68 tie-break)
  - recent snapshot shape is compact (M69 DTO fields only, no heavy Task fields)
  - projected-column values are correct (M70 column projection parity)

Run: pytest apps/api/tests/test_node_activity.py -v
"""

from __future__ import annotations

import pytest
from httpx import AsyncClient


# ── Fixtures ──────────────────────────────────────────────────────────────────


@pytest.fixture
def node_payload() -> dict:
    return {
        "node_id": "na-target-node",
        "device_name": "na-target-machine",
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
        "node_id": "na-requester-node",
        "device_name": "na-requester-machine",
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


async def _enroll(client: AsyncClient, payload: dict) -> str:
    """Enroll node and publish an agent on it. Returns node_id."""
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
                "supported_task_categories": ["research", "code_review"],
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
async def test_activity_response_shape(
    async_client: AsyncClient,
    node_payload: dict,
) -> None:
    """Response has node_id, health.{targeted,requested}, recent.{targeted,requested}."""
    node_id = await _enroll(async_client, node_payload)

    resp = await async_client.get(f"/nodes/{node_id}/activity")
    assert resp.status_code == 200

    data = resp.json()
    assert data["node_id"] == node_id
    assert "health" in data
    assert "recent" in data

    for direction in ("targeted", "requested"):
        assert direction in data["health"]
        for field in ("total", "active", "awaiting_retry", "failed", "completed", "cancelled"):
            assert field in data["health"][direction], f"missing health.{direction}.{field}"
        assert direction in data["recent"]
        assert isinstance(data["recent"][direction], list)


@pytest.mark.asyncio
async def test_activity_health_zero_for_fresh_node(
    async_client: AsyncClient,
    node_payload: dict,
) -> None:
    """A fresh node with no tasks has all-zero health counts."""
    node_id = await _enroll(async_client, node_payload)

    resp = await async_client.get(f"/nodes/{node_id}/activity")
    assert resp.status_code == 200
    health = resp.json()["health"]

    for direction in ("targeted", "requested"):
        for field in ("total", "active", "awaiting_retry", "failed", "completed", "cancelled"):
            assert health[direction][field] == 0, f"expected 0 for health.{direction}.{field}"


@pytest.mark.asyncio
async def test_activity_health_matches_m48_semantics(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """health bucket counts are identical to GET /nodes/{id}/health (M48)."""
    await _enroll(async_client, node_payload)
    await _enroll(async_client, requester_node_payload)

    for _ in range(3):
        r = await async_client.post("/tasks", json=_task("na-target-node", "na-requester-node"))
        assert r.status_code == 201

    activity_resp = await async_client.get("/nodes/na-target-node/activity")
    health_resp   = await async_client.get("/nodes/na-target-node/health")

    assert activity_resp.status_code == health_resp.status_code == 200
    # NodeQueueHealth includes node_id; NodeActivityHealth does not — compare buckets only
    health_data = {k: v for k, v in health_resp.json().items() if k != "node_id"}
    assert activity_resp.json()["health"] == health_data


@pytest.mark.asyncio
async def test_activity_recent_targeted_is_bounded(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """recent.targeted is bounded to snapshot_limit (default 5)."""
    await _enroll(async_client, node_payload)
    await _enroll(async_client, requester_node_payload)

    for _ in range(8):
        r = await async_client.post("/tasks", json=_task("na-target-node", "na-requester-node"))
        assert r.status_code == 201

    resp = await async_client.get("/nodes/na-target-node/activity")
    assert resp.status_code == 200
    assert len(resp.json()["recent"]["targeted"]) == 5


@pytest.mark.asyncio
async def test_activity_snapshot_limit_param(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """snapshot_limit query param controls the size of recent.targeted/requested."""
    await _enroll(async_client, node_payload)
    await _enroll(async_client, requester_node_payload)

    for _ in range(6):
        await async_client.post("/tasks", json=_task("na-target-node", "na-requester-node"))

    resp = await async_client.get("/nodes/na-target-node/activity", params={"snapshot_limit": 3})
    assert resp.status_code == 200
    assert len(resp.json()["recent"]["targeted"]) == 3


@pytest.mark.asyncio
async def test_activity_recent_targeted_newest_first(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """recent.targeted is ordered newest-first (descending by created_at)."""
    await _enroll(async_client, node_payload)
    await _enroll(async_client, requester_node_payload)

    task_ids = []
    for _ in range(3):
        r = await async_client.post("/tasks", json=_task("na-target-node", "na-requester-node"))
        assert r.status_code == 201
        task_ids.append(r.json()["task_id"])

    resp = await async_client.get("/nodes/na-target-node/activity", params={"snapshot_limit": 3})
    assert resp.status_code == 200
    returned_ids = [t["task_id"] for t in resp.json()["recent"]["targeted"]]

    # Newest-first: last created task should appear first in the snapshot
    assert returned_ids[0] == task_ids[-1]


@pytest.mark.asyncio
async def test_activity_recent_targeted_isolation(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """recent.targeted only includes tasks where target_node_id == node_id."""
    await _enroll(async_client, node_payload)
    await _enroll(async_client, requester_node_payload)

    r_target  = await async_client.post("/tasks", json=_task("na-target-node",    "na-requester-node"))
    r_other   = await async_client.post("/tasks", json=_task("na-requester-node", "na-requester-node"))
    assert r_target.status_code == r_other.status_code == 201

    resp = await async_client.get("/nodes/na-target-node/activity", params={"snapshot_limit": 10})
    assert resp.status_code == 200
    task_ids = {t["task_id"] for t in resp.json()["recent"]["targeted"]}
    assert r_target.json()["task_id"] in task_ids
    assert r_other.json()["task_id"] not in task_ids


@pytest.mark.asyncio
async def test_activity_recent_requested_isolation(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """recent.requested only includes tasks where requester_node_id == node_id."""
    await _enroll(async_client, node_payload)
    await _enroll(async_client, requester_node_payload)

    r_requester = await async_client.post("/tasks", json=_task("na-target-node", "na-requester-node"))
    r_other     = await async_client.post("/tasks", json=_task("na-target-node", "na-target-node"))
    assert r_requester.status_code == r_other.status_code == 201

    resp = await async_client.get("/nodes/na-requester-node/activity", params={"snapshot_limit": 10})
    assert resp.status_code == 200
    task_ids = {t["task_id"] for t in resp.json()["recent"]["requested"]}
    assert r_requester.json()["task_id"] in task_ids
    assert r_other.json()["task_id"] not in task_ids


@pytest.mark.asyncio
async def test_activity_targeted_and_requested_are_independent(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """health.targeted and health.requested reflect different node perspectives."""
    await _enroll(async_client, node_payload)
    await _enroll(async_client, requester_node_payload)

    # 3 tasks targeting na-target-node
    for _ in range(3):
        await async_client.post("/tasks", json=_task("na-target-node", "na-requester-node"))
    # 1 task requested by na-target-node
    await async_client.post("/tasks", json=_task("na-requester-node", "na-target-node"))

    resp = await async_client.get("/nodes/na-target-node/activity")
    assert resp.status_code == 200
    health = resp.json()["health"]
    assert health["targeted"]["total"]  == 3
    assert health["requested"]["total"] == 1


@pytest.mark.asyncio
async def test_activity_health_total_and_recent_consistent(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """health.targeted.total >= len(recent.targeted) (snapshot is a bounded subset)."""
    await _enroll(async_client, node_payload)
    await _enroll(async_client, requester_node_payload)

    for _ in range(7):
        await async_client.post("/tasks", json=_task("na-target-node", "na-requester-node"))

    resp = await async_client.get("/nodes/na-target-node/activity")
    assert resp.status_code == 200
    data = resp.json()
    total  = data["health"]["targeted"]["total"]
    recent = data["recent"]["targeted"]
    assert total >= len(recent)
    assert total == 7
    assert len(recent) == 5  # default snapshot_limit


@pytest.mark.asyncio
async def test_activity_404_for_unknown_node(
    async_client: AsyncClient,
) -> None:
    """Returns 404 when the node does not exist."""
    resp = await async_client.get("/nodes/na-nonexistent-node/activity")
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_activity_recent_snapshot_field_values(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """
    Projected column values match the submitted task data (M70).

    Verifies that the column-projection path returns correct field values —
    not just the right shape.  Guards against projection bugs where a column
    is selected but mapped to the wrong DTO field.
    """
    await _enroll(async_client, node_payload)
    await _enroll(async_client, requester_node_payload)

    task_body = _task("na-target-node", "na-requester-node", task_type="code_review")
    r = await async_client.post("/tasks", json=task_body)
    assert r.status_code == 201
    created = r.json()

    resp = await async_client.get("/nodes/na-target-node/activity", params={"snapshot_limit": 1})
    assert resp.status_code == 200
    items = resp.json()["recent"]["targeted"]
    assert len(items) == 1
    item = items[0]

    assert item["task_id"]           == created["task_id"]
    assert item["task_type"]         == "code_review"
    assert item["status"]            == "pending"
    assert item["requester_user_id"] == task_body["requester_user_id"]
    assert item["target_node_id"]    == "na-target-node"
    # created_at must be a non-empty ISO timestamp
    assert isinstance(item["created_at"], str) and len(item["created_at"]) > 0


@pytest.mark.asyncio
async def test_activity_recent_snapshot_is_compact(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """
    recent.targeted items contain only the compact DTO fields (M69).

    Verifies that each snapshot item has the six expected fields and does NOT
    carry heavy Task fields (payload, artifacts, attempt_count, max_attempts,
    error, policy_decision, budget_hints, etc.) that would indicate the full
    Task record is being returned instead of the compact DTO.
    """
    await _enroll(async_client, node_payload)
    await _enroll(async_client, requester_node_payload)

    r = await async_client.post("/tasks", json=_task("na-target-node", "na-requester-node"))
    assert r.status_code == 201

    resp = await async_client.get("/nodes/na-target-node/activity", params={"snapshot_limit": 1})
    assert resp.status_code == 200
    items = resp.json()["recent"]["targeted"]
    assert len(items) == 1
    item = items[0]

    # Required compact fields must be present
    for field in ("task_id", "task_type", "status", "requester_user_id", "created_at"):
        assert field in item, f"expected compact field '{field}' in snapshot item"

    # target_node_id is optional (may be null/present) — only check it doesn't raise
    assert "target_node_id" in item or item.get("target_node_id") is None

    # Heavy Task fields must NOT appear in the compact snapshot DTO
    for heavy_field in ("payload", "artifacts", "attempt_count", "max_attempts",
                        "error", "policy_decision", "budget_hints", "retry_after",
                        "operator_note", "retry_origin", "last_failure_class"):
        assert heavy_field not in item, (
            f"heavy field '{heavy_field}' must not appear in compact snapshot item"
        )


@pytest.mark.asyncio
async def test_activity_recent_order_is_stable(
    async_client: AsyncClient,
    node_payload: dict,
    requester_node_payload: dict,
) -> None:
    """
    Two back-to-back fetches return the same task_id order (M68 tie-break).

    Creates more tasks than snapshot_limit so the window boundary is exercised.
    Even if tasks share the same created_at timestamp the secondary task_id DESC
    sort ensures a deterministic subset is selected and returned in the same order
    on every request.
    """
    await _enroll(async_client, node_payload)
    await _enroll(async_client, requester_node_payload)

    for _ in range(8):
        r = await async_client.post("/tasks", json=_task("na-target-node", "na-requester-node"))
        assert r.status_code == 201

    resp1 = await async_client.get("/nodes/na-target-node/activity", params={"snapshot_limit": 5})
    resp2 = await async_client.get("/nodes/na-target-node/activity", params={"snapshot_limit": 5})

    assert resp1.status_code == resp2.status_code == 200
    ids1 = [t["task_id"] for t in resp1.json()["recent"]["targeted"]]
    ids2 = [t["task_id"] for t in resp2.json()["recent"]["targeted"]]

    assert ids1 == ids2, "snapshot order must be identical across repeated requests"
    assert len(ids1) == 5
