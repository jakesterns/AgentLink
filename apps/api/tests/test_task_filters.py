"""
AgentLink API — task list filter + pagination tests (Milestone 31)

Tests the extended GET /tasks query capabilities:
  1.  Response always includes tasks, total, limit, offset fields
  2.  task_type filter returns only matching tasks
  3.  task_status filter returns only matching tasks (existing filter)
  4.  retry_origin=automatic filter returns auto-requeued tasks
  5.  retry_origin=manual filter returns operator-requeued tasks
  6.  failure_class=transient filter returns tasks with transient failure
  7.  failure_class=terminal filter returns tasks with terminal failure
  8.  requester_user_id filter returns only that user's tasks
  9.  combined task_type + task_status filter
 10.  limit=1 returns at most one task
 11.  offset skips leading rows
 12.  limit+offset page 2 returns next batch
 13.  limit cap: limit=300 is silently clamped to 200
 14.  filter with no matching tasks returns empty list, total=0
 15.  total is consistent across pages

Run: pytest apps/api/tests/test_task_filters.py -v
"""

from __future__ import annotations

import pytest
from httpx import AsyncClient


# ── Fixtures / helpers ────────────────────────────────────────────────────────


@pytest.fixture
def enroll_payload() -> dict:
    return {
        "node_id": "filter-test-node",
        "device_name": "filter-test-machine",
        "platform": "linux",
        "hardware_profile": {},
        "privacy_mode": "internal",
        "installed_adapters": [],
        "version": "0.1.0",
        "public_key": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtest\n-----END PUBLIC KEY-----",
    }


@pytest.fixture
def open_caps() -> dict:
    return {
        "capabilities": [],
        "agents": [
            {
                "agent_id": "filter-open-agent",
                "node_id": "filter-test-node",
                "display_name": "Filter Test Agent",
                "runtime_type": "generic_rest",
                "capabilities": [],
                "input_modes": ["text"],
                "output_modes": ["text"],
                "supported_task_categories": ["research", "code_generation"],
                "requires_approval": False,
                "status": "available",
            }
        ],
        "published_at": "2026-01-01T00:00:00Z",
    }


async def enroll(client: AsyncClient, payload: dict, caps: dict) -> str:
    """Enroll node + publish capabilities; returns node JWT."""
    resp = await client.post("/nodes/enroll", json=payload)
    assert resp.status_code == 201
    token = resp.json()["enrollment_token"]
    caps_resp = await client.post(
        f"/nodes/{payload['node_id']}/capabilities",
        json=caps,
        headers={"Authorization": f"Bearer {token}"},
    )
    assert caps_resp.status_code == 200
    return token


async def create_task(
    client: AsyncClient,
    task_type: str = "research",
    user: str = "filter-user",
    max_attempts: int = 1,
) -> str:
    resp = await client.post("/tasks", json={
        "task_type": task_type,
        "payload": {"instruction": f"Filter test — {task_type}"},
        "requester_user_id": user,
        "max_attempts": max_attempts,
    })
    assert resp.status_code == 201
    return resp.json()["task_id"]


# ── Envelope shape ────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_task_list_envelope_fields(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """GET /tasks always returns tasks, total, limit, offset envelope."""
    await enroll(client, enroll_payload, open_caps)
    await create_task(client)

    resp = await client.get("/tasks")
    assert resp.status_code == 200
    body = resp.json()
    assert "tasks" in body
    assert "total" in body
    assert "limit" in body
    assert "offset" in body
    assert isinstance(body["tasks"], list)
    assert isinstance(body["total"], int)
    assert isinstance(body["limit"], int)
    assert isinstance(body["offset"], int)


# ── task_type filter ──────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_filter_by_task_type(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """task_type filter returns only tasks of that type."""
    await enroll(client, enroll_payload, open_caps)
    await create_task(client, task_type="research")
    await create_task(client, task_type="code_generation")

    resp = await client.get("/tasks?task_type=research")
    assert resp.status_code == 200
    body = resp.json()
    tasks = body["tasks"]
    assert len(tasks) > 0
    assert all(t["task_type"] == "research" for t in tasks)


@pytest.mark.asyncio
async def test_task_type_filter_no_match_returns_empty(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """task_type filter with no matching tasks returns empty list, total=0."""
    await enroll(client, enroll_payload, open_caps)
    await create_task(client, task_type="research")

    resp = await client.get("/tasks?task_type=image_generation")
    assert resp.status_code == 200
    body = resp.json()
    assert body["tasks"] == []
    assert body["total"] == 0


# ── task_status filter ────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_filter_by_task_status(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """task_status=pending returns only pending tasks."""
    await enroll(client, enroll_payload, open_caps)
    await create_task(client)

    resp = await client.get("/tasks?task_status=pending")
    assert resp.status_code == 200
    tasks = resp.json()["tasks"]
    assert len(tasks) > 0
    assert all(t["status"] == "pending" for t in tasks)


# ── retry_origin filter ───────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_filter_by_retry_origin_automatic(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """retry_origin=automatic returns only auto-requeued tasks."""
    node_token = await enroll(client, enroll_payload, open_caps)
    node_headers = {"Authorization": f"Bearer {node_token}"}

    # Create a task with max_attempts=2 so it can be auto-requeued
    await create_task(client, max_attempts=2)

    # Claim the task and submit a transient failure to trigger auto-requeue
    claim_resp = await client.post(
        f"/nodes/{enroll_payload['node_id']}/tasks/claim",
        headers=node_headers,
    )
    # Only proceed if there was a task to claim
    if claim_resp.status_code == 200:
        task_id = claim_resp.json()["task_id"]
        await client.post(
            f"/tasks/{task_id}/result",
            json={"status": "failed", "artifacts": [], "error": {"code": "TRANSIENT_ERR", "message": "retry me"}, "failure_class": "transient"},
            headers=node_headers,
        )

        resp = await client.get("/tasks?retry_origin=automatic")
        assert resp.status_code == 200
        tasks = resp.json()["tasks"]
        assert any(t["task_id"] == task_id for t in tasks)
        assert all(t["retry_origin"] == "automatic" for t in tasks)


@pytest.mark.asyncio
async def test_filter_by_retry_origin_manual(
    client: AsyncClient, enroll_payload: dict, open_caps: dict, operator_headers: dict
):
    """retry_origin=manual returns only operator-requeued tasks."""
    node_token = await enroll(client, enroll_payload, open_caps)
    node_headers = {"Authorization": f"Bearer {node_token}"}

    await create_task(client)

    # Claim + submit terminal failure so task is failed
    claim_resp = await client.post(
        f"/nodes/{enroll_payload['node_id']}/tasks/claim",
        headers=node_headers,
    )
    if claim_resp.status_code == 200:
        task_id = claim_resp.json()["task_id"]
        await client.post(
            f"/tasks/{task_id}/result",
            json={"status": "failed", "artifacts": [], "error": {"code": "ERR", "message": "fail"}, "failure_class": "terminal"},
            headers=node_headers,
        )

        # Operator manually retries
        retry_resp = await client.post(
            f"/tasks/{task_id}/retry",
            json={},
            headers=operator_headers,
        )
        assert retry_resp.status_code == 200

        resp = await client.get("/tasks?retry_origin=manual")
        assert resp.status_code == 200
        tasks = resp.json()["tasks"]
        assert any(t["task_id"] == task_id for t in tasks)
        assert all(t["retry_origin"] == "manual" for t in tasks)


# ── failure_class filter ──────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_filter_by_failure_class_transient(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """failure_class=transient returns only tasks with transient last_failure_class."""
    node_token = await enroll(client, enroll_payload, open_caps)
    node_headers = {"Authorization": f"Bearer {node_token}"}

    await create_task(client, max_attempts=2)

    claim_resp = await client.post(
        f"/nodes/{enroll_payload['node_id']}/tasks/claim",
        headers=node_headers,
    )
    if claim_resp.status_code == 200:
        task_id = claim_resp.json()["task_id"]
        await client.post(
            f"/tasks/{task_id}/result",
            json={"status": "failed", "artifacts": [], "error": {"code": "TRANSIENT_ERR", "message": "retry me"}, "failure_class": "transient"},
            headers=node_headers,
        )

        resp = await client.get("/tasks?failure_class=transient")
        assert resp.status_code == 200
        tasks = resp.json()["tasks"]
        assert len(tasks) > 0
        assert all(t["last_failure_class"] == "transient" for t in tasks)


@pytest.mark.asyncio
async def test_filter_by_failure_class_terminal(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """failure_class=terminal returns only tasks with terminal last_failure_class."""
    node_token = await enroll(client, enroll_payload, open_caps)
    node_headers = {"Authorization": f"Bearer {node_token}"}

    await create_task(client)

    claim_resp = await client.post(
        f"/nodes/{enroll_payload['node_id']}/tasks/claim",
        headers=node_headers,
    )
    if claim_resp.status_code == 200:
        task_id = claim_resp.json()["task_id"]
        await client.post(
            f"/tasks/{task_id}/result",
            json={"status": "failed", "artifacts": [], "error": {"code": "ERR", "message": "fail"}, "failure_class": "terminal"},
            headers=node_headers,
        )

        resp = await client.get("/tasks?failure_class=terminal")
        assert resp.status_code == 200
        tasks = resp.json()["tasks"]
        assert len(tasks) > 0
        assert all(t["last_failure_class"] == "terminal" for t in tasks)


# ── requester_user_id filter ──────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_filter_by_requester_user_id(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """requester_user_id filter returns only tasks from that user."""
    await enroll(client, enroll_payload, open_caps)
    await create_task(client, user="alice")
    await create_task(client, user="bob")

    resp = await client.get("/tasks?requester_user_id=alice")
    assert resp.status_code == 200
    tasks = resp.json()["tasks"]
    assert len(tasks) > 0
    assert all(t["requester_user_id"] == "alice" for t in tasks)


# ── combined filters ──────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_combined_task_type_and_status(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """task_type + task_status combined filter returns only matching tasks."""
    await enroll(client, enroll_payload, open_caps)
    await create_task(client, task_type="research")
    await create_task(client, task_type="code_generation")

    resp = await client.get("/tasks?task_type=research&task_status=pending")
    assert resp.status_code == 200
    tasks = resp.json()["tasks"]
    assert len(tasks) > 0
    assert all(t["task_type"] == "research" and t["status"] == "pending" for t in tasks)


# ── pagination ────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_limit_returns_at_most_n_tasks(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """limit=1 returns at most one task even when more exist."""
    await enroll(client, enroll_payload, open_caps)
    for _ in range(3):
        await create_task(client)

    resp = await client.get("/tasks?limit=1")
    assert resp.status_code == 200
    body = resp.json()
    assert len(body["tasks"]) == 1
    assert body["limit"] == 1


@pytest.mark.asyncio
async def test_offset_skips_leading_tasks(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """offset=1 skips the most-recent task, returning the next one."""
    await enroll(client, enroll_payload, open_caps)
    await create_task(client)
    await create_task(client)

    all_tasks = (await client.get("/tasks")).json()["tasks"]
    offset_tasks = (await client.get("/tasks?offset=1")).json()["tasks"]

    assert len(all_tasks) >= 2
    assert offset_tasks[0]["task_id"] == all_tasks[1]["task_id"]


@pytest.mark.asyncio
async def test_pagination_second_page(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """offset=2, limit=2 returns tasks 3-4 from the full list."""
    await enroll(client, enroll_payload, open_caps)
    for _ in range(4):
        await create_task(client)

    all_tasks = (await client.get("/tasks")).json()["tasks"]
    page2 = (await client.get("/tasks?limit=2&offset=2")).json()["tasks"]

    assert len(page2) == 2
    assert page2[0]["task_id"] == all_tasks[2]["task_id"]
    assert page2[1]["task_id"] == all_tasks[3]["task_id"]


@pytest.mark.asyncio
async def test_limit_capped_at_200(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """limit=300 is silently clamped to 200; response.limit == 200."""
    await enroll(client, enroll_payload, open_caps)

    resp = await client.get("/tasks?limit=300")
    assert resp.status_code == 200
    body = resp.json()
    assert body["limit"] == 200
    assert len(body["tasks"]) <= 200


@pytest.mark.asyncio
async def test_total_consistent_across_pages(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """total doesn't change between page 1 and page 2 for the same filters."""
    await enroll(client, enroll_payload, open_caps)
    for _ in range(4):
        await create_task(client)

    page1 = (await client.get("/tasks?limit=2&offset=0")).json()
    page2 = (await client.get("/tasks?limit=2&offset=2")).json()

    assert page1["total"] == page2["total"]
    assert page1["total"] > 0


@pytest.mark.asyncio
async def test_offset_mirrored_in_response(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """limit and offset are mirrored back in the response envelope."""
    await enroll(client, enroll_payload, open_caps)

    resp = await client.get("/tasks?limit=10&offset=5")
    assert resp.status_code == 200
    body = resp.json()
    assert body["limit"] == 10
    assert body["offset"] == 5
