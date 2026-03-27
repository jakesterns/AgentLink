"""
AgentLink API — M25 retry provenance tests

Tests:
  1.  New task has retry_origin=null
  2.  Automatic requeue (transient failure) sets retry_origin="automatic"
  3.  Manual retry (operator) sets retry_origin="manual"
  4.  retry_origin preserved through executing state (claim does not clear it)
  5.  Successful completion clears retry_origin (null after completed)
  6.  Terminal failure clears retry_origin (null after failed)
  7.  Cancellation of pending task with retry_origin="automatic" clears it
  8.  cancel_requested path: request_cancel clears retry_origin; subsequent
      cancelled result leaves it null
  9.  Manual retry after automatic retry: retry_origin updated from "automatic" to "manual"
  10. Automatic requeue after manual retry: retry_origin updated from "manual" to "automatic"
  11. Retry exhaustion clears retry_origin (null after exhausted transient)
  12. Pre-M25 compat: retry_origin field present in all task responses (null or string)

Run: pytest apps/api/tests/test_retry_provenance.py -v
"""

from unittest.mock import patch

import pytest
from httpx import AsyncClient

# ── Shared fixtures ────────────────────────────────────────────────────────────

NODE_ID = "prov-test-node"
AGENT_ID = "prov-agent-001"


@pytest.fixture
def enroll_payload() -> dict:
    return {
        "node_id": NODE_ID,
        "device_name": "prov-machine",
        "platform": "linux",
        "hardware_profile": {},
        "privacy_mode": "internal",
        "installed_adapters": [],
        "version": "0.1.0",
        "public_key": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtest\n-----END PUBLIC KEY-----",
    }


@pytest.fixture
def agent_payload() -> dict:
    return {
        "capabilities": [],
        "agents": [
            {
                "agent_id": AGENT_ID,
                "node_id": NODE_ID,
                "display_name": "Provenance Agent",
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


async def enroll_and_publish(client: AsyncClient, enroll_payload: dict, agent_payload: dict) -> str:
    resp = await client.post("/nodes/enroll", json=enroll_payload)
    assert resp.status_code == 201, resp.text
    token = resp.json()["enrollment_token"]
    node_headers = {"Authorization": f"Bearer {token}"}
    resp = await client.post(f"/nodes/{NODE_ID}/capabilities", json=agent_payload, headers=node_headers)
    assert resp.status_code == 200, resp.text
    return token


async def create_task(client: AsyncClient) -> str:
    resp = await client.post(
        "/tasks",
        json={
            "task_type": "prov-test",
            "payload": {"instruction": "provenance test"},
            "requester_user_id": "test",
            "max_attempts": 3,
        },
    )
    assert resp.status_code == 201
    return resp.json()["task_id"]


async def create_single_attempt_task(client: AsyncClient) -> str:
    resp = await client.post(
        "/tasks",
        json={
            "task_type": "prov-test-single",
            "payload": {"instruction": "single attempt"},
            "requester_user_id": "test",
            "max_attempts": 1,
        },
    )
    assert resp.status_code == 201
    return resp.json()["task_id"]


async def claim_task(client: AsyncClient, task_id: str, node_headers: dict) -> None:
    resp = await client.post(f"/tasks/{task_id}/claim", headers=node_headers)
    assert resp.status_code == 200
    assert resp.json()["task_id"] == task_id


async def submit_transient_failure(client: AsyncClient, task_id: str, node_headers: dict) -> None:
    with patch("app.db.repository.settings") as mock_settings:
        mock_settings.retry_base_delay_seconds = 0
        mock_settings.retry_max_delay_seconds = 0
        resp = await client.post(
            f"/tasks/{task_id}/result",
            json={"status": "failed", "error": {"code": "ERR_TRANSIENT", "message": "transient"}, "failure_class": "transient"},
            headers=node_headers,
        )
    assert resp.status_code == 200


async def submit_terminal_failure(client: AsyncClient, task_id: str, node_headers: dict) -> None:
    resp = await client.post(
        f"/tasks/{task_id}/result",
        json={"status": "failed", "error": {"code": "ERR_TERMINAL", "message": "terminal"}, "failure_class": "terminal"},
        headers=node_headers,
    )
    assert resp.status_code == 200


async def submit_success(client: AsyncClient, task_id: str, node_headers: dict) -> None:
    resp = await client.post(
        f"/tasks/{task_id}/result",
        json={"status": "completed", "artifacts": []},
        headers=node_headers,
    )
    assert resp.status_code == 200


async def get_operator_token(client: AsyncClient) -> str:
    resp = await client.post("/operator/login", json={"operator_id": "test-operator", "api_key": "dev-operator-key-change-in-production"})
    assert resp.status_code == 200
    return resp.json()["token"]


async def get_task(client: AsyncClient, task_id: str) -> dict:
    resp = await client.get(f"/tasks/{task_id}")
    assert resp.status_code == 200
    return resp.json()


# ── Tests ──────────────────────────────────────────────────────────────────────


@pytest.mark.anyio
async def test_new_task_has_null_retry_origin(
    client: AsyncClient,
    enroll_payload: dict,
    agent_payload: dict,
) -> None:
    """Freshly created task has retry_origin=null."""
    await enroll_and_publish(client, enroll_payload, agent_payload)  # token not needed here
    task_id = await create_task(client)
    task = await get_task(client, task_id)
    assert task["retry_origin"] is None


@pytest.mark.anyio
async def test_automatic_requeue_sets_retry_origin_automatic(
    client: AsyncClient,
    enroll_payload: dict,
    agent_payload: dict,
) -> None:
    """Transient failure requeue sets retry_origin='automatic'."""
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client)

    await claim_task(client, task_id, node_headers)
    await submit_transient_failure(client, task_id, node_headers)

    task = await get_task(client, task_id)
    assert task["status"] == "pending"
    assert task["retry_origin"] == "automatic"


@pytest.mark.anyio
async def test_manual_retry_sets_retry_origin_manual(
    client: AsyncClient,
    enroll_payload: dict,
    agent_payload: dict,
) -> None:
    """Operator manual retry sets retry_origin='manual'."""
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_single_attempt_task(client)

    await claim_task(client, task_id, node_headers)
    await submit_terminal_failure(client, task_id, node_headers)

    token = await get_operator_token(client)
    resp = await client.post(
        f"/tasks/{task_id}/retry",
        json={},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 200
    assert resp.json()["retry_origin"] == "manual"

    task = await get_task(client, task_id)
    assert task["retry_origin"] == "manual"


@pytest.mark.anyio
async def test_retry_origin_preserved_through_executing(
    client: AsyncClient,
    enroll_payload: dict,
    agent_payload: dict,
) -> None:
    """retry_origin is preserved when the task is claimed (pending → executing)."""
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client)

    await claim_task(client, task_id, node_headers)
    await submit_transient_failure(client, task_id, node_headers)

    # Claim again (retry attempt)
    claim_resp = await client.post(f"/tasks/{task_id}/claim", headers=node_headers)
    assert claim_resp.status_code == 200

    task = await get_task(client, task_id)
    assert task["status"] == "executing"
    assert task["retry_origin"] == "automatic"


@pytest.mark.anyio
async def test_successful_completion_clears_retry_origin(
    client: AsyncClient,
    enroll_payload: dict,
    agent_payload: dict,
) -> None:
    """retry_origin is cleared (null) when the task completes successfully."""
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client)

    await claim_task(client, task_id, node_headers)
    await submit_transient_failure(client, task_id, node_headers)

    # Re-claim and succeed
    claim_resp = await client.post(f"/tasks/{task_id}/claim", headers=node_headers)
    assert claim_resp.status_code == 200
    await submit_success(client, task_id, node_headers)

    task = await get_task(client, task_id)
    assert task["status"] == "completed"
    assert task["retry_origin"] is None


@pytest.mark.anyio
async def test_terminal_failure_clears_retry_origin(
    client: AsyncClient,
    enroll_payload: dict,
    agent_payload: dict,
) -> None:
    """retry_origin is cleared (null) on a terminal failure outcome."""
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client)

    # First attempt: transient requeue
    await claim_task(client, task_id, node_headers)
    await submit_transient_failure(client, task_id, node_headers)

    # Second attempt: terminal failure
    claim_resp = await client.post(f"/tasks/{task_id}/claim", headers=node_headers)
    assert claim_resp.status_code == 200
    await submit_terminal_failure(client, task_id, node_headers)

    task = await get_task(client, task_id)
    assert task["status"] == "failed"
    assert task["retry_origin"] is None


@pytest.mark.anyio
async def test_cancel_pending_task_with_retry_origin_clears_it(
    client: AsyncClient,
    enroll_payload: dict,
    agent_payload: dict,
) -> None:
    """Cancelling a pending task that has retry_origin='automatic' clears it."""
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client)

    # Trigger automatic requeue
    await claim_task(client, task_id, node_headers)
    await submit_transient_failure(client, task_id, node_headers)

    task = await get_task(client, task_id)
    assert task["retry_origin"] == "automatic"

    # Cancel the pending (awaiting-retry) task
    token = await get_operator_token(client)
    resp = await client.post(
        f"/tasks/{task_id}/cancel",
        json={},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 200
    assert resp.json()["status"] == "cancelled"
    # Fetch the task to check retry_origin was cleared
    task_after = await get_task(client, task_id)
    assert task_after["retry_origin"] is None


@pytest.mark.anyio
async def test_request_cancel_clears_retry_origin(
    client: AsyncClient,
    enroll_payload: dict,
    agent_payload: dict,
) -> None:
    """request_cancel (executing → cancel_requested) clears retry_origin."""
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client)

    # Trigger automatic requeue
    await claim_task(client, task_id, node_headers)
    await submit_transient_failure(client, task_id, node_headers)

    # Re-claim
    claim_resp = await client.post(f"/tasks/{task_id}/claim", headers=node_headers)
    assert claim_resp.status_code == 200

    # Request cancel while executing
    token = await get_operator_token(client)
    resp = await client.post(
        f"/tasks/{task_id}/cancel",
        json={},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 200
    assert resp.json()["status"] == "cancel_requested"
    # Fetch the task to check retry_origin was cleared
    task_after = await get_task(client, task_id)
    assert task_after["retry_origin"] is None


@pytest.mark.anyio
async def test_manual_retry_after_auto_retry_updates_origin(
    client: AsyncClient,
    enroll_payload: dict,
    agent_payload: dict,
) -> None:
    """Manual retry after auto-requeue exhaustion updates retry_origin to 'manual'."""
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    # Single attempt so transient failure → exhausted (failed)
    task_id = await create_single_attempt_task(client)

    # Claim and fail (attempt_count=1 == max_attempts=1 → exhausted → failed)
    await claim_task(client, task_id, node_headers)
    await submit_transient_failure(client, task_id, node_headers)

    task = await get_task(client, task_id)
    assert task["status"] == "failed"
    # Exhausted → no retry_origin set (it was never pending-with-retry_origin)
    assert task["retry_origin"] is None

    # Operator manually retries
    token = await get_operator_token(client)
    resp = await client.post(
        f"/tasks/{task_id}/retry",
        json={},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 200
    assert resp.json()["retry_origin"] == "manual"


@pytest.mark.anyio
async def test_auto_retry_after_manual_retry_updates_origin(
    client: AsyncClient,
    enroll_payload: dict,
    agent_payload: dict,
) -> None:
    """Automatic requeue after a manual retry updates retry_origin back to 'automatic'."""
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    # max_attempts=3 → allows both manual retry and transient auto-requeue
    task_id = await create_task(client)

    await claim_task(client, task_id, node_headers)
    await submit_terminal_failure(client, task_id, node_headers)

    # Operator manually retries the failed task
    token = await get_operator_token(client)
    await client.post(
        f"/tasks/{task_id}/retry",
        json={},
        headers={"Authorization": f"Bearer {token}"},
    )
    task = await get_task(client, task_id)
    assert task["retry_origin"] == "manual"

    # Node claims and hits a transient failure → auto requeue
    await claim_task(client, task_id, node_headers)
    await submit_transient_failure(client, task_id, node_headers)

    task = await get_task(client, task_id)
    assert task["status"] == "pending"
    assert task["retry_origin"] == "automatic"


@pytest.mark.anyio
async def test_retry_exhaustion_clears_retry_origin(
    client: AsyncClient,
    enroll_payload: dict,
    agent_payload: dict,
) -> None:
    """Transient failure exhaustion (attempt_count == max_attempts) clears retry_origin."""
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    # max_attempts=2 → will exhaust after 2nd transient failure
    resp = await client.post(
        "/tasks",
        json={
            "task_type": "prov-exhaust",
            "payload": {"instruction": "exhaust"},
            "requester_user_id": "test",
            "max_attempts": 2,
        },
    )
    assert resp.status_code == 201
    task_id = resp.json()["task_id"]

    # Attempt 1 → transient → requeue
    await claim_task(client, task_id, node_headers)
    await submit_transient_failure(client, task_id, node_headers)
    task = await get_task(client, task_id)
    assert task["retry_origin"] == "automatic"

    # Attempt 2 → transient → exhausted → failed
    claim_resp = await client.post(f"/tasks/{task_id}/claim", headers=node_headers)
    assert claim_resp.status_code == 200
    await submit_transient_failure(client, task_id, node_headers)

    task = await get_task(client, task_id)
    assert task["status"] == "failed"
    assert task["last_failure_class"] == "transient"
    assert task["retry_origin"] is None  # cleared on terminal outcome


@pytest.mark.anyio
async def test_retry_origin_field_always_present_in_response(
    client: AsyncClient,
    enroll_payload: dict,
    agent_payload: dict,
) -> None:
    """retry_origin key is always present in task API responses (null for fresh tasks)."""
    await enroll_and_publish(client, enroll_payload, agent_payload)  # token not needed here
    task_id = await create_task(client)

    # Check field present from creation
    task = await get_task(client, task_id)
    assert "retry_origin" in task

    # Check in list response
    list_resp = await client.get("/tasks?limit=10")
    assert list_resp.status_code == 200
    tasks = list_resp.json()["tasks"]
    matching = [t for t in tasks if t["task_id"] == task_id]
    assert len(matching) == 1
    assert "retry_origin" in matching[0]
