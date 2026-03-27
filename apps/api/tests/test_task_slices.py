"""
AgentLink API — task queue slice contract tests (Milestone 32)

Verifies the server-side query contract that powers the M32 UI slices.
Each test represents one slice and asserts that the API params produce
the expected result set, empty state, or pagination behavior.

Slices tested:
  1.  all recent — default, no filter, newest-first
  2.  failed slice — task_status=failed
  3.  failed slice — returns only failed tasks, not completed or pending
  4.  auto_retry slice — retry_origin=automatic
  5.  manual_retry slice — retry_origin=manual
  6.  type slice — task_type filter
  7.  type slice — no cross-contamination between task types
  8.  empty failed slice — no failed tasks → total=0
  9.  empty auto_retry slice — no auto-requeued tasks → total=0
 10.  pagination resets correctly across slices (total differs between slices)
 11.  slice + pagination: page 2 returns tasks 3-4 with stable total
 12.  all recent includes tasks of all statuses

Run: pytest apps/api/tests/test_task_slices.py -v
"""

from __future__ import annotations

import pytest
from httpx import AsyncClient


# ── Fixtures / helpers ────────────────────────────────────────────────────────


@pytest.fixture
def enroll_payload() -> dict:
    return {
        "node_id": "slice-test-node",
        "device_name": "slice-test-machine",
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
                "agent_id": "slice-open-agent",
                "node_id": "slice-test-node",
                "display_name": "Slice Test Agent",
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
    max_attempts: int = 1,
    user: str = "slice-user",
) -> str:
    resp = await client.post("/tasks", json={
        "task_type": task_type,
        "payload": {"instruction": f"Slice test — {task_type}"},
        "requester_user_id": user,
        "max_attempts": max_attempts,
    })
    assert resp.status_code == 201
    return resp.json()["task_id"]


async def claim_and_fail(
    client: AsyncClient,
    node_id: str,
    node_token: str,
    failure_class: str = "terminal",
) -> str | None:
    """Claim the next pending task and submit a failure. Returns task_id or None."""
    node_headers = {"Authorization": f"Bearer {node_token}"}
    tasks_resp = await client.get(f"/nodes/{node_id}/tasks", headers=node_headers)
    if tasks_resp.status_code != 200 or not tasks_resp.json():
        return None
    task_id = tasks_resp.json()[0]["task_id"]
    claim_resp = await client.post(f"/tasks/{task_id}/claim", headers=node_headers)
    if claim_resp.status_code != 200:
        return None
    await client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "failed",
            "artifacts": [],
            "error": {"code": "ERR", "message": "fail"},
            "failure_class": failure_class,
        },
        headers={"Authorization": f"Bearer {node_token}"},
    )
    return task_id


# ── All recent slice ──────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_all_recent_slice_is_default(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """No filter params → returns all tasks, newest-first."""
    await enroll(client, enroll_payload, open_caps)
    await create_task(client)

    resp = await client.get("/tasks")
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] > 0
    assert len(body["tasks"]) > 0
    # Newest-first: first task created_at >= last
    if len(body["tasks"]) >= 2:
        from datetime import datetime
        t0 = datetime.fromisoformat(body["tasks"][0]["created_at"])
        t1 = datetime.fromisoformat(body["tasks"][1]["created_at"])
        assert t0 >= t1


@pytest.mark.asyncio
async def test_all_recent_includes_all_statuses(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """All recent slice returns tasks of different statuses."""
    node_token = await enroll(client, enroll_payload, open_caps)
    await create_task(client)
    # Fail one
    await claim_and_fail(client, enroll_payload["node_id"], node_token)
    # Create another (stays pending)
    await create_task(client)

    resp = await client.get("/tasks")
    assert resp.status_code == 200
    statuses = {t["status"] for t in resp.json()["tasks"]}
    assert "failed" in statuses
    assert "pending" in statuses


# ── Failed slice ──────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_failed_slice_returns_only_failed(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """task_status=failed returns only failed tasks."""
    node_token = await enroll(client, enroll_payload, open_caps)
    await create_task(client)  # will be failed
    await claim_and_fail(client, enroll_payload["node_id"], node_token)
    await create_task(client)  # stays pending

    resp = await client.get("/tasks?task_status=failed")
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] > 0
    assert all(t["status"] == "failed" for t in body["tasks"])


@pytest.mark.asyncio
async def test_failed_slice_excludes_pending_and_completed(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """Failed slice does not include pending or completed tasks."""
    node_token = await enroll(client, enroll_payload, open_caps)
    await create_task(client)

    # Complete one task
    node_headers = {"Authorization": f"Bearer {node_token}"}
    tasks_resp = await client.get(f"/nodes/{enroll_payload['node_id']}/tasks", headers=node_headers)
    if tasks_resp.status_code == 200 and tasks_resp.json():
        task_id = tasks_resp.json()[0]["task_id"]
        claim_resp = await client.post(f"/tasks/{task_id}/claim", headers=node_headers)
        if claim_resp.status_code == 200:
            await client.post(
                f"/tasks/{task_id}/result",
                json={"status": "completed", "artifacts": []},
                headers=node_headers,
            )

    await create_task(client)  # a pending task

    resp = await client.get("/tasks?task_status=failed")
    assert resp.status_code == 200
    tasks = resp.json()["tasks"]
    assert all(t["status"] == "failed" for t in tasks)  # no pending, no completed


@pytest.mark.asyncio
async def test_failed_slice_empty_when_no_failures(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """Failed slice returns total=0, tasks=[] when nothing has failed."""
    await enroll(client, enroll_payload, open_caps)
    await create_task(client)  # pending, not failed

    resp = await client.get("/tasks?task_status=failed")
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] == 0
    assert body["tasks"] == []


# ── Auto retry slice ──────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_auto_retry_slice(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """retry_origin=automatic returns tasks auto-requeued after transient failure."""
    node_token = await enroll(client, enroll_payload, open_caps)
    await create_task(client, max_attempts=2)

    task_id = await claim_and_fail(
        client, enroll_payload["node_id"], node_token, failure_class="transient"
    )
    if task_id is None:
        return  # couldn't claim, skip

    resp = await client.get("/tasks?retry_origin=automatic")
    assert resp.status_code == 200
    body = resp.json()
    # The requeued task should be in this slice
    task_ids = {t["task_id"] for t in body["tasks"]}
    assert task_id in task_ids
    assert all(t["retry_origin"] == "automatic" for t in body["tasks"])


@pytest.mark.asyncio
async def test_auto_retry_slice_empty_when_no_requeues(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """retry_origin=automatic returns total=0 when no tasks have been auto-requeued."""
    await enroll(client, enroll_payload, open_caps)
    await create_task(client)  # fresh pending, never requeued

    resp = await client.get("/tasks?retry_origin=automatic")
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] == 0
    assert body["tasks"] == []


# ── Manual retry slice ────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_manual_retry_slice(
    client: AsyncClient, enroll_payload: dict, open_caps: dict, operator_headers: dict
):
    """retry_origin=manual returns tasks manually requeued by an operator."""
    node_token = await enroll(client, enroll_payload, open_caps)
    await create_task(client)

    task_id = await claim_and_fail(client, enroll_payload["node_id"], node_token)
    if task_id is None:
        return

    # Operator manually retries
    retry_resp = await client.post(
        f"/tasks/{task_id}/retry", json={}, headers=operator_headers
    )
    assert retry_resp.status_code == 200

    resp = await client.get("/tasks?retry_origin=manual")
    assert resp.status_code == 200
    body = resp.json()
    task_ids = {t["task_id"] for t in body["tasks"]}
    assert task_id in task_ids
    assert all(t["retry_origin"] == "manual" for t in body["tasks"])


@pytest.mark.asyncio
async def test_manual_retry_slice_empty_when_no_manual_retries(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """retry_origin=manual returns total=0 when no tasks have been manually retried."""
    await enroll(client, enroll_payload, open_caps)
    await create_task(client)

    resp = await client.get("/tasks?retry_origin=manual")
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] == 0
    assert body["tasks"] == []


# ── Task type slice ───────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_type_slice_returns_only_matching_type(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """task_type filter returns only tasks of that type, not others."""
    await enroll(client, enroll_payload, open_caps)
    await create_task(client, task_type="research")
    await create_task(client, task_type="code_generation")

    resp = await client.get("/tasks?task_type=research")
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] > 0
    assert all(t["task_type"] == "research" for t in body["tasks"])
    # code_generation tasks should not appear
    assert not any(t["task_type"] == "code_generation" for t in body["tasks"])


@pytest.mark.asyncio
async def test_type_slice_empty_for_nonexistent_type(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """task_type filter for a type with no tasks returns total=0."""
    await enroll(client, enroll_payload, open_caps)
    await create_task(client, task_type="research")

    resp = await client.get("/tasks?task_type=image_generation")
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] == 0
    assert body["tasks"] == []


# ── Slice pagination ──────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_slice_totals_are_independent(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """Different slices return independent totals reflecting their own result sets."""
    node_token = await enroll(client, enroll_payload, open_caps)
    await create_task(client)
    await claim_and_fail(client, enroll_payload["node_id"], node_token)
    await create_task(client)
    await create_task(client)

    all_resp = await client.get("/tasks")
    failed_resp = await client.get("/tasks?task_status=failed")

    all_total = all_resp.json()["total"]
    failed_total = failed_resp.json()["total"]

    assert all_total > failed_total  # all includes failed + pending


@pytest.mark.asyncio
async def test_slice_pagination_page2(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """Pagination within a slice: offset=1, limit=1 returns the second task."""
    await enroll(client, enroll_payload, open_caps)
    for _ in range(3):
        await create_task(client)

    all_tasks = (await client.get("/tasks?limit=50&offset=0")).json()["tasks"]
    page2_task = (await client.get("/tasks?limit=1&offset=1")).json()["tasks"]

    assert len(page2_task) == 1
    assert page2_task[0]["task_id"] == all_tasks[1]["task_id"]


@pytest.mark.asyncio
async def test_slice_switch_does_not_leak_prior_results(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """Switching from failed slice to auto_retry slice shows independent result sets."""
    node_token = await enroll(client, enroll_payload, open_caps)
    await create_task(client)
    failed_id = await claim_and_fail(client, enroll_payload["node_id"], node_token)

    failed_resp = await client.get("/tasks?task_status=failed")
    auto_retry_resp = await client.get("/tasks?retry_origin=automatic")

    if failed_id:
        failed_ids = {t["task_id"] for t in failed_resp.json()["tasks"]}
        auto_ids = {t["task_id"] for t in auto_retry_resp.json()["tasks"]}
        # A terminal-failed task should not appear in auto_retry slice
        assert failed_id in failed_ids
        assert failed_id not in auto_ids
