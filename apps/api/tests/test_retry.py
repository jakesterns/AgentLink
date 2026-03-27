"""
AgentLink API — M18 bounded retry tests

Tests:
  1.  Transient failure with attempts remaining → task requeued (status=pending)
  2.  Transient failure exhausts max_attempts → task failed (status=failed)
  3.  Terminal failure → task failed immediately, no requeue regardless of max_attempts
  4.  Default max_attempts=1 → no retry even for transient failure
  5.  attempt_count incremented on each claim
  6.  Second claim after requeue increments attempt_count to 2
  7.  Successful completion clears last_failure_class (stays None after success)
  8.  Audit event task_retried emitted on successful requeue
  9.  Audit event task_retry_exhausted emitted when transient exhausted
  10. audit event task_failed (terminal) emitted for terminal failure

Run: pytest apps/api/tests/test_retry.py -v
"""

from unittest.mock import patch

import pytest
from httpx import AsyncClient

# ── Shared fixtures ────────────────────────────────────────────────────────────

NODE_ID = "retry-test-node"
AGENT_ID = "retry-agent-001"


@pytest.fixture
def enroll_payload() -> dict:
    return {
        "node_id": NODE_ID,
        "device_name": "retry-test-machine",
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
                "display_name": "Retry Agent",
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
    """Helper: enroll node + publish agent so routing succeeds. Returns enrollment token."""
    resp = await client.post("/nodes/enroll", json=enroll_payload)
    assert resp.status_code == 201, f"enroll failed: {resp.text}"
    token = resp.json()["enrollment_token"]
    node_headers = {"Authorization": f"Bearer {token}"}
    resp = await client.post(f"/nodes/{NODE_ID}/capabilities", json=agent_payload, headers=node_headers)
    assert resp.status_code == 200, f"capability publish failed: {resp.text}"
    return token


async def create_task(client: AsyncClient, max_attempts: int = 1) -> str:
    """Helper: create a task targeting the retry agent; return task_id."""
    resp = await client.post(
        "/tasks",
        json={
            "task_type": "research",
            "target_agent_id": AGENT_ID,
            "payload": {"instruction": "retry test task"},
            "max_attempts": max_attempts,
        },
    )
    assert resp.status_code == 201, f"create task failed: {resp.text}"
    return resp.json()["task_id"]


async def claim_task(client: AsyncClient, task_id: str, node_headers: dict) -> dict:
    """Helper: claim a task as the node; return claim ack."""
    resp = await client.post(f"/tasks/{task_id}/claim", headers=node_headers)
    assert resp.status_code == 200, f"claim failed: {resp.text}"
    return resp.json()


async def submit_result(
    client: AsyncClient,
    task_id: str,
    node_headers: dict,
    status: str = "failed",
    failure_class: str | None = "transient",
) -> dict:
    """Helper: submit a result for a task; return updated task JSON.

    Uses 0s retry delay so transient failures can be re-claimed immediately.
    """
    body: dict = {
        "status": status,
        "artifacts": [],
        "error": {"code": "TRANSIENT_TIMEOUT", "message": "connection timeout"} if status == "failed" else None,
    }
    if failure_class is not None:
        body["failure_class"] = failure_class
    with patch("app.db.repository.settings") as mock_settings:
        mock_settings.retry_base_delay_seconds = 0
        mock_settings.retry_max_delay_seconds = 0
        resp = await client.post(f"/tasks/{task_id}/result", json=body, headers=node_headers)
    assert resp.status_code == 200, f"submit result failed: {resp.text}"
    return resp.json()


# ── Tests ──────────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_transient_failure_requeues_when_attempts_remaining(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict
) -> None:
    """
    Transient failure with attempt_count < max_attempts → task requeued (pending).
    """
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client, max_attempts=3)

    # Claim (attempt_count becomes 1)
    await claim_task(client, task_id, node_headers)

    # Submit transient failure
    updated = await submit_result(client, task_id, node_headers, status="failed", failure_class="transient")

    # Task should be pending again (requeued), not failed
    assert updated["status"] == "pending", f"expected pending, got {updated['status']}"
    assert updated["attempt_count"] == 1, f"expected attempt_count=1, got {updated['attempt_count']}"
    assert updated["last_failure_class"] == "transient"


@pytest.mark.asyncio
async def test_transient_failure_exhausted_when_max_attempts_reached(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict
) -> None:
    """
    Transient failure at max_attempts → task transitions to failed (exhausted).
    """
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client, max_attempts=2)

    # First attempt: claim + fail (transient) → requeued
    await claim_task(client, task_id, node_headers)
    updated = await submit_result(client, task_id, node_headers, status="failed", failure_class="transient")
    assert updated["status"] == "pending"

    # Second attempt: claim + fail (transient) → exhausted
    await claim_task(client, task_id, node_headers)
    updated = await submit_result(client, task_id, node_headers, status="failed", failure_class="transient")
    assert updated["status"] == "failed", f"expected failed, got {updated['status']}"
    assert updated["last_failure_class"] == "transient"
    assert updated["attempt_count"] == 2


@pytest.mark.asyncio
async def test_terminal_failure_never_requeues(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict
) -> None:
    """
    Terminal failure → task transitions to failed immediately regardless of max_attempts.
    """
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client, max_attempts=5)

    await claim_task(client, task_id, node_headers)
    updated = await submit_result(client, task_id, node_headers, status="failed", failure_class="terminal")

    assert updated["status"] == "failed"
    assert updated["last_failure_class"] == "terminal"
    assert updated["attempt_count"] == 1  # Only one attempt was made


@pytest.mark.asyncio
async def test_default_max_attempts_no_retry(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict
) -> None:
    """
    Default max_attempts=1 → transient failure exhausted immediately (no requeue).
    """
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client, max_attempts=1)  # default

    await claim_task(client, task_id, node_headers)
    updated = await submit_result(client, task_id, node_headers, status="failed", failure_class="transient")

    # attempt_count=1 equals max_attempts=1 → exhausted, not requeued
    assert updated["status"] == "failed"
    assert updated["attempt_count"] == 1
    assert updated["max_attempts"] == 1


@pytest.mark.asyncio
async def test_attempt_count_increments_on_each_claim(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict
) -> None:
    """
    attempt_count is incremented atomically on each successful claim.
    """
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client, max_attempts=3)

    # Initial state
    resp = await client.get(f"/tasks/{task_id}")
    assert resp.json()["attempt_count"] == 0

    # First claim
    await claim_task(client, task_id, node_headers)
    resp = await client.get(f"/tasks/{task_id}")
    assert resp.json()["attempt_count"] == 1

    # Requeue via transient failure
    await submit_result(client, task_id, node_headers, status="failed", failure_class="transient")

    # Second claim
    await claim_task(client, task_id, node_headers)
    resp = await client.get(f"/tasks/{task_id}")
    assert resp.json()["attempt_count"] == 2


@pytest.mark.asyncio
async def test_successful_completion_after_retry(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict
) -> None:
    """
    Task can complete successfully on a retry attempt after a transient failure.
    """
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client, max_attempts=2)

    # First attempt: transient failure → requeue
    await claim_task(client, task_id, node_headers)
    await submit_result(client, task_id, node_headers, status="failed", failure_class="transient")

    # Second attempt: success
    await claim_task(client, task_id, node_headers)
    result = await submit_result(client, task_id, node_headers, status="completed", failure_class=None)

    assert result["status"] == "completed"
    assert result["attempt_count"] == 2
    assert result["last_failure_class"] is None


@pytest.mark.asyncio
async def test_omitted_failure_class_treated_as_terminal(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict
) -> None:
    """
    Omitting failure_class on a failed result is treated as terminal — no retry.
    """
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client, max_attempts=5)

    await claim_task(client, task_id, node_headers)

    # Submit failed without failure_class
    resp = await client.post(
        f"/tasks/{task_id}/result",
        json={"status": "failed", "artifacts": [], "error": {"code": "UNKNOWN", "message": "no class given"}},
        headers=node_headers,
    )
    assert resp.status_code == 200
    updated = resp.json()

    # Treated as terminal — no requeue
    assert updated["status"] == "failed"
    assert updated["last_failure_class"] == "terminal"


@pytest.mark.asyncio
async def test_audit_task_retried_emitted_on_requeue(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict, operator_headers: dict
) -> None:
    """
    task_retried audit event is emitted when a task is requeued.
    """
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client, max_attempts=3)

    await claim_task(client, task_id, node_headers)
    await submit_result(client, task_id, node_headers, status="failed", failure_class="transient")

    # Check audit log for task_retried event
    resp = await client.get(
        f"/audit/events?resource_id={task_id}",
        headers=operator_headers,
    )
    assert resp.status_code == 200
    events = resp.json()["events"]
    actions = [e["action"] for e in events]
    assert "task_retried" in actions, f"expected task_retried in {actions}"


@pytest.mark.asyncio
async def test_audit_task_retry_exhausted_emitted_on_exhaustion(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict, operator_headers: dict
) -> None:
    """
    task_retry_exhausted audit event is emitted when all retry attempts are exhausted.
    """
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client, max_attempts=2)

    # Exhaust both attempts
    await claim_task(client, task_id, node_headers)
    await submit_result(client, task_id, node_headers, status="failed", failure_class="transient")
    await claim_task(client, task_id, node_headers)
    await submit_result(client, task_id, node_headers, status="failed", failure_class="transient")

    # Check audit log for task_retry_exhausted event
    resp = await client.get(
        f"/audit/events?resource_id={task_id}",
        headers=operator_headers,
    )
    assert resp.status_code == 200
    events = resp.json()["events"]
    actions = [e["action"] for e in events]
    assert "task_retry_exhausted" in actions, f"expected task_retry_exhausted in {actions}"
    assert "task_retried" in actions  # first attempt also emitted task_retried


@pytest.mark.asyncio
async def test_task_cannot_be_claimed_while_failed(
    client: AsyncClient, enroll_payload: dict, agent_payload: dict
) -> None:
    """
    Once a task reaches failed (terminal or exhausted), it cannot be claimed again.
    """
    token = await enroll_and_publish(client, enroll_payload, agent_payload)
    node_headers = {"Authorization": f"Bearer {token}"}
    task_id = await create_task(client, max_attempts=1)

    await claim_task(client, task_id, node_headers)
    await submit_result(client, task_id, node_headers, status="failed", failure_class="terminal")

    # Attempt to claim again must be rejected
    resp = await client.post(f"/tasks/{task_id}/claim", headers=node_headers)
    assert resp.status_code == 409
