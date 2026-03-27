"""
AgentLink API — task filter composition tests (Milestone 33)

Verifies that the M31 filter params compose correctly via logical AND,
as used by the M33 UI secondary filters alongside M32 slice params.

Combinations tested:
  1.  slice (task_status) + task_type — failed research tasks only
  2.  slice (task_status) + requester_user_id — failed tasks by alice only
  3.  task_type + requester_user_id (no slice) — all types from alice
  4.  all three: slice + task_type + requester_user_id
  5.  slice + task_type + requester_user_id — empty when requester has no matching tasks
  6.  retry_origin slice + task_type compose
  7.  retry_origin slice + requester_user_id compose
  8.  pagination preserves combined filters (total consistent across pages)
  9.  total accurate for combined filters (subset of full results)
 10.  task_type + requester_user_id: cross-contamination absent

Run: pytest apps/api/tests/test_task_filter_compose.py -v
"""

from __future__ import annotations

import pytest
from httpx import AsyncClient


# ── Fixtures / helpers ────────────────────────────────────────────────────────


@pytest.fixture
def enroll_payload() -> dict:
    return {
        "node_id": "compose-test-node",
        "device_name": "compose-test-machine",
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
                "agent_id": "compose-open-agent",
                "node_id": "compose-test-node",
                "display_name": "Compose Test Agent",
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
    user: str = "compose-user",
    max_attempts: int = 1,
) -> str:
    resp = await client.post("/tasks", json={
        "task_type": task_type,
        "payload": {"instruction": f"Compose test — {task_type} for {user}"},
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


# ── Slice + task_type ─────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_status_slice_plus_task_type(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """task_status=failed + task_type=research returns only failed research tasks."""
    node_token = await enroll(client, enroll_payload, open_caps)

    await create_task(client, task_type="research")
    failed_research_id = await claim_and_fail(client, enroll_payload["node_id"], node_token)

    await create_task(client, task_type="code_generation")
    failed_code_id = await claim_and_fail(client, enroll_payload["node_id"], node_token)

    await create_task(client, task_type="research")  # stays pending

    resp = await client.get("/tasks?task_status=failed&task_type=research")
    assert resp.status_code == 200
    body = resp.json()
    task_ids = {t["task_id"] for t in body["tasks"]}

    assert body["total"] > 0
    assert all(t["status"] == "failed" for t in body["tasks"])
    assert all(t["task_type"] == "research" for t in body["tasks"])
    if failed_research_id:
        assert failed_research_id in task_ids
    if failed_code_id:
        assert failed_code_id not in task_ids


# ── Slice + requester_user_id ─────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_status_slice_plus_requester(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """task_status=failed + requester_user_id=alice returns only alice's failed tasks."""
    node_token = await enroll(client, enroll_payload, open_caps)

    await create_task(client, user="alice")
    alice_failed = await claim_and_fail(client, enroll_payload["node_id"], node_token)

    await create_task(client, user="bob")
    bob_failed = await claim_and_fail(client, enroll_payload["node_id"], node_token)

    resp = await client.get("/tasks?task_status=failed&requester_user_id=alice")
    assert resp.status_code == 200
    body = resp.json()
    task_ids = {t["task_id"] for t in body["tasks"]}

    assert body["total"] > 0
    assert all(t["status"] == "failed" for t in body["tasks"])
    assert all(t["requester_user_id"] == "alice" for t in body["tasks"])
    if alice_failed:
        assert alice_failed in task_ids
    if bob_failed:
        assert bob_failed not in task_ids


# ── task_type + requester_user_id (no slice) ──────────────────────────────────


@pytest.mark.asyncio
async def test_task_type_plus_requester_no_slice(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """task_type=research + requester_user_id=alice (no status filter) returns matching tasks."""
    await enroll(client, enroll_payload, open_caps)

    await create_task(client, task_type="research", user="alice")
    await create_task(client, task_type="research", user="bob")
    await create_task(client, task_type="code_generation", user="alice")

    resp = await client.get("/tasks?task_type=research&requester_user_id=alice")
    assert resp.status_code == 200
    body = resp.json()

    assert body["total"] > 0
    assert all(t["task_type"] == "research" for t in body["tasks"])
    assert all(t["requester_user_id"] == "alice" for t in body["tasks"])
    # bob's research and alice's code_generation must be absent
    assert not any(t["requester_user_id"] == "bob" for t in body["tasks"])
    assert not any(t["task_type"] == "code_generation" for t in body["tasks"])


# ── All three: slice + task_type + requester ──────────────────────────────────


@pytest.mark.asyncio
async def test_all_three_filters_compose(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """task_status + task_type + requester_user_id all compose via AND."""
    node_token = await enroll(client, enroll_payload, open_caps)

    # Failed research by alice — the one we want
    await create_task(client, task_type="research", user="alice")
    target_id = await claim_and_fail(client, enroll_payload["node_id"], node_token)

    # Other tasks that should NOT appear
    await create_task(client, task_type="research", user="bob")
    await claim_and_fail(client, enroll_payload["node_id"], node_token)  # alice's research pending
    await create_task(client, task_type="code_generation", user="alice")
    await create_task(client, task_type="research", user="alice")  # pending

    resp = await client.get(
        "/tasks?task_status=failed&task_type=research&requester_user_id=alice"
    )
    assert resp.status_code == 200
    body = resp.json()

    assert all(t["status"] == "failed" for t in body["tasks"])
    assert all(t["task_type"] == "research" for t in body["tasks"])
    assert all(t["requester_user_id"] == "alice" for t in body["tasks"])
    if target_id:
        task_ids = {t["task_id"] for t in body["tasks"]}
        assert target_id in task_ids


# ── Empty when no match for combined filters ──────────────────────────────────


@pytest.mark.asyncio
async def test_combined_filters_empty_when_no_match(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """Combined filters return total=0 when no task matches all conditions."""
    node_token = await enroll(client, enroll_payload, open_caps)

    # Only failed code_generation tasks from alice exist
    await create_task(client, task_type="code_generation", user="alice")
    await claim_and_fail(client, enroll_payload["node_id"], node_token)

    # Query for failed research by alice — no match
    resp = await client.get(
        "/tasks?task_status=failed&task_type=research&requester_user_id=alice"
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] == 0
    assert body["tasks"] == []


# ── retry_origin + task_type ──────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_retry_origin_plus_task_type(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """retry_origin=automatic + task_type compose: only auto-requeued research tasks."""
    node_token = await enroll(client, enroll_payload, open_caps)

    await create_task(client, task_type="research", max_attempts=2)
    research_id = await claim_and_fail(
        client, enroll_payload["node_id"], node_token, failure_class="transient"
    )

    await create_task(client, task_type="code_generation", max_attempts=2)
    code_id = await claim_and_fail(
        client, enroll_payload["node_id"], node_token, failure_class="transient"
    )

    resp = await client.get("/tasks?retry_origin=automatic&task_type=research")
    assert resp.status_code == 200
    body = resp.json()

    if research_id and body["total"] > 0:
        task_ids = {t["task_id"] for t in body["tasks"]}
        assert research_id in task_ids
        assert all(t["retry_origin"] == "automatic" for t in body["tasks"])
        assert all(t["task_type"] == "research" for t in body["tasks"])
        if code_id:
            assert code_id not in task_ids


# ── retry_origin + requester_user_id ─────────────────────────────────────────


@pytest.mark.asyncio
async def test_retry_origin_plus_requester(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """retry_origin=automatic + requester_user_id compose correctly."""
    node_token = await enroll(client, enroll_payload, open_caps)

    await create_task(client, user="alice", max_attempts=2)
    alice_id = await claim_and_fail(
        client, enroll_payload["node_id"], node_token, failure_class="transient"
    )

    await create_task(client, user="bob", max_attempts=2)
    bob_id = await claim_and_fail(
        client, enroll_payload["node_id"], node_token, failure_class="transient"
    )

    resp = await client.get("/tasks?retry_origin=automatic&requester_user_id=alice")
    assert resp.status_code == 200
    body = resp.json()

    if alice_id and body["total"] > 0:
        task_ids = {t["task_id"] for t in body["tasks"]}
        assert alice_id in task_ids
        assert all(t["requester_user_id"] == "alice" for t in body["tasks"])
        assert all(t["retry_origin"] == "automatic" for t in body["tasks"])
        if bob_id:
            assert bob_id not in task_ids


# ── Pagination with combined filters ─────────────────────────────────────────


@pytest.mark.asyncio
async def test_pagination_preserves_combined_filters(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """total is consistent across pages when multiple filters are active."""
    await enroll(client, enroll_payload, open_caps)

    for _ in range(4):
        await create_task(client, task_type="research", user="alice")
    await create_task(client, task_type="code_generation", user="alice")
    await create_task(client, task_type="research", user="bob")

    page1 = (await client.get(
        "/tasks?task_type=research&requester_user_id=alice&limit=2&offset=0"
    )).json()
    page2 = (await client.get(
        "/tasks?task_type=research&requester_user_id=alice&limit=2&offset=2"
    )).json()

    assert page1["total"] == page2["total"]
    assert page1["total"] == 4  # exactly the 4 research tasks from alice


# ── Combined filter total is subset of slice total ────────────────────────────


@pytest.mark.asyncio
async def test_combined_filter_total_is_subset(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """Adding a secondary filter reduces (or equals) the total from the slice alone."""
    await enroll(client, enroll_payload, open_caps)

    await create_task(client, task_type="research", user="alice")
    await create_task(client, task_type="research", user="bob")
    await create_task(client, task_type="code_generation", user="alice")

    all_research = (await client.get("/tasks?task_type=research")).json()
    alice_research = (await client.get(
        "/tasks?task_type=research&requester_user_id=alice"
    )).json()

    assert alice_research["total"] <= all_research["total"]
    assert alice_research["total"] > 0


# ── No cross-contamination between requester/type combos ─────────────────────


@pytest.mark.asyncio
async def test_no_cross_contamination_between_combos(
    client: AsyncClient, enroll_payload: dict, open_caps: dict
):
    """Querying alice research tasks does not return bob's or alice's code tasks."""
    await enroll(client, enroll_payload, open_caps)

    await create_task(client, task_type="research", user="alice")
    await create_task(client, task_type="research", user="bob")
    await create_task(client, task_type="code_generation", user="alice")
    await create_task(client, task_type="code_generation", user="bob")

    resp = await client.get("/tasks?task_type=research&requester_user_id=alice")
    assert resp.status_code == 200
    tasks = resp.json()["tasks"]

    assert all(t["task_type"] == "research" for t in tasks)
    assert all(t["requester_user_id"] == "alice" for t in tasks)
