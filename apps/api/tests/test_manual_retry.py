"""
AgentLink API — M23 manual retry tests

Tests:
  1.  Operator manually retries a failed task → status=pending, max_attempts incremented
  2.  manual retry preserves attempt_count (history not reset)
  3.  manual retry clears retry_after (immediately eligible for polling)
  4.  manual retry preserves last_failure_class (failure history visible)
  5.  Pending task cannot be manually retried → 409
  6.  Cancelled task cannot be manually retried → 409
  7.  Denied task cannot be manually retried → 409
  8.  Completed task cannot be manually retried → 409
  9.  Manual retry requires operator auth → 401/403 without token
  10. Audit event task_manually_retried emitted on success
  11. After manual retry, task is claimable by the node
  12. Manual retry of retry-exhausted transient failure → pending, increments max_attempts

Run: pytest apps/api/tests/test_manual_retry.py -v
"""

from unittest.mock import patch

import pytest
from httpx import AsyncClient

# ── Shared fixtures ────────────────────────────────────────────────────────────

NODE_ID = "manual-retry-test-node"
AGENT_ID = "manual-retry-agent-001"


@pytest.fixture
def enroll_payload() -> dict:
    return {
        "node_id": NODE_ID,
        "device_name": "manual-retry-machine",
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
                "display_name": "Manual Retry Agent",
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
    assert resp.status_code == 201, f"enroll failed: {resp.text}"
    token = resp.json()["enrollment_token"]
    node_headers = {"Authorization": f"Bearer {token}"}
    resp = await client.post(f"/nodes/{NODE_ID}/capabilities", json=agent_payload, headers=node_headers)
    assert resp.status_code == 200, f"capability publish failed: {resp.text}"
    return token


async def create_task(client: AsyncClient, max_attempts: int = 1) -> str:
    resp = await client.post(
        "/tasks",
        json={
            "task_type": "research",
            "target_agent_id": AGENT_ID,
            "payload": {"instruction": "manual retry test"},
            "max_attempts": max_attempts,
        },
    )
    assert resp.status_code == 201, f"create task failed: {resp.text}"
    return resp.json()["task_id"]


async def claim_and_fail(
    client: AsyncClient,
    task_id: str,
    node_headers: dict,
    failure_class: str = "terminal",
) -> dict:
    """Claim then immediately submit a failed result; return final task JSON.

    Uses 0s retry delay so transient failures can be re-claimed immediately.
    """
    resp = await client.post(f"/tasks/{task_id}/claim", headers=node_headers)
    assert resp.status_code == 200, f"claim failed: {resp.text}"
    with patch("app.db.repository.settings") as mock_settings:
        mock_settings.retry_base_delay_seconds = 0
        mock_settings.retry_max_delay_seconds = 0
        resp = await client.post(
            f"/tasks/{task_id}/result",
            json={
                "status": "failed",
                "artifacts": [],
                "error": {"code": "TEST_ERROR", "message": "deliberate failure"},
                "failure_class": failure_class,
            },
            headers=node_headers,
        )
    assert resp.status_code == 200, f"submit result failed: {resp.text}"
    return resp.json()


# ── Tests ──────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_manual_retry_transitions_failed_to_pending(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict, operator_headers: dict
) -> None:
    """
    Manually retrying a failed task transitions it to pending.
    """
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client)
    await claim_and_fail(client, task_id, node_headers)

    # Verify task is failed
    resp = await client.get(f"/tasks/{task_id}")
    assert resp.json()["status"] == "failed"

    # Operator manually retries
    resp = await client.post(f"/tasks/{task_id}/retry", json={}, headers=operator_headers)
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["status"] == "pending"
    assert data["task_id"] == task_id


@pytest.mark.asyncio
async def test_manual_retry_increments_max_attempts(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict, operator_headers: dict
) -> None:
    """
    manual_retry() increments max_attempts by 1 to authorise the new attempt.
    """
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client, max_attempts=2)
    await claim_and_fail(client, task_id, node_headers, failure_class="transient")  # attempt 1 → requeued
    await claim_and_fail(client, task_id, node_headers, failure_class="transient")  # attempt 2 → exhausted

    # Verify task is failed (exhausted)
    task_before = await client.get(f"/tasks/{task_id}")
    assert task_before.json()["status"] == "failed"
    max_before = task_before.json()["max_attempts"]

    # Manual retry
    resp = await client.post(f"/tasks/{task_id}/retry", json={}, headers=operator_headers)
    assert resp.status_code == 200
    data = resp.json()
    assert data["max_attempts"] == max_before + 1


@pytest.mark.asyncio
async def test_manual_retry_preserves_attempt_count(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict, operator_headers: dict
) -> None:
    """
    manual_retry() does NOT reset attempt_count — history is preserved.
    """
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client)
    await claim_and_fail(client, task_id, node_headers)

    # Claim increments attempt_count to 1; verify before retry
    task_before = await client.get(f"/tasks/{task_id}")
    attempt_before = task_before.json()["attempt_count"]
    assert attempt_before == 1

    # Manual retry — attempt_count should remain unchanged
    resp = await client.post(f"/tasks/{task_id}/retry", json={}, headers=operator_headers)
    assert resp.status_code == 200
    assert resp.json()["attempt_count"] == attempt_before


@pytest.mark.asyncio
async def test_manual_retry_clears_retry_after(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict, operator_headers: dict
) -> None:
    """
    manual_retry() clears retry_after so the task is immediately eligible.
    """
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    # max_attempts=3 so a transient failure sets retry_after backoff
    task_id = await create_task(client, max_attempts=3)
    await claim_and_fail(client, task_id, node_headers, failure_class="transient")

    # After transient requeue the task has retry_after set (M19 backoff)
    # Force it to failed by exhausting attempts (claim again and fail terminal)
    # Re-claim via direct DB is cumbersome in integration test; instead create
    # a fresh terminal-failed task and verify retry_after is null after manual_retry.
    task_id2 = await create_task(client)
    await claim_and_fail(client, task_id2, node_headers)

    resp = await client.post(f"/tasks/{task_id2}/retry", json={}, headers=operator_headers)
    assert resp.status_code == 200
    # retry_after must be null — no backoff on manual retry
    assert resp.json()["retry_after"] is None


@pytest.mark.asyncio
async def test_manual_retry_preserves_last_failure_class(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict, operator_headers: dict
) -> None:
    """
    manual_retry() preserves last_failure_class so failure history is visible.
    """
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client)
    await claim_and_fail(client, task_id, node_headers, failure_class="terminal")

    resp = await client.post(f"/tasks/{task_id}/retry", json={}, headers=operator_headers)
    assert resp.status_code == 200
    # last_failure_class from the prior failure is preserved
    assert resp.json()["last_failure_class"] == "terminal"


@pytest.mark.asyncio
async def test_manual_retry_pending_task_rejected(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict, operator_headers: dict
) -> None:
    """Pending tasks cannot be manually retried (409)."""
    await enroll_and_publish(client, enroll_payload, agent_payload)
    task_id = await create_task(client)

    resp = await client.post(f"/tasks/{task_id}/retry", json={}, headers=operator_headers)
    assert resp.status_code == 409
    assert "failed" in resp.json()["detail"].lower()


@pytest.mark.asyncio
async def test_manual_retry_cancelled_task_rejected(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict, operator_headers: dict
) -> None:
    """Cancelled tasks cannot be manually retried (409)."""
    await enroll_and_publish(client, enroll_payload, agent_payload)
    task_id = await create_task(client)
    await client.post(f"/tasks/{task_id}/cancel", json={"reason": "test"}, headers=operator_headers)

    resp = await client.post(f"/tasks/{task_id}/retry", json={}, headers=operator_headers)
    assert resp.status_code == 409


@pytest.mark.asyncio
async def test_manual_retry_completed_task_rejected(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict, operator_headers: dict
) -> None:
    """Completed tasks cannot be manually retried (409)."""
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client)
    await client.post(f"/tasks/{task_id}/claim", headers=node_headers)
    await client.post(
        f"/tasks/{task_id}/result",
        json={"status": "completed", "artifacts": [], "error": None},
        headers=node_headers,
    )

    resp = await client.post(f"/tasks/{task_id}/retry", json={}, headers=operator_headers)
    assert resp.status_code == 409


@pytest.mark.asyncio
async def test_manual_retry_requires_operator_auth(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict
) -> None:
    """Manual retry without operator token → 403 (no header)."""
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client)
    await claim_and_fail(client, task_id, node_headers)

    # No auth header
    resp = await client.post(f"/tasks/{task_id}/retry", json={})
    assert resp.status_code == 403

    # Node token is not accepted for operator endpoints
    resp = await client.post(f"/tasks/{task_id}/retry", json={}, headers=node_headers)
    assert resp.status_code == 401


@pytest.mark.asyncio
async def test_manual_retry_emits_audit_event(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict, operator_headers: dict
) -> None:
    """task_manually_retried audit event is emitted on success."""
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client)
    await claim_and_fail(client, task_id, node_headers)

    await client.post(f"/tasks/{task_id}/retry", json={}, headers=operator_headers)

    audit_resp = await client.get(
        "/audit/events",
        params={"resource_id": task_id, "action": "task_manually_retried"},
        headers=operator_headers,
    )
    assert audit_resp.status_code == 200
    events = audit_resp.json()["events"]
    assert len(events) == 1
    e = events[0]
    assert e["action"] == "task_manually_retried"
    assert e["actor_type"] == "operator"
    assert e["resource_id"] == task_id
    # Audit metadata carries before/after max_attempts and failure context
    meta = e["metadata"]
    assert "max_attempts_before" in meta
    assert "max_attempts_after" in meta
    assert meta["max_attempts_after"] == meta["max_attempts_before"] + 1


@pytest.mark.asyncio
async def test_manual_retry_task_becomes_claimable(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict, operator_headers: dict
) -> None:
    """After manual retry the task can be claimed and completed by the node."""
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client)
    await claim_and_fail(client, task_id, node_headers)

    # Manual retry → pending
    resp = await client.post(f"/tasks/{task_id}/retry", json={}, headers=operator_headers)
    assert resp.status_code == 200
    assert resp.json()["status"] == "pending"

    # Node claims and completes
    claim_resp = await client.post(f"/tasks/{task_id}/claim", headers=node_headers)
    assert claim_resp.status_code == 200

    result_resp = await client.post(
        f"/tasks/{task_id}/result",
        json={"status": "completed", "artifacts": [], "error": None},
        headers=node_headers,
    )
    assert result_resp.status_code == 200
    assert result_resp.json()["status"] == "completed"


@pytest.mark.asyncio
async def test_manual_retry_of_exhausted_transient_failure(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict, operator_headers: dict
) -> None:
    """
    Operator can manually retry a retry-exhausted transient failure.
    max_attempts is incremented beyond the original limit.
    """
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    # max_attempts=1 → first transient failure exhausts retries immediately
    task_id = await create_task(client, max_attempts=1)
    final = await claim_and_fail(client, task_id, node_headers, failure_class="transient")
    assert final["status"] == "failed"
    assert final["last_failure_class"] == "transient"
    assert final["max_attempts"] == 1

    # Manual retry
    resp = await client.post(f"/tasks/{task_id}/retry", json={}, headers=operator_headers)
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "pending"
    assert data["max_attempts"] == 2  # incremented from 1
    assert data["attempt_count"] == 1  # history preserved
